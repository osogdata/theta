import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  conversationParticipants,
  conversations,
  memberships,
  messageAttachments,
  messages,
  messengerImportAuthors,
  messengerImportItems,
  messengerImportMedia,
  messengerImports,
  uploads,
  users,
  type StagedMedia,
  type StagedReaction,
} from "../db/schema/index.ts";
import type { Block } from "../lib/body-blocks.ts";
import { sealMessageBody } from "../modules/dms/sealed.ts";
import { isUniqueViolation } from "../lib/pg-errors.ts";
import type { DataContext } from "./context.ts";
import type { UserRef } from "./dms.ts";

/**
 * THE MESSENGER IMPORT REPOSITORY — OSO-1016, the `messenger_import` group
 * experiment. Everything a viewer does runs under RLS, which admits the
 * group's admins and staff to an import and nobody else (drizzle/0097); the
 * moves that cross other people's rows — seating a group's members, claiming
 * a name, re-mapping one, undo — are SECURITY DEFINER functions there that
 * re-check who is asking. The `ForJob` half below is the commit job's, on the
 * system connection.
 */

export type ImportStatus = "draft" | "committing" | "done" | "failed" | "undone";
export type ImportSource = "facebook" | "messenger_e2ee";

export interface ImportRow {
  id: number;
  groupId: number;
  conversationId: number;
  createdById: number | null;
  status: ImportStatus;
  source: ImportSource;
  threadKey: string;
  title: string;
  messageCount: number;
  mediaCount: number;
  mediaBytes: number;
  error: string | null;
  committedAt: Date | null;
  undoneAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface StagedItem {
  idx: number;
  authorName: string;
  sentAt: Date;
  body: string | null;
  media: StagedMedia[];
  reactions: StagedReaction[];
}

const importColumns = {
  id: messengerImports.id,
  groupId: messengerImports.groupId,
  conversationId: messengerImports.conversationId,
  createdById: messengerImports.createdById,
  status: sql<ImportStatus>`${messengerImports.status}`,
  source: sql<ImportSource>`${messengerImports.source}`,
  threadKey: messengerImports.threadKey,
  title: messengerImports.title,
  messageCount: messengerImports.messageCount,
  mediaCount: messengerImports.mediaCount,
  mediaBytes: messengerImports.mediaBytes,
  error: messengerImports.error,
  committedAt: messengerImports.committedAt,
  undoneAt: messengerImports.undoneAt,
  expiresAt: messengerImports.expiresAt,
  createdAt: messengerImports.createdAt,
};

/* ------------------------------------------------------------ the chat */

/**
 * Messages a reader would see — not deleted. THE SEED RULE reads this rather
 * than `message_count`, which is the `seq` counter and never goes back down:
 * after an undo the chat is empty again and may be seeded again.
 */
/* --------------------------------------------------------- the import */

export async function latestImport(ctx: DataContext, groupId: number): Promise<ImportRow | null> {
  const [row] = await ctx.tx
    .select(importColumns)
    .from(messengerImports)
    .where(eq(messengerImports.groupId, groupId))
    .orderBy(desc(messengerImports.createdAt))
    .limit(1);
  return row ?? null;
}

export async function findImport(ctx: DataContext, id: number): Promise<ImportRow | null> {
  const [row] = await ctx.tx
    .select(importColumns)
    .from(messengerImports)
    .where(eq(messengerImports.id, id))
    .limit(1);
  return row ?? null;
}

/**
 * A new draft, or `null` when another admin's import won the race for the chat
 * (`messenger_imports_live_key`) — the caller's 409, not a 500. The insert runs
 * in a savepoint so the losing statement does not abort the request's
 * transaction: postgres.js's own (`tx.transaction`), not a raw `SAVEPOINT`
 * statement, which left postgres.js failing the commit with the caught error
 * (OSO-1484).
 */
export async function createImport(
  ctx: DataContext,
  input: {
    groupId: number;
    conversationId: number;
    createdById: number;
    source: ImportSource;
    threadKey: string;
    title: string;
    messageCount: number;
    authors: { name: string; userId: number | null }[];
  },
): Promise<number | null> {
  let row: { id: number } | undefined;
  try {
    [row] = await ctx.tx.transaction((tx) =>
      tx
        .insert(messengerImports)
        .values({
          groupId: input.groupId,
          conversationId: input.conversationId,
          createdById: input.createdById,
          source: input.source,
          threadKey: input.threadKey,
          title: input.title,
          messageCount: input.messageCount,
        })
        .returning({ id: messengerImports.id }),
    );
  } catch (error) {
    if (!isUniqueViolation(error, "messenger_imports_live_key")) throw error;
    return null;
  }
  await ctx.tx
    .insert(messengerImportAuthors)
    .values(input.authors.map((a) => ({ importId: row!.id, name: a.name, userId: a.userId })));
  return row!.id;
}

/** Staged messages, by position. Idempotent: a re-sent batch overwrites itself. */
/**
 * A draft the admin is still sending lives a week from its LAST send, not its
 * first: an upload spread over several evenings — which resuming exists for —
 * must not be purged under them on day eight (`deleteExpiredDraftsForJob`).
 */
async function extendDraft(ctx: DataContext, importId: number): Promise<void> {
  await ctx.tx
    .update(messengerImports)
    .set({ expiresAt: sql`now() + interval '7 days'` })
    .where(and(eq(messengerImports.id, importId), eq(messengerImports.status, "draft")));
}

export async function upsertItems(
  ctx: DataContext,
  importId: number,
  items: StagedItem[],
): Promise<void> {
  if (items.length === 0) return;
  await extendDraft(ctx, importId);
  await ctx.tx
    .insert(messengerImportItems)
    .values(items.map((i) => ({ importId, ...i })))
    .onConflictDoUpdate({
      target: [messengerImportItems.importId, messengerImportItems.idx],
      set: {
        authorName: sql`excluded.author_name`,
        sentAt: sql`excluded.sent_at`,
        body: sql`excluded.body`,
        media: sql`excluded.media`,
        reactions: sql`excluded.reactions`,
      },
    });
}

/** The draft's names — what a batch's senders and actors are checked against. */
export async function authorNamesOf(ctx: DataContext, importId: number): Promise<string[]> {
  const rows = await ctx.tx
    .select({ name: messengerImportAuthors.name })
    .from(messengerImportAuthors)
    .where(eq(messengerImportAuthors.importId, importId));
  return rows.map((r) => r.name);
}

/** How many messages are staged — the items route's answer, without `importProgress`'s media scans. */
export async function itemCountOf(ctx: DataContext, importId: number): Promise<number> {
  const [row] = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(messengerImportItems)
    .where(eq(messengerImportItems.importId, importId));
  return row?.n ?? 0;
}

/** How many messages an import actually put in the chat (empty ones are left out). */
export async function importedMessageCount(ctx: DataContext, importId: number): Promise<number> {
  const [row] = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.importId, importId), sql`${messages.deletedAt} IS NULL`));
  return row?.n ?? 0;
}

