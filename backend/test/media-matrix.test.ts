import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import { forgetPublicMedia } from "../src/modules/media/cache.ts";
import {
  groupAvatarUrl,
  mediaUrlV1,
  signatureExpiry,
} from "../src/modules/media/sign-url.ts";
import { canonicalStorageUrl } from "../src/modules/media/url.ts";
import {
  originalKey,
  resetUploadStore,
  uploadStore,
} from "../src/modules/uploads/store.ts";
import { shortUrlFor } from "../src/lib/short-url.ts";
import { buildServer } from "../src/server.ts";
import { isMediaBytesPath } from "../src/http/rate-limit.ts";
import {
  glyphFor,
  letterAvatarPng,
  LETTER_AVATAR_ALPHABET,
} from "../src/modules/uploads/letter-avatar.ts";
import { GLYPH_PATHS } from "../src/modules/uploads/letter-avatar-glyphs.ts";
import { admin, closeFactories, uniq } from "./factories.ts";
import { ACTOR_KEYS, buildWorld, type World } from "./acl-world.ts";

/**
 * The media permission matrix — rewritten around signatures.
 *
 * THIS FILE USED TO PROBE `/theta/media/:id` PER PRINCIPAL, and that shape no
 * longer describes the surface. `/api/v1/media/{id}/{rendition}` authorizes by
 * SIGNATURE or by PUBLIC TIER and never looks at the session: a signed-in
 * member hitting a protected id with no signature gets a 404 where the old
 * route gave them bytes. Re-pointing the old matrix at the new path would have
 * asserted the opposite of the design (D16, and the long note in
 * `src/routes/v1/media.ts`).
 *
 * So the file is in three parts, and the split is the finding:
 *
 *   1. THE PRINCIPAL MATRIX, on `GET /uploads/{id}/content` — which is where
 *      the viewer check now lives. Every reference class x every actor x every
 *      privacy level, by DIRECT URL, exactly as before. A 302 means "you may
 *      have these bytes"; a 404 means "no", and it is the same 404 a
 *      nonexistent id gets.
 *   2. THE SIGNATURE MATRIX, on `GET /media/{id}/{rendition}` — what a URL's
 *      own credential does and does not authorize. This is the half that has
 *      no principal in it at all, which is the whole point.
 *   3. THE LEGACY ADDRESSES, unchanged. They are session-authorized and stay
 *      that way until §2.14 Step 4 deletes them, and a compatibility layer
 *      that skipped the predicate would be a hole straight through the design.
 *
 * THE EXPECTATION IS DECLARED, NOT COMPUTED. Deriving the expected answer from
 * the same predicate the code uses would make this a tautology — it would pass
 * against any predicate, including a wrong one. So `expectationsFor` below is
 * written out from the TABLE IN THE DESIGN (src/data/media.ts:35-48), by hand,
 * and a disagreement is a finding in one of the two.
 *
 * It reuses `acl-world.ts` for the cast, because the cast is the hard part and
 * building a second one guarantees the two drift: ten actors including the four
 * membership statuses that grant nothing, three privacy levels, a parent/child
 * pair, and a private conversation. What this file adds is BYTES — the world's
 * own uploads have no objects behind them, and an authorized request that 404s
 * at the store is indistinguishable from one that 404s at the predicate.
 */

let app: FastifyInstance;
let world: World;
let root: string;

// the fixtures

type ClassKey =
  | "avatar"
  | "profileCover"
  | "groupCover"
  | "postAttachment"
  | "document"
  | "customEmoji"
  | "eventCover"
  | "dmAttachment"
  | "unreferenced";

/** upload ids, per reference class, per group where the class is group-scoped. */
const uploads = new Map<string, { id: number; sha1: string; storageUrl: string }>();

function key(cls: ClassKey, group?: string): string {
  return group ? `${cls}:${group}` : cls;
}

function pngBytes(): Promise<Buffer> {
  return sharp({
    create: { width: 60, height: 40, channels: 3, background: { r: 7, g: 7, b: 7 } },
  })
    .png()
    .toBuffer();
}

