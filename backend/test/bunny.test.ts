import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetConfig } from "../src/config.ts";
import { buildServer } from "../src/server.ts";
import {
  runBunnySweepJob,
  setBunnyApi,
  type BunnyApi,
  type BunnyVideo,
} from "../src/modules/uploads/bunny.ts";
import { RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * BUNNY STREAM INGEST & STATUS — OSO-645 fase 1 (OSO-652)
 *
 * The whole pipeline with Bunny's HTTP edge stubbed (`setBunnyApi`), exactly
 * as `transcode.test.ts` stubs ffmpeg: the video-ticket route, the webhook
 * mapping, and the sweep are driven through every branch with no network. The
 * three facts the Phase 0 spike established that this file pins:
 *
 *   * a webhook is HMAC-SHA256 hex over the RAW body, keyed with the READ-ONLY
 *     key — a wrong key is a 401, and the signature is computed here the same
 *     way the server verifies it;
 *   * events are DUPLICATED and can arrive OUT OF ORDER — the second delivery
 *     of a `ready` event publishes nothing a second time;
 *   * status 4 (first resolution) is the publish trigger, so a post waiting on
 *     a Bunny video goes out on the 4, not the 3.
 */

const READONLY_KEY = "readonly-key-for-tests";
const LIBRARY_ID = "748221";

const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;
let owner: SeededUser;
let group: SeededGroup;
const cookies: Record<string, string> = {};
const queue = new RecordingQueue();

/**
 * A scriptable Bunny. `videos` maps guid → the metadata `getVideo` returns;
 * `createVideo` mints a predictable guid so a test can then script its status.
 */
class StubBunny implements BunnyApi {
  videos = new Map<string, BunnyVideo>();
  created: string[] = [];
  failCreate = false;

  async createVideo(): Promise<{ guid: string }> {
    if (this.failCreate) throw new Error("bunny down");
    // Globally unique across the file: a fresh stub per test would otherwise
    // restart at guid-1, and `findByExternalId` would then resolve a guid to
    // whichever test's row is newest.
    const guid = uniq("guid");
    this.created.push(guid);
    this.videos.set(guid, { guid, status: 0, width: null, height: null, length: null });
    return { guid };
  }

  async getVideo(guid: string): Promise<BunnyVideo | null> {
    return this.videos.get(guid) ?? null;
  }

  async deleteVideo(guid: string): Promise<boolean> {
    return this.videos.delete(guid);
  }

  set(guid: string, video: Partial<BunnyVideo>): void {
    const existing = this.videos.get(guid) ?? {
      guid,
      status: 0,
      width: null,
      height: null,
      length: null,
    };
    this.videos.set(guid, { ...existing, ...video });
  }
}

let bunny: StubBunny;

beforeAll(async () => {
  process.env.VIDEO_HOST = "bunny";
  process.env.BUNNY_LIBRARY_ID = LIBRARY_ID;
  process.env.BUNNY_STREAM_API_KEY = "stream-key";
  process.env.BUNNY_READONLY_API_KEY = READONLY_KEY;
  process.env.BUNNY_CDN_HOST = "vz-test.b-cdn.net";
  process.env.BUNNY_TOKEN_KEY = "token-key";
  // Bunny mode raises the video ceiling to ~4 GB (V4); the 100 MB default is
  // the local pipeline's. Phase 4 sets this on the deployment.
  process.env.UPLOADS_MAX_VIDEO_SIZE_KB = String(4 * 1024 * 1024);
  // Small image and attachment limits, so the test that pins `POST /uploads`'
  // parser stop (OSO-700) can go over them with a 3 MB body rather than a
  // 100 MB one. Nothing else in this file sends that route more than a few
  // bytes.
  process.env.UPLOADS_MAX_IMAGE_SIZE_KB = "1024";
  process.env.UPLOADS_MAX_ATTACHMENT_SIZE_KB = "2048";
  resetConfig();

  setJobQueue(queue);
  app = await buildServer();
  owner = await createUser({ name: "Tegnsprogsbruger" });
  group = await createGroup({ privacyLevel: "public_group", slug: uniq("tegn") });
  await createMembership(owner.id, group.id);
  cookies[owner.id] = await signIn(owner.id);
});

afterEach(() => {
  bunny = new StubBunny();
  setBunnyApi(bunny);
  queue.clear();
});

// afterEach runs after every test but `bunny` must exist for the first one too.
bunny = new StubBunny();
setBunnyApi(bunny);

afterAll(async () => {
  setBunnyApi(null);
  await app.close();
  await closeFactories();
  delete process.env.VIDEO_HOST;
  delete process.env.BUNNY_LIBRARY_ID;
  delete process.env.BUNNY_STREAM_API_KEY;
  delete process.env.BUNNY_READONLY_API_KEY;
  delete process.env.BUNNY_CDN_HOST;
  delete process.env.BUNNY_TOKEN_KEY;
  delete process.env.UPLOADS_MAX_VIDEO_SIZE_KB;
  delete process.env.UPLOADS_MAX_IMAGE_SIZE_KB;
  delete process.env.UPLOADS_MAX_ATTACHMENT_SIZE_KB;
  resetConfig();
});

/* helpers */

const SHA1 = "a".repeat(40);

function videoTicket(body: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: "/api/v1/uploads/video",
    headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": uniq("key") },
    payload: {
      filename: "besked.mov",
      sha1: SHA1,
      filesize: 500 * 1024 * 1024,
      scope: { type: "group", id: group.id },
      ...body,
    },
  });
}

