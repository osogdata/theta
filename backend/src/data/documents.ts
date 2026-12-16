import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  documentFolders,
  documents,
  groups,
  uploads,
  users,
} from "../db/schema/index.ts";
import { groupVisible } from "../db/visibility.ts";
import { type CursorPosition, timestampKey } from "../http/cursor.ts";
import type { DataContext } from "./context.ts";

/**
 * Group documents — the repository.
 *
 * A document is a file published into a group's document tab. It is CONTENT,
 * so every read applies `groupVisible` — the same predicate as posts, not the
 * shell rule. A private group's document list is invisible to a non-member,
 * and "invisible" answers exactly like "absent".
 *
 * `documents.upload_id` is `ON DELETE RESTRICT`, which is the whole reason the
 * new schema has no `upload_references` table: a document's file cannot be
 * reaped while the document row exists. The plugin had to remember to write a
 * reference row and twice forgot (PR #108).
 *
 * WHERE THE AUTHORISATION LIVES, because it is deliberately not all in here.
 * This file used to export two probes of its own — `viewerMembership` and a
 * `canSeeGroupContent` — and their only callers were the `/theta` document
 * handlers deleted at Step 4. They are not replaced, they were SUPERSEDED, and
 * by three things that already existed:
 *
 *   the READ    `groupVisible`, in `conditions()` below and in the RLS policy
 *               under `documents`. Nothing restates it.
 *   the WRITE   `access.status === "active"` at the route
 *               (`src/routes/v1/documents.ts`), off the same `loadGroupAccess`
 *               every other group write reads — one membership answer per
 *               request rather than one query per domain that wants one.
 *   the FILE    `uploadsRepo.canWriteToScope(ctx, "document", groupId)`, which
 *               says so in its own header: one function for all seven scopes,
 *               precisely so a group check does not go on living in the
 *               documents repository, three files from the others.
 */

export interface DocumentRow {
  id: number;
  title: string;
  filename: string;
  extension: string | null;
  filesize: number;
  uploadId: number;
  uploaderId: number | null;
  uploaderName: string | null;
  uploaderAvatarUploadId: number | null;
  uploaderNameVerified: boolean | null;
  /** The folder it sits in, or `null` for the loose list. OSO-716. */
  folder: { id: number; name: string } | null;
  createdAt: Date;
}

/**
 * THE UPLOADER JOIN, AND WHY IT CARRIES A `deleted_at` TEST.
 *
 * `DocumentSchema.uploadedBy` is documented as `null` when the account that
 * published the file has been deleted (src/schemas/documents.ts). The join used
 * to be `eq(users.id, documents.uploadedById)` alone, so a soft-deleted
 * member's name and avatar kept being served from every document list — the
 * contract said one thing and the query did another.
 *
 * The avatar was dead on arrival too: `avatarObject` emits
 * `/api/v1/media/{id}/s48`, and `referencedAndVisible`'s avatar branch in
 * src/data/media.ts requires `usr.deleted_at IS NULL`, so those URLs 404. The
 * row was leaking a deleted person's identity AND rendering a broken image
 * while doing it.
 *
 * Every other reader that joins `users` for a name or an avatar carries the
 * same test — `usersRepo.userSummariesByIds` is the one to copy.
 */
const uploaderJoin = (): ReturnType<typeof and> =>
  and(eq(users.id, documents.uploadedById), isNull(users.deletedAt));

const columns = {
  id: documents.id,
  title: documents.title,
  filename: uploads.originalFilename,
  extension: uploads.extension,
  filesize: uploads.filesize,
  // The id, so the serializer emits a media URL. A document is group CONTENT
  // — a private group's PDF was, until now, downloadable by anyone with the
  // link. See src/data/media.ts.
  uploadId: documents.uploadId,
  uploaderId: users.id,
  uploaderName: users.name,
  uploaderAvatarUploadId: users.avatarUploadId,
  uploaderNameVerified: users.nameVerified,
  folderId: documents.folderId,
  folderName: documentFolders.name,
  createdAt: documents.createdAt,
};

/**
 * THE FOLDER JOIN. `LEFT`, because the loose list is the common case and a
 * file in no folder is not a file with a missing one.
 */
const folderJoin = (): ReturnType<typeof eq> =>
  eq(documentFolders.id, documents.folderId);

