import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { notificationsRepo } from "../src/data/index.ts";
import {
  runPurgeExpiredDataJob,
  SCHEDULES,
} from "../src/modules/notifications/jobs.ts";
import { QUEUES } from "../src/modules/notifications/queue.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createPost,
  createUser,
  uniq,
} from "./factories.ts";
import { sealedSnapshot } from "./dm-crypto-helpers.ts";

/**
 * OSO-697: the privacy policy promises that a login session (IP address, user
 * agent) and an emailed link (the address it went to) are deleted 30 days
 * after they end. These are the rows that promise is about, on both sides of
 * the line — the kept ones matter as much as the deleted ones, because a purge
 * that reached a live session would sign somebody out.
 */

afterAll(async () => {
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

beforeEach(async () => {
  await admin`DELETE FROM sessions`;
  await admin`DELETE FROM email_tokens`;
  await admin`DELETE FROM idempotency_keys`;
  await admin`DELETE FROM moderation_flags`;
  await admin`DELETE FROM dm_reports`;
  await admin`DELETE FROM content_reports`;
  await admin`DELETE FROM processed_events`;
  await admin`DELETE FROM banned_identities`;
  await admin`DELETE FROM contact_requests`;
});

async function session(
  userId: number,
  ends: { revoked?: string; expires: string },
): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO sessions (user_id, token_hash, ip_address, user_agent, expires_at, revoked_at)
    VALUES (${userId}, ${uniq("hash")}, '192.0.2.1', 'test-agent',
            now() + ${ends.expires}::interval,
            ${ends.revoked == null ? null : admin`now() + ${ends.revoked}::interval`})
    RETURNING id`;
  return Number(rows[0]!.id);
}

async function emailToken(
  userId: number,
  ends: { confirmed?: string; expires: string },
): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO email_tokens (user_id, email, token_hash, scope, expires_at, confirmed_at)
    VALUES (${userId}, 'someone@example.test', ${uniq("hash")}, 'password_reset',
            now() + ${ends.expires}::interval,
            ${ends.confirmed == null ? null : admin`now() + ${ends.confirmed}::interval`})
    RETURNING id`;
  return Number(rows[0]!.id);
}

async function remaining(table: "sessions" | "email_tokens"): Promise<number[]> {
  const rows = await admin<{ id: number }[]>`
    SELECT id FROM ${admin(table)} ORDER BY id`;
  return rows.map((r) => Number(r.id));
}

async function idempotencyKey(userId: number, age: string): Promise<string> {
  const key = uniq("key");
  await admin`
    INSERT INTO idempotency_keys (user_id, key, request_hash, status, body, created_at)
    VALUES (${userId}, ${key}, 'hash', 201, '{"bodyRaw":"what the author wrote"}'::jsonb,
            now() - ${age}::interval)`;
  return key;
}

describe("expired data purge", () => {
  it("deletes sessions that ended more than 30 days ago, and nothing else", async () => {
    const user = await createUser();
    const live = await session(user.id, { expires: "300 days" });
    const loggedOutRecently = await session(user.id, {
      revoked: "-29 days",
      expires: "300 days",
    });
    const expiredRecently = await session(user.id, { expires: "-29 days" });
    await session(user.id, { revoked: "-31 days", expires: "300 days" });
    await session(user.id, { expires: "-31 days" });
    // Revoked yesterday, but it had already run out 40 days ago: it ended then.
    await session(user.id, { revoked: "-1 day", expires: "-40 days" });

    const result = await runPurgeExpiredDataJob();

    expect(result.sessions).toBe(3);
    expect(await remaining("sessions")).toEqual(
      [live, loggedOutRecently, expiredRecently].sort((a, b) => a - b),
    );
  });

  it("deletes emailed links used or expired more than 30 days ago, and nothing else", async () => {
    const user = await createUser();
    const live = await emailToken(user.id, { expires: "1 day" });
    const usedRecently = await emailToken(user.id, {
      confirmed: "-29 days",
      expires: "-28 days",
    });
    const expiredRecently = await emailToken(user.id, { expires: "-29 days" });
    await emailToken(user.id, { confirmed: "-31 days", expires: "1 day" });
    await emailToken(user.id, { expires: "-31 days" });

    const result = await runPurgeExpiredDataJob();

    expect(result.emailTokens).toBe(2);
    expect(await remaining("email_tokens")).toEqual(
      [live, usedRecently, expiredRecently].sort((a, b) => a - b),
    );
  });

  it("drains more rows than one batch holds", async () => {
    const user = await createUser();
    for (let i = 0; i < 5; i += 1) await session(user.id, { expires: "-60 days" });
    for (let i = 0; i < 3; i += 1) await emailToken(user.id, { expires: "-60 days" });
    const live = await session(user.id, { expires: "300 days" });

    const result = await runPurgeExpiredDataJob(new Date(), 2);

    expect(result).toEqual({
      sessions: 5,
      emailTokens: 3,
      idempotencyKeys: 0,
      flagSnapshots: 0,
      dmReportSnapshots: 0,
      contentReportSnapshots: 0,
      uploadsStamped: 0,
      uploadsReaped: 0,
      filesDeleted: 0,
      bunnyVideosDeleted: 0,
      feedbacks: 0,
      messengerDrafts: 0,
      groupCreationRequests: 0,
      signupRequests: 0,
      processedEvents: 0,
      eventInvitees: 0,
      botTraces: 0,
      emailBatches: 0,
      securityEvents: 0,
      mitidBindings: 0,
      carriedBans: 0,
      suspensionBans: 0,
      peopleReads: 0,
      twoStepChallenges: 0,
      contactRequests: 0,
    });
    expect(await remaining("sessions")).toEqual([live]);
    expect(await remaining("email_tokens")).toEqual([]);
  });

  /**
   * Inbound webhook dedupe (contracts §1): an event id is remembered so a
   * redelivery does nothing. A signature older than 5 minutes is refused
   * before the dedupe is ever asked (SIGNATURE_TOLERANCE_SECONDS), so after
   * a week nothing can still match a row — and without this the table only
   * ever grew.
   */
  it("forgets inbound event ids received more than 7 days ago, and nothing newer", async () => {
    const now = new Date("2026-10-22T04:15:00Z");
    const at = (days: number) => new Date(now.getTime() - days * 86_400_000);
    await admin`
      INSERT INTO processed_events (source, event_id, received_at) VALUES
        ('https://idp.example.test', 'old-1', ${at(8)}),
        ('https://idp.example.test', 'old-2', ${at(30)}),
        ('https://idp.example.test', 'recent', ${at(6.9)}),
        ('https://other.example.test', 'today', ${at(0)})`;

    const result = await runPurgeExpiredDataJob(now, 1);

    expect(result.processedEvents).toBe(2);
    const rows = await admin<{ event_id: string }[]>`
      SELECT event_id FROM processed_events ORDER BY event_id`;
    expect(rows.map((r) => r.event_id)).toEqual(["recent", "today"]);
  });

  /**
   * OSO-696 made an author's delete remove the text — but the request that
   * CREATED the post stored the post in `idempotency_keys.body`, to replay it
   * to a retrying client. That claim is only honoured for 24 hours, and until
   * this job nothing ever removed it, so the text outlived its own deletion.
   */
  it("deletes idempotency claims older than 24 hours, and nothing else", async () => {
    const user = await createUser();
    const fresh = await idempotencyKey(user.id, "23 hours");
    await idempotencyKey(user.id, "25 hours");
    await idempotencyKey(user.id, "40 days");

    const result = await runPurgeExpiredDataJob();

    expect(result.idempotencyKeys).toBe(2);
    const rows = await admin<{ key: string }[]>`SELECT key FROM idempotency_keys`;
    expect(rows.map((r) => r.key)).toEqual([fresh]);
  });

  /**
   * OSO-699: a report keeps a copy of what it reported so the author cannot
   * delete the evidence before a moderator looks — and the copy goes 90 days
   * after the case was closed, or 90 days after the report itself when
   * nothing ever closes it (the queue's verdict routes are the only closers,
   * so a report handled around the queue would otherwise keep its copy for
   * ever). The report row stays: it is the record of what the moderators
   * decided, or of a report still waiting.
   */
  it("empties report copies 90 days after the case was closed — or filed, if never closed", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const moderator = await createUser();
    const group = await createGroup({ privacyLevel: "private_group" });
    const postId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "x" });

    const flag = async (status: string, reviewed: string | null, filed = "400 days") => {
      const filer = await createUser();
      const rows = await admin<{ id: number }[]>`
        INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, status,
                                      reviewed_by_id, reviewed_at, created_at,
                                      snapshot_title, snapshot_body_html)
        VALUES (${postId}, ${group.id}, ${filer.id}, ${status},
                ${reviewed == null ? null : moderator.id},
                ${reviewed == null ? null : admin`now() - ${reviewed}::interval`},
                now() - ${filed}::interval, 'Overskrift', '<p>Det anmeldte</p>')
        RETURNING id`;
      return Number(rows[0]!.id);
    };
    const pendingForAYear = await flag("pending", null);
    const pendingRecent = await flag("pending", null, "89 days");
    const closedRecently = await flag("dismissed", "89 days");
    const closedLongAgo = await flag("post_deleted", "91 days");

    const dmReport = async (status: string, handled: string | null, filed = "400 days") => {
      const [conv] = await admin<{ id: number }[]>`
        INSERT INTO conversations DEFAULT VALUES RETURNING id`;
      // The column's default (OSO-883), drawn first: the id is in the AAD.
      const [reserved] = await admin<{ id: string }[]>`
        SELECT gen_public_id('dm_reports'::regclass)::text AS id`;
      const reportId = Number(reserved!.id);
      const snapshot = await sealedSnapshot(Number(conv!.id), reportId, [
        { created_at: "2025-01-01T00:00:00Z", text: "Grim besked" },
      ]);
      const rows = await admin<{ id: number }[]>`
        INSERT INTO dm_reports (id, conversation_id, reported_user_id, reported_by_id,
                                group_id, status, handled_by_id, handled_at,
                                messages_snapshot, created_at, updated_at)
        VALUES (${reportId}, ${conv!.id}, ${author.id}, ${reporter.id}, ${group.id}, ${status},
                ${handled == null ? null : moderator.id},
                ${handled == null ? null : admin`now() - ${handled}::interval`},
                ${admin.json(snapshot)},
                now() - ${filed}::interval, now() - ${filed}::interval)
        RETURNING id`;
      return Number(rows[0]!.id);
    };
    const reportPendingForAYear = await dmReport("pending", null);
    const reportPendingRecent = await dmReport("pending", null, "89 days");
    const reportRecent = await dmReport("handled", "89 days");
    const reportHandledLongAgo = await dmReport("handled", "91 days");
    const reportDismissedLongAgo = await dmReport("dismissed", "91 days");
    // Closed with no `handled_at`, as the Discourse import could leave one:
    // the fallback clock is `created_at` — a fixed anchor, deliberately not
    // the self-restamping `updated_at`.
    const reportImportedClosed = await dmReport("handled", null);

    const result = await runPurgeExpiredDataJob();

    expect(result.flagSnapshots).toBe(2);
    expect(result.dmReportSnapshots).toBe(4);

    const flags = await admin<
      { id: number; status: string; snapshot_title: string | null; snapshot_body_html: string | null }[]
    >`SELECT id, status, snapshot_title, snapshot_body_html
        FROM moderation_flags ORDER BY id`;
    // Ids are random since OSO-883: compare in id order on BOTH sides.
    const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;
    expect(flags.map((f) => ({ ...f, id: Number(f.id) }))).toEqual([
      { id: pendingForAYear, status: "pending", snapshot_title: null, snapshot_body_html: null },
      { id: pendingRecent, status: "pending", snapshot_title: "Overskrift", snapshot_body_html: "<p>Det anmeldte</p>" },
      { id: closedRecently, status: "dismissed", snapshot_title: "Overskrift", snapshot_body_html: "<p>Det anmeldte</p>" },
      { id: closedLongAgo, status: "post_deleted", snapshot_title: null, snapshot_body_html: null },
    ].sort(byId));

    const reports = await admin<{ id: number; status: string; messages: number }[]>`
      SELECT id, status, jsonb_array_length(messages_snapshot)::int AS messages
        FROM dm_reports ORDER BY id`;
    expect(reports.map((r) => ({ ...r, id: Number(r.id) }))).toEqual([
      { id: reportPendingForAYear, status: "pending", messages: 0 },
      { id: reportPendingRecent, status: "pending", messages: 1 },
      { id: reportRecent, status: "handled", messages: 1 },
      { id: reportHandledLongAgo, status: "handled", messages: 0 },
      { id: reportDismissedLongAgo, status: "dismissed", messages: 0 },
      { id: reportImportedClosed, status: "handled", messages: 0 },
    ].sort(byId));

    // Idempotent: a second night finds nothing left to empty.
    const again = await runPurgeExpiredDataJob();
    expect(again.flagSnapshots).toBe(0);
    expect(again.dmReportSnapshots).toBe(0);
  });

  /**
   * OSO-1595: a report to Theta keeps a copy of what it reported, past the
   * author's delete and account erasure, and loses it on the same 90 days.
   */
  it("empties the copy on a report to Theta 90 days after it closed, or was filed", async () => {
    const author = await createUser();
    const group = await createGroup({ privacyLevel: "private_group" });
    const report = async (status: string, handled: string | null, filed = "400 days") => {
      const reporter = await createUser();
      const postId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "x" });
      const rows = await admin<{ id: string }[]>`
        INSERT INTO content_reports (post_id, root_post_id, kind, group_id, group_name, reported_by_id,
                                     category, status, handled_at, snapshot_title, snapshot_body_html,
                                     created_at, updated_at)
        VALUES (${postId}, ${postId}, 'post', ${group.id}, 'G', ${reporter.id}, 'threats', ${status},
                ${handled == null ? null : admin`now() - ${handled}::interval`}, 'T', '<p>Det anmeldte</p>',
                now() - ${filed}::interval, now() - ${filed}::interval)
        RETURNING id::text`;
      return Number(rows[0]!.id);
    };
    const pendingLong = await report("pending", null);
    const pendingRecent = await report("pending", null, "89 days");
    const closedRecent = await report("handled", "89 days");
    const closedLong = await report("dismissed", "91 days");

    const result = await runPurgeExpiredDataJob();
    expect(result.contentReportSnapshots).toBe(2);
    const rows = await admin<{ id: string; body: string | null }[]>`
      SELECT id::text, snapshot_body_html AS body FROM content_reports`;
    const kept = new Map(rows.map((r) => [Number(r.id), r.body]));
    expect(kept.get(pendingLong)).toBeNull();
    expect(kept.get(closedLong)).toBeNull();
    expect(kept.get(pendingRecent)).toBe("<p>Det anmeldte</p>");
    expect(kept.get(closedRecent)).toBe("<p>Det anmeldte</p>");
    expect((await runPurgeExpiredDataJob()).contentReportSnapshots).toBe(0);
  });

  it("is scheduled once a day", () => {
    const entry = SCHEDULES.find((s) => s.queue === QUEUES.purgeExpiredData);
    expect(entry?.cron).toMatch(/^\d+ \d+ \* \* \*$/);
  });

  it("deletes feedback closed more than 180 days ago, and nothing open or newer", async () => {
    const user = await createUser();
    const old = Number((await admin<{ id: number }[]>`
      INSERT INTO feedbacks (user_id, message, status, closed_at)
      VALUES (${user.id}, 'old', 'solved', now() - interval '181 days') RETURNING id`)[0]!.id);
    const recent = Number((await admin<{ id: number }[]>`
      INSERT INTO feedbacks (user_id, message, status, closed_at)
      VALUES (${user.id}, 'recent', 'ignored', now() - interval '10 days') RETURNING id`)[0]!.id);
    const open = Number((await admin<{ id: number }[]>`
      INSERT INTO feedbacks (user_id, message, status, closed_at)
      VALUES (${user.id}, 'open', 'open', NULL) RETURNING id`)[0]!.id);

    const result = await runPurgeExpiredDataJob();
    expect(result.feedbacks).toBeGreaterThanOrEqual(1);

    const left = await admin<{ id: number }[]>`
      SELECT id FROM feedbacks WHERE id IN (${old}, ${recent}, ${open})`;
    expect(left.map((r) => Number(r.id)).sort()).toEqual([recent, open].sort());
  });

  /**
   * OSO-701: a bot reply's transcript quotes other members' posts and member
   * lists verbatim, and the privacy policy keeps it 90 days.
   */
  it("deletes bot transcripts older than 90 days, and nothing newer", async () => {
    const now = new Date("2026-11-12T04:15:00Z");
    const at = (days: number) => new Date(now.getTime() - days * 86_400_000);
    const bot = await createUser();
    const group = await createGroup();
    const trace = async (age: number, kind = "feed") =>
      Number((await admin<{ id: number }[]>`
        INSERT INTO group_bot_traces (group_id, bot_user_id, kind, succeeded, transcript, created_at)
        VALUES (${group.id}, ${bot.id}, ${kind}, true,
                ${kind === "dm" ? admin.json({ enc: "dm1.sealed" }) : admin.json([])}, ${at(age)})
        RETURNING id`)[0]!.id);
    await trace(91);
    await trace(400);
    // A DM transcript is sealed (drizzle/0096); it goes on the same clock.
    await trace(91, "dm");
    const recent = await trace(89);

    const result = await runPurgeExpiredDataJob(now, 1);

    expect(result.botTraces).toBe(3);
    const left = await admin<{ id: number }[]>`
      SELECT id FROM group_bot_traces WHERE group_id = ${group.id}`;
    expect(left.map((r) => Number(r.id))).toEqual([recent]);
  });

  // OSO-1616 #14: a bundle's row is kept 30 days, whatever became of it.
  it("deletes email bundles older than 30 days, and nothing newer", async () => {
    const user = await createUser();
    const bundle = async (status: string, age: string) =>
      Number((await admin<{ id: number }[]>`
        INSERT INTO notification_email_batches (user_id, notification_ids, status, created_at)
        VALUES (${user.id}, '{1}', ${status}, now() - ${age}::interval)
        RETURNING id`)[0]!.id);
    await bundle("sent", "31 days");
    await bundle("skipped", "31 days");
    await bundle("failed", "31 days");
    await bundle("pending", "31 days");
    const recent = await bundle("sent", "29 days");

    const result = await runPurgeExpiredDataJob(new Date(), 2);

    expect(result.emailBatches).toBe(4);
    const left = await admin<{ id: number }[]>`
      SELECT id FROM notification_email_batches WHERE user_id = ${user.id}`;
    expect(left.map((r) => Number(r.id))).toEqual([recent]);
  });

  // OSO-2223 (D10): the security log is kept a year.
  it("deletes security events older than a year, and nothing newer", async () => {
    const user = await createUser();
    const event = async (age: string) =>
      Number((await admin<{ id: number }[]>`
        INSERT INTO security_events (user_id, actor_id, kind, created_at)
        VALUES (${user.id}, ${user.id}, 'two_step_enabled', now() - ${age}::interval)
        RETURNING id`)[0]!.id);
    await event("366 days");
    await event("400 days");
    const recent = await event("364 days");

    const result = await runPurgeExpiredDataJob(new Date(), 1);

    expect(result.securityEvents).toBe(2);
    const left = await admin<{ id: number }[]>`
      SELECT id FROM security_events WHERE user_id = ${user.id}`;
    expect(left.map((r) => Number(r.id))).toEqual([recent]);
  });

  // drizzle/0187, 0211: a suspension's barred identities go once it has ended by
  // time; a live one, one "until lifted" and a deletion's stay.
  it("deletes a suspension's barred identities once it has ended, and nothing else", async () => {
    const [ended, live, untilLifted, deleted] = [uniq("ended"), uniq("live"), uniq("lifted"), uniq("deleted")];
    await admin`
      INSERT INTO banned_identities (kind, hash, until, action) VALUES
        ('mitid', ${ended}, now() - interval '1 minute', 'suspended'),
        ('cpr', ${live}, now() + interval '6 days', 'suspended'),
        ('mitid', ${untilLifted}, NULL, 'suspended'),
        ('mitid', ${deleted}, NULL, 'deleted')`;

    const result = await runPurgeExpiredDataJob(new Date(), 1);

    expect(result.suspensionBans).toBe(1);
    const left = await admin<{ hash: string }[]>`SELECT hash FROM banned_identities`;
    expect(left.map((r) => r.hash).sort()).toEqual([live, untilLifted, deleted].sort());
  });

  // OSO-2224: a WebAuthn challenge nobody answered in its five minutes.
  it("deletes expired WebAuthn challenges, and nothing live", async () => {
    await admin`DELETE FROM two_step_challenges`;
    await admin`
      INSERT INTO two_step_challenges (challenge, purpose, expires_at)
      VALUES (${"old-" + Date.now()}, 'sign-in', now() - interval '1 minute'),
             (${"live-" + Date.now()}, 'sign-in', now() + interval '4 minutes')`;
    // One bound to an account (and its session), which RLS hides from anyone else.
    const user = await createUser();
    const sessionId = await session(user.id, { expires: "30 days" });
    await admin`
      INSERT INTO two_step_challenges (challenge, purpose, user_id, session_id, expires_at)
      VALUES (${"old-bound-" + Date.now()}, 'register-proven', ${user.id}, ${sessionId}, now() - interval '1 minute')`;

    const result = await runPurgeExpiredDataJob(new Date(), 1);

    expect(result.twoStepChallenges).toBe(2);
    const left = await admin<{ challenge: string }[]>`SELECT challenge FROM two_step_challenges`;
    expect(left.map((r) => r.challenge.split("-")[0])).toEqual(["live"]);
  });

  it("deletes launch-page requests past their expiry, confirmed or not, and nothing live (OSO-1499)", async () => {
    await admin`DELETE FROM group_creation_requests`;
    const request = async (expires: string, confirmed: boolean) =>
      Number(
        (
          await admin<{ id: number }[]>`
            INSERT INTO group_creation_requests
              (creator_first_name, creator_last_name, creator_email, group_name, privacy_level, token_hash, expires_at, confirmed_at)
            VALUES ('Ada', 'Lovelace', 'ada@example.test', 'G', 'secret_group', ${uniq("hash")},
                    now() + ${expires}::interval, ${confirmed ? admin`now()` : null})
            RETURNING id`
        )[0]!.id,
      );
    const live = await request("6 days", false);
    const usedLive = await request("6 days", true);
    await request("-1 hour", false);
    await request("-1 day", true);

    const result = await runPurgeExpiredDataJob();

    expect(result.groupCreationRequests).toBe(2);
    const left = await admin<{ id: number }[]>`SELECT id FROM group_creation_requests ORDER BY id`;
    expect(left.map((r) => Number(r.id))).toEqual([live, usedLive].sort((a, b) => a - b));
  });

  it("deletes open sign-up's requests past their day, spent or not, with the password hash they hold", async () => {
    await admin`DELETE FROM signup_requests`;
    const request = async (expires: string, confirmed: boolean) =>
      Number(
        (
          await admin<{ id: number }[]>`
            INSERT INTO signup_requests
              (first_name, last_name, email, password_hash, request_token_hash, expires_at, confirmed_at)
            VALUES ('Ada', 'Lovelace', 'ada@example.test', 'argon2-hash', ${uniq("noegle")},
                    now() + ${expires}::interval, ${confirmed ? admin`now()` : null})
            RETURNING id`
        )[0]!.id,
      );
    const live = await request("20 hours", false);
    await request("-1 hour", false);
    await request("-1 hour", true);

    const result = await runPurgeExpiredDataJob();

    expect(result.signupRequests).toBe(2);
    const left = await admin<{ id: number }[]>`SELECT id FROM signup_requests`;
    expect(left.map((r) => Number(r.id))).toEqual([live]);
  });

  it("withdraws contact requests not accepted in 90 days, declined ones too, in batches, once", async () => {
    const ada = await createUser();
    // Each to somebody new: one row per directed pair.
    const told: number[] = [];
    const request = async (age: string, state: { declined?: boolean; withdrawn?: boolean } = {}) => {
      const to = (await createUser()).id;
      const rows = await admin<{ id: number }[]>`
        INSERT INTO contact_requests (from_user_id, to_user_id, created_at, declined_at, withdrawn_at)
        VALUES (${ada.id}, ${to}, now() - ${age}::interval,
                ${state.declined ? admin`now() - interval '80 days'` : null},
                ${state.withdrawn ? admin`now() - interval '1 day'` : null})
        RETURNING id`;
      // Its recipient's bell row (contactRequest, 1041), read once declined.
      if (!state.withdrawn) {
        await admin`
          INSERT INTO notifications (user_id, notification_type, actor_id, read)
          VALUES (${to}, 1041, ${ada.id}, ${state.declined === true})`;
        told.push(to);
      }
      return Number(rows[0]!.id);
    };
    const bellRows = async () =>
      (
        await admin<{ user_id: number }[]>`
          SELECT user_id FROM notifications WHERE notification_type = 1041 AND user_id IN ${admin(told)}`
      ).map((r) => Number(r.user_id));
    const pending = await request("91 days");
    const declined = await request("120 days", { declined: true });
    const pendingToo = await request("90 days 1 hour");
    const young = await request("89 days");
    const withdrawnEarlier = await request("200 days", { withdrawn: true });
    const stamps = async () =>
      new Map(
        (
          await admin<{ id: number; withdrawn_at: Date | null }[]>`SELECT id, withdrawn_at FROM contact_requests`
        ).map((r) => [Number(r.id), r.withdrawn_at?.getTime() ?? null]),
      );
    const before = await stamps();

    // Three due, in batches of two: the drain takes a second batch, and a third finds none.
    expect((await runPurgeExpiredDataJob(new Date(), 2)).contactRequests).toBe(3);
    const after = await stamps();
    for (const id of [pending, declined, pendingToo]) expect(after.get(id)).not.toBeNull();
    expect(after.get(young)).toBeNull();
    expect(after.get(withdrawnEarlier)).toBe(before.get(withdrawnEarlier));
    // The expired ones' bell rows went, read or not; the young one's stays.
    expect(await bellRows()).toEqual([told[3]]);

    // Idempotent: nothing more to do, and nothing re-stamped.
    expect((await runPurgeExpiredDataJob(new Date(), 2)).contactRequests).toBe(0);
    expect(await stamps()).toEqual(after);
  });
});

describe("the count of people shown (drizzle/0204)", () => {
  it("is deleted the day after, and today's is kept", async () => {
    const [old, today] = [await createUser(), await createUser()];
    await admin`
      INSERT INTO people_list_reads (user_id, day, rows)
      VALUES (${old.id}, (now() AT TIME ZONE 'Europe/Copenhagen')::date - 1, 5),
             (${today.id}, (now() AT TIME ZONE 'Europe/Copenhagen')::date, 5)`;
    await runPurgeExpiredDataJob();
    const left = await admin<{ user_id: string }[]>`
      SELECT user_id FROM people_list_reads WHERE user_id IN (${old.id}, ${today.id})`;
    expect(left.map((r) => Number(r.user_id))).toEqual([today.id]);
  });
});
