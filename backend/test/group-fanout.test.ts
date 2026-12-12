import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withData, type DataContext } from "../src/data/context.ts";
import { dmsRepo, notificationsRepo } from "../src/data/index.ts";
import { publishMessage } from "../src/modules/dms/publish.ts";
import { renderMessageBody } from "../src/modules/dms/write.ts";
import { resetNotificationsConfig } from "../src/modules/notifications/config.ts";
import { DM_PUSH_HOLD_SECONDS } from "../src/modules/notifications/policy.ts";
import { notifyBatch } from "../src/modules/notifications/service.ts";
import { MENTION_EVERYONE_MARKER } from "../src/lib/markdown.ts";
import { notifyEventCreated, notifyPostCreated } from "../src/modules/notifications/producers.ts";
import { QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  joinAs,
  uniq,
} from "./factories.ts";
import { openStoredExcerpt } from "./dm-crypto-helpers.ts";
import { seedEvent } from "./events-fixtures.ts";

/**
 * A GROUP-WIDE FAN-OUT IN A LARGE GROUP (OSO-943, OSO-944, OSO-1035).
 *
 * The other notification suites seed four members, which is exactly where
 * none of this shows. Here a group is seeded big enough to cross the line a
 * fan-out used to fall over at, or the same fan-out is run for a small and a
 * larger group and the number of round trips compared: per-member work is the
 * difference between the two.
 */

/** A RecordingQueue that also counts its calls: each is a round trip to pg-boss. */
class CountingQueue extends RecordingQueue {
  calls = 0;
  override async send(...args: Parameters<RecordingQueue["send"]>): Promise<void> {
    this.calls += 1;
    return super.send(...args);
  }
  override async sendMany(...args: Parameters<RecordingQueue["sendMany"]>): Promise<void> {
    this.calls += 1;
    return super.sendMany(...args);
  }
}

let queue: CountingQueue;

beforeAll(() => {
  // A push is only enqueued once a VAPID key is configured.
  const keys = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  process.env.THETA_VAPID_PUBLIC_KEY = keys.publicKey.toString("base64url");
  process.env.THETA_VAPID_PRIVATE_KEY = keys.privateKey.toString("base64url");
  resetNotificationsConfig();
});

beforeEach(() => {
  queue = new CountingQueue();
  setJobQueue(queue);
});

afterAll(async () => {
  await closeFactories();
  resetNotificationsConfig();
});

/** `n` new active members of `groupId`, in one statement however many. */
async function seedMembers(groupId: number, n: number): Promise<number[]> {
  const prefix = uniq("bulk");
  const rows = await admin<{ user_id: string }[]>`
    WITH u AS (
      INSERT INTO users (first_name, email, active)
      SELECT 'Medlem', ${prefix} || '-' || g || '@example.test', true
        FROM generate_series(1, ${n}) g
      RETURNING id
    )
    INSERT INTO memberships (user_id, group_id, status, role)
    SELECT id, ${groupId}, 'active', 'member' FROM u
    RETURNING user_id`;
  return rows.map((r) => Number(r.user_id));
}

