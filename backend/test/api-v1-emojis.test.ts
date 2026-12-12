import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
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
import { createUpload, signIn, updateGroupRow } from "./groups-factories.ts";

/**
 * CUSTOM EMOJI + THE PICKER'S FREQUENCY ROW — spec §2.7, §2.6 #61
 *
 * What is worth pinning, beyond each operation's happy path:
 *
 *  - the CONTENT rule on the reads: a private group's emoji are a 404 that is
 *    byte-identical to a group that does not exist (D7), while the WRITES
 *    declare the existence rule so a non-member of a private group gets 403
 *    rather than being told the group is a secret (§1.5);
 *  - RULING 5, which REVERSES QR11: the creator may delete their own emoji,
 *    where the plugin was group-admin-only;
 *  - `can.delete` corresponds to what DELETE does, in BOTH directions (D11);
 *  - OSO-389: a custom shortcode is returned by the frequency row ONLY for a
 *    group the caller named, with the url RE-RESOLVED rather than trusted.
 */

let app: FastifyInstance;

let owner: SeededUser;
let gadmin: SeededUser;
let member: SeededUser;
let stranger: SeededUser;
let staff: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;
/** Custom emoji switched OFF. */
let offG: SeededGroup;
/** `custom_emojis_who_can_add = 'all_members'`. */
let openG: SeededGroup;

const cookies: Record<string, string> = {};