export interface ImportProgress {
  itemCount: number;
  uploadedPaths: string[];
  /** Each registered file's size, by export path — the cap is checked against it. */
  sizes: Map<string, number>;
  mediaBytes: number;
  /** Uploaded files still being transcoded — a commit waits for them. */
  processingCount: number;
  /** The files the staged messages carry — what a complete upload has. */
  fileCount: number;
}

export async function importProgress(ctx: DataContext, importId: number): Promise<ImportProgress> {
  const [counts] = await ctx.tx
    .select({ itemCount: sql<number>`count(*)::int` })
    .from(messengerImportItems)
    .where(eq(messengerImportItems.importId, importId));
  // A file no staged message carries any more (its kind was unticked on a
  // later send) is still REMEMBERED — ticking it again must not upload it
  // again — but it neither counts against the cap nor holds up a commit.
  //
  // The carried paths are collected ONCE and joined on. A per-file EXISTS over
  // the items' jsonb was a scan of every message per file: 1.4 s at 700 files
  // of a 4,731-message thread, twice per registration, and growing — the
  // upload crawled. This is ~20 ms.
  const media = (await ctx.tx.execute(sql`
    WITH referenced AS MATERIALIZED (
      SELECT DISTINCT e->>'path' AS path
        FROM messenger_import_items it, jsonb_array_elements(it.media) e
       WHERE it.import_id = ${importId}
    )
    SELECT m.path, u.filesize, u.status, (r.path IS NOT NULL) AS used
      FROM messenger_import_media m
      JOIN uploads u ON u.id = m.upload_id
      LEFT JOIN referenced r ON r.path = m.path
     WHERE m.import_id = ${importId}
     ORDER BY m.path`)) as unknown as { path: string; filesize: string | number; status: string; used: boolean }[];
  const [carried] = (await ctx.tx.execute(sql`
    SELECT count(DISTINCT e->>'path') AS n
      FROM messenger_import_items it, jsonb_array_elements(it.media) e
     WHERE it.import_id = ${importId}`)) as unknown as { n: string | number }[];
  const used = media.filter((m) => m.used);
  return {
    itemCount: counts?.itemCount ?? 0,
    uploadedPaths: media.map((m) => m.path),
    sizes: new Map(used.map((m) => [m.path, Number(m.filesize)])),
    mediaBytes: used.reduce((sum, m) => sum + Number(m.filesize), 0),
    processingCount: used.filter((m) => m.status === "processing").length,
    fileCount: Number(carried?.n ?? 0),
  };
}

