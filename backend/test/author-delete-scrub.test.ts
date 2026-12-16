import { readdir, readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { attachUpload, createUpload, signIn } from "./groups-factories.ts";
import { openStoredExcerpt, openStoredMessage } from "./dm-crypto-helpers.ts";

/**
 * SLETTET ER SLETTET — OSO-696.
 *
 * The privacy policy says "når du sletter noget, er det væk". A delete used to
 * be `deleted_at` and nothing else: the words stayed in `body_raw`, in the
 * search index built over it, in every notification's excerpt, and the
 * attachments stayed linked. When the AUTHOR deletes, all of that goes in the
 * same transaction; the row stays as the placeholder the thread is built
 * around. A moderator removing somebody else's content keeps today's
 * behaviour — that is a record of what the moderators did.
 */

let app: FastifyInstance;

let author: SeededUser;
let member: SeededUser;
let moderator: SeededUser;
let peer: SeededUser;

let group: SeededGroup;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  author = await createUser({ name: "Forfatter" });
  member = await createUser({ name: "Medlem" });
  moderator = await createUser({ name: "Moderator" });
  peer = await createUser({ name: "Modtager" });

  group = await createGroup({ privacyLevel: "public_group", slug: uniq("slettet") });
  for (const [user, role] of [
    [author, "member"],
    [member, "member"],
    [moderator, "moderator"],
    [peer, "member"],
  ] as const) {
    await createMembership(user.id, group.id, { role });
  }
  for (const user of [author, member, moderator, peer]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

const send = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  user: SeededUser,
  payload?: Record<string, unknown>,
  extra: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: { cookie: cookies[user.id]!, ...CLIENT, ...extra },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

const get = (url: string, user: SeededUser) =>
  app.inject({ method: "GET", url, headers: { cookie: cookies[user.id]! } });

/**
 * A post carrying every derived copy of its words there is: a title, a
 * dismissed preview link, an attachment, a resolved mention, a poll with a
 * vote, and notifications that quote it.
 */
async function seedRichPost(authorId: number, parentId: number | null = null) {
  const body = parentId == null ? "Mit hemmelige opslag" : "Min hemmelige kommentar";
  const postId = await createPost({
    groupId: group.id,
    authorId,
    bodyRaw: body,
    parentId,
  });
  await admin`
    UPDATE posts
       SET title = ${parentId == null ? "Hemmelig overskrift" : null},
           dismissed_link_preview_url = 'https://example.org/hemmeligt'
     WHERE id = ${postId}`;
  const uploadId = await createUpload();
  await attachUpload(postId, uploadId);
  await admin`INSERT INTO post_mentions (post_id, user_id) VALUES (${postId}, ${member.id})`;
  const [poll] = await admin<{ id: number }[]>`
    INSERT INTO polls (post_id, name) VALUES (${postId}, 'poll') RETURNING id`;
  const [option] = await admin<{ id: number }[]>`
    INSERT INTO poll_options (poll_id, digest, html, position)
    VALUES (${poll!.id}, ${uniq("dg")}, 'Hemmelig svarmulighed', 0) RETURNING id`;
  await admin`
    INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
    VALUES (${poll!.id}, ${option!.id}, ${member.id})`;
  return { postId, uploadId, body };
}

async function seedNotification(input: {
  userId: number;
  type: number;
  rootPostId: number | null;
  postId: number | null;
  data: Record<string, unknown>;
}): Promise<number> {
  const [row] = await admin<{ id: number }[]>`
    INSERT INTO notifications (user_id, notification_type, group_id, root_post_id, post_id, data)
    VALUES (${input.userId}, ${input.type}, ${group.id}, ${input.rootPostId},
            ${input.postId}, ${admin.json(input.data as never)})
    RETURNING id`;
  return Number(row!.id);
}

async function notificationData(id: number): Promise<Record<string, unknown>> {
  const [row] = await admin<{ data: Record<string, unknown> }[]>`
    SELECT data FROM notifications WHERE id = ${id}`;
  return row!.data;
}

async function postRow(id: number) {
  const [row] = await admin<
    {
      body_raw: string;
      body_html: string;
      title: string | null;
      dismissed_link_preview_url: string | null;
      deleted_at: Date | null;
      deleted_by_id: string | null;
    }[]
  >`
    SELECT body_raw, body_html, title, dismissed_link_preview_url, deleted_at,
           deleted_by_id
      FROM posts WHERE id = ${id}`;
  // bigint arrives as a string; fifteen-digit ids (OSO-883) overflow `::int`.
  return { ...row!, deleted_by_id: row!.deleted_by_id == null ? null : Number(row!.deleted_by_id) };
}

async function derivedCounts(postId: number) {
  const [row] = await admin<{ attachments: number; mentions: number; polls: number }[]>`
    SELECT (SELECT count(*)::int FROM post_attachments WHERE post_id = ${postId}) AS attachments,
           (SELECT count(*)::int FROM post_mentions    WHERE post_id = ${postId}) AS mentions,
           (SELECT count(*)::int FROM polls            WHERE post_id = ${postId}) AS polls`;
  return row!;
}

describe("an author deleting their own post", () => {
  it("erases the words and every derived copy, and keeps the placeholder row", async () => {
    const { postId, uploadId } = await seedRichPost(author.id);
    const other = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "Står stadig" });

    const aboutIt = await seedNotification({
      userId: member.id,
      type: NOTIFICATION_TYPES.postCreated,
      rootPostId: postId,
      postId,
      data: { display_name: "Forfatter", excerpt: "Mit hemmelige opslag", topic_title: "Hemmelig overskrift" },
    });
    const aboutOther = await seedNotification({
      userId: member.id,
      type: NOTIFICATION_TYPES.postCreated,
      rootPostId: other,
      postId: other,
      data: { display_name: "Forfatter", excerpt: "Står stadig" },
    });

    const res = await send("DELETE", `/api/v1/posts/${postId}`, author);
    expect(res.statusCode).toBe(204);

    const row = await postRow(postId);
    expect(row.deleted_at).not.toBeNull();
    expect(row.deleted_by_id).toBe(author.id);
    expect(row).toMatchObject({
      body_raw: "",
      body_html: "",
      title: null,
      dismissed_link_preview_url: null,
    });
    expect(await derivedCounts(postId)).toEqual({ attachments: 0, mentions: 0, polls: 0 });

    // Unlinked, not destroyed: the file may be shared (sha1) and reaping it is
    // not this delete's business.
    const upload = await admin`SELECT 1 FROM uploads WHERE id = ${uploadId}`;
    expect(upload).toHaveLength(1);

    const scrubbed = await notificationData(aboutIt);
    expect(scrubbed).not.toHaveProperty("excerpt");
    expect(scrubbed).not.toHaveProperty("topic_title");
    expect(scrubbed.display_name).toBe("Forfatter");

    // Somebody else's copy of somebody else's words is not touched.
    expect((await notificationData(aboutOther)).excerpt).toBe("Står stadig");
    expect((await postRow(other)).body_raw).toBe("Står stadig");
  });

  it("drops the root's title from notifications about the comments under it", async () => {
    const root = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "Rod" });
    await admin`UPDATE posts SET title = 'Rodens overskrift' WHERE id = ${root}`;
    const comment = await createPost({
      groupId: group.id,
      authorId: member.id,
      bodyRaw: "En kommentar",
      parentId: root,
    });
    const reply = await seedNotification({
      userId: author.id,
      type: NOTIFICATION_TYPES.reply,
      rootPostId: root,
      postId: comment,
      data: { excerpt: "En kommentar", topic_title: "Rodens overskrift" },
    });

    expect((await send("DELETE", `/api/v1/posts/${root}`, author)).statusCode).toBe(204);

    // The comment is the MEMBER's words and survives; the title was the author's.
    expect(await notificationData(reply)).toEqual({ excerpt: "En kommentar" });
  });

  it("erases a comment and still leaves a tombstone for the reply under it", async () => {
    const root = await createPost({ groupId: group.id, authorId: member.id, bodyRaw: "Traaden" });
    const { postId: comment } = await seedRichPost(author.id, root);
    const answer = await createPost({
      groupId: group.id,
      authorId: member.id,
      bodyRaw: "Et svar",
      parentId: comment,
    });
    const replyToRoot = await seedNotification({
      userId: member.id,
      type: NOTIFICATION_TYPES.reply,
      rootPostId: root,
      postId: comment,
      data: { excerpt: "Min hemmelige kommentar" },
    });

    expect((await send("DELETE", `/api/v1/posts/${comment}`, author)).statusCode).toBe(204);

    expect((await postRow(comment)).body_raw).toBe("");
    expect(await derivedCounts(comment)).toEqual({ attachments: 0, mentions: 0, polls: 0 });
    expect(await notificationData(replyToRoot)).not.toHaveProperty("excerpt");

    const thread = await get(`/api/v1/posts/${root}/comments`, member);
    expect(thread.statusCode).toBe(200);
    const items = thread.json().data as { id: number; state: string; bodyHtml: string }[];
    expect(items.find((c) => c.id === comment)).toMatchObject({ state: "removed", bodyHtml: "" });
    expect(items.find((c) => c.id === answer)?.state).toBe("comment");
  });
});