const MISSING = "gruppe-findes-ikke-9999";

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  owner = await createUser({ name: "Ejer" });
  gadmin = await createUser({ name: "Gruppeadmin" });
  member = await createUser({ name: "Medlem" });
  stranger = await createUser({ name: "Fremmed" });
  staff = await createUser({ name: "Platformsadmin", admin: true });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
  offG = await createGroup({ privacyLevel: "public_group", slug: uniq("slukket") });
  openG = await createGroup({ privacyLevel: "public_group", slug: uniq("alle") });

  for (const g of [publicG, privateG, secretG, offG, openG]) {
    await createMembership(gadmin.id, g.id, { role: "admin" });
    await createMembership(member.id, g.id);
    await createMembership(owner.id, g.id);
  }

  await updateGroupRow(offG.id, { custom_emojis_enabled: false });
  await updateGroupRow(openG.id, { custom_emojis_who_can_add: "members" });

  for (const user of [owner, gadmin, member, stranger, staff]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

const CLIENT = { "x-theta-client": "theta-test/1.0" };

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

const send = (
  method: "POST" | "DELETE",
  url: string,
  user: SeededUser | null,
  payload?: Record<string, unknown>,
  extra: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      ...CLIENT,
      ...(user ? { cookie: cookies[user.id]! } : {}),
      ...extra,
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

function newKey(): string {
  return `key-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

let codeCounter = 0;
function freshCode(): string {
  codeCounter += 1;
  return `kode_${codeCounter}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * An upload ROW WITH AN OWNER AND A DECLARED SCOPE — what `POST /uploads`
 * actually writes.
 *
 * `createUpload()` in groups-factories writes `user_id NULL, scope_type
 * 'legacy'`, which is the migrated-file shape. Every /api/v1 write consumes an
 * upload by asking "is it YOURS, and was it minted FOR THIS PLACE" (§1.11), so
 * a test that wants a realistic upload has to say both.
 */
async function ownedUpload(input: {
  userId: number | null;
  scope?: string;
  scopeId?: number | null;
  extension?: string;
  contentType?: string | null;
  filesize?: number;
}): Promise<number> {
  const extension = input.extension ?? "png";
  const filename = `${uniq("emoji")}.${extension}`;
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (sha1, original_filename, url, extension, content_type,
                         filesize, width, height, user_id, scope_type, scope_id)
    VALUES (${uniq("sha")}, ${filename}, ${`/uploads/${filename}`}, ${extension},
            ${input.contentType ?? null}, ${input.filesize ?? 900},
            64, 64, ${input.userId}, ${input.scope ?? "legacy"},
            ${input.scopeId ?? null})
    RETURNING id`;
  return Number(rows[0]!.id);
}

/** The upload a caller legitimately minted for THIS group's emoji. */
const emojiUpload = (user: SeededUser, group: SeededGroup): Promise<number> =>
  ownedUpload({ userId: user.id, scope: "emoji", scopeId: group.id });

/** Seed an emoji directly, with a chosen creator. */
async function seedEmoji(input: {
  groupId: number;
  createdById: number | null;
  shortcode?: string;
}): Promise<{ id: number; shortcode: string; uploadId: number }> {
  const uploadId = await createUpload();
  const shortcode = input.shortcode ?? freshCode();
  const rows = await admin<{ id: number }[]>`
    INSERT INTO custom_emojis (group_id, upload_id, shortcode, created_by_id)
    VALUES (${input.groupId}, ${uploadId}, ${shortcode}, ${input.createdById})
    RETURNING id`;
  return { id: Number(rows[0]!.id), shortcode, uploadId };
}

describe("GET /api/v1/groups/{ref}/emojis", () => {
  it("lists a public group's emoji to a member, newest first, as a page", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("liste") });
    await createMembership(member.id, g.id);
    const first = await seedEmoji({ groupId: g.id, createdById: member.id });
    const second = await seedEmoji({ groupId: g.id, createdById: member.id });

    const res = await get(`/api/v1/groups/${g.slug}/emojis`, member);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.map((e: { id: number }) => e.id)).toEqual([
      second.id,
      first.id,
    ]);
    // The picker's "complete, filter locally" signal.
    expect(body.page.hasMore).toBe(false);
    expect(body.page.nextCursor).toBeNull();

    const one = body.data[0];
    expect(one.shortcode).toBe(second.shortcode);
    expect(one.uploadId).toBe(second.uploadId);
    expect(one.url).toContain(String(second.uploadId));
    // QR10 collapses: ONE user stanza, and no `username` anywhere (O-21).
    expect(Object.keys(one.createdBy).sort()).toEqual(["avatar", "id", "isBot", "name", "nameVerified"]);
    expect(one.createdBy.id).toBe(member.id);
  });

  it("pages, and the cursor resumes where it left off (D4)", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("side") });
    await createMembership(member.id, g.id);
    const ids: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push((await seedEmoji({ groupId: g.id, createdById: member.id })).id);
    }

    const page1 = await get(`/api/v1/groups/${g.slug}/emojis?limit=2`, member);
    expect(page1.json().data).toHaveLength(2);
    expect(page1.json().page.hasMore).toBe(true);

    const cursor = page1.json().page.nextCursor as string;
    const page2 = await get(
      `/api/v1/groups/${g.slug}/emojis?limit=2&cursor=${encodeURIComponent(cursor)}`,
      member,
    );
    expect(page2.json().data).toHaveLength(1);
    expect(page2.json().page.hasMore).toBe(false);

    const seen = [
      ...page1.json().data.map((e: { id: number }) => e.id),
      ...page2.json().data.map((e: { id: number }) => e.id),
    ];
    // Every row exactly once — no repeat, no drop.
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it("refuses a cursor minted against a different group (§1.3)", async () => {
    const a = await createGroup({ privacyLevel: "public_group", slug: uniq("ga") });
    const b = await createGroup({ privacyLevel: "public_group", slug: uniq("gb") });
    await createMembership(member.id, a.id);
    await createMembership(member.id, b.id);
    await seedEmoji({ groupId: a.id, createdById: member.id });
    await seedEmoji({ groupId: a.id, createdById: member.id });

    const page1 = await get(`/api/v1/groups/${a.slug}/emojis?limit=1`, member);
    const cursor = page1.json().page.nextCursor as string;
    const wrong = await get(
      `/api/v1/groups/${b.slug}/emojis?cursor=${encodeURIComponent(cursor)}`,
      member,
    );
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe("cursorMismatch");
  });

  it("serves a public group's emoji to an anonymous reader", async () => {
    // Custom emoji are rendered INSIDE public posts; a member-only rule would
    // break rendering for exactly the readers a public group exists for.
    await seedEmoji({ groupId: publicG.id, createdById: gadmin.id });
    const res = await get(`/api/v1/groups/${publicG.slug}/emojis`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.length).toBeGreaterThan(0);
    // Anonymous can do nothing to it.
    expect(res.json().data[0].can.delete).toBe(false);
  });

  it("answers an EMPTY PAGE when the feature is off, not a 403", async () => {
    await seedEmoji({ groupId: offG.id, createdById: gadmin.id });
    const res = await get(`/api/v1/groups/${offG.slug}/emojis`, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual([]);
    expect(res.json().page.hasMore).toBe(false);
  });

  it("404s a private group's emoji, byte-identically to a missing group (D7)", async () => {
    await seedEmoji({ groupId: privateG.id, createdById: gadmin.id });
    const denied = await get(`/api/v1/groups/${privateG.slug}/emojis`, stranger);
    const missing = await get(`/api/v1/groups/${MISSING}/emojis`, stranger);
    const secret = await get(`/api/v1/groups/${secretG.slug}/emojis`, stranger);

    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(secret.statusCode).toBe(404);
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    expect(strip(denied.body)).toBe(strip(missing.body));
    expect(strip(secret.body)).toBe(strip(missing.body));
  });

  it("carries `createdBy: null` for a creator whose account is gone (D14)", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("forladt") });
    await createMembership(member.id, g.id);
    const doomed = await createUser({ name: "Slettet" });
    await createMembership(doomed.id, g.id);
    await seedEmoji({ groupId: g.id, createdById: doomed.id });
    // `created_by_id` is ON DELETE SET NULL — no id-0 placeholder.
    await admin`DELETE FROM users WHERE id = ${doomed.id}`;

    const res = await get(`/api/v1/groups/${g.slug}/emojis`, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data[0].createdBy).toBeNull();
  });
});

describe("POST /api/v1/groups/{ref}/emojis", () => {
  it("creates one, answers 201 with the resource and a Location", async () => {
    const uploadId = await emojiUpload(gadmin, publicG);
    const shortcode = freshCode();
    const res = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode,
      uploadId,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.shortcode).toBe(shortcode);
    expect(res.json().data.createdBy.id).toBe(gadmin.id);
    expect(res.headers.location).toBe(
      `/api/v1/groups/${publicG.id}/emojis/${shortcode}`,
    );
  });

  it("normalises the shortcode on the way in", async () => {
    const uploadId = await emojiUpload(gadmin, publicG);
    const code = freshCode();
    const res = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: `  ${code.toUpperCase()}  `,
      uploadId,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.shortcode).toBe(code);
  });

  it("409 shortcodeTaken on a second use of the same name", async () => {
    const shortcode = freshCode();
    const a = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode,
      uploadId: await emojiUpload(gadmin, publicG),
    });
    expect(a.statusCode).toBe(201);

    const b = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode,
      uploadId: await emojiUpload(gadmin, publicG),
    });
    expect(b.statusCode).toBe(409);
    expect(b.json().error.code).toBe("shortcodeTaken");
  });

  it("422s a reserved standard shortcode, and a malformed one", async () => {
    const reserved = await send(
      "POST",
      `/api/v1/groups/${publicG.slug}/emojis`,
      gadmin,
      { shortcode: "thumbsup", uploadId: await emojiUpload(gadmin, publicG) },
    );
    expect(reserved.statusCode).toBe(422);
    expect(reserved.json().error.message).toContain("reserveret");

    const bad = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: "Ikke Gyldig!",
      uploadId: await emojiUpload(gadmin, publicG),
    });
    expect(bad.statusCode).toBe(422);
  });

  it("422s an uploadId that does not exist", async () => {
    const res = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: 987_654_321,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain("uploadId");
  });

  /**
   * §1.11: OWNED, AND MINTED FOR THIS PLACE — not merely "a row that exists"
   * `custom_emojis.upload_id` is one of the eight reference branches
   * `src/data/media.ts#referencedAndVisible` derives an upload's visibility
   * from, so mounting somebody else's file as a PUBLIC group's emoji
   * RE-TIERS it: `/api/v1/media/{id}/full` starts serving it unsigned and
   * CDN-cacheable to the anonymous internet, and the emoji list hands out the
   * URL. Existence alone is not a check; ownership plus scope is.
   */
  it("422s an upload belonging to SOMEBODY ELSE (a private file, re-tiered)", async () => {
    // A DM attachment between two other people, exactly as the finding
    // describes it. Ids are plain decimal and enumerable.
    const theirs = await ownedUpload({
      userId: stranger.id,
      scope: "conversation",
      scopeId: 4242,
    });
    const res = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: theirs,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields?.[0]?.code).toBe("notOwned");

    const after = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM custom_emojis WHERE upload_id = ${theirs}`;
    expect(Number(after[0]!.n)).toBe(0);
  });

  it("422s the caller's OWN upload when it was minted for another purpose", async () => {
    const forADm = await ownedUpload({
      userId: gadmin.id,
      scope: "conversation",
      scopeId: 99,
    });
    const dm = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: forADm,
    });
    expect(dm.statusCode).toBe(422);

    // …and when it was minted for a DIFFERENT group's emoji.
    const forAnotherGroup = await ownedUpload({
      userId: gadmin.id,
      scope: "emoji",
      scopeId: openG.id,
    });
    const wrongGroup = await send(
      "POST",
      `/api/v1/groups/${publicG.slug}/emojis`,
      gadmin,
      { shortcode: freshCode(), uploadId: forAnotherGroup },
    );
    expect(wrongGroup.statusCode).toBe(422);
  });

  /**
   * The scope says where a file may be mounted, not what it is. `POST
   * /uploads` takes a video or a 10 MB photo for a post, and until this the
   * emoji route mounted either without looking — the 2 MB / image-only rule
   * lived in the browser alone.
   */
  it("422s an emoji-scoped upload that is not an image, or is over 2 MB", async () => {
    const video = await ownedUpload({
      userId: gadmin.id,
      scope: "emoji",
      scopeId: publicG.id,
      extension: "mp4",
      contentType: "video/mp4",
    });
    const notImage = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: video,
    });
    expect(notImage.statusCode).toBe(422);
    expect(notImage.json().error.fields?.[0]?.path).toBe("uploadId");
    expect(notImage.json().error.message).toContain("billede");

    const huge = await ownedUpload({
      userId: gadmin.id,
      scope: "emoji",
      scopeId: publicG.id,
      contentType: "image/png",
      filesize: 2 * 1024 * 1024 + 1,
    });
    const tooBig = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: huge,
    });
    expect(tooBig.statusCode).toBe(422);
    expect(tooBig.json().error.message).toContain("2 MB");

    // Exactly at the ceiling, with the migrated-row shape (no content_type,
    // the extension answers) — still an emoji.
    const edge = await ownedUpload({
      userId: gadmin.id,
      scope: "emoji",
      scopeId: publicG.id,
      filesize: 2 * 1024 * 1024,
    });
    const ok = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: edge,
    });
    expect(ok.statusCode).toBe(201);
  });

  it("accepts an upload the caller minted with scope {emoji, this group}", async () => {
    const res = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: await emojiUpload(gadmin, publicG),
    });
    expect(res.statusCode).toBe(201);
  });

  it("enforces `admins_only`: a member is 403, an admin is 201", async () => {
    const asMember = await send(
      "POST",
      `/api/v1/groups/${publicG.slug}/emojis`,
      member,
      { shortcode: freshCode(), uploadId: await emojiUpload(member, publicG) },
    );
    expect(asMember.statusCode).toBe(403);

    const asAdmin = await send(
      "POST",
      `/api/v1/groups/${publicG.slug}/emojis`,
      gadmin,
      { shortcode: freshCode(), uploadId: await emojiUpload(gadmin, publicG) },
    );
    expect(asAdmin.statusCode).toBe(201);
  });

  it("honours `members` where the group allows it", async () => {
    const res = await send("POST", `/api/v1/groups/${openG.slug}/emojis`, member, {
      shortcode: freshCode(),
      uploadId: await emojiUpload(member, openG),
    });
    expect(res.statusCode).toBe(201);
  });

  it("403s when the feature is switched off, even for an admin", async () => {
    const res = await send("POST", `/api/v1/groups/${offG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: await emojiUpload(gadmin, offG),
    });
    expect(res.statusCode).toBe(403);
  });

  it("refuses a non-member of a PRIVATE group with 403, not 404 (§1.5)", async () => {
    // They can see the group's shell, so its existence is not a secret from
    // them — a 404 here would invent one.
    const res = await send("POST", `/api/v1/groups/${privateG.slug}/emojis`, stranger, {
      shortcode: freshCode(),
      uploadId: await createUpload(),
    });
    expect(res.statusCode).toBe(403);
  });

  it("404s a SECRET group, identically to one that does not exist", async () => {
    const denied = await send(
      "POST",
      `/api/v1/groups/${secretG.slug}/emojis`,
      stranger,
      { shortcode: freshCode(), uploadId: await createUpload() },
    );
    const missing = await send("POST", `/api/v1/groups/${MISSING}/emojis`, stranger, {
      shortcode: freshCode(),
      uploadId: await createUpload(),
    });
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
  });

  it("401s an anonymous caller", async () => {
    const res = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, null, {
      shortcode: freshCode(),
      uploadId: await createUpload(),
    });
    expect(res.statusCode).toBe(401);
  });

  it("honours an Idempotency-Key when one is sent, and does not demand one", async () => {
    const shortcode = freshCode();
    const uploadId = await emojiUpload(gadmin, publicG);
    const key = newKey();
    const body = { shortcode, uploadId };

    const first = await send(
      "POST",
      `/api/v1/groups/${publicG.slug}/emojis`,
      gadmin,
      body,
      { "idempotency-key": key },
    );
    expect(first.statusCode).toBe(201);
    expect(first.json().meta.idempotentReplay).toBeUndefined();

    const replay = await send(
      "POST",
      `/api/v1/groups/${publicG.slug}/emojis`,
      gadmin,
      body,
      { "idempotency-key": key },
    );
    expect(replay.statusCode).toBe(201);
    expect(replay.json().meta.idempotentReplay).toBe(true);
    expect(replay.json().data.id).toBe(first.json().data.id);

    // The same key against a different body is a 409, not the first answer.
    const reused = await send(
      "POST",
      `/api/v1/groups/${publicG.slug}/emojis`,
      gadmin,
      { shortcode: freshCode(), uploadId: await emojiUpload(gadmin, publicG) },
      { "idempotency-key": key },
    );
    expect(reused.statusCode).toBe(409);
    expect(reused.json().error.code).toBe("idempotencyKeyReused");
  });

  it("rejects an unknown body field rather than ignoring it (§1.4)", async () => {
    const res = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, gadmin, {
      shortcode: freshCode(),
      uploadId: await emojiUpload(gadmin, publicG),
      upload_id: 1,
    });
    expect(res.statusCode).toBe(422);
  });
});