/** Is `path` a file one of the staged messages actually carries? */
export async function itemsReferencePath(
  ctx: DataContext,
  importId: number,
  path: string,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(messengerImportItems)
    .where(
      and(
        eq(messengerImportItems.importId, importId),
        sql`${messengerImportItems.media} @> ${JSON.stringify([{ path }])}::jsonb`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** The viewer's own upload, with what a media registration checks against. */
export async function ownUpload(
  ctx: DataContext,
  uploadId: number,
): Promise<{ scopeType: string; scopeId: number | null; filesize: number; status: string } | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const [row] = await ctx.tx
    .select({
      scopeType: uploads.scopeType,
      scopeId: uploads.scopeId,
      filesize: uploads.filesize,
      status: uploads.status,
    })
    .from(uploads)
    .where(and(eq(uploads.id, uploadId), eq(uploads.userId, viewer)))
    .limit(1);
  return row ?? null;
}

export async function addMedia(
  ctx: DataContext,
  importId: number,
  path: string,
  uploadId: number,
): Promise<void> {
  await extendDraft(ctx, importId);
  await ctx.tx
    .insert(messengerImportMedia)
    .values({ importId, path, uploadId })
    .onConflictDoUpdate({
      target: [messengerImportMedia.importId, messengerImportMedia.path],
      set: { uploadId },
    });
}

export interface AuthorRow {
  id: number;
  name: string;
  user: UserRef | null;
  messageCount: number;
  claimedAt: Date | null;
  /** The live link's derivation inputs, or `null` when the name has none. */
  claim: { nonce: number; kid: string } | null;
}

export async function authorsOf(ctx: DataContext, importId: number): Promise<AuthorRow[]> {
  const rows = await ctx.tx
    .select({
      id: messengerImportAuthors.id,
      name: messengerImportAuthors.name,
      userId: messengerImportAuthors.userId,
      userName: users.name,
      avatarUploadId: users.avatarUploadId,
      isBot: users.isBot,
      nameVerified: users.nameVerified,
      claimedAt: messengerImportAuthors.claimedAt,
      claimTokenHash: messengerImportAuthors.claimTokenHash,
      claimNonce: messengerImportAuthors.claimNonce,
      claimKid: messengerImportAuthors.claimKid,
      messageCount: sql<number>`(
        SELECT count(*)::int FROM messenger_import_items it
         WHERE it.import_id = ${messengerImportAuthors.importId}
           AND it.author_name = ${messengerImportAuthors.name}
      )`,
    })
    .from(messengerImportAuthors)
    .leftJoin(users, eq(users.id, messengerImportAuthors.userId))
    .where(eq(messengerImportAuthors.importId, importId))
    .orderBy(messengerImportAuthors.name);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    user:
      r.userId == null
        ? null
        : { id: r.userId, name: r.userName, avatarUploadId: r.avatarUploadId, isBot: r.isBot ?? false, nameVerified: r.nameVerified ?? false },
    messageCount: r.messageCount,
    claimedAt: r.claimedAt,
    claim:
      r.claimTokenHash != null && r.claimKid != null && r.claimedAt == null
        ? { nonce: r.claimNonce, kid: r.claimKid }
        : null,
  }));
}