describe("a moderator deleting somebody else's post", () => {
  it("keeps today's behaviour — the words stay behind the deletion", async () => {
    const { postId, body } = await seedRichPost(author.id);
    const aboutIt = await seedNotification({
      userId: member.id,
      type: NOTIFICATION_TYPES.postCreated,
      rootPostId: postId,
      postId,
      data: { excerpt: body, topic_title: "Hemmelig overskrift" },
    });

    expect((await send("DELETE", `/api/v1/posts/${postId}`, moderator)).statusCode).toBe(204);

    const row = await postRow(postId);
    expect(row.deleted_by_id).toBe(moderator.id);
    expect(row.body_raw).toBe(body);
    expect(row.title).toBe("Hemmelig overskrift");
    expect(await derivedCounts(postId)).toEqual({ attachments: 1, mentions: 1, polls: 1 });
    expect(await notificationData(aboutIt)).toMatchObject({
      excerpt: body,
      topic_title: "Hemmelig overskrift",
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Direct messages                                                            */
/* -------------------------------------------------------------------------- */

let keyCounter = 0;
const key = () => ({ "idempotency-key": `oso-696-${++keyCounter}-${uniq("k")}` });

/** A conversation `peer` has accepted, so a message to them carries an excerpt. */
async function openConversation(): Promise<number> {
  const started = await send(
    "POST",
    "/api/v1/conversations",
    author,
    { recipientUserIds: [peer.id], bodyMarkdown: "Hej" },
    key(),
  );
  expect(started.statusCode).toBe(201);
  const conversationId = started.json().data.id as number;
  const answered = await send(
    "POST",
    `/api/v1/conversations/${conversationId}/messages`,
    peer,
    { bodyMarkdown: "Hej selv" },
    key(),
  );
  expect(answered.statusCode).toBe(201);
  return conversationId;
}

async function sendAs(user: SeededUser, conversationId: number, text: string, uploadId?: number) {
  const res = await send(
    "POST",
    `/api/v1/conversations/${conversationId}/messages`,
    user,
    { bodyMarkdown: text, ...(uploadId ? { attachments: [{ uploadId }] } : {}) },
    key(),
  );
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

async function dmNotifications(userId: number, conversationId: number) {
  const rows = await admin<{ id: string; data: Record<string, unknown> }[]>`
    SELECT id, data FROM notifications
     WHERE user_id = ${userId}
       AND notification_type = ${NOTIFICATION_TYPES.directMessage}
       AND data->>'conversation_id' = ${String(conversationId)}
     ORDER BY id`;
  return rows.map((row) => ({ ...row, id: Number(row.id) }));
}

async function messageRow(id: number) {
  const [row] = await admin<{ body_raw: string | null; body_html: string | null; deleted_at: Date | null }[]>`
    SELECT body_raw, body_html, deleted_at FROM messages WHERE id = ${id}`;
  return row!;
}

describe("an author deleting their own message", () => {
  it("erases the words, unlinks the attachment and scrubs the recipient's notification", async () => {
    const conversationId = await openConversation();
    const kept = await sendAs(author, conversationId, "Den her bliver");
    const uploadId = await createUpload();
    await admin`
      UPDATE uploads SET user_id = ${author.id}, scope_type = 'conversation',
                         scope_id = ${conversationId}, content_type = 'image/jpeg'
       WHERE id = ${uploadId}`;
    const gone = await sendAs(author, conversationId, "Den her fortryder jeg", uploadId);

    const before = await dmNotifications(peer.id, conversationId);
    const aboutGone = before.find((n) => n.data.message_id === gone);
    expect(await openStoredExcerpt(aboutGone!.id)).toBe("Den her fortryder jeg");

    expect((await send("DELETE", `/api/v1/messages/${gone}`, author)).statusCode).toBe(204);

    const row = await messageRow(gone);
    expect(row.deleted_at).not.toBeNull();
    expect(row).toMatchObject({ body_raw: "", body_html: "" });
    const attachments = await admin`SELECT 1 FROM message_attachments WHERE message_id = ${gone}`;
    expect(attachments).toHaveLength(0);

    const after = await dmNotifications(peer.id, conversationId);
    expect(after.find((n) => n.id === aboutGone!.id)!.data).not.toHaveProperty("excerpt");
    expect(await openStoredExcerpt(after.find((n) => n.data.message_id === kept)!.id)).toBe("Den her bliver");
    expect((await openStoredMessage(kept)).bodyRaw).toBe("Den her bliver");
  });

  /**
   * A notification written before `message_id` was added names no message,
   * and its excerpt is sealed now — it cannot be matched by what it quotes.
   * So it loses its excerpt whenever its author deletes ANY message in that
   * conversation (drizzle/0093). The DM backfill stamps `message_id` on the
   * old rows it can identify, which keeps this arm small.
   */
  it("scrubs every unnamed notification from that author in that conversation", async () => {
    const conversationId = await openConversation();
    const gone = await sendAs(author, conversationId, "Gammel besked");
    const kept = await sendAs(author, conversationId, "Anden gammel besked");
    await admin`
      UPDATE notifications SET data = data - 'message_id'
       WHERE user_id = ${peer.id}
         AND notification_type = ${NOTIFICATION_TYPES.directMessage}
         AND data->>'conversation_id' = ${String(conversationId)}`;

    expect((await send("DELETE", `/api/v1/messages/${gone}`, author)).statusCode).toBe(204);

    // Every row here is peer's, from author — including the gated first one.
    for (const n of await dmNotifications(peer.id, conversationId)) {
      expect(n.data).not.toHaveProperty("excerpt");
    }
    expect((await openStoredMessage(kept)).bodyRaw).toBe("Anden gammel besked");
  });

  /**
   * review of archive PR 395: an edit (OSO-607) rewrites the body and not the
   * recipient's notification, so the excerpt the delete computes quotes the
   * EDITED words and matches nothing — and the notification keeps the words
   * the author first edited away and then deleted. An edited message cannot
   * be matched by what it quotes, so it takes every unnamed excerpt from that
   * author in that conversation with it; a bell row losing its preview is the
   * cheap side of that trade.
   */
  it("scrubs an old notification even when the message was edited before it was deleted", async () => {
    const conversationId = await openConversation();
    const gone = await sendAs(author, conversationId, "Det her skulle jeg ikke have skrevet");
    await admin`
      UPDATE notifications SET data = data - 'message_id'
       WHERE user_id = ${peer.id}
         AND notification_type = ${NOTIFICATION_TYPES.directMessage}
         AND data->>'conversation_id' = ${String(conversationId)}`;
    const edited = await send("PATCH", `/api/v1/messages/${gone}`, author, { bodyMarkdown: "slettet" });
    expect(edited.statusCode).toBe(200);

    expect((await send("DELETE", `/api/v1/messages/${gone}`, author)).statusCode).toBe(204);

    // Sealed excerpts never equal the words, so "does not contain them" would
    // pass whatever happened: assert the excerpt itself is gone.
    for (const n of await dmNotifications(peer.id, conversationId)) {
      expect(n.data).not.toHaveProperty("excerpt");
    }
  });
  /**
   * OSO-950: a reaction's push quotes the message it is on, so the AUTHOR's
   * notification about it carries the words too. Its actor is the reactor, not
   * the author — 0086 is what lets the scrub find it, and 0093 keeps that in
   * the one-argument scrub. The quote is SEALED like any excerpt: what is
   * stored is not the words, and what opens is.
   */
  it("scrubs the quote from the author's reaction notification", async () => {
    const conversationId = await openConversation();
    const gone = await sendAs(author, conversationId, "Det her citeres i en reaktion");
    const reacted = await send("PUT", `/api/v1/messages/${gone}/reactions/${encodeURIComponent("👍")}`, peer);
    expect(reacted.statusCode).toBe(200);

    const reaction = (await dmNotifications(author.id, conversationId)).find((n) => n.data.reaction === "👍");
    expect(reaction?.data.excerpt).toMatch(/^dm1\./);
    expect(await openStoredExcerpt(reaction!.id)).toBe("Det her citeres i en reaktion");

    expect((await send("DELETE", `/api/v1/messages/${gone}`, author)).statusCode).toBe(204);

    const after = (await dmNotifications(author.id, conversationId)).find((n) => n.id === reaction!.id);
    expect(after!.data).not.toHaveProperty("excerpt");
  });
});

/* -------------------------------------------------------------------------- */
/* The backfill                                                               */
/* -------------------------------------------------------------------------- */

/**
 * `drizzle/0053` scrubs what was deleted before the fix — the rows whose
 * deleter can be told apart as their author, and only those. Run statement by
 * statement over rows in the state the old write path left, exactly as the
 * migrator will against production.
 */
describe("drizzle/0053 — the backfill", () => {
  async function runMigration(): Promise<void> {
    // 0062 re-creates both scrub functions (OSO-777, `body_blocks`), 0086
    // re-creates the message scrub (OSO-950, reaction quotes), and 0093 turns
    // the two-argument message scrub into a wrapper (DM encryption); 0093 also
    // re-creates `app_delete_account`, and 0109 (OSO-1143, filed documents) is
    // the newest definition of it and of the post scrub. Re-running 0053 alone
    // would leave its OLDER definitions in the database every later test file
    // shares, so the later four run after it, in order, to put the chain's end
    // back — without 0109, `account-deletion.test.ts` failed whenever it ran
    // after this file.
    for (const name of [
      "0053_scrub_on_author_delete.sql",
      "0062_body_blocks.sql",
      "0086_dm_reaction_quote_scrub.sql",
      "0093_dm_scrub_by_id.sql",
      "0109_account_deletion_filed_files.sql",
    ]) {
      const file = new URL(`../drizzle/${name}`, import.meta.url);
      for (const statement of (await readFile(file, "utf8")).split("--> statement-breakpoint")) {
        await admin.unsafe(statement);
      }
    }
    // `app_delete_account` was redefined after 0109 (0122, then 0186's staff
    // guard), so its newest definition is put back on its own: re-running
    // those whole files would create their tables a second time.
    await admin.unsafe(await newestDefinition("app_delete_account"));
  }

  /** The last `CREATE OR REPLACE FUNCTION <name>` statement in the migration chain. */
  async function newestDefinition(fn: string): Promise<string> {
    const folder = new URL("../drizzle/", import.meta.url);
    const files = (await readdir(folder)).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort().reverse();
    for (const name of files) {
      const statements = (await readFile(new URL(name, folder), "utf8")).split("--> statement-breakpoint");
      const found = statements.filter((s) => s.includes(`CREATE OR REPLACE FUNCTION ${fn}(`));
      if (found.length > 0) return found[found.length - 1]!;
    }
    throw new Error(`no migration defines ${fn}`);
  }

  it("scrubs author-deleted posts and leaves moderator and unknown deletions alone", async () => {
    const byAuthor = await seedRichPost(author.id);
    const byModerator = await seedRichPost(author.id);
    const byNobody = await seedRichPost(author.id);
    const live = await seedRichPost(author.id);
    await admin`UPDATE posts SET deleted_at = now(), deleted_by_id = author_id WHERE id = ${byAuthor.postId}`;
    await admin`UPDATE posts SET deleted_at = now(), deleted_by_id = ${moderator.id} WHERE id = ${byModerator.postId}`;
    // Imported from Discourse with no deleter recorded: could have been anyone.
    await admin`UPDATE posts SET deleted_at = now(), deleted_by_id = NULL WHERE id = ${byNobody.postId}`;
    const aboutIt = await seedNotification({
      userId: member.id,
      type: NOTIFICATION_TYPES.reaction,
      rootPostId: byAuthor.postId,
      postId: byAuthor.postId,
      data: { excerpt: byAuthor.body, topic_title: "Hemmelig overskrift", reaction: "👍" },
    });

    await runMigration();

    expect((await postRow(byAuthor.postId)).body_raw).toBe("");
    expect((await postRow(byAuthor.postId)).title).toBeNull();
    expect(await derivedCounts(byAuthor.postId)).toEqual({ attachments: 0, mentions: 0, polls: 0 });
    expect(await notificationData(aboutIt)).toEqual({ reaction: "👍" });

    for (const untouched of [byModerator, byNobody, live]) {
      expect((await postRow(untouched.postId)).body_raw).toBe(untouched.body);
      expect(await derivedCounts(untouched.postId)).toEqual({ attachments: 1, mentions: 1, polls: 1 });
    }
  });

  it("scrubs messages deleted since DMs could be deleted, and not the imported ones", async () => {
    const conversationId = await openConversation();
    const recent = await sendAs(author, conversationId, "Slettet i Theta");
    const imported = await sendAs(author, conversationId, "Slettet i Discourse");
    await admin`UPDATE messages SET deleted_at = now() WHERE id = ${recent}`;
    await admin`UPDATE messages SET deleted_at = '2026-05-01T12:00:00Z' WHERE id = ${imported}`;

    await runMigration();

    expect((await messageRow(recent)).body_raw).toBe("");
    // Sealed at rest (DM encryption) — read back the way the app reads it.
    expect((await openStoredMessage(imported)).bodyRaw).toBe("Slettet i Discourse");
  });
});