/** The two selected columns, as the one nullable object callers want. */
function withFolder<T extends { folderId: number | null; folderName: string | null }>(
  row: T,
): Omit<T, "folderId" | "folderName"> & { folder: { id: number; name: string } | null } {
  const { folderId, folderName, ...rest } = row;
  return {
    ...rest,
    folder:
      folderId == null || folderName == null
        ? null
        : { id: Number(folderId), name: folderName },
  };
}

/**
 * THE IDENTITY OF A FOLDER, WHICH IS NOW A UNIQUE INDEX AND NOT A CONVENTION.
 *
 * `lower(btrim(name))` is what "the same folder" means, and since OSO-716 the
 * database keeps it: `document_folders_group_id_name_key` is that expression.
 * It used to be a rule every query had to remember — a card grouped one way
 * and filtered another showed "Kurser (1 fil)" and "kurser (1 fil)" side by
 * side, each opening both files — and the fold could still be lost by two
 * publishes racing, because `canonicalFolderName` read before it wrote.
 *
 * What survives here is the LOOKUP: the caller has a name a human typed, and
 * needs the row it means. The comparison has to be the index's, or a name that
 * the unique index refuses would be reported as "no such folder" instead.
 */
const foldedName = (name: string): ReturnType<typeof sql> =>
  sql`lower(btrim(${documentFolders.name})) = ${name.trim().toLowerCase()}`;

/**
 * `folderId` HAS THREE STATES AND THEY ARE ALL MEANINGFUL:
 *   `undefined` — no folder filter at all: every file in the group. This is
 *                 what a SEARCH runs under, so a member looking for a file
 *                 finds it wherever somebody filed it.
 *   `null`      — the loose files, `folder_id IS NULL`. The tab's own root.
 *   a number    — that one folder.
 *
 * It was a NAME until OSO-716, matched case-insensitively against the string
 * on every row. An id needs no fold.
 *
 * AN ID THIS GROUP DOES NOT HAVE IS AN EMPTY LIST, not a 404 — the filter is
 * `documents.folder_id = $1` over this group's rows, so a folder belonging to
 * somebody else simply matches none of them. That is deliberately NOT what the
 * WRITES do: `resolveFolder` in the route refuses an unknown folder with a 422
 * against the field, because filing a document somewhere that does not exist
 * is a mistake worth naming, while asking to SEE a folder that is not there is
 * adequately answered by there being nothing in it.
 */
function conditions(
  ctx: DataContext,
  groupId: number,
  search?: string,
  folderId?: number | null | undefined,
) {
  const list = [
    eq(documents.groupId, groupId),
    // THE content rule, straight from src/db/visibility.ts. It already checks
    // the group exists and is not deleted, so nothing here restates it.
    groupVisible(documents.groupId, ctx.viewer.id),
  ];
  if (search) {
    list.push(sql`lower(${documents.title}) LIKE ${"%" + search.toLowerCase() + "%"}`);
  }
  if (folderId === null) list.push(isNull(documents.folderId));
  else if (folderId !== undefined) list.push(eq(documents.folderId, folderId));
  return list;
}

/**
 * An upload the viewer may attach, WITH the facts needed to say why not.
 *
 * The plugin required the upload to belong to the caller
 * (`Upload.find_by!(id:, user_id: current_user.id)`), which is worth keeping:
 * without it, a caller could publish somebody else's file into a group by
 * guessing an id. §1.11 adds a second requirement — the upload must be
 * SCOPE-COMPATIBLE, i.e. declared for this group's document tab — so that an
 * id minted for group A cannot be published into group B.
 *
 * THE OWNERSHIP FILTER STAYS IN THE `WHERE` CLAUSE, and the SCOPE does not.
 * That split is deliberate and it is not symmetry for its own sake:
 *
 *   - "not yours" and "no such file" must be ONE answer. §1.5's `notOwned`
 *     message — "Filen findes ikke eller tilhører en anden bruger", the same
 *     sentence `POST /groups/{ref}/posts` already emits — says both at once on
 *     purpose, because telling them apart is an enumeration oracle over every
 *     upload id on the site.
 *   - "wrong scope" is a fact about the CALLER'S OWN FILE, so they may be told
 *     precisely, and the route needs the columns to say so.
 *
 * `/theta`'s document create calls this too (`src/routes/events.ts`) and is
 * unaffected: it reads `id` and `originalFilename`, which are unchanged.
 */