async function seed(
  cls: ClassKey,
  group: string | undefined,
  userId: number | null,
): Promise<{ id: number; sha1: string; storageUrl: string }> {
  const bytes = await pngBytes();
  const sha1 = createHash("sha1")
    .update(bytes)
    .update(uniq(`${cls}${group ?? ""}`))
    .digest("hex");
  const storageUrl = canonicalStorageUrl({ sha1, extension: "png" });
  await uploadStore().put(originalKey(sha1, "png"), bytes, "image/png");
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize, width, height)
    VALUES (${userId}, ${sha1}, 'billede.png', ${storageUrl}, 'png',
            'image/png', ${bytes.byteLength}, 60, 40)
    RETURNING id`;
  const row = { id: Number(rows[0]!.id), sha1, storageUrl };
  uploads.set(key(cls, group), row);
  return row;
}

// the contract

/**
 * Who may fetch what, written out from the design's own table.
 *
 * `*` means every actor including anonymous. Otherwise the listed actor keys,
 * and `siteadmin` is listed explicitly everywhere it applies rather than being
 * folded in, because "staff may fetch anything" is a POLICY (media.ts:80-85)
 * and a policy that is implicit in a test is a policy nobody reviews.
 *
 * ACTIVE members of the group in question are `member`, `gmod`, `gadmin`,
 * `dma`, `dmb` — see the seeding in acl-world.ts. `pending`, `banned`,
 * `expelled` and `outsider` hold rows that grant nothing.
 */
const ACTIVE_IN_GROUP = ["member", "gmod", "gadmin", "dma", "dmb"];
const EVERYONE = "*" as const;

interface Expectation {
  what: string;
  /** Actor keys allowed, or `*`. */
  allowed: readonly string[] | typeof EVERYONE;
  /** True when the ANONYMOUS viewer may have it — i.e. public tier. */
  publicTier: boolean;
}

function expectationsFor(groupKey: string, privacy: string): Expectation[] {
  const isPublic = privacy === "public_group";
  const contentViewers = isPublic
    ? EVERYONE
    : [
        ...ACTIVE_IN_GROUP,
        "siteadmin",
        /**
         * `padmin` holds a REAL active admin row on `parent` and inherits
         * admin over `child`. Both layers read `effective_memberships`
         * (drizzle/0010), which is the G4 closure.
         */
        ...(groupKey === "parent" || groupKey === "child" ? ["padmin"] : []),
      ];
  // A group SHELL — its cover — is visible to everybody at every level.
  // FLIPPED ON PURPOSE BY OSO-932: a secret group's cover was its members'
  // (and staff's) alone; a Skjult group's shell opens for anybody with the
  // link, so its cover is public tier like a private group's.
  return [
    { what: `groupCover:${groupKey}`, allowed: EVERYONE, publicTier: true },
    { what: `postAttachment:${groupKey}`, allowed: contentViewers, publicTier: isPublic },
    { what: `document:${groupKey}`, allowed: contentViewers, publicTier: isPublic },
    { what: `customEmoji:${groupKey}`, allowed: contentViewers, publicTier: isPublic },
    { what: `eventCover:${groupKey}`, allowed: contentViewers, publicTier: isPublic },
  ];
}

// setup

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "theta-media-matrix-"));
  process.env.UPLOADS_DRIVER = "local";
  process.env.UPLOADS_LOCAL_ROOT = root;
  delete process.env.UPLOADS_PUBLIC_BASE_URL;
  process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS = "0";
  resetConfig();
  resetUploadStore();
  forgetPublicMedia();

  app = await buildServer();
  await app.ready();
  world = await buildWorld(app);

  const owner = world.actor.member!.id!;

  // --- the two unconditional classes, on an actor nobody shares a group with
  const avatar = await seed("avatar", undefined, owner);
  await admin`UPDATE users SET avatar_upload_id = ${avatar.id} WHERE id = ${owner}`;

  const cover = await seed("profileCover", undefined, owner);
  await admin`
    UPDATE user_profiles SET cover_image_id = ${cover.id} WHERE user_id = ${owner}`;

  // --- per group, one upload per group-scoped class
  for (const group of Object.values(world.groups)) {
    const gc = await seed("groupCover", group.key, owner);
    await admin`UPDATE groups SET cover_image_id = ${gc.id} WHERE id = ${group.id}`;

    const pa = await seed("postAttachment", group.key, owner);
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${group.rootPostId}, ${pa.id}, 0, 'image')`;

    const doc = await seed("document", group.key, owner);
    await admin`
      INSERT INTO documents (group_id, upload_id, uploaded_by_id, title)
      VALUES (${group.id}, ${doc.id}, ${owner}, ${uniq("doc")})`;

    const emo = await seed("customEmoji", group.key, owner);
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, created_by_id, shortcode)
      VALUES (${group.id}, ${emo.id}, ${owner}, ${uniq("emo").replace(/-/g, "")})`;

    const ec = await seed("eventCover", group.key, owner);
    await admin`
      UPDATE events SET cover_image_id = ${ec.id} WHERE id = ${group.eventId}`;
  }

  // --- the DM attachment: dma and dmb are the participants, dmc is not
  const dm = await seed("dmAttachment", undefined, world.actor.dma!.id!);
  await admin`
    INSERT INTO message_attachments (message_id, upload_id, position, kind)
    VALUES (${world.dmMessageId}, ${dm.id}, 0, 'image')`;

  // --- an upload nothing points at, owned by `outsider`
  await seed("unreferenced", undefined, world.actor.outsider!.id!);
}, 180_000);

afterAll(async () => {
  await app?.close();
  await closeFactories();
  await rm(root, { recursive: true, force: true });
  delete process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS;
  resetConfig();
  resetUploadStore();
});

// the probing

const ALL_ACTORS = [...ACTOR_KEYS, "dma", "dmb", "dmc"] as string[];

interface Observation {
  what: string;
  actor: string;
  url: string;
  status: number;
  bytes: number;
  expected: "allow" | "deny";
}

const observations: Observation[] = [];

async function fetchAs(actorKey: string, url: string) {
  const actor = world.actor[actorKey]!;
  return app.inject({
    method: "GET",
    url,
    ...(actor.cookie ? { headers: { cookie: actor.cookie } } : {}),
  });
}

/**
 * Probe `GET /uploads/{id}/content` for every actor.
 *
 * A 302 is "yes" and a 404 is "no", and the 404 must be the same one a
 * nonexistent id gets — asserted separately below rather than per row, because
 * asserting byte-identity 300 times says nothing 300 times.
 */
async function probeContent(
  what: string,
  uploadId: number,
  allowed: readonly string[] | typeof EVERYONE,
): Promise<string[]> {
  const failures: string[] = [];
  const url = `/api/v1/uploads/${uploadId}/content`;
  for (const actorKey of ALL_ACTORS) {
    const res = await fetchAs(actorKey, url);
    const shouldAllow = allowed === EVERYONE || allowed.includes(actorKey);
    observations.push({
      what,
      actor: actorKey,
      url,
      status: res.statusCode,
      bytes: res.rawPayload?.length ?? 0,
      expected: shouldAllow ? "allow" : "deny",
    });
    if (shouldAllow && res.statusCode !== 302) {
      failures.push(`${what}: ${actorKey} should have been redirected, got ${res.statusCode}`);
    }
    if (!shouldAllow && res.statusCode !== 404) {
      failures.push(`${what}: LEAK — ${actorKey} got ${res.statusCode}`);
    }
  }
  return failures;
}

// 1. THE PRINCIPAL MATRIX, on the route that still has a principal

describe("the principal matrix, on GET /uploads/{id}/content", () => {
  it("serves the two unconditional classes to everyone", async () => {
    const failures = [
      ...(await probeContent("avatar", uploads.get("avatar")!.id, EVERYONE)),
      ...(await probeContent("profileCover", uploads.get("profileCover")!.id, EVERYONE)),
    ];
    expect(failures).toEqual([]);
  });

  it("scopes every group-referenced class to its group's rule", async () => {
    const failures: string[] = [];
    for (const group of Object.values(world.groups)) {
      for (const expectation of expectationsFor(group.key, group.privacy)) {
        const upload = uploads.get(expectation.what);
        if (!upload) throw new Error(`fixture missing: ${expectation.what}`);
        failures.push(
          ...(await probeContent(expectation.what, upload.id, expectation.allowed)),
        );
      }
    }
    expect(failures).toEqual([]);
  });

  /**
   * THE WORST CASE. `conversationReadable` is the narrowest predicate in the
   * system: a participant row that has not left, and nothing else. Not a group
   * admin, not a fellow member, not the platform's own moderators — only
   * `siteadmin`, through the blanket staff grant in media.ts.
   */
  it("keeps a DM attachment to its two participants (and platform staff)", async () => {
    const dm = uploads.get("dmAttachment")!;
    const failures = await probeContent("dmAttachment", dm.id, [
      "dma",
      "dmb",
      "siteadmin",
    ]);
    expect(failures).toEqual([]);
  });

  it("gives an unreferenced upload to its uploader and to staff", async () => {
    const orphan = uploads.get("unreferenced")!;
    const failures = await probeContent("unreferenced", orphan.id, [
      "outsider",
      "siteadmin",
    ]);
    expect(failures).toEqual([]);
  });

  /**
   * D7. Every refusal above must be indistinguishable from an id that does not
   * exist — not a 403, not a differently-worded 404, and not a 404 with a
   * different body.
   */
  it("refuses with a body byte-identical to a nonexistent id", async () => {
    const secret = uploads.get("document:sec")!;
    const denied = await fetchAs("outsider", `/api/v1/uploads/${secret.id}/content`);
    const missing = await fetchAs("outsider", "/api/v1/uploads/987654321/content");
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  /**
   * THE REDIRECT'S TARGET IS THE TIER'S ANSWER. A public-scope file gets a
   * plain immutable URL; a private-scope one gets `?exp=&sig=`. Getting this
   * backwards is not a 404 — it is an unsigned URL for a private group's
   * document, which is exactly quirk U2 rebuilt one layer up.
   */
  it("302s to a SIGNED url for private scope and a plain one for public", async () => {
    const failures: string[] = [];
    for (const group of Object.values(world.groups)) {
      for (const expectation of expectationsFor(group.key, group.privacy)) {
        const upload = uploads.get(expectation.what)!;
        const res = await fetchAs("member", `/api/v1/uploads/${upload.id}/content`);
        if (res.statusCode !== 302) continue;
        const target = String(res.headers.location);
        const signed = target.includes("sig=");
        if (signed === expectation.publicTier) {
          failures.push(
            `${expectation.what}: publicTier=${expectation.publicTier} but url is ${target}`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

// 2. THE SIGNATURE MATRIX, on the route that has no principal

describe("the signature matrix, on GET /media/{id}/{rendition}", () => {
  /** A public-tier id: a post attachment in the PUBLIC group. */
  const publicId = () => uploads.get("postAttachment:pub")!.id;
  /** A protected-tier id: the same class in the SECRET group. */
  const protectedId = () => uploads.get("postAttachment:sec")!.id;

  it("serves public-scope bytes to EVERY actor with no signature at all", async () => {
    const failures: string[] = [];
    for (const actorKey of ALL_ACTORS) {
      const res = await fetchAs(actorKey, `/api/v1/media/${publicId()}/full`);
      if (res.statusCode !== 200) {
        failures.push(`${actorKey}: expected 200, got ${res.statusCode}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("marks public bytes immutable, which is what makes a CDN worth having", async () => {
    const res = await fetchAs("anon", `/api/v1/media/${publicId()}/full`);
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    // SVG defence, on every media response (quirk U3).
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain("sandbox");
  });

  /**
   * THE BEHAVIOUR CHANGE, ASSERTED SO IT IS A DECISION AND NOT A REGRESSION
   * `/theta/media/:id` serves a secret group's attachment to that group's own
   * ADMIN, because it authorizes by session. `/api/v1/media/...` does not:
   * without the signature there is no credential, and the answer is the same
   * 404 everybody else gets. That is D16 — the URL carries its own
   * authorization so that an `<Image>` with no header and an `<img>` in an
   * email work — and it is why this file could not simply be re-pointed.
   */
  it("refuses protected bytes to EVERY actor when there is no signature", async () => {
    const failures: string[] = [];
    for (const actorKey of ALL_ACTORS) {
      const res = await fetchAs(actorKey, `/api/v1/media/${protectedId()}/full`);
      if (res.statusCode !== 404) {
        failures.push(`${actorKey}: expected 404, got ${res.statusCode}`);
      }
    }
    expect(failures).toEqual([]);
    // …including the group's own admin, who CAN read it through /uploads/{id}/content.
    const viaContent = await fetchAs(
      "gadmin",
      `/api/v1/uploads/${protectedId()}/content`,
    );
    expect(viaContent.statusCode).toBe(302);
  });

  it("serves protected bytes to ANYBODY holding a valid signature, session or not", async () => {
    const url = mediaUrlV1(protectedId(), "full", false).replace("/api/v1", "");
    const failures: string[] = [];
    for (const actorKey of ["anon", "outsider", "gadmin"]) {
      const res = await fetchAs(actorKey, `/api/v1${url}`);
      if (res.statusCode !== 200) {
        failures.push(`${actorKey}: expected 200, got ${res.statusCode}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("caches protected bytes privately, never in a shared cache", async () => {
    const res = await fetchAs("anon", mediaUrlV1(protectedId(), "full", false));
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["cache-control"])).toMatch(/^private,/);
  });

  it("mints a BYTE-IDENTICAL url for every viewer inside the same window", async () => {
    const a = mediaUrlV1(protectedId(), "full", false);
    const b = mediaUrlV1(protectedId(), "full", false);
    expect(a).toBe(b);
    // …and it has at least a full window of life left, so an image fetched at
    // 10:59:59 does not die mid-page.
    const window = config().MEDIA_SIGNED_WINDOW_SECONDS;
    const exp = Number(/exp=(\d+)/.exec(a)![1]);
    const now = Math.floor(Date.now() / 1000);
    expect(exp - now).toBeGreaterThanOrEqual(window);
    expect(exp - now).toBeLessThanOrEqual(window * 2);
    expect(exp % window).toBe(0);
  });

  it("refuses a signature minted for a DIFFERENT upload", async () => {
    const stolen = mediaUrlV1(publicId(), "full", false);
    const sig = /sig=([^&]+)/.exec(stolen)![1];
    const exp = /exp=(\d+)/.exec(stolen)![1];
    const res = await fetchAs(
      "anon",
      `/api/v1/media/${protectedId()}/full?exp=${exp}&sig=${sig}`,
    );
    expect(res.statusCode).toBe(404);
  });

  /**
   * A SIGNATURE AUTHORIZES ONE RENDITION AND ONLY THAT RENDITION — otherwise a
   * URL minted to show a 128px preview serves the full-resolution original,
   * which for a scanned document is the whole document.
   */
  it("refuses a `thumb` signature used against `full`", async () => {
    const thumb = mediaUrlV1(protectedId(), "thumb", false);
    const sig = /sig=([^&]+)/.exec(thumb)![1];
    const exp = /exp=(\d+)/.exec(thumb)![1];

    expect((await fetchAs("anon", thumb)).statusCode).toBe(200);
    const widened = await fetchAs(
      "anon",
      `/api/v1/media/${protectedId()}/full?exp=${exp}&sig=${sig}`,
    );
    expect(widened.statusCode).toBe(404);
  });

  it("refuses an EXPIRED signature, and says 404 rather than anything else", async () => {
    const live = mediaUrlV1(protectedId(), "full", false);
    const sig = /sig=([^&]+)/.exec(live)![1];
    const dead = signatureExpiry(Date.now()) - 100_000;
    const res = await fetchAs(
      "anon",
      `/api/v1/media/${protectedId()}/full?exp=${dead}&sig=${sig}`,
    );
    expect(res.statusCode).toBe(404);
  });

  it("refuses a forged signature", async () => {
    const exp = signatureExpiry();
    const res = await fetchAs(
      "anon",
      `/api/v1/media/${protectedId()}/full?exp=${exp}&sig=${"a".repeat(43)}`,
    );
    expect(res.statusCode).toBe(404);
  });

  /**
   * CUTOVER BLOCKER F-6. The rendition is a name from a CLOSED list, checked
   * before the database, before sharp and before the store — so an unknown one
   * cannot cost a render, let alone four thousand of them.
   */
  it("404s an unknown rendition, signed or not", async () => {
    expect(
      (await fetchAs("anon", `/api/v1/media/${publicId()}/s137`)).statusCode,
    ).toBe(404);
    expect(
      (await fetchAs("anon", `/api/v1/media/${publicId()}/../../etc/passwd`))
        .statusCode,
    ).toBe(404);
  });

  /**
   * REVERSED DELIBERATELY, after the batch-1 review. This used to assert
   * `400` — §1.4's strict-query rule — and it was wrong for THIS route.
   *
   * §1.4 exists so `?statuss=pending` on a member list cannot silently return
   * an unfiltered page: a mistyped FILTER changes which rows come back and
   * nobody notices. A media byte URL has no filter. It is a string that leaves
   * the system and is re-fetched by browsers, CDNs and mail gateways, and every
   * one of those appends parameters of its own — so `400 unknownParameter` in a
   * JSON envelope is what the member sees as a broken image.
   *
   * Nothing became lax: an unknown parameter cannot change which bytes are
   * served, and a misspelt `sig` is not honoured (asserted in section 4 below).
   */
  it("ignores an unknown query parameter instead of 400ing an <img> (§1.4 exemption)", async () => {
    const res = await fetchAs("anon", `/api/v1/media/${publicId()}/full?token=x`);
    expect(res.statusCode).toBe(200);
  });

  // letter avatars

  /**
   * The one genuinely public media path: a coloured square generated from the
   * letter in the URL. It exists in /api/v1 because §2.14 deletes
   * `/letter_avatar_proxy/*` with the rest of `/theta/*`, and roughly half the
   * user base has no picture — without this they end Step 4 with three dead
   * avatar URLs each.
   */
  it("generates a letter avatar for anybody, at any allowlisted size", async () => {
    for (const size of [48, 96, 256]) {
      const res = await fetchAs("anon", `/api/v1/media/letter-avatars/k/${size}.png`);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("image/png");
      expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    }
  });

  it("snaps an unlisted size rather than 404ing a URL that used to work", async () => {
    const res = await fetchAs("anon", "/api/v1/media/letter-avatars/k/57.png");
    expect(res.statusCode).toBe(200);
  });

  it("404s an absurd size", async () => {
    expect(
      (await fetchAs("anon", "/api/v1/media/letter-avatars/k/99999.png")).statusCode,
    ).toBe(404);
  });

  it("keeps serving the legacy colourless form, repainted (OSO-949)", async () => {
    const res = await fetchAs("anon", "/api/v1/media/letter-avatars/n/48.png");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });

  it("serves the colour-indexed form, and 404s a colour that is not one", async () => {
    const ok = await fetchAs("anon", "/api/v1/media/letter-avatars/N/3/96.png");
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    const other = await fetchAs("anon", "/api/v1/media/letter-avatars/N/4/96.png");
    expect(other.rawPayload.equals(ok.rawPayload)).toBe(false);
    expect((await fetchAs("anon", "/api/v1/media/letter-avatars/N/12/96.png")).statusCode).toBe(404);
  });

  it("404s a letter that is a lone `%` once the router has decoded it, in both forms", async () => {
    // `%25` reaches the handler as `%`, which the second decode cannot read.
    for (const path of ["/api/v1/media/letter-avatars/%25/48.png", "/api/v1/media/letter-avatars/%25/3/48.png"]) {
      expect((await fetchAs("anon", path)).statusCode, path).toBe(404);
    }
  });

  // conversation composites (OSO-949)

  it("draws a composite of a current avatar and a letter, for anybody holding the URL", async () => {
    const id = uploads.get("avatar")!.id;
    const url = groupAvatarUrl(String(id), "N.3", 96);
    const res = await fetchAs("anon", url);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    const { data, info } = await sharp(res.rawPayload).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([96, 96, 4]);
    const alpha = (x: number, y: number) => data[(y * 96 + x) * 4 + 3]!;
    // Transparent outside the faces and in the gap; opaque inside each face.
    expect(alpha(2, 2)).toBe(0);
    expect(alpha(93, 93)).toBe(0);
    expect(alpha(70, 25)).toBe(255); // the back face, top-right
    expect(alpha(30, 66)).toBe(255); // the front face, bottom-left
  });

  it("draws two letter faces, the URL-escaped `?` included", async () => {
    const res = await fetchAs("anon", groupAvatarUrl("?.0", "Ø.11", 48));
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
  });

  it("never draws an upload that is not somebody's CURRENT avatar, even under a valid signature", async () => {
    /**
     * The signature proves the server minted the URL; it does not make an
     * arbitrary upload a face. Every other class — public tier or not — is
     * drawn as the "?" face instead, so the composite is never a side door to
     * a group's images, and a stale URL still shows half a face.
     */
    const placeholder = (await fetchAs("anon", groupAvatarUrl("?.0", "N.3", 48))).rawPayload;
    const others = [...uploads.entries()].filter(([k]) => k !== "avatar");
    expect(others.length).toBeGreaterThan(5);
    for (const [what, { id }] of others) {
      const res = await fetchAs("anon", groupAvatarUrl(String(id), "N.3", 48));
      expect(res.statusCode, what).toBe(200);
      expect(res.rawPayload.equals(placeholder), what).toBe(true);
    }
  });

  it("stops drawing a photo once its owner replaces it", async () => {
    const id = uploads.get("avatar")!.id;
    const owner = world.actor.member!.id!;
    const url = groupAvatarUrl(String(id), "N.3", 256);
    const before = await fetchAs("anon", url);
    expect(before.statusCode).toBe(200);
    const placeholder = (await fetchAs("anon", groupAvatarUrl("?.0", "N.3", 256))).rawPayload;
    expect(before.rawPayload.equals(placeholder)).toBe(false);
    await admin`UPDATE users SET avatar_upload_id = NULL WHERE id = ${owner}`;
    try {
      const stale = await fetchAs("anon", url);
      expect(stale.rawPayload.equals(placeholder)).toBe(true);
      // Not immutable: the owner may switch back, and this URL must then draw the photo.
      expect(stale.headers["cache-control"]).toBe("no-store");
    } finally {
      await admin`UPDATE users SET avatar_upload_id = ${id} WHERE id = ${owner}`;
    }
  });

  it("404s a URL this server did not sign, and a size it never mints", async () => {
    const id = uploads.get("avatar")!.id;
    const url = groupAvatarUrl(String(id), "N.3", 48);
    expect((await fetchAs("anon", url.replace(/\?sig=.*/, ""))).statusCode).toBe(404);
    // The same signature over a different pair is no signature at all.
    expect((await fetchAs("anon", url.replace("N.3", "N.4"))).statusCode).toBe(404);
    const odd = groupAvatarUrl(String(id), "N.3", 64);
    expect((await fetchAs("anon", odd)).statusCode).toBe(404);
  });

  /**
   * THE REASON THIS ROUTE EXISTS AT ALL. `avatarObject()` emits it for every
   * member with no `avatar_upload_id`, and both arms must be inside /api/v1 or
   * Step 4 takes them out.
   */
  it("is what a pictureless member's avatar object actually points at", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: world.actor.outsider!.cookie! },
    });
    const avatar = res.json().data.avatar;
    for (const url of [avatar.small, avatar.medium, avatar.large]) {
      expect(url).toMatch(/^\/api\/v1\/media\/letter-avatars\//);
      expect((await fetchAs("anon", url)).statusCode).toBe(200);
    }
  });

  it("points a member WITH a picture at the id-addressed media route", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: world.actor.member!.cookie! },
    });
    const avatar = res.json().data.avatar;
    const id = uploads.get("avatar")!.id;
    expect(avatar.small).toBe(`/api/v1/media/${id}/s48`);
    expect(avatar.medium).toBe(`/api/v1/media/${id}/s96`);
    expect(avatar.large).toBe(`/api/v1/media/${id}/s256`);
    // An avatar is unconditionally PUBLIC tier: unsigned, and served to anyone.
    expect(avatar.small).not.toContain("sig=");
    expect((await fetchAs("anon", avatar.small)).statusCode).toBe(200);
  });
});