export async function findAuthor(
  ctx: DataContext,
  authorId: number,
): Promise<{ id: number; importId: number; userId: number | null } | null> {
  const [row] = await ctx.tx
    .select({
      id: messengerImportAuthors.id,
      importId: messengerImportAuthors.importId,
      userId: messengerImportAuthors.userId,
    })
    .from(messengerImportAuthors)
    .where(eq(messengerImportAuthors.id, authorId))
    .limit(1);
  return row ?? null;
}

/** A draft's mapping: no messages exist yet, so it is only the row. */
export async function setDraftAuthorUser(
  ctx: DataContext,
  authorId: number,
  userId: number | null,
): Promise<void> {
  await ctx.tx
    .update(messengerImportAuthors)
    .set({ userId, updatedAt: new Date() })
    .where(eq(messengerImportAuthors.id, authorId));
}

/** A committed import's mapping — `app_messenger_remap` (0097) moves the messages too. */
export async function remapAuthor(
  ctx: DataContext,
  authorId: number,
  userId: number | null,
): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_messenger_remap(${authorId}, ${userId})`);
}

/**
 * A NEW link for a name, never the old one: the nonce moves first, and the
 * caller derives the token from the nonce it gets back (`mint`). Any earlier
 * link for the name stops resolving, and a name that was claimed can be
 * claimed again — by whoever the admin now sends the new link to.
 */
export async function issueClaimToken(
  ctx: DataContext,
  authorId: number,
  mint: (nonce: number) => { hash: string; kid: string },
): Promise<void> {
  const [row] = await ctx.tx
    .update(messengerImportAuthors)
    .set({ claimNonce: sql`${messengerImportAuthors.claimNonce} + 1`, claimedAt: null, updatedAt: new Date() })
    .where(eq(messengerImportAuthors.id, authorId))
    .returning({ nonce: messengerImportAuthors.claimNonce });
  if (!row) return;
  const { hash, kid } = mint(row.nonce);
  await ctx.tx
    .update(messengerImportAuthors)
    .set({ claimTokenHash: hash, claimKid: kid })
    .where(eq(messengerImportAuthors.id, authorId));
}

/** The name is somebody now: its link stops resolving. */
export async function revokeClaimToken(ctx: DataContext, authorId: number): Promise<void> {
  await ctx.tx
    .update(messengerImportAuthors)
    .set({ claimTokenHash: null, claimKid: null, updatedAt: new Date() })
    .where(eq(messengerImportAuthors.id, authorId));
}

export async function isActiveMember(
  ctx: DataContext,
  groupId: number,
  userId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(memberships)
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** draft → committing, once. `false` when it was not a draft any more. */
export async function markCommitting(ctx: DataContext, importId: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(messengerImports)
    .set({ status: "committing", error: null, updatedAt: new Date() })
    .where(and(eq(messengerImports.id, importId), eq(messengerImports.status, "draft")))
    .returning({ id: messengerImports.id });
  return rows.length > 0;
}

/** The job could not be enqueued: back to a draft the admin can commit again. */
export async function revertCommitting(ctx: DataContext, importId: number): Promise<void> {
  await ctx.tx
    .update(messengerImports)
    .set({ status: "draft", updatedAt: new Date() })
    .where(and(eq(messengerImports.id, importId), eq(messengerImports.status, "committing")));
}

/** Throw a draft (or a failed commit) away. Its files are left to the reaper. */
export async function discardImport(ctx: DataContext, importId: number): Promise<boolean> {
  const rows = await ctx.tx
    .delete(messengerImports)
    .where(
      and(
        eq(messengerImports.id, importId),
        inArray(messengerImports.status, ["draft", "failed"]),
      ),
    )
    .returning({ id: messengerImports.id });
  return rows.length > 0;
}

/** Remove exactly the imported messages — `app_messenger_import_undo` (0097). */
export async function undoImport(ctx: DataContext, importId: number): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_messenger_import_undo(${importId})`);
}

