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
import { signIn } from "./groups-factories.ts";

/**
 * A PICTURE'S DESCRIPTION — OSO-1339, WCAG 1.1.1.
 *
 * `attachments[].altText` on the attach bodies writes the LINK row:
 * `post_attachments.alt_text` for a post or comment, a SEALED
 * `message_attachments.alt_text` for a DM; every `Attachment` carries it back,
 * opened, as `altText`. The cases are the contract:
 * the owner sets, changes and clears it; nobody else can write onto their
 * picture; an old client that never sends it leaves it alone.
 */

let app: FastifyInstance;
let owner: SeededUser;
let stranger: SeededUser;
let group: SeededGroup;
const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

type Att = { uploadId: number; kind: string; altText: string | null };

async function upload(
  userId: number,
  scope: { type: string; id: number | null },
  ext: "jpg" | "pdf" | "mp4" = "jpg",
): Promise<number> {
  const name = `${uniq("fil")}.${ext}`;
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (sha1, original_filename, url, extension, content_type,
                         filesize, width, height, user_id, scope_type, scope_id)
    VALUES (${uniq("sha")}, ${name}, ${`/uploads/${name}`}, ${ext},
            ${ext === "jpg" ? "image/jpeg" : ext === "mp4" ? "video/mp4" : "application/pdf"}, 1234,
            ${ext === "jpg" ? 800 : null}, ${ext === "jpg" ? 600 : null},
            ${userId}, ${scope.type}, ${scope.id})
    RETURNING id`;
  return Number(rows[0]!.id);
}

/** The description stored on the upload's (first) post link row; `null` for none or no row. */
async function storedAlt(uploadId: number): Promise<string | null> {
  const rows = await admin<{ alt_text: string | null }[]>`
    SELECT alt_text FROM post_attachments WHERE upload_id = ${uploadId} ORDER BY created_at, id LIMIT 1`;
  return rows[0]?.alt_text ?? null;
}

function send(
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  user: SeededUser,
  payload?: Record<string, unknown>,
) {
  return app.inject({
    method,
    url,
    headers: {
      ...CLIENT,
      cookie: cookies[user.id]!,
      "idempotency-key": `alt-${Math.random().toString(36).slice(2)}-${Date.now()}`,
    },
    ...(payload ? { payload } : {}),
  });
}

const createPost = (user: SeededUser, attachments: unknown[]) =>
  send("POST", `/api/v1/groups/${group.slug}/posts`, user, {
    bodyMarkdown: "Se billedet",
    attachments,
  });

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  owner = await createUser({ name: "Fotograf" });
  stranger = await createUser({ name: "Fremmed" });
  group = await createGroup({ privacyLevel: "public_group", slug: uniq("billeder") });
  for (const u of [owner, stranger]) {
    await createMembership(u.id, group.id);
    cookies[u.id] = await signIn(u.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("attachments[].altText on a post", () => {
  it("is written trimmed and serialized on the attachment", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id });
    const res = await createPost(owner, [
      { uploadId: id, altText: "  En kat i et vindue  " },
    ]);
    expect(res.statusCode).toBe(201);
    const [att] = res.json<{ data: { attachments: Att[] } }>().data.attachments;
    expect(att!.altText).toBe("En kat i et vindue");
    expect(await storedAlt(id)).toBe("En kat i et vindue");
  });

  it("is null when nobody wrote one — the old client's body", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id });
    const res = await createPost(owner, [{ uploadId: id, kind: "image" }]);
    expect(res.statusCode).toBe(201);
    expect(res.json().data.attachments[0].altText).toBeNull();
  });

  it("is changed, left and cleared by the owner's edit", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id });
    const created = await createPost(owner, [{ uploadId: id, altText: "Før" }]);
    const postId = created.json().data.id as number;
    const patch = (attachments: unknown[]) =>
      send("PATCH", `/api/v1/posts/${postId}`, owner, { attachments });

    const changed = await patch([{ uploadId: id, altText: "Efter" }]);
    expect(changed.statusCode).toBe(200);
    expect(changed.json().data.attachments[0].altText).toBe("Efter");

    // Absent leaves it (§1.7): an edit from a client that never heard of the
    // field must not wipe the description.
    const left = await patch([{ uploadId: id }]);
    expect(left.json().data.attachments[0].altText).toBe("Efter");

    // Blank is a clear, and so is null.
    const blank = await patch([{ uploadId: id, altText: "   " }]);
    expect(blank.json().data.attachments[0].altText).toBeNull();
    await patch([{ uploadId: id, altText: "Igen" }]);
    const cleared = await patch([{ uploadId: id, altText: null }]);
    expect(cleared.json().data.attachments[0].altText).toBeNull();
    expect(await storedAlt(id)).toBeNull();
  });

  it("cannot be written onto somebody else's picture", async () => {
    const theirs = await upload(owner.id, { type: "group", id: group.id });
    await createPost(owner, [{ uploadId: theirs, altText: "Ejerens ord" }]);

    const res = await createPost(stranger, [{ uploadId: theirs, altText: "Overskrevet" }]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("attachmentNotOwned");
    expect(await storedAlt(theirs)).toBe("Ejerens ord");
  });

  it("is kept on a video, for those who cannot see or hear it", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id }, "mp4");
    const res = await createPost(owner, [{ uploadId: id, altText: "Mette byder velkommen" }]);
    expect(res.statusCode).toBe(201);
    expect(res.json().data.attachments[0].altText).toBe("Mette byder velkommen");
    expect(await storedAlt(id)).toBe("Mette byder velkommen");
  });

  it("is ignored for a file that is not a picture", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id }, "pdf");
    const res = await createPost(owner, [{ uploadId: id, altText: "Et dokument" }]);
    expect(res.statusCode).toBe(201);
    expect(res.json().data.attachments[0].altText).toBeNull();
    expect(await storedAlt(id)).toBeNull();
  });

  it("is per post: the same picture in two posts keeps two descriptions", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id });
    const first = await createPost(owner, [{ uploadId: id, altText: "Til det første" }]);
    const second = await createPost(owner, [{ uploadId: id, altText: "Til det andet" }]);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    const [a, b] = [first.json().data.id as number, second.json().data.id as number];
    const read = async (postId: number) =>
      (await app.inject({ method: "GET", url: `/api/v1/posts/${postId}`, headers: { cookie: cookies[owner.id]! } }))
        .json().data.attachments[0].altText;
    expect(await read(a)).toBe("Til det første");
    expect(await read(b)).toBe("Til det andet");
  });

  it("goes with the post when its author deletes it", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id });
    const created = await createPost(owner, [{ uploadId: id, altText: "Skal væk" }]);
    const postId = created.json().data.id as number;
    expect(await storedAlt(id)).toBe("Skal væk");

    const res = await send("DELETE", `/api/v1/posts/${postId}`, owner);
    expect(res.statusCode).toBe(204);
    const left = await admin`SELECT 1 FROM post_attachments WHERE alt_text = 'Skal væk'`;
    expect(left).toHaveLength(0);
  });

  it("refuses a description longer than 1000 characters", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id });
    const res = await createPost(owner, [{ uploadId: id, altText: "x".repeat(1001) }]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(await storedAlt(id)).toBeNull();
  });

  it("reaches the group's media page", async () => {
    const id = await upload(owner.id, { type: "group", id: group.id });
    await createPost(owner, [{ uploadId: id, altText: "Til galleriet" }]);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${group.slug}/attachments`,
      headers: { cookie: cookies[owner.id]! },
    });
    expect(res.statusCode).toBe(200);
    const row = (res.json().data as Att[]).find((a) => a.uploadId === id);
    expect(row?.altText).toBe("Til galleriet");
  });
});