/**
 * RULING 5 REVERSES QR11 — creator OR group admin, not admin only
 */
describe("DELETE /api/v1/groups/{ref}/emojis/{shortcode}", () => {
  it("lets the CREATOR remove their own — the reversal of QR11", async () => {
    const seeded = await seedEmoji({ groupId: openG.id, createdById: member.id });
    const res = await send(
      "DELETE",
      `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
      member,
    );
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");

    const after = await get(`/api/v1/groups/${openG.slug}/emojis`, member);
    expect(
      after.json().data.map((e: { shortcode: string }) => e.shortcode),
    ).not.toContain(seeded.shortcode);
  });

  it("lets a GROUP ADMIN remove somebody else's", async () => {
    const seeded = await seedEmoji({ groupId: openG.id, createdById: member.id });
    const res = await send(
      "DELETE",
      `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
      gadmin,
    );
    expect(res.statusCode).toBe(204);
  });

  it("refuses a member who is neither creator nor admin, with 403", async () => {
    const seeded = await seedEmoji({ groupId: openG.id, createdById: gadmin.id });
    const res = await send(
      "DELETE",
      `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
      member,
    );
    expect(res.statusCode).toBe(403);
  });

  it("404s a shortcode that is not in this group", async () => {
    const res = await send(
      "DELETE",
      `/api/v1/groups/${publicG.slug}/emojis/findes_ikke_her`,
      gadmin,
    );
    expect(res.statusCode).toBe(404);
  });

  it("404s an emoji in a group whose content the caller may not read", async () => {
    const seeded = await seedEmoji({ groupId: privateG.id, createdById: gadmin.id });
    const denied = await send(
      "DELETE",
      `/api/v1/groups/${privateG.slug}/emojis/${seeded.shortcode}`,
      stranger,
    );
    expect(denied.statusCode).toBe(404);
  });

  it("keeps an existing REACTION rendering after the emoji is gone", async () => {
    // This is what makes ruling 5 safe: a reaction SNAPSHOTS the url at write
    // time, so removing the emoji does not blank out old reactions.
    const seeded = await seedEmoji({ groupId: openG.id, createdById: member.id });
    const postRows = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html)
      VALUES ('group', ${openG.id}, ${openG.id}, ${member.id}, 'x', '<p>x</p>')
      RETURNING id`;
    const postId = Number(postRows[0]!.id);

    const reacted = await app.inject({
      method: "PUT",
      url: `/api/v1/posts/${postId}/reaction`,
      headers: { ...CLIENT, cookie: cookies[member.id]! },
      payload: { emoji: seeded.shortcode },
    });
    expect(reacted.statusCode).toBe(200);
    const url = reacted.json().data.reactions.counts[0].url;
    expect(url).not.toBeNull();

    expect(
      (
        await send(
          "DELETE",
          `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
          member,
        )
      ).statusCode,
    ).toBe(204);

    const after = await get(`/api/v1/posts/${postId}`, member);
    expect(after.json().data.reactions.counts[0].url).toBe(url);
  });
});

/**
 * D11 in both directions: a `can.delete` that says true must mean the route
 * succeeds, and false must mean it refuses.
 */
describe("can.delete corresponds to the route", () => {
  async function capabilityFor(user: SeededUser, shortcode: string) {
    const res = await get(`/api/v1/groups/${openG.slug}/emojis?limit=100`, user);
    const row = res
      .json()
      .data.find((e: { shortcode: string }) => e.shortcode === shortcode);
    return row?.can.delete as boolean;
  }

  it("true for the creator, and the delete succeeds", async () => {
    const seeded = await seedEmoji({ groupId: openG.id, createdById: member.id });
    expect(await capabilityFor(member, seeded.shortcode)).toBe(true);
    expect(
      (
        await send(
          "DELETE",
          `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
          member,
        )
      ).statusCode,
    ).toBe(204);
  });

  it("false for a bystanding member, and the delete refuses", async () => {
    const seeded = await seedEmoji({ groupId: openG.id, createdById: gadmin.id });
    expect(await capabilityFor(member, seeded.shortcode)).toBe(false);
    expect(
      (
        await send(
          "DELETE",
          `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
          member,
        )
      ).statusCode,
    ).toBe(403);
  });

  /**
   * THE BANNED CREATOR — D11 in both directions, for the arm that had drifted
   * The route re-implemented `isCreator || isGroupAdmin` inline instead of
   * calling `customEmojiCapabilities`, so the wire's `can.delete` and the
   * route's refusal were two expressions of one rule with nothing keeping
   * them in step — and NEITHER of them asked whether the creator was still a
   * member. A banned user mutated the group's shared emoji set, and the list
   * drew them the button that did it.
   *
   * A `banned` creator is still admitted by the route's `groupExists` guard
   * and `findCustomEmojiByShortcode` still returns the row (the group is
   * public), so nothing else stops them.
   */
  it("false for a BANNED creator, and the delete refuses", async () => {
    const banned = await createUser({ name: "Bortvist" });
    cookies[banned.id] = await signIn(banned.id);
    await createMembership(banned.id, openG.id);
    const seeded = await seedEmoji({ groupId: openG.id, createdById: banned.id });

    // While they are an active member, both halves say yes.
    expect(await capabilityFor(banned, seeded.shortcode)).toBe(true);

    await admin`
      UPDATE memberships SET status = 'banned'
       WHERE user_id = ${banned.id} AND group_id = ${openG.id}`;

    expect(await capabilityFor(banned, seeded.shortcode)).toBe(false);
    expect(
      (
        await send(
          "DELETE",
          `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
          banned,
        )
      ).statusCode,
    ).toBe(403);
  });

  it("false for a creator who has LEFT the group, and the delete refuses", async () => {
    const gone = await createUser({ name: "Udmeldt" });
    cookies[gone.id] = await signIn(gone.id);
    await createMembership(gone.id, openG.id);
    const seeded = await seedEmoji({ groupId: openG.id, createdById: gone.id });

    await admin`
      DELETE FROM memberships
       WHERE user_id = ${gone.id} AND group_id = ${openG.id}`;

    expect(await capabilityFor(gone, seeded.shortcode)).toBe(false);
    expect(
      (
        await send(
          "DELETE",
          `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
          gone,
        )
      ).statusCode,
    ).toBe(403);
  });

  it("true for a group admin, and the delete succeeds", async () => {
    const seeded = await seedEmoji({ groupId: openG.id, createdById: member.id });
    expect(await capabilityFor(gadmin, seeded.shortcode)).toBe(true);
    expect(
      (
        await send(
          "DELETE",
          `/api/v1/groups/${openG.slug}/emojis/${seeded.shortcode}`,
          gadmin,
        )
      ).statusCode,
    ).toBe(204);
  });
});

describe("GET /api/v1/groups/{ref}/emojis/{shortcode}", () => {
  it("answers 200 `available: true` for a free name — NOT a 404", async () => {
    const res = await get(
      `/api/v1/groups/${publicG.slug}/emojis/helt_ledigt_navn`,
      member,
    );
    // The deliberate exception to the 404-on-absent rule (§2.7 #65): a 404
    // cannot express "collides with a standard emoji".
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({
      shortcode: "helt_ledigt_navn",
      available: true,
      conflict: null,
    });
  });

  it("names the STANDARD conflict rather than refusing", async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}/emojis/thumbsup`, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.available).toBe(false);
    expect(res.json().data.conflict).toBe("standard");
  });

  it("names the GROUP conflict for a shortcode already used here", async () => {
    const seeded = await seedEmoji({ groupId: publicG.id, createdById: gadmin.id });
    const res = await get(
      `/api/v1/groups/${publicG.slug}/emojis/${seeded.shortcode}`,
      member,
    );
    expect(res.json().data.conflict).toBe("group");
    expect(res.json().data.available).toBe(false);
  });

  it("names a malformed shortcode as `invalid` instead of 422ing", async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}/emojis/A`, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.conflict).toBe("invalid");
  });

  it("is answerable by a MEMBER who may not add — the gate is relaxed", async () => {
    // Legacy required ADD permission just to ask. §2.7 gives it `member`.
    const res = await get(
      `/api/v1/groups/${publicG.slug}/emojis/et_frit_navn_her`,
      member,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().data.available).toBe(true);
  });

  it("404s in a private group for a stranger, as the list does", async () => {
    const res = await get(`/api/v1/groups/${privateG.slug}/emojis/hvadsomhelst`, stranger);
    expect(res.statusCode).toBe(404);
  });
});

describe("GET /api/v1/me/emoji-frequencies", () => {
  async function record(userId: number, emoji: string, count: number, url: string | null) {
    await admin`
      INSERT INTO user_emoji_frequencies (user_id, emoji, custom_emoji_url, count, last_used_at)
      VALUES (${userId}, ${emoji}, ${url}, ${count}, now())
      ON CONFLICT (user_id, emoji) DO UPDATE SET count = ${count}`;
  }

  it("returns the viewer's standard emoji, most used first, with counts", async () => {
    const user = await createUser({ name: "Bruger" });
    cookies[user.id] = await signIn(user.id);
    await record(user.id, "👍", 9, null);
    await record(user.id, "🎉", 3, null);

    const res = await get("/api/v1/me/emoji-frequencies", user);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual([
      { emoji: "👍", url: null, count: 9 },
      { emoji: "🎉", url: null, count: 3 },
    ]);
  });

  /**
   * OSO-389. `user_emoji_frequencies` HAS NO GROUP COLUMN, so a custom
   * shortcode used in group A would otherwise be offered in group B's picker.
   */
  it("omits a custom shortcode when no groups are named", async () => {
    const user = await createUser({ name: "Bruger2" });
    cookies[user.id] = await signIn(user.id);
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("f1") });
    await createMembership(user.id, g.id);
    const seeded = await seedEmoji({ groupId: g.id, createdById: user.id });
    await record(user.id, seeded.shortcode, 20, "/uploads/whatever.png");
    await record(user.id, "🙂", 1, null);

    const res = await get("/api/v1/me/emoji-frequencies", user);
    expect(res.json().data.map((e: { emoji: string }) => e.emoji)).toEqual(["🙂"]);
  });

  it("returns it when its group IS named, with the url RE-RESOLVED", async () => {
    const user = await createUser({ name: "Bruger3" });
    cookies[user.id] = await signIn(user.id);
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("f2") });
    await createMembership(user.id, g.id);
    const seeded = await seedEmoji({ groupId: g.id, createdById: user.id });
    // A STALE url in the stored row: it must not reach the wire.
    await record(user.id, seeded.shortcode, 20, "/uploads/forkert.png");

    const res = await get(`/api/v1/me/emoji-frequencies?groups=${g.id}`, user);
    const row = res.json().data[0];
    expect(row.emoji).toBe(seeded.shortcode);
    expect(row.count).toBe(20);
    expect(row.url).not.toBe("/uploads/forkert.png");
    expect(row.url).toContain(String(seeded.uploadId));
  });

  it("does not resolve a shortcode against a group the viewer cannot see", async () => {
    const user = await createUser({ name: "Bruger4" });
    cookies[user.id] = await signIn(user.id);
    const hidden = await createGroup({
      privacyLevel: "secret_group",
      slug: uniq("f3"),
    });
    const seeded = await seedEmoji({ groupId: hidden.id, createdById: gadmin.id });
    await record(user.id, seeded.shortcode, 40, "/uploads/hemmelig.png");

    // Naming a group they may not read contributes nothing: `customEmojiMap`
    // applies `groupVisible`, so the shortcode is dropped rather than served
    // with an image that would confirm the secret group's contents.
    const res = await get(`/api/v1/me/emoji-frequencies?groups=${hidden.id}`, user);
    expect(res.json().data).toEqual([]);
  });

  /**
   * RULING D-B: A CURSOR PAGE, NOT A BARE ARRAY OF TWELVE
   * The row's cap used to be a SERVER constant (`FREQUENCY_LIMIT = 12`). It
   * is `?limit=` now, so the picker asks for what it draws and `hasMore`
   * tells it whether a "see all" affordance is worth showing. D4 admits no
   * exceptions, twelve-row lists included.
   */
  it("is a cursor page: `?limit=` bounds it and the cursor resumes (D4/D-B)", async () => {
    const user = await createUser({ name: "Bruger5" });
    cookies[user.id] = await signIn(user.id);
    const pool = "😀😁😂🤣😃😄😅😆😉😊😋😎😍😘🥰".split(/(?:)/u);
    for (const [index, emoji] of pool.entries()) {
      await record(user.id, emoji, 100 - index, null);
    }

    const first = await get("/api/v1/me/emoji-frequencies?limit=12", user);
    expect(first.json().data).toHaveLength(12);
    expect(first.json().page.hasMore).toBe(true);
    expect(first.json().data[0].count).toBe(100);

    const cursor = first.json().page.nextCursor as string;
    const second = await get(
      `/api/v1/me/emoji-frequencies?limit=12&cursor=${encodeURIComponent(cursor)}`,
      user,
    );
    expect(second.json().data).toHaveLength(pool.length - 12);
    expect(second.json().page.hasMore).toBe(false);

    // Every emoji exactly once — no repeat at the boundary, no drop.
    const seen = [
      ...first.json().data.map((r: { emoji: string }) => r.emoji),
      ...second.json().data.map((r: { emoji: string }) => r.emoji),
    ];
    expect(new Set(seen).size).toBe(pool.length);
  });

  /**
   * A TIE ON `count` IS THE PAGE BOUNDARY THAT REPEATS OR DROPS. `count`
   * alone is not a total order, which is why the key carries `lastUsedAt` and
   * the id as well.
   */
  it("pages a run of TIED counts without repeating or dropping a row", async () => {
    const user = await createUser({ name: "Bruger6" });
    cookies[user.id] = await signIn(user.id);
    const pool = "🍎🍌🍇🍓🍑🍒".split(/(?:)/u);
    for (const emoji of pool) await record(user.id, emoji, 7, null);

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 8; i += 1) {
      const res = await get(
        `/api/v1/me/emoji-frequencies?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        user,
      );
      for (const row of res.json().data as { emoji: string }[]) seen.push(row.emoji);
      cursor = res.json().page.nextCursor as string | null;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(pool.length);
    expect(new Set(seen).size).toBe(pool.length);
  });

  it("refuses a cursor minted against a DIFFERENT group set (§1.3)", async () => {
    const user = await createUser({ name: "Bruger7" });
    cookies[user.id] = await signIn(user.id);
    for (const emoji of "🥝🥥🍍".split(/(?:)/u)) await record(user.id, emoji, 5, null);

    const first = await get(`/api/v1/me/emoji-frequencies?limit=1&groups=${publicG.id}`, user);
    const cursor = first.json().page.nextCursor as string;
    const wrong = await get(
      `/api/v1/me/emoji-frequencies?limit=1&groups=${openG.id}&cursor=${encodeURIComponent(cursor)}`,
      user,
    );
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe("cursorMismatch");
  });

  it("401s an anonymous caller and refuses an unknown parameter (§1.4)", async () => {
    expect((await get("/api/v1/me/emoji-frequencies")).statusCode).toBe(401);
    const bad = await get("/api/v1/me/emoji-frequencies?group_ids=1", owner);
    expect(bad.statusCode).toBe(400);
  });
});