export async function findOwnUpload(
  ctx: DataContext,
  uploadId: number,
): Promise<{
  id: number;
  originalFilename: string;
  userId: number | null;
  scopeType: string;
  scopeId: number | null;
} | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const rows = await ctx.tx
    .select({
      id: uploads.id,
      originalFilename: uploads.originalFilename,
      userId: uploads.userId,
      scopeType: uploads.scopeType,
      scopeId: uploads.scopeId,
    })
    .from(uploads)
    .where(and(eq(uploads.id, uploadId), eq(uploads.userId, viewer)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    originalFilename: row.originalFilename,
    userId: row.userId == null ? null : Number(row.userId),
    scopeType: row.scopeType,
    scopeId: row.scopeId == null ? null : Number(row.scopeId),
  };
}

/**
 * A FILE ALREADY ATTACHED TO A POST OR COMMENT IN THIS GROUP — OSO-1143.
 *
 * The second way into the tab: whoever may publish documents here may file a
 * file somebody shared in the group's feed, without a fresh upload, and the
 * document points at the same upload row. Neither `findOwnUpload`'s owner nor
 * its scope applies: the point is a moderator filing a member's file.
 *
 * What makes that safe is that the new reference does not widen who can fetch
 * the bytes (`src/data/media.ts`): a published, visible post in the GROUP'S
 * OWN container is read by exactly the group's content readers, who are the
 * document's. An event post (whose readers include attendees) or a held or
 * deleted one is not filable, and `kind = 'file'` keeps pictures, video and
 * sound in the feed where their players are.
 */
export async function findGroupFileAttachment(
  ctx: DataContext,
  uploadId: number,
  groupId: number,
): Promise<{ id: number; originalFilename: string } | null> {
  const rows = await ctx.tx.execute<{ id: string | number; original_filename: string }>(sql`
    SELECT u.id, u.original_filename
      FROM post_attachments pa
      JOIN posts p ON p.id = pa.post_id
      JOIN uploads u ON u.id = pa.upload_id
     WHERE pa.upload_id = ${uploadId}
       AND pa.kind = 'file'
       AND p.group_id = ${groupId}
       AND p.container_type = 'group'
       AND p.published_at IS NOT NULL
       AND p.hidden_at IS NULL
       AND p.deleted_at IS NULL
     LIMIT 1`);
  const row = rows[0];
  return row ? { id: Number(row.id), originalFilename: row.original_filename } : null;
}

/**
 * THE DOCUMENT THIS GROUP ALREADY HAS FOR THIS FILE, IF ANY — OSO-1255: one
 * document per file per group. A rule the route keeps rather than a unique
 * index, which would first have to choose among the duplicates already filed.
 * Locked on the pair for the transaction, so two presses at once cannot both
 * find nothing and both insert.
 */