/* ------------------------------------------------------- claim links */

export interface ClaimInfo {
  groupId: number;
  groupName: string;
  authorName: string;
  messageCount: number;
}

export async function claimInfo(ctx: DataContext, tokenHash: string): Promise<ClaimInfo | null> {
  const rows = (await ctx.tx.execute(
    sql`SELECT group_id, group_name, author_name, message_count
          FROM app_messenger_claim_info(${tokenHash})`,
  )) as unknown as {
    group_id: string | number;
    group_name: string;
    author_name: string;
    message_count: string | number;
  }[];
  const r = rows[0];
  return r
    ? {
        groupId: Number(r.group_id),
        groupName: r.group_name,
        authorName: r.author_name,
        messageCount: Number(r.message_count),
      }
    : null;
}

/** The viewer becomes the name — `app_messenger_claim` (0097). Answers the group. */
export async function claim(ctx: DataContext, tokenHash: string): Promise<number> {
  const rows = await ctx.tx.execute(sql`SELECT app_messenger_claim(${tokenHash}) AS group_id`);
  return Number((rows as unknown as { group_id: string | number }[])[0]!.group_id);
}

/* ------------------------------------------- the commit job (system) */

export async function importForJob(ctx: DataContext, importId: number): Promise<ImportRow | null> {
  const [row] = await ctx.tx
    .select(importColumns)
    .from(messengerImports)
    .where(eq(messengerImports.id, importId))
    .for("update");
  return row ?? null;
}

/**
 * The chat, locked: a message written while the import lands must wait for it
 * (sending one bumps `message_count` on this row). NO KEY UPDATE, not UPDATE:
 * a seat insert — somebody joining the group meanwhile — only takes KEY SHARE
 * on this row through its foreign key, and must not wait out the whole commit.
 */
export async function chatForJob(
  ctx: DataContext,
  conversationId: number,
): Promise<{ messageCount: number } | null> {
  const [row] = await ctx.tx
    .select({ messageCount: conversations.messageCount })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .for("no key update");
  return row ?? null;
}

export async function itemsForJob(ctx: DataContext, importId: number): Promise<StagedItem[]> {
  return ctx.tx
    .select({
      idx: messengerImportItems.idx,
      authorName: messengerImportItems.authorName,
      sentAt: messengerImportItems.sentAt,
      body: messengerImportItems.body,
      media: messengerImportItems.media,
      reactions: messengerImportItems.reactions,
    })
    .from(messengerImportItems)
    .where(eq(messengerImportItems.importId, importId))
    .orderBy(messengerImportItems.sentAt, messengerImportItems.idx);
}

export interface JobMedia {
  uploadId: number;
  extension: string | null;
  contentType: string | null;
  filesize: number;
}

/** Path → upload, READY ones only: a failed transcode is a message without its file. */
export async function readyMediaForJob(
  ctx: DataContext,
  importId: number,
): Promise<Map<string, JobMedia>> {
  const rows = await ctx.tx
    .select({
      path: messengerImportMedia.path,
      uploadId: uploads.id,
      extension: uploads.extension,
      contentType: uploads.contentType,
      filesize: uploads.filesize,
    })
    .from(messengerImportMedia)
    .innerJoin(uploads, eq(uploads.id, messengerImportMedia.uploadId))
    .where(and(eq(messengerImportMedia.importId, importId), eq(uploads.status, "ready")));
  return new Map(rows.map((r) => [r.path, r]));
}