// 3. `GET /uploads/*` — the one address Step 4 kept, on the same predicate

/**
 * The same matrix, through the surviving compatibility address.
 *
 * Step 4 deleted `/theta/media/{id}`, `/uploads/short-url/{token}`,
 * `/user_avatar/*` and `/letter_avatar_proxy/*`. It did NOT delete
 * `GET /uploads/*`, and `src/routes/compat-uploads.ts` states the reason and
 * the condition under which it may go: `/uploads/default/original/1X/<sha1>`
 * is written INSIDE migrated post bodies, so deleting it breaks images in
 * historical posts permanently rather than expiring a cache.
 *
 * WHICH MAKES THIS BLOCK MORE LOAD-BEARING THAN IT WAS, NOT LESS. It is now
 * the only proof that the surviving address runs the SAME predicate as
 * `/api/v1/uploads/{id}/content` — per reference class, per actor, per privacy
 * level. A compatibility path that skipped the check would be a hole straight
 * through the design, and it is the address printed in ten thousand bodies.
 *
 * Both shapes the route answers are probed: the ORIGINAL key, which resolves
 * to a row through `uploads.url`, and the OPTIMIZED key, which has no row at
 * all and is resolved back to its original by the sha1 in the key.
 */
describe("GET /uploads/* — the surviving compatibility address", () => {
  async function probeLegacy(
    what: string,
    url: string,
    allowed: readonly string[] | typeof EVERYONE,
  ): Promise<string[]> {
    const failures: string[] = [];
    for (const actorKey of ALL_ACTORS) {
      const res = await fetchAs(actorKey, url);
      const shouldAllow = allowed === EVERYONE || allowed.includes(actorKey);
      observations.push({
        what,
        actor: actorKey,
        url,
        status: res.statusCode,
        bytes: res.rawPayload?.length ?? 0,
        expected: shouldAllow ? "allow" : "deny",
      });
      if (shouldAllow && res.statusCode !== 200) {
        failures.push(`${what}: ${actorKey} should have been served, got ${res.statusCode}`);
      }
      if (!shouldAllow && res.statusCode === 200) {
        failures.push(`${what}: LEAK — ${actorKey} was served ${res.rawPayload.length} bytes`);
      }
    }
    return failures;
  }

  // Every group x every expectation x two addresses x every actor, one request
  // each: ~27 s on main, ~30 s once the sub-group rules joined every visibility
  // predicate (OSO-1452) — over vitest's default 30 s. The budget is the loop's,
  // not a slow request's.
  it("answers a stored path exactly as /api/v1/uploads/{id}/content does", async () => {
    const failures: string[] = [];
    for (const group of Object.values(world.groups)) {
      for (const expectation of expectationsFor(group.key, group.privacy)) {
        const upload = uploads.get(expectation.what)!;
        for (const url of [
          upload.storageUrl,
          `/uploads/default/optimized/1X/${upload.sha1}_48.png`,
        ]) {
          failures.push(
            ...(await probeLegacy(`${expectation.what}@compat`, url, expectation.allowed)),
          );
        }
      }
    }
    expect(failures).toEqual([]);
  }, 90_000);

  /**
   * THE FOUR ADDRESSES STEP 4 DELETED, asserted GONE rather than assumed gone.
   *
   * This is the other half of the compatibility story and it belongs next to
   * the half that survived: a reader who finds `/uploads/*` still answering
   * needs to see, in the same file, that the other four do not — otherwise the
   * natural next question ("were they kept too?") has no answer here.
   *
   * The probe uses an upload the actor MAY see, so a 404 cannot be the
   * predicate refusing: it is the route being absent. `src/routes/v1/uploads.ts`
   * argues each deletion; the short-url token has no v1 twin because C1 deleted
   * the `upload://` scheme, and the two avatar shapes were never minted by this
   * backend at all.
   */
  it("does not answer the four addresses Step 4 deleted", async () => {
    // The avatar: PUBLIC tier by the first row of the table in
    // `src/data/media.ts`, so no actor's membership can be the reason for a
    // 404 below.
    const upload = uploads.get(key("avatar"))!;
    // The control: this actor really can have these bytes, by the address that
    // survived.
    expect((await fetchAs("member", upload.storageUrl)).statusCode, "avatar").toBe(200);

    const token = shortUrlFor(upload.sha1, "png").slice("upload://".length);
    for (const gone of [
      `/theta/media/${upload.id}`,
      `/uploads/short-url/${token}`,
      `/user_avatar/48/${upload.id}.png`,
      `/letter_avatar_proxy/v4/letter/n/48.png`,
    ]) {
      expect((await fetchAs("member", gone)).statusCode, `still answering: ${gone}`).toBe(
        404,
      );
    }
  });

  /**
   * The report is the artefact. A matrix that only says "pass" tells the next
   * reader nothing about what it covered, and the coverage is the point.
   */
  it("writes the matrix out", async () => {
    const scratch =
      process.env.THETA_MATRIX_OUT ?? join(tmpdir(), "media-matrix-report.json");
    await writeFile(
      scratch,
      JSON.stringify(
        { generatedAt: new Date().toISOString(), actors: ALL_ACTORS, observations },
        null,
        2,
      ),
    );
    // Coverage assertion: every class, every actor. A matrix that silently
    // stopped probing something would otherwise still be green.
    const seen = new Set(observations.map((o) => o.what));
    expect(seen.size).toBeGreaterThanOrEqual(5 * Object.keys(world.groups).length + 4);
    for (const actor of ALL_ACTORS) {
      expect(
        observations.some((o) => o.actor === actor),
        `actor ${actor} was never probed`,
      ).toBe(true);
    }
    // And both outcomes really occurred — a matrix with no denials is a matrix
    // whose fixture never built anything private.
    expect(observations.some((o) => o.expected === "deny")).toBe(true);
    expect(observations.some((o) => o.expected === "allow")).toBe(true);
  });
});