/**
 * OSO-431 — `:shortcode:` IN A POST BODY, END TO END
 * `src/lib/markdown.ts` has carried a `theta_custom_emoji` inline rule since
 * the renderer was written, and NOTHING CALLED IT WITH A MAP: quirk C15 was
 * "reported for integration" and the integration never happened, so every
 * emoji the composer inserted was stored as literal `:brosten:` text. These
 * pin both halves of the fix — that the write path resolves the group's
 * emoji, and that the address it stores is rebuilt into one the client can
 * actually fetch.
 */
describe("a custom emoji in a post body (OSO-431)", () => {
  const key = () => ({ "idempotency-key": newKey() });

  const createPostIn = (group: SeededGroup, user: SeededUser, bodyMarkdown: string) =>
    send("POST", `/api/v1/groups/${group.slug}/posts`, user, { bodyMarkdown }, key());

  it("expands the group's shortcode into an image, and leaves an unknown one as text", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("emojiopslag") });
    await createMembership(member.id, g.id);
    const emoji = await seedEmoji({ groupId: g.id, createdById: member.id });

    const res = await createPostIn(
      g,
      member,
      `Godmorgen :${emoji.shortcode}: og :findes_ikke: og kl. 10:00-21:00`,
    );
    expect(res.statusCode).toBe(201);
    const html = res.json<{ data: { bodyHtml: string } }>().data.bodyHtml;

    expect(html).toContain('class="theta-emoji"');
    expect(html).toContain(`alt=":${emoji.shortcode}:"`);
    // A shortcode the group does not have, and an opening-hours colon pair,
    // both stay exactly as the author typed them.
    expect(html).toContain(":findes_ikke:");
    expect(html).toContain("10:00-21:00");
  });

  it("serves the image on the v1 media builder, never the deleted /theta prefix", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("emojiurl") });
    await createMembership(member.id, g.id);
    const emoji = await seedEmoji({ groupId: g.id, createdById: member.id });

    const created = await createPostIn(g, member, `Hej :${emoji.shortcode}:`);
    const postId = created.json<{ data: { id: number } }>().data.id;

    for (const url of [`/api/v1/posts/${postId}`, `/api/v1/groups/${g.slug}/posts`]) {
      const res = await get(url, member);
      expect(res.statusCode).toBe(200);
      const body = res.payload;
      expect(body).toContain(`/api/v1/media/${emoji.uploadId}/emoji`);
      // `GET /theta/media/:id` is deleted (§2.14 step 4). A body that still
      // published it would render a broken image, which is the bug.
      expect(body).not.toContain("/theta/media/");
    }
    // The blocks' emoji node is relocated the same way (OSO-777).
    const detail = await get(`/api/v1/posts/${postId}`, member);
    const blocks = detail.json<{ data: { bodyBlocks: { content: { type: string; url?: string }[] }[] } }>()
      .data.bodyBlocks;
    expect(blocks[0]?.content.find((n) => n.type === "emoji")?.url).toContain(
      `/api/v1/media/${emoji.uploadId}/emoji`,
    );
  });

  it("resolves a comment's shortcode against the group its root post lives in", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("emojisvar") });
    await createMembership(member.id, g.id);
    const emoji = await seedEmoji({ groupId: g.id, createdById: member.id });

    const root = await createPostIn(g, member, "Rodindlaeg");
    const postId = root.json<{ data: { id: number } }>().data.id;

    const comment = await send(
      "POST",
      `/api/v1/posts/${postId}/comments`,
      member,
      { bodyMarkdown: `Enig :${emoji.shortcode}:` },
      key(),
    );
    expect(comment.statusCode).toBe(201);
    expect(comment.json<{ data: { bodyHtml: string } }>().data.bodyHtml).toContain(
      'class="theta-emoji"',
    );
  });

  /**
   * THE CREDENTIAL GUARD, ON THE ROUTE. Relocation MINTS A SIGNATURE, so what
   * it is willing to sign must be something the author cannot write. Two
   * independent things stop them, and this pins the outer one: an image the
   * author typed never becomes an `<img>` at all, because attachments are ROWS
   * and `splitAttachments` takes every markdown image token out of the body.
   * The inner one — `relocateEmojiHtml` signing only a tag carrying
   * `class="theta-emoji"`, which the parser cannot produce from author text —
   * is pinned directly in `test/media.test.ts`.
   */
  it("never lets an AUTHOR-written /theta/media image into the body at all", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("emojiforfalsk") });
    await createMembership(member.id, g.id);
    const victim = await ownedUpload({ userId: owner.id });

    const res = await createPostIn(g, member, `Se her ![x](/theta/media/${victim}) tak`);
    expect(res.statusCode).toBe(201);
    const html = res.json<{ data: { bodyHtml: string } }>().data.bodyHtml;
    expect(html).not.toContain("/theta/media/");
    expect(html).not.toContain("sig=");
    expect(html).not.toContain("<img");
  });
});