/** Which of these ids are already some message's — see the id allocation in the job. */
export async function takenMessageIdsForJob(ctx: DataContext, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await ctx.tx
    .select({ id: messages.id })
    .from(messages)
    .where(inArray(messages.id, ids));
  return new Set(rows.map((r) => r.id));
}

export interface ImportedMessage {
  id: number;
  seq: number;
  sentAt: Date;
  authorName: string;
  bodyRaw: string;
  bodyHtml: string;
  bodyBlocks: Block[];
  attachments: { uploadId: number; kind: "image" | "video" | "audio" | "file" }[];
  idx: number;
}

/**
 * One batch of imported messages: the rows, their attachments, and the staged
 * items pointed at what they became. AUTHORLESS — `app_messenger_reassign`
 * gives the mapped names their author afterwards, the one code path that also
 * moves reactions.
 */
export async function insertImportedForJob(
  ctx: DataContext,
  imp: { id: number; conversationId: number },
  rows: ImportedMessage[],
  /** The chat's key: every body is sealed, as `insertMessage` seals (DM spec §2). */
  key: Buffer,
): Promise<void> {
  if (rows.length === 0) return;
  await ctx.tx.insert(messages).values(
    rows.map((m) => ({
      id: m.id,
      conversationId: imp.conversationId,
      seq: m.seq,
      authorId: null,
      kind: "regular" as const,
      // Sealed exactly as an ordinary message is (DM spec §2): the id is the
      // message's own, so the AAD binds each body to its row.
      ...sealMessageBody(key, m.id, imp.conversationId, {
        bodyRaw: m.bodyRaw,
        bodyHtml: m.bodyHtml,
        bodyBlocks: m.bodyBlocks,
      }),
      publishedAt: m.sentAt,
      createdAt: m.sentAt,
      updatedAt: m.sentAt,
      importId: imp.id,
      importedAuthorName: m.authorName,
    })),
  );
  const attachments = rows.flatMap((m) =>
    m.attachments.map((a, position) => ({ messageId: m.id, uploadId: a.uploadId, position, kind: a.kind })),
  );
  if (attachments.length > 0) await ctx.tx.insert(messageAttachments).values(attachments);
  await ctx.tx.execute(sql`
    UPDATE messenger_import_items it SET message_id = v.message_id
      FROM (VALUES ${sql.join(
        rows.map((m) => sql`(${m.idx}::int, ${m.id}::bigint)`),
        sql`, `,
      )}) AS v(idx, message_id)
     WHERE it.import_id = ${imp.id} AND it.idx = v.idx`);
}

/**
 * `seq` IN ID ORDER, after history landed in a chat already written in. Unread
 * counts, the inbox's last message and the read marker all compare `seq`
 * (`data/dms.ts`), and the imported rows took theirs after the chat's own
 * though their ids — their moments — come before many of them.
 *
 * Two passes, because the (conversation_id, seq) index is checked row by row:
 * first every seq is lifted past `top` (the counter, at least the highest),
 * then numbered 1…n, below every lifted one. The counter is left where it is.
 */
export async function renumberChatForJob(ctx: DataContext, conversationId: number, top: number): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE messages SET seq = seq + ${top}::int WHERE conversation_id = ${conversationId}`);
  await ctx.tx.execute(sql`
    UPDATE messages m SET seq = o.n
      FROM (SELECT id, row_number() OVER (ORDER BY id)::int AS n
              FROM messages WHERE conversation_id = ${conversationId}) o
     WHERE m.id = o.id`);
}

export async function authorsForJob(
  ctx: DataContext,
  importId: number,
): Promise<{ id: number; userId: number | null }[]> {
  return ctx.tx
    .select({ id: messengerImportAuthors.id, userId: messengerImportAuthors.userId })
    .from(messengerImportAuthors)
    .where(eq(messengerImportAuthors.importId, importId));
}

/** A draft's mapping to somebody who left before the commit, undone (see the job). */
export async function unmapAuthorForJob(ctx: DataContext, authorId: number): Promise<void> {
  await ctx.tx
    .update(messengerImportAuthors)
    .set({ userId: null, updatedAt: new Date() })
    .where(eq(messengerImportAuthors.id, authorId));
}

export async function reassignForJob(
  ctx: DataContext,
  authorId: number,
  userId: number,
): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_messenger_reassign(${authorId}, ${userId})`);
}