describe("OSO-943: no statement grows with the group", () => {
  it("an @alle reaches every member of a group past postgres.js' 65,534-parameter limit", async () => {
    // Ten bind parameters a notification row: 6,600 rows in one insert was
    // 66,000 of them, past the 65,534 limit, and the post's own request failed with
    // MAX_PARAMETERS_EXCEEDED.
    const members = 6_600;
    const author = await createUser({ name: "Anna Admin" });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(author.id, group.id, { role: "admin" });
    await seedMembers(group.id, members);
    const postId = await createPost({
      groupId: group.id,
      authorId: author.id,
      bodyRaw: "@[alle] Generalforsamling på torsdag",
      bodyHtml: `<p><span class="mention" ${MENTION_EVERYONE_MARKER}>@alle</span> Generalforsamling på torsdag</p>`,
    });

    await withData({ id: author.id, isStaff: false }, (ctx) =>
      notifyPostCreated(ctx, { postId, actorId: author.id }),
    );

    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE post_id = ${postId} AND notification_type = ${NOTIFICATION_TYPES.groupMention}`;
    expect(row?.n).toBe(members);
  }, 60_000); // seeding 6,600 members is most of it: ~9 s here, more on a busy runner

  it("reads delivery settings for more members than one statement can name", async () => {
    // `groupFanoutAudience` hands every active member to this read, before
    // the opt-in filter: past ~65,000 every post in the group failed here.
    const userIds = Array.from({ length: 70_000 }, (_, i) => i + 1);
    const result = await withData({ id: null, isStaff: false }, (ctx) =>
      notificationsRepo.deliveryContextsForJob(ctx, { userIds, groupIds: [1] }),
    );
    expect(result.preferences.size).toBe(0);
  });
});

describe("OSO-944: a new event is one fan-out, not one notify() per member", () => {
  /**
   * A group of `n` members who all asked it for new events (an opt-in type,
   * so only a per-group override says yes), and an event in it.
   */
  async function eventIn(n: number) {
    const author = await createUser({ name: "Bo Begivenhed" });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(author.id, group.id, { role: "admin" });
    const members = await seedMembers(group.id, n);
    await askForEvents(members, group.id);
    const event = await seedEvent({ authorId: author.id, groupIds: [group.id] });
    return { author, group, members, event };
  }

  const askForEvents = (userIds: number[], groupId: number) => admin`
    INSERT INTO group_notification_overrides (user_id, group_id, muted, events_override)
    SELECT unnest(${userIds}::bigint[]), ${groupId}, false, true`;

  async function statementsFor(n: number): Promise<number> {
    const { author, event } = await eventIn(n);
    return withData({ id: author.id, isStaff: false }, async (ctx) => {
      const counted = counting(ctx);
      await notifyEventCreated(counted.ctx, { eventId: event.id, actorId: author.id });
      return counted.statements();
    });
  }

  it("makes as many round trips for forty members as for three", async () => {
    expect(await statementsFor(40)).toBe(await statementsFor(3));
  });

  it("tells every member, and none who muted every group the event is in", async () => {
    const { author, group, members, event } = await eventIn(4);
    const other = await createGroup({ privacyLevel: "private_group" });
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${event.id}, ${other.id})`;
    const [mutedInBoth, mutedInOne] = members as [number, number];
    for (const userId of [mutedInBoth, mutedInOne]) {
      await createMembership(userId, other.id);
    }
    await askForEvents([mutedInOne], other.id);
    await admin`
      UPDATE group_notification_overrides SET muted = true
       WHERE user_id = ${mutedInBoth} OR (user_id = ${mutedInOne} AND group_id = ${group.id})`;
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${mutedInBoth}, ${other.id}, true)`;

    await withData({ id: author.id, isStaff: false }, (ctx) =>
      notifyEventCreated(ctx, { eventId: event.id, actorId: author.id }),
    );

    const told = await admin<{ user_id: string }[]>`
      SELECT user_id FROM notifications
       WHERE notification_type = ${NOTIFICATION_TYPES.eventCreated}
         AND (data->>'event_id')::bigint = ${event.id}`;
    expect(told.map((r) => Number(r.user_id)).sort()).toEqual(
      members.filter((id) => id !== mutedInBoth).sort(),
    );
  });
});

describe("OSO-1035: a message in a group's chat is one fan-out, not one notify() per seat", () => {
  /** A group of `n` members plus its admin, with its chat. */
  async function chatOf(n: number) {
    const owner = await createUser({ name: "Gry Gruppechat" });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const members = await seedMembers(group.id, n);
    const [chat] = await admin.begin(async (tx) => {
      await tx`SELECT set_config('app.user_id', ${String(owner.id)}, true)`;
      return tx<{ id: string }[]>`SELECT app_create_group_chat(${group.id}) AS id`;
    });
    const conversationId = Number(chat!.id);
    // Seats are opt-in (drizzle/0193): every member joins.
    for (const id of members) await joinAs({ id }, conversationId);
    return { owner, members, conversationId };
  }

  /**
   * What the send route does once the message is written. `count: false`
   * publishes on the real transaction, so the pushes go out through
   * `afterCommit` as they do in a request; the counting proxy is a
   * transaction `afterCommit` does not know.
   */
  async function send(
    owner: { id: number },
    conversationId: number,
    raw: string,
    { count = true }: { count?: boolean } = {},
  ) {
    return withData({ id: owner.id, isStaff: false }, async (ctx) => {
      const rendered = await renderMessageBody(ctx, raw, await dmsRepo.otherParticipantIds(ctx, conversationId));
      const messageId = await dmsRepo.appendMessage(ctx, conversationId, owner.id, rendered);
      const counted = counting(ctx);
      await publishMessage(count ? counted.ctx : ctx, { messageId, conversationId, authorId: owner.id });
      return { messageId, statements: counted.statements() };
    });
  }

  it("makes as many round trips for forty seats as for three", async () => {
    const small = await chatOf(3);
    const large = await chatOf(40);
    const a = await send(small.owner, small.conversationId, "Hej alle sammen");
    const b = await send(large.owner, large.conversationId, "Hej alle sammen");
    expect(b.statements).toBe(a.statements);
  });

  it("tells every seat, with the excerpt sealed and the push held", async () => {
    const { owner, members, conversationId } = await chatOf(3);
    const { messageId } = await send(owner, conversationId, "Husk mødet i aften", { count: false });

    const rows = await admin<{ id: string; user_id: string; data: Record<string, unknown> }[]>`
      SELECT id, user_id, data FROM notifications
       WHERE notification_type = ${NOTIFICATION_TYPES.directMessage}
         AND (data->>'message_id')::bigint = ${messageId}`;
    expect(rows.map((r) => Number(r.user_id)).sort()).toEqual([...members].sort());
    for (const row of rows) {
      expect(row.data["excerpt"]).not.toContain("Husk");
      expect(await openStoredExcerpt(Number(row.id))).toBe("Husk mødet i aften");
    }
    const pushes = queue.jobs.filter((j) => j.queue === QUEUES.push);
    expect(pushes).toHaveLength(members.length);
    for (const push of pushes) {
      expect(push.options?.startAfterSeconds).toBe(DM_PUSH_HOLD_SECONDS);
    }
  });

  it("mails nobody about a push-only notification, as notify() does", async () => {
    const { owner, members, conversationId } = await chatOf(2);
    const [a, b] = members as [number, number];
    const data = { conversation_id: conversationId, excerpt: "" };
    await withData({ id: owner.id, isStaff: false }, (ctx) =>
      notifyBatch(ctx, [
        { userId: a, actorId: owner.id, notificationType: NOTIFICATION_TYPES.directMessage, data, pushOnly: true },
        { userId: b, actorId: owner.id, notificationType: NOTIFICATION_TYPES.directMessage, data },
      ]),
    );
    const mailed = await admin<{ user_id: string }[]>`
      SELECT user_id FROM pending_notification_emails WHERE user_id IN (${a}, ${b})`;
    expect(mailed.map((r) => Number(r.user_id))).toEqual([b]);
  });
});

/**
 * Count the round trips a call makes: statements on `ctx` (every builder
 * starts at one of these methods) plus sends to the job queue. The proxy is
 * not the transaction `afterCommit` knows, so pushes take the
 * in-transaction path, which is counted the same way.
 */
function counting(ctx: DataContext): { ctx: DataContext; statements: () => number } {
  let n = 0;
  const starts = new Set(["select", "selectDistinct", "insert", "update", "delete", "execute"]);
  const tx = new Proxy(ctx.tx, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== "function") return value;
      if (typeof prop === "string" && starts.has(prop)) {
        return (...args: unknown[]) => {
          n += 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return (value as (...a: unknown[]) => unknown).bind(target);
    },
  });
  const sent = queue.calls;
  return { ctx: { viewer: ctx.viewer, tx }, statements: () => n + queue.calls - sent };
}