/** Bytes into `POST /uploads` — the local-ingest route — into the group. */
function multipartUpload(filename: string, bytes: Buffer) {
  const boundary = "----thetaBunnyBoundary";
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: video/mp4\r\n\r\n`,
    ),
    bytes,
    Buffer.from(
      `\r\n--${boundary}\r\n` +
        `Content-Disposition: form-data; name="scope"\r\n\r\n` +
        `${JSON.stringify({ type: "group", id: group.id })}\r\n` +
        `--${boundary}--\r\n`,
    ),
  ]);
  return app.inject({
    method: "POST",
    url: "/api/v1/uploads",
    headers: {
      ...CLIENT,
      cookie: cookies[owner.id]!,
      "idempotency-key": uniq("key"),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
}

function webhook(guid: string, status: number, opts: { sign?: string } = {}) {
  const raw = JSON.stringify({
    VideoLibraryId: Number(LIBRARY_ID),
    VideoGuid: guid,
    Status: status,
  });
  const signature =
    opts.sign ??
    createHmac("sha256", READONLY_KEY).update(Buffer.from(raw)).digest("hex");
  return app.inject({
    method: "POST",
    url: "/hooks/bunny-stream",
    headers: {
      "content-type": "application/json",
      "x-bunnystream-signature": signature,
    },
    payload: raw,
  });
}

async function rowByGuid(guid: string) {
  const rows = await admin<
    {
      id: string;
      status: string;
      host: string;
      width: number | null;
      height: number | null;
      duration_seconds: number | null;
    }[]
  >`SELECT id, status, host, width, height, duration_seconds FROM uploads
     WHERE external_id = ${guid} ORDER BY created_at DESC, id DESC LIMIT 1`;
  // postgres.js hands back int8 as a string; the wire wants a number.
  return { ...rows[0]!, id: Number(rows[0]!.id) };
}

async function postWith(uploadId: number): Promise<number> {
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/groups/${group.slug}/posts`,
    headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": uniq("key") },
    payload: {
      bodyMarkdown: "en video på vej",
      attachments: [{ uploadId }],
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

async function publishedAtOf(postId: number): Promise<Date | null> {
  const rows = await admin<{ published_at: Date | null }[]>`
    SELECT published_at FROM posts WHERE id = ${postId}`;
  return rows[0]?.published_at ?? null;
}

/**
 * Run `act` and hand back the `bunny.event` / `bunny.settled` lines it wrote.
 * Anything else on stdout is ignored — these assertions are about the
 * measurement lines only, and `evt` is what Loki selects on too.
 *
 * A WRAPPER RATHER THAN A capture()/restore() PAIR, so the restore is in a
 * `finally` and the assertions happen after it. With the pair, one failing
 * expectation left `console.log` mocked for the rest of the file: every later
 * failure's diagnostics vanished, and `vi.spyOn` reuses an existing spy, so
 * the next test also saw this test's calls and failed for a bogus reason. One
 * bad assertion cascaded into four.
 *
 * `LOG_LEVEL` IS RAISED FOR THE DURATION. The suite runs `silent`
 * (`vitest.config.ts`) and `logBunny` honours exactly that, so without this
 * the lines under test are never written at all.
 */
async function bunnyLinesFrom(
  act: () => Promise<void>,
): Promise<Record<string, unknown>[]> {
  const previous = process.env.LOG_LEVEL;
  process.env.LOG_LEVEL = "info";
  resetConfig();
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await act();
    return spy.mock.calls
      .map(([first]) => {
        if (typeof first !== "string" || !first.startsWith("{")) return null;
        try {
          return JSON.parse(first) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter(
        (l): l is Record<string, unknown> =>
          l != null && String(l.evt).startsWith("bunny."),
      );
  } finally {
    spy.mockRestore();
    if (previous === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = previous;
    resetConfig();
  }
}

async function mediaFailedCount(userId: number): Promise<number> {
  const rows = await admin<{ n: number }[]>`
    SELECT count(*)::int AS n FROM notifications
     WHERE user_id = ${userId} AND notification_type = 1021`;
  return rows[0]!.n;
}

/* the video ticket */

describe("POST /uploads/video", () => {
  it("mints a Bunny video and answers a processing row + TUS credentials", async () => {
    const res = await videoTicket();
    expect(res.statusCode).toBe(201);
    const { upload, tus } = res.json().data;

    expect(upload.status).toBe("processing");
    expect(bunny.created).toHaveLength(1);

    // The row is the identity: bunny host, the guid on external_id, the inert
    // marker on url. Read straight off the row rather than the wire.
    const rows = await admin<{ host: string; external_id: string; url: string }[]>`
      SELECT host, external_id, url FROM uploads WHERE id = ${upload.id}`;
    expect(rows[0]).toMatchObject({
      host: "bunny",
      external_id: bunny.created[0],
      url: `bunny://${bunny.created[0]}`,
    });

    // The TUS credentials name the video and this library.
    expect(tus.endpoint).toBe("https://video.bunnycdn.com/tusupload");
    expect(tus.headers.VideoId).toBe(bunny.created[0]);
    expect(tus.headers.LibraryId).toBe(LIBRARY_ID);
    expect(tus.headers.AuthorizationSignature).toMatch(/^[0-9a-f]{64}$/);
  });

  it("replays the same ticket under one Idempotency-Key, minting ONE video", async () => {
    const key = uniq("key");
    const once = await app.inject({
      method: "POST",
      url: "/api/v1/uploads/video",
      headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": key },
      payload: { filename: "b.mov", sha1: SHA1, filesize: 1024, scope: { type: "group", id: group.id } },
    });
    const twice = await app.inject({
      method: "POST",
      url: "/api/v1/uploads/video",
      headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": key },
      payload: { filename: "b.mov", sha1: SHA1, filesize: 1024, scope: { type: "group", id: group.id } },
    });
    expect(once.json().data.upload.id).toBe(twice.json().data.upload.id);
    expect(bunny.created).toHaveLength(1);
  });

  it("refuses a non-video extension with 415 and mints nothing", async () => {
    const res = await videoTicket({ filename: "billede.png" });
    expect(res.statusCode).toBe(415);
    expect(bunny.created).toHaveLength(0);
  });

  it("refuses a file over the video limit with 413", async () => {
    const res = await videoTicket({ filesize: 50 * 1024 * 1024 * 1024 });
    expect(res.statusCode).toBe(413);
    expect(bunny.created).toHaveLength(0);
  });

  it("refuses a scope the member cannot write with 403", async () => {
    const stranger = await createGroup({ privacyLevel: "secret_group", slug: uniq("secret") });
    const res = await videoTicket({ scope: { type: "group", id: stranger.id } });
    expect(res.statusCode).toBe(403);
    expect(bunny.created).toHaveLength(0);
  });

  it("makes POST /uploads refuse video bytes in bunny mode (415)", async () => {
    // A .mp4 part is enough: `needsProcessing` keys on the extension, and in
    // bunny mode the route must refuse before storing anything and point the
    // client at the ticket instead.
    const res = await multipartUpload(
      "klip.mp4",
      Buffer.from("\x00\x00\x00\x18ftypmp42 not a real video"),
    );
    expect(res.statusCode).toBe(415);
  });

  it("takes a voice memo as audio, not video, in bunny mode (OSO-851)", async () => {
    // FeedbackButton names its audio/webm recording `.weba`; as `.webm` it
    // was classed as video and refused with the 415 above.
    const res = await multipartUpload(
      "feedback.weba",
      Buffer.from("\x1aE\xdf\xa3 not a real recording"),
    );
    expect(res.statusCode).toBe(201);
  });

  it("stops POST /uploads' parser at the attachment limit, not the video one (OSO-700)", async () => {
    // The route refuses video bytes in this mode, so the ~4 GB video limit must
    // not become the multipart stop: the file is buffered in memory, and the
    // pod has 1 GiB. 3 MB sits between the 2 MB attachment limit and the video
    // one — with video in the max, it read the whole body and answered 415.
    const res = await multipartUpload("dokument.pdf", Buffer.alloc(3 * 1024 * 1024, 0x61));
    expect(res.statusCode).toBe(413);
    expect(res.json().error.message).toBe("Filen er for stor. Grænsen er 2 MB.");
  });

  /**
   * The stop is right, its MESSAGE was not: a video is refused here because it
   * belongs on the ticket route, and telling its sender to shrink it below a
   * limit `/meta` puts at 4 GB sends them somewhere that refuses them anyway
   * (review of archive PR 399).
   */
  it("tells an oversized video it goes elsewhere, not that it is too big (OSO-700)", async () => {
    const res = await multipartUpload("klip.mp4", Buffer.alloc(3 * 1024 * 1024, 0x61));
    expect(res.statusCode).toBe(415);
    expect(res.json().error.message).toBe(
      "Videoer uploades et andet sted. Prøv igen fra editoren.",
    );
  });

  it("answers 502 and frees the key when Bunny is down", async () => {
    bunny.failCreate = true;
    const key = uniq("key");
    const down = await app.inject({
      method: "POST",
      url: "/api/v1/uploads/video",
      headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": key },
      payload: { filename: "c.mov", sha1: SHA1, filesize: 1024, scope: { type: "group", id: group.id } },
    });
    expect(down.statusCode).toBe(502);

    // The key was freed, so the retry is a first attempt — not a 409.
    bunny.failCreate = false;
    const retry = await app.inject({
      method: "POST",
      url: "/api/v1/uploads/video",
      headers: { ...CLIENT, cookie: cookies[owner.id]!, "idempotency-key": key },
      payload: { filename: "c.mov", sha1: SHA1, filesize: 1024, scope: { type: "group", id: group.id } },
    });
    expect(retry.statusCode).toBe(201);
    expect(bunny.created).toHaveLength(1);
  });
});

/* the webhook */

describe("POST /hooks/bunny-stream", () => {
  it("refuses a wrong signature with 401 and touches no row", async () => {
    const res = await videoTicket();
    const guid = res.json().data.upload.external_id ?? bunny.created[0];

    const bad = await webhook(guid, 4, { sign: "deadbeef" });
    expect(bad.statusCode).toBe(401);
    expect((await rowByGuid(guid)).status).toBe("processing");
  });

  /**
   * OSO-714, FOUND IN PROD. Status 4 is "the FIRST resolution is ready", and
   * the rest of the ladder is still being written: Bunny's master playlist
   * already lists 720p and 1080p, the CDN 404s them, hls.js takes that as
   * fatal, the MP4 fallback names a rendition that does not exist either, and
   * the member is told their browser cannot play video. 77 seconds later
   * status 3 arrives and everything works. So `ready` is 3, and 4 is progress.
   */
  it("does not publish on status 4 — the ladder is not finished yet", async () => {
    const guid = (await videoTicket()).json().data.upload.external_id ?? bunny.created[0];
    const postId = await postWith((await rowByGuid(guid)).id);

    bunny.set(guid, { status: 4, width: 1080, height: 1920 });
    const hook = await webhook(guid, 4);
    expect(hook.statusCode).toBe(200);

    expect(await publishedAtOf(postId)).toBeNull();
    expect((await rowByGuid(guid)).status).toBe("processing");
  });

  it("publishes the waiting post on status 3 and fills the dimensions", async () => {
    const guid = (await videoTicket()).json().data.upload.external_id ?? bunny.created[0];
    const uploadId = (await rowByGuid(guid)).id;
    const postId = await postWith(uploadId);
    expect(await publishedAtOf(postId)).toBeNull();

    bunny.set(guid, { status: 3, width: 1080, height: 1920, length: 83 });
    const hook = await webhook(guid, 3);
    expect(hook.statusCode).toBe(200);

    expect(await publishedAtOf(postId)).not.toBeNull();
    const row = await rowByGuid(guid);
    expect(row.status).toBe("ready");
    // Portrait, from Bunny's metadata — the player sizes to this (V8).
    expect(row.width).toBe(1080);
    expect(row.height).toBe(1920);
    // OSO-1158: the length, off the same metadata read.
    expect(row.duration_seconds).toBe(83);
  });

  it("stores the length even when Bunny gives no dimensions (OSO-1158)", async () => {
    const guid = (await videoTicket()).json().data.upload.external_id ?? bunny.created[0];
    bunny.set(guid, { status: 3, length: 42 });
    await webhook(guid, 3);

    const row = await rowByGuid(guid);
    expect(row.status).toBe("ready");
    expect(row.width).toBeNull();
    expect(row.duration_seconds).toBe(42);
  });

  it("is idempotent: a duplicate status 3 publishes nothing more", async () => {
    const guid = (await videoTicket()).json().data.upload.external_id ?? bunny.created[0];
    const postId = await postWith((await rowByGuid(guid)).id);
    bunny.set(guid, { status: 3, width: 1280, height: 720 });

    await webhook(guid, 3);
    const firstPublish = await publishedAtOf(postId);
    await webhook(guid, 3);
    const secondPublish = await publishedAtOf(postId);

    // Same instant: the second delivery did not re-run publish.
    expect(secondPublish!.getTime()).toBe(firstPublish!.getTime());
  });

  it("tolerates out-of-order events: a late 4 after the 3 changes nothing", async () => {
    const guid = (await videoTicket()).json().data.upload.external_id ?? bunny.created[0];
    const postId = await postWith((await rowByGuid(guid)).id);
    bunny.set(guid, { status: 3, width: 1280, height: 720 });

    await webhook(guid, 3);
    const at = await publishedAtOf(postId);
    await webhook(guid, 4);
    expect((await publishedAtOf(postId))!.getTime()).toBe(at!.getTime());
    expect((await rowByGuid(guid)).status).toBe("ready");
  });

  it("fails the upload and notifies the author on status 5", async () => {
    const guid = (await videoTicket()).json().data.upload.external_id ?? bunny.created[0];
    await postWith((await rowByGuid(guid)).id);
    const before = await mediaFailedCount(owner.id);

    bunny.set(guid, { status: 5 });
    const hook = await webhook(guid, 5);
    expect(hook.statusCode).toBe(200);

    expect((await rowByGuid(guid)).status).toBe("failed");
    expect(await mediaFailedCount(owner.id)).toBe(before + 1);
  });

  it("acknowledges an unknown guid with 200 and does nothing", async () => {
    const hook = await webhook("guid-does-not-exist", 4);
    expect(hook.statusCode).toBe(200);
  });

  it("acknowledges a progress status (2) without changing the row", async () => {
    const guid = (await videoTicket()).json().data.upload.external_id ?? bunny.created[0];
    const hook = await webhook(guid, 2);
    expect(hook.statusCode).toBe(200);
    expect((await rowByGuid(guid)).status).toBe("processing");
  });
});

/* the sweep */

/**
 * A bunny processing row created `agoMinutes` in the past, referenced by a post.
 * `firstResolutionAgoMinutes` stamps `bunny_first_resolution_at` — the clock
 * the stuck-ladder net reads, which is NOT the row's age (OSO-714).
 */
async function seedStuck(
  guid: string,
  agoMinutes: number,
  firstResolutionAgoMinutes?: number,
): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads
      (user_id, sha1, original_filename, url, extension, content_type,
       filesize, scope_type, scope_id, status, host, external_id, created_at)
    VALUES
      (${owner.id}, ${uniq("sha")}, 'x.mov', ${`bunny://${guid}`}, 'mov',
       'video/mp4', 1024, 'group', ${group.id}, 'processing', 'bunny', ${guid},
       now() - make_interval(mins => ${agoMinutes}))
    RETURNING id`;
  const id = Number(rows[0]!.id);
  if (firstResolutionAgoMinutes != null) {
    await admin`
      UPDATE uploads
         SET bunny_first_resolution_at = now() - make_interval(mins => ${firstResolutionAgoMinutes})
       WHERE id = ${id}`;
  }
  return id;
}

describe("runBunnySweepJob", () => {
  it("polls a stuck row, applies Bunny's ready verdict and publishes", async () => {
    const guid = uniq("guid");
    const uploadId = await seedStuck(guid, 10);
    const postId = await postWith(uploadId);
    bunny.set(guid, { status: 3, width: 1080, height: 1920, length: 61 });

    await runBunnySweepJob();
    expect(await publishedAtOf(postId)).not.toBeNull();
    const row = await rowByGuid(guid);
    expect(row.status).toBe("ready");
    // OSO-1158: off the object the sweep already fetched.
    expect(row.duration_seconds).toBe(61);
  });

  it("leaves a fresh row (inside the grace window) alone", async () => {
    const guid = uniq("guid");
    await seedStuck(guid, 1);
    bunny.set(guid, { status: 3, width: 1080, height: 1920 });

    await runBunnySweepJob();
    // Under the five-minute grace, the sweep does not even ask Bunny about it.
    expect((await rowByGuid(guid)).status).toBe("processing");
  });

  /**
   * OSO-714's safety net. `ready` is status 3, so a video that reports 4 and
   * then goes quiet would hold its post back for good. After ten minutes the
   * sweep publishes it on the rendition it does have.
   */
  it("publishes a video stuck at first-resolution-ready for ten minutes", async () => {
    const guid = uniq("guid");
    // An hour old, and at status 4 for eleven minutes of it.
    const postId = await postWith(await seedStuck(guid, 60, 11));
    bunny.set(guid, { status: 4, width: 1280, height: 720, length: 30 });

    await runBunnySweepJob();
    const row = await rowByGuid(guid);
    expect(row.status).toBe("ready");
    expect(await publishedAtOf(postId)).not.toBeNull();
    // The net drops the dimensions (they name a rung that may not exist), not
    // the length (OSO-1158).
    expect(row.width).toBeNull();
    expect(row.duration_seconds).toBe(30);
  });

  /**
   * THE REGRESSION THE REVIEW OF #404 CAUGHT. An ordinary upload waits ~18
   * minutes in Bunny's queue, so by the time status 4 arrives the ROW is long
   * past any threshold — a net keyed on `created_at` publishes inside the
   * 77-second window this whole issue is about, on roughly every fourth
   * upload. Old row, fresh sighting: nothing must happen.
   */
  it("leaves an old row whose first rendition just landed alone", async () => {
    const guid = uniq("guid");
    const postId = await postWith(await seedStuck(guid, 60, 0));
    bunny.set(guid, { status: 4, width: 1280, height: 720 });

    await runBunnySweepJob();
    expect((await rowByGuid(guid)).status).toBe("processing");
    expect(await publishedAtOf(postId)).toBeNull();
  });

  it("stamps the clock the first time it sees status 4, and does not move it", async () => {
    const guid = uniq("guid");
    await postWith(await seedStuck(guid, 60));
    bunny.set(guid, { status: 4, width: 1280, height: 720 });

    await runBunnySweepJob();
    const [first] = await admin<{ at: Date | null }[]>`
      SELECT bunny_first_resolution_at AS at FROM uploads WHERE external_id = ${guid}`;
    expect(first!.at).not.toBeNull();

    await runBunnySweepJob();
    const [again] = await admin<{ at: Date | null }[]>`
      SELECT bunny_first_resolution_at AS at FROM uploads WHERE external_id = ${guid}`;
    expect(again!.at!.getTime()).toBe(first!.at!.getTime());
  });

  it("fails a row whose video Bunny no longer has (404)", async () => {
    const guid = uniq("guid");
    await seedStuck(guid, 10);
    // Do NOT register the guid with the stub → getVideo returns null (404).

    await runBunnySweepJob();
    expect((await rowByGuid(guid)).status).toBe("failed");
  });

  it("waits on a video still awaiting bytes until it is abandoned", async () => {
    const fresh = uniq("guid");
    await seedStuck(fresh, 10);
    bunny.set(fresh, { status: 6 }); // upload started, no bytes yet

    // 10 min old, status 6: not a verdict, not abandoned → left processing.
    await runBunnySweepJob();
    expect((await rowByGuid(fresh)).status).toBe("processing");

    // A day old and still only "upload started" → the member walked away.
    const old = uniq("guid");
    await seedStuck(old, 25 * 60);
    bunny.set(old, { status: 6 });
    await runBunnySweepJob();
    expect((await rowByGuid(old)).status).toBe("failed");
  });
});

/* the cutover measurement */

/**
 * THE ROLLOUT METRICS — OSO-655 step 2.
 *
 * The runbook's open question is whether the free encoding queue is painful
 * enough to pay for Premium Encoding, and these lines are the whole answer:
 * there is no metrics store, so Loki reads stdout. What the tests pin is the
 * shape a LogQL query depends on, and the two delivery guarantees that decide
 * which line you may count with — `bunny.event` at-least-once (Bunny sends
 * most events twice), `bunny.settled` exactly once per upload.
 */
describe("rollout metrics", () => {
  it("logs one event line per delivery, progress statuses included", async () => {
    await videoTicket();
    const guid = bunny.created[0]!;
    const uploadId = (await rowByGuid(guid)).id;

    // 7 = upload finished: moves no row, and is exactly the instant the queue
    // wait starts. If this is not logged the queue cannot be measured at all.
    const [line, ...rest] = await bunnyLinesFrom(async () => {
      await webhook(guid, 7);
    });

    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      evt: "bunny.event",
      guid,
      upload: uploadId,
      status: 7,
      phase: "upload-finished",
    });
    expect(typeof line!.at).toBe("string");
    // Logging it changed nothing about the row.
    expect((await rowByGuid(guid)).status).toBe("processing");
  });

  it("logs nothing for a delivery that fails the signature check", async () => {
    await videoTicket();
    const guid = bunny.created[0]!;

    let res: Awaited<ReturnType<typeof webhook>>;
    const lines = await bunnyLinesFrom(async () => {
      res = await webhook(guid, 7, { sign: "deadbeef" });
    });

    // An unauthenticated caller must not be able to write our metrics either.
    expect(res!.statusCode).toBe(401);
    expect(lines).toEqual([]);
  });

  it("settles exactly once across duplicate deliveries, sourced to the webhook", async () => {
    await videoTicket();
    const guid = bunny.created[0]!;
    await postWith((await rowByGuid(guid)).id);
    bunny.set(guid, { status: 3, width: 1080, height: 1920 });

    const lines = await bunnyLinesFrom(async () => {
      // The spike proved every event arrives at least twice, ~1 s apart.
      await webhook(guid, 3);
      await webhook(guid, 3);
    });

    expect(lines.filter((l) => l.evt === "bunny.event")).toHaveLength(2);
    const settled = lines.filter((l) => l.evt === "bunny.settled");
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({
      evt: "bunny.settled",
      guid,
      outcome: "ready",
      source: "webhook",
      status: 3,
    });
    expect(typeof settled[0]!.total_s).toBe("number");
  });

  it("reports a failure as a settled line, so failures can be counted too", async () => {
    await videoTicket();
    const guid = bunny.created[0]!;
    await postWith((await rowByGuid(guid)).id);
    bunny.set(guid, { status: 5 });

    const lines = await bunnyLinesFrom(async () => {
      await webhook(guid, 5);
    });
    const settled = lines.filter((l) => l.evt === "bunny.settled");

    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ outcome: "failed", source: "webhook" });
  });

  it("attributes a sweep-settled row to the sweep, timed from the row's birth", async () => {
    const guid = uniq("guid");
    await seedStuck(guid, 10);
    bunny.set(guid, { status: 3, width: 1080, height: 1920 });

    const lines = await bunnyLinesFrom(async () => {
      await runBunnySweepJob();
    });
    // BY GUID, not by count: the sweep is a batch, and rows other tests left
    // `processing` settle on this same tick. "Exactly once" is per upload.
    const settled = lines.filter(
      (l) => l.evt === "bunny.settled" && l.guid === guid,
    );

    expect(settled).toHaveLength(1);
    // `source` is what would reveal a cutover that forgot to repoint the
    // webhook: everything still publishes, minutes late, via this path.
    expect(settled[0]).toMatchObject({ guid, outcome: "ready", source: "sweep" });
    // The row was seeded ten minutes old, so `total_s` measures from the
    // ticket, not from this call — that is what makes it a queue figure.
    expect(settled[0]!.total_s).toBeGreaterThan(500);
  });
});