describe("GET /api/v1/me/emojis (OSO-1530)", () => {
  let mover: SeededUser;
  let groupA: SeededGroup;
  let groupB: SeededGroup;
  let target: SeededGroup;
  /** Private, and the mover is not (or no longer) a member. */
  let left: SeededGroup;

  /** An emoji whose image has a chosen sha1, so copies can be made. */
  async function seedImage(input: {
    groupId: number;
    createdById: number;
    sha: string;
    shortcode?: string;
    createdAt?: string;
  }): Promise<{ id: number; shortcode: string }> {
    const filename = `${uniq("emoji")}.png`;
    const up = await admin<{ id: number }[]>`
      INSERT INTO uploads (sha1, original_filename, url, extension, filesize, width, height)
      VALUES (${input.sha}, ${filename}, ${`/uploads/${filename}`}, 'png', 900, 64, 64)
      RETURNING id`;
    const shortcode = input.shortcode ?? freshCode();
    const rows = await admin<{ id: number }[]>`
      INSERT INTO custom_emojis (group_id, upload_id, shortcode, created_by_id, created_at)
      VALUES (${input.groupId}, ${Number(up[0]!.id)}, ${shortcode}, ${input.createdById},
              ${input.createdAt ?? new Date().toISOString()})
      RETURNING id`;
    return { id: Number(rows[0]!.id), shortcode };
  }

  const list = async (query = "") => {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/me/emojis${query}`,
      headers: { cookie: cookies[mover.id]! },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { data: { id: number; shortcode: string; url: string }[]; page: { hasMore: boolean; nextCursor: string | null } };
  };

  let kat: { id: number; shortcode: string };
  let hund: { id: number; shortcode: string };
  let katCopy: { id: number; shortcode: string };
  let gone: { id: number; shortcode: string };
  const katSha = uniq("sha-kat");
  const hundSha = uniq("sha-hund");

  beforeAll(async () => {
    mover = await createUser({ name: "Flytter" });
    cookies[mover.id] = await signIn(mover.id);
    groupA = await createGroup({ privacyLevel: "public_group", slug: uniq("a") });
    groupB = await createGroup({ privacyLevel: "private_group", slug: uniq("b") });
    target = await createGroup({ privacyLevel: "public_group", slug: uniq("maal") });
    left = await createGroup({ privacyLevel: "private_group", slug: uniq("forladt") });
    for (const g of [groupA, groupB, target]) await createMembership(mover.id, g.id);
    await createMembership(member.id, groupA.id);

    kat = await seedImage({ groupId: groupA.id, createdById: mover.id, sha: katSha, createdAt: "2026-01-01T00:00:00Z" });
    hund = await seedImage({ groupId: groupA.id, createdById: mover.id, sha: hundSha, createdAt: "2026-01-02T00:00:00Z" });
    // The same picture moved to B later: offered once, under its newest row.
    katCopy = await seedImage({ groupId: groupB.id, createdById: mover.id, sha: katSha, shortcode: freshCode(), createdAt: "2026-01-03T00:00:00Z" });
    // Somebody else's, in a group the mover shares with them.
    await seedImage({ groupId: groupA.id, createdById: member.id, sha: uniq("sha-andens") });
    // The mover's own, in a private group they are not in.
    gone = await seedImage({ groupId: left.id, createdById: mover.id, sha: uniq("sha-gone") });
  });

  it("lists the viewer's own emoji, one per image, newest first", async () => {
    const body = await list();
    expect(body.data.map((e) => e.id)).toEqual([katCopy.id, hund.id]);
    expect(body.data[0]!.shortcode).toBe(katCopy.shortcode);
    expect(body.data[0]!.url).toContain("/media/");
  });

  it("never lists somebody else's emoji, nor one in a group the viewer cannot see", async () => {
    const ids = (await list()).data.map((e) => e.id);
    expect(ids).not.toContain(gone.id);
    expect(ids).not.toContain(kat.id);
  });

  it("drops images the named group already has", async () => {
    expect((await list(`?exceptGroup=${groupB.id}`)).data.map((e) => e.id)).toEqual([hund.id]);
    expect((await list(`?exceptGroup=${target.id}`)).data.map((e) => e.id)).toEqual([katCopy.id, hund.id]);
  });

  it("does not let a group the viewer cannot see filter anything", async () => {
    await seedImage({ groupId: secretG.id, createdById: owner.id, sha: hundSha });
    expect((await list(`?exceptGroup=${secretG.id}`)).data.map((e) => e.id)).toEqual([katCopy.id, hund.id]);
  });

  it("pages with a cursor (D4)", async () => {
    const first = await list("?limit=1");
    expect(first.data.map((e) => e.id)).toEqual([katCopy.id]);
    expect(first.page.hasMore).toBe(true);
    const second = await list(`?limit=1&cursor=${first.page.nextCursor}`);
    expect(second.data.map((e) => e.id)).toEqual([hund.id]);
  });

  it("401s an anonymous caller", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/me/emojis" });
    expect(res.statusCode).toBe(401);
  });
});

describe("POST /api/v1/groups/{ref}/emojis with fromEmojiId (OSO-1530)", () => {
  const uploadRow = async (id: number) =>
    (
      await admin<{ user_id: string | null; scope_type: string; scope_id: string | null; sha1: string; url: string }[]>`
        SELECT user_id, scope_type, scope_id, sha1, url FROM uploads WHERE id = ${id}`
    )[0]!;

  it("gives this group its own upload row of the same picture, owned by the caller", async () => {
    const source = await seedEmoji({ groupId: publicG.id, createdById: member.id });
    const shortcode = freshCode();
    const res = await send("POST", `/api/v1/groups/${openG.slug}/emojis`, member, {
      shortcode,
      fromEmojiId: source.id,
    });
    expect(res.statusCode).toBe(201);
    const created = res.json().data as { shortcode: string; uploadId: number };
    expect(created.shortcode).toBe(shortcode);
    expect(created.uploadId).not.toBe(source.uploadId);

    const [copy, original] = [await uploadRow(created.uploadId), await uploadRow(source.uploadId)];
    expect(Number(copy.user_id)).toBe(member.id);
    expect([copy.scope_type, Number(copy.scope_id)]).toEqual(["emoji", openG.id]);
    expect([copy.sha1, copy.url]).toEqual([original.sha1, original.url]);
  });

  it("422s somebody else's emoji", async () => {
    const source = await seedEmoji({ groupId: publicG.id, createdById: gadmin.id });
    const res = await send("POST", `/api/v1/groups/${openG.slug}/emojis`, member, {
      shortcode: freshCode(),
      fromEmojiId: source.id,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].path).toBe("fromEmojiId");
  });

  it("422s the caller's own emoji in a group they can no longer see", async () => {
    const gone = await createGroup({ privacyLevel: "private_group", slug: uniq("forladt") });
    const source = await seedEmoji({ groupId: gone.id, createdById: member.id });
    const before = await admin<{ n: string }[]>`SELECT count(*)::text AS n FROM uploads WHERE user_id = ${member.id}`;
    const res = await send("POST", `/api/v1/groups/${openG.slug}/emojis`, member, {
      shortcode: freshCode(),
      fromEmojiId: source.id,
    });
    expect(res.statusCode).toBe(422);
    const after = await admin<{ n: string }[]>`SELECT count(*)::text AS n FROM uploads WHERE user_id = ${member.id}`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("writes no upload row when the caller may not add here", async () => {
    const source = await seedEmoji({ groupId: openG.id, createdById: member.id });
    const before = await admin<{ n: string }[]>`SELECT count(*)::text AS n FROM uploads WHERE user_id = ${member.id}`;
    const res = await send("POST", `/api/v1/groups/${publicG.slug}/emojis`, member, {
      shortcode: freshCode(),
      fromEmojiId: source.id,
    });
    expect(res.statusCode).toBe(403);
    const after = await admin<{ n: string }[]>`SELECT count(*)::text AS n FROM uploads WHERE user_id = ${member.id}`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("wants exactly one of uploadId and fromEmojiId", async () => {
    const source = await seedEmoji({ groupId: publicG.id, createdById: member.id });
    const both = await send("POST", `/api/v1/groups/${openG.slug}/emojis`, member, {
      shortcode: freshCode(),
      fromEmojiId: source.id,
      uploadId: await emojiUpload(member, openG),
    });
    const neither = await send("POST", `/api/v1/groups/${openG.slug}/emojis`, member, {
      shortcode: freshCode(),
    });
    expect([both.statusCode, neither.statusCode]).toEqual([422, 422]);
  });
});

describe("GET /api/v1/me/emojis: a newer copy out of sight (OSO-1530)", () => {
  it("still lists the visible copy when the newest copy is in a group the viewer left", async () => {
    const who = await createUser({ name: "Flytter igen" });
    cookies[who.id] = await signIn(who.id);
    const seen = await createGroup({ privacyLevel: "public_group", slug: uniq("set") });
    const gone = await createGroup({ privacyLevel: "private_group", slug: uniq("vaek") });
    await createMembership(who.id, seen.id);
    const sha = uniq("sha-skjult");
    const seed = async (groupId: number, at: string) => {
      const filename = `${uniq("emoji")}.png`;
      const up = await admin<{ id: number }[]>`
        INSERT INTO uploads (sha1, original_filename, url, extension, filesize, width, height)
        VALUES (${sha}, ${filename}, ${`/uploads/${filename}`}, 'png', 900, 64, 64) RETURNING id`;
      const rows = await admin<{ id: number }[]>`
        INSERT INTO custom_emojis (group_id, upload_id, shortcode, created_by_id, created_at)
        VALUES (${groupId}, ${Number(up[0]!.id)}, ${freshCode()}, ${who.id}, ${at}) RETURNING id`;
      return Number(rows[0]!.id);
    };
    const visible = await seed(seen.id, "2026-02-01T00:00:00Z");
    await seed(gone.id, "2026-03-01T00:00:00Z");
    const res = await app.inject({ method: "GET", url: "/api/v1/me/emojis", headers: { cookie: cookies[who.id]! } });
    expect((res.json().data as { id: number }[]).map((e) => e.id)).toEqual([visible]);
  });
});

describe("OSO-1530: an old emoji the create would refuse", () => {
  let who: SeededUser;
  let oversized: number;
  let notImage: number;
  let fine: number;

  beforeAll(async () => {
    who = await createUser({ name: "Gammel emoji" });
    cookies[who.id] = await signIn(who.id);
    await createMembership(who.id, openG.id);
    await createMembership(who.id, publicG.id);
    // Discourse-era rows: no content type, a size from before the ceiling.
    const seed = async (extension: string, filesize: number) => {
      const filename = `${uniq("gammel")}.${extension}`;
      const up = await admin<{ id: number }[]>`
        INSERT INTO uploads (sha1, original_filename, url, extension, filesize, width, height)
        VALUES (${uniq("sha-gammel")}, ${filename}, ${`/uploads/${filename}`}, ${extension}, ${filesize}, 64, 64)
        RETURNING id`;
      const rows = await admin<{ id: number }[]>`
        INSERT INTO custom_emojis (group_id, upload_id, shortcode, created_by_id)
        VALUES (${publicG.id}, ${Number(up[0]!.id)}, ${freshCode()}, ${who.id}) RETURNING id`;
      return Number(rows[0]!.id);
    };
    oversized = await seed("png", 3 * 1024 * 1024);
    notImage = await seed("pdf", 900);
    fine = await seed("PNG", 900);
  });

  it("is not offered in Dine emojis", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/me/emojis", headers: { cookie: cookies[who.id]! } });
    expect((res.json().data as { id: number }[]).map((e) => e.id)).toEqual([fine]);
  });

  it("is refused on fromEmojiId, reported against that field, and its copy rolled back", async () => {
    const count = async () =>
      (await admin<{ n: string }[]>`SELECT count(*)::text AS n FROM uploads WHERE user_id = ${who.id}`)[0]!.n;
    const before = await count();
    for (const id of [oversized, notImage]) {
      const res = await send("POST", `/api/v1/groups/${openG.slug}/emojis`, who, {
        shortcode: freshCode(),
        fromEmojiId: id,
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.fields[0].path).toBe("fromEmojiId");
    }
    expect(await count()).toBe(before);
  });
});