// 4. THE ABUSE SURFACE — the two things a media URL is exposed to

/**
 * WHAT THE BATCH-1 REVIEW FOUND ON THE BYTE ROUTES
 * Both findings are about the fact that a media URL is a STRING THAT LEAVES
 * THE SYSTEM: it is re-fetched by browsers, CDNs, mail gateways and scripts we
 * do not control, and one of the two routes it can reach is unauthenticated.
 */
describe("the byte route's exposure to the outside world", () => {
  const publicId = () => uploads.get("postAttachment:pub")!.id;

  it("serves an image even when a third party appended its own query parameter", async () => {
    /**
     * `MediaQuery` was a `strictObject`, so `?v=2` — a cache-buster an `<img>`
     * appends, or a tracking parameter a mail gateway rewrites in — answered
     * `400 unknownParameter` in a JSON envelope and the browser drew a broken
     * image. §1.4's strict-query rule is about filters that silently return the
     * wrong rows; nothing here can change which bytes are served.
     */
    const plain = await fetchAs("anon", `/api/v1/media/${publicId()}/full`);
    expect(plain.statusCode).toBe(200);

    for (const suffix of ["?v=2", "?utm_source=mail", "?v=2&utm_source=mail"]) {
      const res = await fetchAs("anon", `/api/v1/media/${publicId()}/full${suffix}`);
      expect(res.statusCode, `${suffix} was refused`).toBe(200);
      expect(res.rawPayload.length).toBe(plain.rawPayload.length);
    }
  });

  it("still refuses a protected id when the `sig` is misspelt rather than honouring it", async () => {
    // The other half of dropping `strictObject`: a typo must not become a pass.
    const protectedId = uploads.get("postAttachment:sec")!.id;
    const signed = mediaUrlV1(protectedId, "full", false);
    expect((await fetchAs("anon", signed)).statusCode).toBe(200);
    expect(
      (await fetchAs("anon", signed.replace("&sig=", "&sigg="))).statusCode,
    ).toBe(404);
  });

  // the letter-avatar CPU

  it("renders only glyphs from a CLOSED alphabet, whatever the URL says", async () => {
    /**
     * `glyphFor` used to return `letter.toUpperCase()` for ANY code point, so
     * the render cache was keyed on the whole of Unicode: a sweep of
     * `/api/v1/media/letter-avatars/{U+4E00..U+9FFF}/48.png` is ~21,000 distinct
     * keys against a 512-entry cache that `clear()`s on overflow — a ~0 hit rate
     * and one unauthenticated `sharp` render per request.
     *
     * The property that bounds it is asserted on the function rather than
     * sampled through the route: for EVERY input, the output is a member of the
     * closed set.
     */
    const inputs = [
      "a", "Z", "7", "æ", "ø", "å", "Æ",
      "中", "文", "字", "\u{1F600}", "ß", "Ω", "щ", "  ", "", "abc", "\u0001",
    ];
    for (const input of inputs) {
      const glyph = glyphFor(input);
      expect(
        LETTER_AVATAR_ALPHABET.has(glyph),
        `glyphFor(${JSON.stringify(input)}) -> ${JSON.stringify(glyph)} is outside the alphabet`,
      ).toBe(true);
      expect(glyph.length).toBe(1);
    }

    // A sweep of an arbitrary CJK block collapses onto ONE cache key.
    const swept = new Set<string>();
    for (let cp = 0x4e00; cp < 0x4e00 + 500; cp += 1) {
      swept.add(glyphFor(String.fromCodePoint(cp)));
    }
    expect([...swept]).toEqual(["?"]);

    // The Danish letters the fallback exists for are still themselves.
    expect(glyphFor("ø")).toBe("Ø");
    expect(glyphFor("niels")).toBe("N");
  });

  it("serves a PNG for an out-of-alphabet letter rather than 404ing it", async () => {
    // The route must not start refusing URLs that already exist in emails.
    const res = await fetchAs("anon", "/api/v1/media/letter-avatars/%E4%B8%AD/48.png");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
  });

  it("collapses distinct out-of-alphabet letters onto ONE rendered image", async () => {
    /**
     * The same property as the unit test above, observed THROUGH THE ROUTE —
     * which is the form that can fail against the old code. Before the alphabet
     * was closed, each of these URLs rendered its own glyph and produced
     * DIFFERENT bytes, which is exactly what made the cache key space unbounded.
     * Now all three are the same `?` image, byte for byte, from one cache entry.
     */
    const letters = ["%E4%B8%AD", "%E6%96%87", "%D1%89"]; // 中, 文, щ
    const bodies: Buffer[] = [];
    for (const letter of letters) {
      const res = await fetchAs("anon", `/api/v1/media/letter-avatars/${letter}/48.png`);
      expect(res.statusCode).toBe(200);
      bodies.push(res.rawPayload);
    }
    expect(bodies[1]!.equals(bodies[0]!)).toBe(true);
    expect(bodies[2]!.equals(bodies[0]!)).toBe(true);

    // …and an IN-alphabet letter is still its own image, so the collapse is a
    // fallback and not a flattening of everything.
    const n = await fetchAs("anon", "/api/v1/media/letter-avatars/N/48.png");
    expect(n.rawPayload.equals(bodies[0]!)).toBe(false);
  });

  it("draws every glyph from an outline, so no host font is involved", async () => {
    /**
     * OSO-453. The glyph used to be an SVG `<text font-family="sans-serif">`,
     * which sharp resolves through librsvg -> pango -> fontconfig against the
     * fonts INSTALLED ON THE HOST. Where there are none the result is
     * `.notdef` — a tofu box, in every notification email. Confirmed by
     * re-running this render with `FONTCONFIG_FILE` pointed at an empty font
     * directory: 776 white pixels became 28. The production image has a font
     * today only because `Containerfile`'s ffmpeg pulls `fonts-dejavu-core`
     * in; see `letter-avatar-glyphs.ts` for why that is not something to rely
     * on.
     *
     * A test cannot repoint fontconfig from inside a process that has already
     * initialised it, so it pins the two properties that make the render
     * font-free instead: the outline table covers the whole closed alphabet,
     * and each member draws its OWN distinguishable mark. All-tofu is
     * one shape for every letter, and that is what the second half catches.
     * The font's own homoglyphs (Icelandic `Ð` and Croatian `Đ` are one
     * outline) are the exception, told apart by their identical
     * paths rather than by their pixels.
     */
    expect(new Set(Object.keys(GLYPH_PATHS))).toEqual(
      new Set(LETTER_AVATAR_ALPHABET),
    );

    const seen = new Map<string, string>();
    for (const glyph of LETTER_AVATAR_ALPHABET) {
      const png = await letterAvatarPng(glyph, 0, 96);
      // The white ink, isolated from the (per-glyph) background colour, so two
      // letters that happen to share a palette entry are still told apart by
      // their shape alone.
      const { data, info } = await sharp(png)
        .raw()
        .toBuffer({ resolveWithObject: true });
      let ink = "";
      let inkPixels = 0;
      for (let i = 0; i < data.length; i += info.channels) {
        const white =
          data[i]! > 200 && data[i + 1]! > 200 && data[i + 2]! > 200;
        if (white) inkPixels += 1;
        ink += white ? "1" : "0";
      }
      expect(inkPixels, `${glyph} rendered no ink`).toBeGreaterThan(50);
      const twin = seen.get(ink);
      if (twin === undefined || GLYPH_PATHS[twin] !== GLYPH_PATHS[glyph]) {
        expect(twin, `${glyph} draws the same shape as ${twin}`).toBeUndefined();
      }
      seen.set(ink, glyph);
    }
  });

  // the second bucket

  it("counts both media routes in their OWN rate-limit bucket, and nothing else", async () => {
    /**
     * One feed page is 20-60 requests to `/api/v1/media/*` against a 300/window
     * ceiling shared with the JSON that produced the page — a member scrolling
     * 429s their own images. The fix is a SEPARATE, larger bucket rather than an
     * allowlist, because an allowlist would also uncap the unauthenticated
     * letter-avatar route. This pins which paths land in it.
     */
    expect(isMediaBytesPath("/api/v1/media/512/s48")).toBe(true);
    expect(isMediaBytesPath("/api/v1/media/512/full?exp=1&sig=abc")).toBe(true);
    expect(isMediaBytesPath("/api/v1/media/letter-avatars/N/48.png")).toBe(true);
    // The link-preview byte routes are media by behaviour, whatever their URL
    // says: twenty link cards on a feed page is twenty image requests (OSO-770).
    expect(isMediaBytesPath("/api/v1/link-previews/image?url=x&exp=1&sig=a")).toBe(true);
    expect(isMediaBytesPath("/api/v1/link-previews/youtube-thumbnail/dQw4w9WgXcQ")).toBe(true);
    expect(isMediaBytesPath("/api/v1/news/sources/dr/icon")).toBe(true);
    expect(isMediaBytesPath("/api/v1/news/123456789012345/image")).toBe(true);

    // Everything else keeps the ordinary allowance — including the UNFURLER,
    // which is the expensive one and keeps the small bucket on purpose.
    expect(isMediaBytesPath("/api/v1/link-previews")).toBe(false);
    expect(isMediaBytesPath("/api/v1/news/prefs/image")).toBe(false);
    expect(isMediaBytesPath("/api/v1/link-previews?url=https://example.com")).toBe(false);
    expect(isMediaBytesPath("/api/v1/news/sources")).toBe(false);
    expect(isMediaBytesPath("/api/v1/news/sources/dr/icon/x")).toBe(false);
    expect(isMediaBytesPath("/api/v1/uploads/512")).toBe(false);
    expect(isMediaBytesPath("/api/v1/uploads/512/content")).toBe(false);
    expect(isMediaBytesPath("/api/v1/posts")).toBe(false);
    expect(isMediaBytesPath("/theta/media/512")).toBe(false);
    // …and the prefix must not be satisfiable from the QUERY STRING, or every
    // endpoint could opt itself into the large bucket.
    expect(isMediaBytesPath("/api/v1/posts?next=/api/v1/media/1/full")).toBe(false);
  });
});