export async function lockedDocumentForUpload(
  ctx: DataContext,
  groupId: number,
  uploadId: number,
): Promise<number | null> {
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('document_upload:' || ${filedKey(groupId, uploadId)}::text, 0))`,
  );
  const [row] = await ctx.tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.groupId, groupId), eq(documents.uploadId, uploadId)))
    .limit(1);
  return row ? Number(row.id) : null;
}

/**
 * WHICH OF THESE FILES ARE ALREADY IN THEIR GROUP'S DOCUMENTS — OSO-1255, one
 * statement per feed page. Keyed by group too: a feed file is only ever filed
 * in the group whose feed it is in.
 */
export async function filedUploadsFor(
  ctx: DataContext,
  uploadIds: number[],
): Promise<Set<string>> {
  if (uploadIds.length === 0) return new Set();
  const rows = await ctx.tx
    .selectDistinct({ groupId: documents.groupId, uploadId: documents.uploadId })
    .from(documents)
    .where(inArray(documents.uploadId, uploadIds));
  return new Set(rows.map((r) => filedKey(r.groupId, r.uploadId)));
}

export const filedKey = (groupId: number, uploadId: number): string => `${groupId}:${uploadId}`;

export async function createDocument(
  ctx: DataContext,
  input: {
    groupId: number;
    uploadId: number;
    uploadedById: number;
    title: string;
    description?: string | null;
    folderId?: number | null;
  },
): Promise<number> {
  const [row] = await ctx.tx
    .insert(documents)
    .values({
      groupId: input.groupId,
      uploadId: input.uploadId,
      uploadedById: input.uploadedById,
      title: input.title,
      description: input.description ?? null,
      folderId: input.folderId ?? null,
    })
    .returning({ id: documents.id });
  const id = row?.id;
  if (id == null) throw new Error("document insert returned no row");
  return Number(id);
}

/**
 * Change what `PATCH /documents/{id}` is allowed to change — the folder it
 * sits in, the name it is shown under, or both in one statement.
 *
 * ONE PARTIAL UPDATE RATHER THAN A SETTER PER COLUMN. This was
 * `setDocumentFolder`; OSO-611 added the rename, and a second
 * `setDocumentTitle` beside it would mean two statements for the one request
 * that changes both, each able to succeed while the other failed.
 *
 * AN ABSENT KEY IS "LEAVE IT ALONE" AND A `null` FOLDER IS "UNFILE IT" — the
 * distinction the route's schema keeps `nullish` for. `Object.hasOwn` is what
 * preserves it; a truthiness test would silently turn `folder: null` into a
 * no-op and break the move back to the loose list.
 *
 * `uploadId` REPLACES THE FILE IN PLACE (OSO-610), and the interesting part is
 * what it does NOT do: the old upload row is left exactly where it is. The FK
 * is `ON DELETE RESTRICT`, so this is a repoint and never a delete, and the
 * moment it lands nothing points at the old upload any more — which is the
 * same state `deleteDocumentById` below leaves an upload in, and the state the
 * FK-based reaper is defined to collect ("orphaned" means "no FK points at
 * it", `src/db/schema/uploads.ts`). There is no version history to write and
 * no cascade to arrange; the cleanup is an absence of references.
 *
 * By id alone, like the delete below it: the caller has already loaded the row
 * through `findDocumentById` (so the content rule ran) and decided the
 * permission. RLS `documents_all` is the backstop underneath, not the check.
 */
export async function updateDocument(
  ctx: DataContext,
  id: number,
  patch: { folderId?: number | null; title?: string; uploadId?: number },
): Promise<void> {
  const set: { folderId?: number | null; title?: string; uploadId?: number } = {};
  if (Object.hasOwn(patch, "folderId")) set.folderId = patch.folderId ?? null;
  if (patch.title !== undefined) set.title = patch.title;
  if (patch.uploadId !== undefined) set.uploadId = patch.uploadId;
  if (Object.keys(set).length === 0) return;
  await ctx.tx.update(documents).set(set).where(eq(documents.id, id));
}

/** One folder of a group's document tab, with how much is in it. */
export interface DocumentFolderRow {
  id: number;
  name: string;
  documentCount: number;
}

/**
 * THE GROUP'S FOLDERS, WHICH CANNOT BE DERIVED FROM A PAGE OF DOCUMENTS.
 *
 * The tab is cursor-paged, so a folder whose only file is the four hundredth
 * newest is invisible to a client that groups whatever page it happens to
 * hold. This is the aggregate — the same relationship `GET /group-locations`
 * has to `GET /groups`, and it runs the same content rule, so a facet count
 * and the list behind it cannot disagree.
 *
 * A LEFT JOIN, AND THAT IS THE FEATURE. It used to read the documents table
 * and group by the folder string, so a folder with no files in it did not
 * appear — could not appear, because it did not exist. An empty folder is the
 * thing OSO-716 was asked for, and `count(d.id)` counts rows of the join, so
 * an empty one reads zero rather than one.
 *
 * CAPPED RATHER THAN PAGED, at a number no group's document tab will reach
 * with ONE level of folders. The alternative is a cursor scheme over a list
 * that will never have a second page.
 */
export const MAX_FOLDERS = 200;

export async function listDocumentFolders(
  ctx: DataContext,
  groupId: number,
): Promise<DocumentFolderRow[]> {
  const rows = await ctx.tx
    .select({
      id: documentFolders.id,
      name: documentFolders.name,
      /**
       * `count(documents.id)`, NOT `count(*)`. Over a left join `count(*)`
       * counts the folder's own row too, so every empty folder would report
       * one file and the card would open on nothing.
       */
      documentCount: sql<number>`count(${documents.id})::int`,
    })
    .from(documentFolders)
    .leftJoin(documents, folderJoin())
    /**
     * THE CONTENT RULE, over the FOLDER's group — `conditions()` states it
     * for documents and this is the same predicate for the same group, so a
     * folder cannot be listed to somebody who may not see what is in it.
     */
    .where(and(eq(documentFolders.groupId, groupId), groupVisible(documentFolders.groupId, ctx.viewer.id)))
    .groupBy(documentFolders.id, documentFolders.name)
    // The shelf's reading order, and the same fold the unique index applies.
    .orderBy(sql`lower(btrim(${documentFolders.name}))`)
    .limit(MAX_FOLDERS);
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    documentCount: Number(row.documentCount),
  }));
}

/** One folder by id, scoped to its group. `null` when there is no such row. */
export async function findFolder(
  ctx: DataContext,
  groupId: number,
  id: number,
): Promise<{ id: number; name: string } | null> {
  const rows = await ctx.tx
    .select({ id: documentFolders.id, name: documentFolders.name })
    .from(documentFolders)
    .where(and(eq(documentFolders.id, id), eq(documentFolders.groupId, groupId)))
    .limit(1);
  const row = rows[0];
  return row ? { id: Number(row.id), name: row.name } : null;
}

/**
 * The folder a typed NAME means, under the unique index's own comparison.
 *
 * The one place a name still resolves to a folder. It exists for the error
 * message: a create whose name is taken should say which folder took it, not
 * hand the caller a constraint violation.
 */
export async function findFolderByName(
  ctx: DataContext,
  groupId: number,
  name: string,
): Promise<{ id: number; name: string } | null> {
  const rows = await ctx.tx
    .select({ id: documentFolders.id, name: documentFolders.name })
    .from(documentFolders)
    .where(and(eq(documentFolders.groupId, groupId), foldedName(name)))
    .limit(1);
  const row = rows[0];
  return row ? { id: Number(row.id), name: row.name } : null;
}

/**
 * CREATE AN EMPTY FOLDER — the verb the string model could not express.
 *
 * `null` WHEN THE FOLDED NAME IS ALREADY TAKEN, rather than a throw: the
 * unique index is the arbiter, `onConflictDoNothing` asks it, and the caller
 * re-reads with `findFolderByName` to say which folder it collided with. Two
 * admins creating "Referater" at the same moment is the ordinary case, not an
 * error — exactly the shape `authRepo.createUserIfEmailFree` uses, and for the
 * same reason: an uncaught conflict would abort the caller's transaction.
 */
export async function createFolder(
  ctx: DataContext,
  input: { groupId: number; name: string; createdById: number },
): Promise<{ id: number; name: string } | null> {
  const [row] = await ctx.tx
    .insert(documentFolders)
    .values({
      groupId: input.groupId,
      name: input.name.trim(),
      createdById: input.createdById,
    })
    .onConflictDoNothing()
    .returning({ id: documentFolders.id, name: documentFolders.name });
  return row ? { id: Number(row.id), name: row.name } : null;
}

/**
 * RENAME ONE FOLDER — one row, one column, since OSO-716.
 *
 * It used to be an `UPDATE` over every file carrying the old name, and renaming
 * onto an existing folder therefore MERGED the two — the only thing it could
 * mean when a folder had no identity apart from its name. Now the unique index
 * refuses the collision and the route reports it, so a rename either renames
 * this folder or changes nothing. Nothing moves between folders by accident.
 *
 * `null` on that collision, and `undefined` when there is no such folder —
 * two different answers because the route owes two different ones, 409 and
 * 404, and a single falsy value would make them one.
 *
 * THE COLLISION IS READ FIRST AND THE INDEX STILL DECIDES. `onConflictDoNothing`
 * is an INSERT's clause; an UPDATE that collides raises. So the taken name is
 * looked up to produce the 409, and a rename that slips past that read in a
 * race still cannot land — it raises against the unique index, which is the
 * correct end for a request that lost a race, not a merge.
 */
export async function renameFolder(
  ctx: DataContext,
  groupId: number,
  id: number,
  name: string,
): Promise<{ id: number; name: string } | null | undefined> {
  const existing = await findFolder(ctx, groupId, id);
  if (!existing) return undefined;

  const taken = await findFolderByName(ctx, groupId, name);
  if (taken && taken.id !== id) return null;

  const [row] = await ctx.tx
    .update(documentFolders)
    .set({ name: name.trim() })
    .where(and(eq(documentFolders.id, id), eq(documentFolders.groupId, groupId)))
    .returning({ id: documentFolders.id, name: documentFolders.name });
  return row ? { id: Number(row.id), name: row.name } : undefined;
}

/**
 * DELETE A FOLDER AND THE FILES IN IT.
 *
 * THIS DESTROYS OTHER PEOPLE'S FILES, which is what "slet mappen" was asked to
 * mean and is why the route confirms with the count in the question first.
 * Until OSO-716 it could only unfile them — a folder was a string on those
 * same rows, so there was nothing else for "delete" to do — and the dialog had
 * to explain that the files would survive.
 *
 * THE DOCUMENTS ARE DELETED HERE, EXPLICITLY, rather than left to the FK's
 * `ON DELETE CASCADE`, because the count is the answer the route reports and a
 * cascade tells you nothing about what it took. The cascade stays as the
 * backstop for a delete that does not come through this function.
 *
 * The UPLOADS are not touched: `documents.upload_id` is `ON DELETE RESTRICT`,
 * and a file with no document pointing at it is what the reaper is defined to
 * collect (`deleteDocumentById` leaves exactly the same state).
 */
export async function deleteFolder(
  ctx: DataContext,
  groupId: number,
  id: number,
): Promise<number> {
  const removed = await ctx.tx
    .delete(documents)
    .where(and(eq(documents.groupId, groupId), eq(documents.folderId, id)))
    .returning({ id: documents.id });

  await ctx.tx
    .delete(documentFolders)
    .where(and(eq(documentFolders.id, id), eq(documentFolders.groupId, groupId)));

  return removed.length;
}

/*
 * The /api/v1 reads — keyset, and addressable by id alone.
 *
 * These are the ONLY readers left. The `/theta` pair — an OFFSET-paged
 * `listDocuments` and a `COUNT`-based `countDocuments` — went with their route
 * at Step 4, along with the two `(groupId, id)` lookups (`findDocument`,
 * `documentOwner`) and the `(groupId, id)` delete that the id-addressed verbs
 * below replaced. D4 forbids offsets and a `total`: one cursor scheme on every
 * collection.
 */

/** One page of a group's documents, plus the position the cursor is minted from. */
export interface DocumentPage {
  rows: DocumentRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * A group's documents, newest first, keyset-paged (§1.3 / D4).
 *
 * ORDER BY `created_at DESC, id DESC`, which is the order the plugin used and
 * the order the screen expects. The id is not decoration: two files published
 * in the same transaction share a timestamp to the microsecond, and a keyset
 * predicate with no tiebreak either repeats one of them on the next page or
 * skips it.
 *
 * `unpinned` IS A CONSTANT `true` HERE. `CursorPosition` carries a leading
 * "pinned first" flag because the feed sorts that way; documents have no
 * pinning, so the flag is a fixed value rather than an absent one — the cursor
 * shape is shared, and a page that omitted it would mint cursors the decoder
 * refuses.
 *
 * FETCHES `limit + 1` AND RETURNS `hasMore` FROM WHETHER IT GOT IT (§1.3):
 * honest, and never a second COUNT.
 */
export async function listDocumentsPage(
  ctx: DataContext,
  groupId: number,
  input: {
    limit: number;
    after: CursorPosition | null;
    search?: string | undefined;
    /** See `conditions()`: absent = every folder, `null` = the loose files. */
    folderId?: number | null | undefined;
  },
): Promise<DocumentPage> {
  const where = [...conditions(ctx, groupId, input.search, input.folderId)];

  if (input.after) {
    // `(created_at, id) < (key, id)` as a ROW comparison rather than the
    // hand-expanded OR: one expression, no chance of getting the tiebreak's
    // direction wrong, and it matches the index's own ordering.
    where.push(
      sql`(${documents.createdAt}, ${documents.id}) < (${input.after.key}::timestamptz, ${input.after.id})`,
    );
  }

  const rows = (await ctx.tx
    .select({
      ...columns,
      /**
       * THE SORT KEY IS SELECTED AS TEXT, AND IT HAS TO BE
       * `documents.created_at` is `timestamptz` with no precision modifier
       * (src/db/schema/_shared.ts), so POSTGRES STORES MICROSECONDS. Drizzle's
       * query builder maps that column to a JavaScript `Date`, which holds
       * MILLISECONDS — and this used to mint the cursor from
       * `tail.createdAt.toISOString()`.
       *
       * The next page's predicate was then
       * `(created_at, id) < ('…T10:00:00.123Z', id)`. A row written at
       * `10:00:00.123400` is NOT less than `.123000`, so it appeared on no page
       * at all: page 1 ended above it and page 2 started below it. The id
       * tiebreak cannot save it, because the timestamps compare UNEQUAL rather
       * than equal — which is the case the tiebreak was never for.
       *
       * It is invisible in a suite that inserts fixtures one statement at a
       * time and fires on any bulk publish, ETL import or transaction writing
       * two rows from one `now()`. `${column}::text` makes Postgres render the
       * full precision, and `timestampKey` REFUSES a `Date` so this can never
       * quietly regress. See the note in src/http/cursor.ts.
       */
      sortKey: sql<string>`${documents.createdAt}::text`,
    })
    .from(documents)
    .innerJoin(uploads, eq(uploads.id, documents.uploadId))
    .leftJoin(users, uploaderJoin())
    .leftJoin(documentFolders, folderJoin())
    .where(and(...where))
    .orderBy(desc(documents.createdAt), desc(documents.id))
    .limit(input.limit + 1)) as (Omit<DocumentRow, "folder"> & {
    folderId: number | null;
    folderName: string | null;
    sortKey: string;
  })[];

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const tail = page.at(-1);

  return {
    rows: page.map(withFolder),
    hasMore,
    last: tail
      ? { unpinned: true, key: timestampKey(tail.sortKey), id: tail.id }
      : null,
  };
}

/**
 * One document BY ID ALONE, with the group it belongs to.
 *
 * `DELETE /documents/{id}` is not group-prefixed (§2.9 #79) — the group comes
 * from the row, exactly as `DELETE /posts/{id}` resolves it — so every
 * existing lookup here, which demands a `groupId` the route does not have, is
 * unusable for it.
 *
 * THE CONTENT RULE IS STILL APPLIED, by `conditions()`, which is the same
 * `groupVisible` every other read in this file carries. A document in a group
 * the viewer may not read simply is not here, and the route turns that into a
 * 404 byte-identical to a document that never existed (D7).
 *
 * `uploadedById` comes back RAW — including `null` for a document whose
 * uploader was deleted — because "may I delete this" is `uploader OR group
 * admin", and a `null` uploader must not accidentally equal an anonymous
 * viewer's `null` id. The route compares against a real viewer id or refuses.
 *
 * THE GROUP'S SLUG AND NAME COME WITH IT — OSO-612. `GET /documents/{id}` is
 * the permanent shareable address, and somebody arriving on a link has not
 * been told which group the file is in; the join is on a row this query
 * already restricts to (`groupVisible` reads `documents.group_id`), so it
 * costs nothing a second lookup would not cost more.
 */