/**
 * A DESCRIPTION IS HELD TO THE WORD LIST LIKE THE BODY (OSO-1339,
 * `pictureDescriptions`): a flagged word in it flags the post, and the reason
 * says it was found in a picture's description.
 * An edit is held to it too (OSO-1535), body and descriptions alike, on the
 * words the edit brings in.
 */
describe("a picture's description and the group's word list", () => {
  const WORD = "forbudtord";
  let watched: SeededGroup;

  beforeAll(async () => {
    watched = await createGroup({ privacyLevel: "public_group", slug: uniq("ordliste") });
    await createMembership(owner.id, watched.id);
    await admin`INSERT INTO moderation_words (group_id, word) VALUES (${watched.id}, ${WORD})`;
  });

  const flagsOn = async (postId: number) =>
    (await admin<{ reason: string | null }[]>`
      SELECT reason FROM moderation_flags WHERE post_id = ${postId} AND is_automatic`).map((r) => r.reason);

  const post = (bodyMarkdown: string, attachments: unknown[]) =>
    send("POST", `/api/v1/groups/${watched.slug}/posts`, owner, { bodyMarkdown, attachments });

  it("flags a post with an empty body and a flagged word in its description", async () => {
    const id = await upload(owner.id, { type: "group", id: watched.id });
    const res = await post("", [{ uploadId: id, altText: `Et billede af ${WORD.toUpperCase()}` }]);
    expect(res.statusCode).toBe(201);
    expect(await flagsOn(res.json().data.id)).toEqual([`Matchede ord i billedbeskrivelse: ${WORD}`]);
  });

  it("flags a comment the same way", async () => {
    const root = await post("Tråd", []);
    const id = await upload(owner.id, { type: "group", id: watched.id });
    const res = await send("POST", `/api/v1/posts/${root.json().data.id}/comments`, owner, {
      bodyMarkdown: "",
      attachments: [{ uploadId: id, altText: WORD }],
    });
    expect(res.statusCode).toBe(201);
    expect(await flagsOn(res.json().data.id)).toEqual([`Matchede ord i billedbeskrivelse: ${WORD}`]);
  });

  it("names both places when the word is in the body and another in a description", async () => {
    await admin`INSERT INTO moderation_words (group_id, word) VALUES (${watched.id}, 'andetord')
                ON CONFLICT DO NOTHING`;
    const id = await upload(owner.id, { type: "group", id: watched.id });
    const res = await post(`Her står ${WORD}`, [{ uploadId: id, altText: `Med andetord og ${WORD}` }]);
    expect(res.statusCode).toBe(201);
    // A word in the body is the body's, even when a description has it too.
    expect(await flagsOn(res.json().data.id)).toEqual([
      `Matchede ord: ${WORD}. Matchede ord i billedbeskrivelse: andetord`,
    ]);
    await admin`DELETE FROM moderation_words WHERE group_id = ${watched.id} AND word = 'andetord'`;
  });

  it("flags a word split by an invisible character or written in fullwidth letters (OSO-2215)", async () => {
    const split = await post(`Her står ${WORD.slice(0, 3)}\u200B${WORD.slice(3)}`, []);
    expect(split.statusCode).toBe(201);
    expect(await flagsOn(split.json().data.id)).toEqual([`Matchede ord: ${WORD}`]);
    const wide = await post("Her står \uFF46\uFF4F\uFF52\uFF42\uFF55\uFF44\uFF54\uFF4F\uFF52\uFF44", []);
    expect(await flagsOn(wide.json().data.id)).toEqual([`Matchede ord: ${WORD}`]);
  });

  it("leaves a clean description alone", async () => {
    const id = await upload(owner.id, { type: "group", id: watched.id });
    const res = await post("", [{ uploadId: id, altText: "En kat" }]);
    expect(await flagsOn(res.json().data.id)).toEqual([]);
  });

  const hiddenAt = async (postId: number) =>
    (await admin<{ hidden_at: Date | null }[]>`SELECT hidden_at FROM posts WHERE id = ${postId}`)[0]!.hidden_at;

  it("flags an edit that brings the word into the body, and leaves the post up", async () => {
    const created = await post("Rent", []);
    const postId = created.json().data.id as number;
    expect(await flagsOn(postId)).toEqual([]);

    const res = await send("PATCH", `/api/v1/posts/${postId}`, owner, { bodyMarkdown: `Nu med ${WORD}` });
    expect(res.statusCode).toBe(200);
    expect(await flagsOn(postId)).toEqual([`Matchede ord: ${WORD}`]);
    expect(await hiddenAt(postId)).toBeNull();
  });

  it("flags an edit that brings the word into a description", async () => {
    const id = await upload(owner.id, { type: "group", id: watched.id });
    const created = await post("Rent", [{ uploadId: id, altText: "Rent" }]);
    const postId = created.json().data.id as number;

    const res = await send("PATCH", `/api/v1/posts/${postId}`, owner, { attachments: [{ uploadId: id, altText: WORD }] });
    expect(res.statusCode).toBe(200);
    expect(await flagsOn(postId)).toEqual([`Matchede ord i billedbeskrivelse: ${WORD}`]);
  });

  it("does not queue a post again for a word it already had", async () => {
    const id = await upload(owner.id, { type: "group", id: watched.id });
    const created = await post(`Med ${WORD}`, [{ uploadId: id, altText: WORD }]);
    const postId = created.json().data.id as number;
    const before = await flagsOn(postId);
    expect(before).toHaveLength(1);

    // A typo fixed, and a description sent again without its text: both keep the word.
    await send("PATCH", `/api/v1/posts/${postId}`, owner, { bodyMarkdown: `Stadig med ${WORD}` });
    await send("PATCH", `/api/v1/posts/${postId}`, owner, { attachments: [{ uploadId: id }] });
    expect(await flagsOn(postId)).toEqual(before);
  });

  it("flags a comment's edit the same way", async () => {
    const root = await post("Tråd", []);
    const comment = await send("POST", `/api/v1/posts/${root.json().data.id}/comments`, owner, { bodyMarkdown: "Rent" });
    const commentId = comment.json().data.id as number;

    const res = await send("PATCH", `/api/v1/posts/${commentId}`, owner, { bodyMarkdown: `Nu ${WORD}` });
    expect(res.statusCode).toBe(200);
    expect(await flagsOn(commentId)).toEqual([`Matchede ord: ${WORD}`]);
  });

  const mentionsOf = async (userId: number, postId: number) =>
    (await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE user_id = ${userId} AND post_id = ${postId} AND notification_type = 1004`)[0]!.n;

  const queueNotices = async (postId: number) =>
    (await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE post_id = ${postId} AND notification_type IN (1013, 1022)`)[0]!.n;

  it("holds the edit in a group that approves posts, as its create would have been, and only that edit", async () => {
    const strict = await createGroup({ privacyLevel: "public_group", slug: uniq("godkend") });
    const named = await createUser({ name: uniq("Nævnt") });
    const alsoNamed = await createUser({ name: uniq("Også nævnt") });
    for (const u of [owner, named, alsoNamed]) await createMembership(u.id, strict.id);
    await admin`INSERT INTO moderation_words (group_id, word) VALUES (${strict.id}, ${WORD})`;
    // Posted while the group still let posts straight through: visible, nothing queued.
    const created = await send("POST", `/api/v1/groups/${strict.slug}/posts`, owner, { bodyMarkdown: "Rent" });
    const postId = created.json().data.id as number;
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${strict.id}`;

    // A clean edit stays up, and the person it newly names hears of it.
    await send("PATCH", `/api/v1/posts/${postId}`, owner, { bodyMarkdown: `Stadig rent @[${named.id}]` });
    expect(await hiddenAt(postId)).toBeNull();
    expect(await flagsOn(postId)).toEqual([]);
    expect(await mentionsOf(named.id, postId)).toBe(1);

    // One bringing in a word is held; the author still gets their post back,
    // marked hidden, and the person it newly names hears nothing (quirk NP5).
    const held = await send("PATCH", `/api/v1/posts/${postId}`, owner, {
      bodyMarkdown: `Nu med ${WORD} @[${named.id}] @[${alsoNamed.id}]`,
    });
    expect(held.statusCode).toBe(200);
    expect(held.json().data.isHidden).toBe(true);
    expect(await hiddenAt(postId)).not.toBeNull();
    expect(await flagsOn(postId)).toEqual([`Matchede ord: ${WORD}`]);
    expect(await mentionsOf(alsoNamed.id, postId)).toBe(0);
  });

  it("leaves a post a moderator hid alone: no flag, no notice, still hidden", async () => {
    const created = await post("Rent", []);
    const postId = created.json().data.id as number;
    await admin`UPDATE posts SET hidden_at = now(), hidden_reason = 'moderation' WHERE id = ${postId}`;

    const res = await send("PATCH", `/api/v1/posts/${postId}`, owner, { bodyMarkdown: `Nu med ${WORD}` });
    expect(res.statusCode).toBe(200);
    expect(await flagsOn(postId)).toEqual([]);
    expect(await queueNotices(postId)).toBe(0);
    expect(await hiddenAt(postId)).not.toBeNull();
  });

  /** An approval-mode group with the word, its moderator signed in, and a clean visible post. */
  async function approvalGroupWithPost() {
    const strict = await createGroup({ privacyLevel: "public_group", slug: uniq("godkend") });
    const moderator = await createUser({ name: uniq("Moderator") });
    await createMembership(owner.id, strict.id);
    await createMembership(moderator.id, strict.id, { role: "moderator" });
    cookies[moderator.id] = await signIn(moderator.id);
    await admin`INSERT INTO moderation_words (group_id, word) VALUES (${strict.id}, ${WORD})`;
    const created = await send("POST", `/api/v1/groups/${strict.slug}/posts`, owner, { bodyMarkdown: "Rent" });
    const postId = created.json().data.id as number;
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${strict.id}`;
    return { moderator, postId };
  }

  /** Dismiss every pending flag on the post, as its moderator, then read its hide back. */
  async function dismissAllThenRead(moderator: SeededUser, postId: number) {
    const pending = await admin<{ id: string }[]>`
      SELECT id FROM moderation_flags WHERE post_id = ${postId} AND status = 'pending'`;
    for (const f of pending) {
      expect((await send("POST", `/api/v1/flags/${f.id}/dismiss`, moderator, {})).statusCode).toBe(200);
    }
    return {
      dismissed: pending.length,
      row: (await admin<{ hidden_at: Date | null; hidden_reason: string | null }[]>`
        SELECT hidden_at, hidden_reason FROM posts WHERE id = ${postId}`)[0]!,
    };
  }

  it("keeps a moderator's hide in a group that approves posts, through an edit and a dismissal", async () => {
    const { moderator, postId } = await approvalGroupWithPost();
    await admin`UPDATE posts SET hidden_at = now(), hidden_reason = 'moderation' WHERE id = ${postId}`;

    expect((await send("PATCH", `/api/v1/posts/${postId}`, owner, { bodyMarkdown: `Nu med ${WORD}` })).statusCode).toBe(200);
    const { dismissed, row } = await dismissAllThenRead(moderator, postId);
    expect(dismissed).toBe(0);
    expect(row.hidden_at).not.toBeNull();
    expect(row.hidden_reason).toBe("moderation");
  });

  it("keeps a moderator's hide that lands after the edit read the post", async () => {
    const { moderator, postId } = await approvalGroupWithPost();
    // The race, made deterministic: the moderator's hide lands with the edit's
    // first write, after the route read the post as visible.
    const fn = `alt_text_race_${postId}`;
    await admin.unsafe(`
      CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.body_raw IS DISTINCT FROM OLD.body_raw AND OLD.hidden_at IS NULL THEN
          NEW.hidden_at := now(); NEW.hidden_reason := 'moderation';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER ${fn} BEFORE UPDATE ON posts FOR EACH ROW
        WHEN (OLD.id = ${postId}) EXECUTE FUNCTION ${fn}();`);
    try {
      expect((await send("PATCH", `/api/v1/posts/${postId}`, owner, { bodyMarkdown: `Nu med ${WORD}` })).statusCode).toBe(200);
    } finally {
      await admin.unsafe(`DROP TRIGGER ${fn} ON posts; DROP FUNCTION ${fn}();`);
    }
    const { dismissed, row } = await dismissAllThenRead(moderator, postId);
    expect(dismissed).toBe(0);
    expect(row.hidden_at).not.toBeNull();
    expect(row.hidden_reason).toBe("moderation");
  });

  it("does not queue a post still held from its create a second time", async () => {
    const strict = await createGroup({ privacyLevel: "public_group", slug: uniq("godkend") });
    await createMembership(owner.id, strict.id);
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${strict.id}`;
    await admin`INSERT INTO moderation_words (group_id, word) VALUES (${strict.id}, ${WORD})`;
    const created = await send("POST", `/api/v1/groups/${strict.slug}/posts`, owner, { bodyMarkdown: "Rent" });
    const postId = created.json().data.id as number;
    const before = await flagsOn(postId);
    expect(before).toHaveLength(1);
    const notices = await queueNotices(postId);

    await send("PATCH", `/api/v1/posts/${postId}`, owner, { bodyMarkdown: `Nu med ${WORD}` });
    expect(await flagsOn(postId)).toEqual(before);
    expect(await queueNotices(postId)).toBe(notices);
  });
});

describe("attachments[].altText on a comment", () => {
  it("is written and serialized", async () => {
    const post = await send("POST", `/api/v1/groups/${group.slug}/posts`, owner, {
      bodyMarkdown: "Tråd",
    });
    expect(post.statusCode).toBe(201);
    const postId = post.json().data.id as number;
    const id = await upload(owner.id, { type: "group", id: group.id });
    const res = await send("POST", `/api/v1/posts/${postId}/comments`, owner, {
      bodyMarkdown: "Svar",
      attachments: [{ uploadId: id, altText: "Et svar med billede" }],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.attachments[0].altText).toBe("Et svar med billede");
  });
});

/**
 * A DM's description is DM TEXT: sealed under the conversation's key on its
 * `message_attachments` row (drizzle/0149).
 */
describe("attachments[].altText on a message", () => {
  it("is sealed on the message's row, never plain on the upload, and opens for both people", async () => {
    const started = await send("POST", "/api/v1/conversations", owner, {
      recipientUserIds: [stranger.id],
      bodyMarkdown: "Hej",
    });
    expect(started.statusCode).toBe(201);
    const conversationId = started.json().data.id as number;
    const scope = { type: "conversation", id: conversationId };

    const id = await upload(owner.id, scope);
    const words = "Solnedgang over fjorden";
    const res = await send(
      "POST",
      `/api/v1/conversations/${conversationId}/messages`,
      owner,
      { bodyMarkdown: "", attachments: [{ uploadId: id, altText: `  ${words} ` }] },
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().data.attachments[0].altText).toBe(words);

    // At rest: ciphertext on the link row, and the words in no post row.
    expect(await storedAlt(id)).toBeNull();
    const [row] = await admin<{ alt_text: string | null }[]>`
      SELECT alt_text FROM message_attachments WHERE upload_id = ${id}`;
    expect(row!.alt_text).toMatch(/^dm1\./);
    expect(row!.alt_text).not.toContain(words);

    // Opened for the other participant too, as the body is.
    const accepted = await app.inject({
      method: "POST",
      url: `/api/v1/conversations/${conversationId}/accept`,
      headers: { ...CLIENT, cookie: cookies[stranger.id]!, "idempotency-key": `alt-accept-${conversationId}` },
    });
    expect(accepted.statusCode).toBe(200);
    const thread = await app.inject({
      method: "GET",
      url: `/api/v1/conversations/${conversationId}/messages`,
      headers: { cookie: cookies[stranger.id]! },
    });
    expect(thread.statusCode).toBe(200);
    const seen = (thread.json().data as { attachments: Att[] }[]).flatMap((m) => m.attachments);
    expect(seen.find((a) => a.uploadId === id)?.altText).toBe(words);
  });

  it("goes into a report's snapshot sealed, and the moderator reads it", async () => {
    const mod = await createUser({ name: "Vagt" });
    await createMembership(mod.id, group.id, { role: "moderator" });
    cookies[mod.id] = await signIn(mod.id);

    const started = await send("POST", "/api/v1/conversations", owner, {
      recipientUserIds: [stranger.id],
      bodyMarkdown: "Se her",
    });
    const conversationId = started.json().data.id as number;
    const id = await upload(owner.id, { type: "conversation", id: conversationId });
    const words = "Et billede til anmeldelsen";
    await send("POST", `/api/v1/conversations/${conversationId}/messages`, owner, {
      bodyMarkdown: "",
      attachments: [{ uploadId: id, altText: words }],
    });

    const filed = await send("POST", `/api/v1/conversations/${conversationId}/reports`, stranger, {
      userId: owner.id,
      groupId: group.id,
      reason: "Spam",
    });
    expect(filed.statusCode).toBe(201);

    const [stored] = await admin<{ id: string; messages_snapshot: { text: string; pictures?: string[] }[] }[]>`
      SELECT id, messages_snapshot FROM dm_reports WHERE conversation_id = ${conversationId}`;
    const sealed = stored!.messages_snapshot.flatMap((l) => l.pictures ?? []);
    expect(sealed).toHaveLength(1);
    expect(sealed[0]).toMatch(/^dm1\./);
    expect(JSON.stringify(stored!.messages_snapshot)).not.toContain(words);

    const queue = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${group.slug}/dm-reports`,
      headers: { cookie: cookies[mod.id]! },
    });
    expect(queue.statusCode).toBe(200);
    const report = (queue.json().data as { id: number; messages: { text: string; pictureDescriptions: string[] }[] }[])
      .find((r) => r.id === Number(stored!.id))!;
    expect(report.messages.flatMap((m) => m.pictureDescriptions)).toEqual([words]);
  });

  it("is refused on somebody else's upload, and writes nothing", async () => {
    const started = await send("POST", "/api/v1/conversations", owner, {
      recipientUserIds: [stranger.id],
      bodyMarkdown: "Hej igen",
    });
    const conversationId = started.json().data.id as number;
    const id = await upload(owner.id, { type: "conversation", id: conversationId });

    const refused = await send(
      "POST",
      `/api/v1/conversations/${conversationId}/messages`,
      stranger,
      { bodyMarkdown: "", attachments: [{ uploadId: id, altText: "Min nu" }] },
    );
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.code).toBe("attachmentNotOwned");
    expect(await storedAlt(id)).toBeNull();
    const rows = await admin`SELECT 1 FROM message_attachments WHERE upload_id = ${id}`;
    expect(rows).toHaveLength(0);
  });

  it("leaves a picture without one unsealed and unnamed", async () => {
    const started = await send("POST", "/api/v1/conversations", owner, {
      recipientUserIds: [stranger.id],
      bodyMarkdown: "Og igen",
    });
    const conversationId = started.json().data.id as number;
    const id = await upload(owner.id, { type: "conversation", id: conversationId });
    const res = await send(
      "POST",
      `/api/v1/conversations/${conversationId}/messages`,
      owner,
      { bodyMarkdown: "", attachments: [{ uploadId: id, altText: "   " }] },
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().data.attachments[0].altText).toBeNull();
    const [row] = await admin<{ alt_text: string | null }[]>`
      SELECT alt_text FROM message_attachments WHERE upload_id = ${id}`;
    expect(row!.alt_text).toBeNull();
  });
});