/**
 * THE MEDIA BUCKET, END TO END — the limiter actually running
 * `isMediaBytesPath` above pins WHICH paths land in the second bucket; this
 * pins that the bucket is real. It builds its OWN server with the limiter
 * switched on and a deliberately tiny ceiling, because the rest of the suite
 * runs with `RATE_LIMIT_ENABLED=0` — a limiter that is only configured and
 * never exercised is how "a member scrolling their feed 429s their own images"
 * shipped in the first place.
 */
describe("the media rate-limit bucket, with the limiter switched on", () => {
  const MAX = 5;
  let limited: FastifyInstance;

  beforeAll(async () => {
    process.env.RATE_LIMIT_ENABLED = "1";
    process.env.RATE_LIMIT_MAX = String(MAX);
    process.env.RATE_LIMIT_WINDOW_MS = "60000";
    resetConfig();
    limited = await buildServer();
    await limited.ready();
  });

  afterAll(async () => {
    await limited?.close();
    delete process.env.RATE_LIMIT_ENABLED;
    delete process.env.RATE_LIMIT_MAX;
    delete process.env.RATE_LIMIT_WINDOW_MS;
    resetConfig();
  });

  const hit = (url: string) => limited.inject({ method: "GET", url });

  it("refuses ordinary JSON past the ceiling, and serves images long past it", async () => {
    // The control: the ordinary bucket still refuses at MAX, so this test is
    // not passing because the limiter is off.
    for (let i = 0; i < MAX; i += 1) {
      expect((await hit("/api/v1/meta")).statusCode, `meta ${i + 1}`).toBe(200);
    }
    expect((await hit("/api/v1/meta")).statusCode).toBe(429);

    /**
     * …and the SAME anonymous principal, already refused for JSON, still gets
     * every image. This is the scroll: the byte requests are counted in
     * `ip:…|media` at `MAX * 20`, not in the bucket the page's JSON exhausted.
     */
    const id = uploads.get("postAttachment:pub")!.id;
    for (let i = 0; i < MAX * 4; i += 1) {
      const res = await hit(`/api/v1/media/${id}/full`);
      expect(res.statusCode, `image ${i + 1} of ${MAX * 4}`).toBe(200);
    }
  });

  it("still has a CEILING on the unauthenticated letter-avatar renderer", async () => {
    /**
     * The reason this is a separate large bucket rather than an allowlist. The
     * letter-avatar route needs no session, so an allowlist would have left it
     * with no bound at all; here it is refused eventually, and — because the
     * glyph alphabet is closed — everything before the refusal was a cache hit
     * rather than a `sharp` render.
     */
    let refused = 0;
    for (let i = 0; i < MAX * 20 + 5; i += 1) {
      const res = await hit(`/api/v1/media/letter-avatars/N/48.png`);
      if (res.statusCode === 429) refused += 1;
    }
    expect(refused).toBeGreaterThan(0);
  });
});