export async function findDocumentById(
  ctx: DataContext,
  id: number,
): Promise<
  | (DocumentRow & {
      groupId: number;
      groupName: string;
      uploadedById: number | null;
    })
  | null
> {
  const rows = await ctx.tx
    .select({
      ...columns,
      groupId: documents.groupId,
      groupName: groups.name,
      uploadedById: documents.uploadedById,
    })
    .from(documents)
    .innerJoin(uploads, eq(uploads.id, documents.uploadId))
    .innerJoin(groups, eq(groups.id, documents.groupId))
    .leftJoin(users, uploaderJoin())
    .leftJoin(documentFolders, folderJoin())
    .where(and(eq(documents.id, id), groupVisible(documents.groupId, ctx.viewer.id)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    ...withFolder(row),
    groupId: Number(row.groupId),
    groupName: row.groupName,
    uploadedById: row.uploadedById == null ? null : Number(row.uploadedById),
  };
}

/**
 * Delete by id alone. The caller has already loaded the row through
 * `findDocumentById` (so the content rule ran) and decided the permission; RLS
 * `documents_all` is the backstop underneath, not the check.
 *
 * THE UPLOAD IS NOT DELETED. `documents.upload_id` is ON DELETE RESTRICT and
 * the reaper's contract is FK-based (§1.11, and the schema comment on
 * `uploads`): removing the document is what makes the file reapable, and
 * deleting the row here would fail against any other reference to it.
 */
export async function deleteDocumentById(
  ctx: DataContext,
  id: number,
): Promise<void> {
  await ctx.tx.delete(documents).where(eq(documents.id, id));
}