/** The first link for an unmapped name, at commit (nonce 0). */
export async function setClaimTokenForJob(
  ctx: DataContext,
  authorId: number,
  claim: { hash: string; kid: string },
): Promise<void> {
  await ctx.tx
    .update(messengerImportAuthors)
    .set({ claimTokenHash: claim.hash, claimKid: claim.kid })
    .where(eq(messengerImportAuthors.id, authorId));
}

/**
 * The chat's counters and every seat's read marker, then the import itself.
 *
 * Every participant is READ UP TO THE LAST IMPORTED MESSAGE — no push, no
 * e-mail, no "30.000 ulæste" (spec decision 9: history is not news) — but the
 * chat still ARRIVES: `last_message_at` is the commit, not the thread's last
 * Messenger message (which may be years old and would file the chat at the
 * bottom of the inbox), and each seat's activity signal is up, so the row
 * reads unread until it is opened — the dot `markConversationUnread` raises.
 */
export async function finishImportForJob(
  ctx: DataContext,
  imp: { id: number; conversationId: number },
  last: { id: number; seq: number; sentAt: Date },
  media: { count: number; bytes: number },
): Promise<void> {
  await ctx.tx
    .update(conversations)
    .set({ messageCount: last.seq, lastMessageAt: new Date(), updatedAt: new Date() })
    .where(eq(conversations.id, imp.conversationId));
  await ctx.tx
    .update(conversationParticipants)
    // GREATEST: a seat that has read the chat's own messages past the last
    // imported one keeps its place.
    .set({
      lastReadMessageId: sql`GREATEST(${conversationParticipants.lastReadMessageId}, ${last.id}::bigint)`,
      hasUnseenActivity: true,
    })
    .where(eq(conversationParticipants.conversationId, imp.conversationId));
  // The staged TEXT is a message now, sealed in its own row, and nothing
  // after the commit reads it (claims and re-maps use the reactions and
  // `message_id`): kept, it would outlive a deleted or scrubbed message.
  await ctx.tx
    .update(messengerImportItems)
    .set({ body: null })
    .where(eq(messengerImportItems.importId, imp.id));
  await ctx.tx
    .update(messengerImports)
    .set({
      status: "done",
      committedAt: new Date(),
      mediaCount: media.count,
      mediaBytes: media.bytes,
      updatedAt: new Date(),
    })
    .where(eq(messengerImports.id, imp.id));
}

export async function failImportForJob(
  ctx: DataContext,
  importId: number,
  error: string,
): Promise<void> {
  await ctx.tx
    .update(messengerImports)
    .set({ status: "failed", error, updatedAt: new Date() })
    .where(and(eq(messengerImports.id, importId), eq(messengerImports.status, "committing")));
}

/**
 * The nightly purge: drafts nobody committed. Their files fall to the reaper.
 *
 * First it settles a commit that never finished — its job lost with a worker
 * that died, an hour and more ago — as `failed`, so the admin can discard it
 * and the chat is not held by a `committing` row forever. It is then purged
 * like any other failure once its draft expiry has passed.
 */
export async function deleteExpiredDraftsForJob(
  ctx: DataContext,
  now: Date,
  limit: number,
): Promise<number> {
  await ctx.tx.execute(sql`
    UPDATE messenger_imports
       SET status = 'failed', error = 'Importen blev ikke færdig. Kassér den, og prøv igen.', updated_at = now()
     WHERE status = 'committing' AND updated_at < ${now.toISOString()}::timestamptz - interval '2 hours'`);
  const rows = await ctx.tx.execute(sql`
    DELETE FROM messenger_imports WHERE id IN (
      SELECT id FROM messenger_imports
       WHERE status IN ('draft', 'failed') AND expires_at < ${now.toISOString()}::timestamptz
       LIMIT ${limit})
    RETURNING id`);
  return (rows as unknown as unknown[]).length;
}
