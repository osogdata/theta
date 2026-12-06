import { z } from "zod";
import { connectedAppsRepo, contentRepo, groupsRepo, interopRepo, oidcRepo, usersRepo, withData } from "../../../data/index.ts";
import type { DataContext } from "../../../data/context.ts";
import type { GroupAccessRow } from "../../../data/groups.ts";
import type { ConnectedAppRow } from "../../../data/interop.ts";
import { cursorFingerprint, decodeCursor, encodeCursor, type CursorPosition } from "../../../http/cursor.ts";
import { Problem } from "../../../http/problems.ts";
import { assembleCards, assembleThread, viewerForGroup } from "../../content/assemble.ts";
import { plainTextWithBreaks } from "../../content/excerpt.ts";
import { requireReadableThread } from "../../content/thread-access.ts";
import { groupPath } from "../../groups/path.ts";
import { appUrl } from "../../mail/templates.ts";
import { isInteropEnabled } from "../flag.ts";
import { subForUser, viewerForSub } from "../oidc/account.ts";
import { FEED_SCOPE } from "../oidc/provider.ts";
import { appFieldsFor } from "./cards.ts";

/**
 * READING AS A PERSON (OSO-1192): `GET /app/groups/:ref/posts` and
 * `GET /app/posts/:id/comments`, with `viewer` = a person's sub.
 *
 * THE APP NEVER SEES MORE THAN THAT PERSON WOULD ON THE WEB, and in two ways
 * less:
 *  - the read runs AS the person (`withData`), through the web's own reads
 *    (`groupFeedPage` + `assembleCards`, `threadPage` + `assembleThread`), so
 *    RLS, anonymity and the group's privacy are the web's;
 *  - HELD AND HIDDEN CONTENT IS LEFT OUT FOR EVERYONE (`visibleOnly`), even
 *    for its author and a moderator, who see it on the web. An app may cache
 *    one person's read and show it to others, so unapproved content does not
 *    leave Theta this way.
 *
 * WHO MAY BE READ AS (`requireAppReader`), in this order: the app is installed
 * in the group; the person is a live user with a live consent to this app that
 * includes `feed`; the person is an ACTIVE member of the group (suspended or
 * not). Not a non-member of a public group and not an inherited parent-group
 * admin, though both read on the web: the app is for the group's members, and
 * this makes the read the membership check too.
 *
 * EVERY REFUSAL IS THE SAME `404 notFound`, whichever step failed: a `403` for
 * "no consent" would tell the app which subs exist and which consented, and a
 * difference between "not installed" and "not a member" would tell it about
 * groups it is not in.
 *
 * Group posts only: an event post's thread is a 404 (event posts have their
 * own access rules), and the group feed holds no event posts.
 */

export const APP_READ_MAX_LIMIT = 50;
const APP_READ_DEFAULT_LIMIT = 20;

export const AppReadQuerySchema = z.object({
  viewer: z.string().min(1).max(64),
  cursor: z.string().min(1).max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(APP_READ_MAX_LIMIT).optional(),
});

export type AppReadQuery = z.infer<typeof AppReadQuerySchema>;

export interface AppPostWire {
  id: string;
  url: string;
  /** Comments only: null for a comment on the post itself. */
  parentId?: string | null;
  /** Comments only: 0 for a comment on the post itself, +1 per level below. */
  depth?: number;
  /** Null when anonymous, and for a deleted comment kept for its replies. */
  author: { sub: string; name: string; picture: string } | null;
  title: string | null;
  /** The body as plain text: mentions as names, links as their text. */
  text: string;
  createdAt: string;
  editedAt: string | null;
  /** Posts only: the comments every reader of the group sees. */
  commentCount?: number;
  attachmentCount: number;
  viaApp: { name: string; postedAsApp: boolean } | null;
}

const notFound = () => new Problem("notFound");

/**
 * The person, if they may read `groupId` through this app; else throws
 * `404 notFound`. `ctx` must run as that person.
 */
export async function requireAppReader(
  ctx: DataContext,
  app: ConnectedAppRow,
  viewerSub: string,
  groupId: number,
): Promise<{ userId: number; access: GroupAccessRow }> {
  const viewer = viewerForSub(viewerSub);
  if (!viewer || ctx.viewer.id !== viewer.id) throw notFound();
  const userId = viewer.id as number;
  // 1. installed
  if (!(await connectedAppsRepo.isInstalled(ctx, app.id, groupId))) throw notFound();
  // 2. a live person (not a bot, not deleted, not suspended by Theta's staff,
  //    OSO-1596) with a live consent that includes `feed`
  if (!(await connectedAppsRepo.liveUsers(ctx, [userId])).has(userId)) throw notFound();
  if (await usersRepo.isSuspendedNow(ctx, userId)) throw notFound();
  const consent = await oidcRepo.findActiveConsent(ctx, userId, app.id);
  if (!consent?.scopes.includes(FEED_SCOPE)) throw notFound();
  // 3. an active member, suspended or not: `status` is the person's own row, so an
  //    inherited parent-group admin (`parentAdmin`) without one is refused.
  const access = await groupsRepo.loadGroupAccess(ctx, groupId);
  if (!access || access.status !== "active") throw notFound();
  return { userId, access };
}

function limitOf(q: { limit?: number | undefined }): number {
  return q.limit ?? APP_READ_DEFAULT_LIMIT;
}

function nextCursor(page: { hasMore: boolean; last: CursorPosition | null }, fingerprint: string): string | null {
  return page.hasMore && page.last ? encodeCursor(fingerprint, page.last) : null;
}

function authorWire(author: { id: number; name: string | null; avatar: { large: string } } | null): AppPostWire["author"] {
  if (author == null) return null;
  return { sub: subForUser(author.id), name: author.name ?? "", picture: appUrl(author.avatar.large) };
}

/** "via <app>" for each of `ids`, as the web's card shows it. Nothing with the flag off. */
async function viaAppFor(ctx: DataContext, ids: number[]): Promise<(id: number) => AppPostWire["viaApp"]> {
  const extras = isInteropEnabled() ? await connectedAppsRepo.appExtrasFor(ctx, ids) : new Map<number, never>();
  return (id) => {
    const via = appFieldsFor(extras.get(id), null).viaApp;
    return via ? { name: via.name, postedAsApp: via.postedAsApp } : null;
  };
}

export async function listAppGroupPosts(
  app: ConnectedAppRow,
  ref: string,
  q: { viewer: string; cursor?: string | undefined; limit?: number | undefined },
): Promise<{ posts: AppPostWire[]; nextCursor: string | null }> {
  const viewer = viewerForSub(q.viewer);
  if (!viewer) throw notFound();
  const limit = limitOf(q);
  return withData(viewer, async (ctx) => {
    // The App API's address for a group: its legacy slug or its id (`GET /app/groups`).
    const groupId = (await interopRepo.findGroupIdsByRefs(ctx, [ref])).get(ref);
    if (groupId == null) throw notFound();
    const { userId, access } = await requireAppReader(ctx, app, q.viewer, groupId);

    // After the access check, so a refused reader cannot tell a bad cursor from a refusal.
    const fingerprint = cursorFingerprint("appGroupPosts", groupId);
    const after = q.cursor ? decodeCursor(q.cursor, fingerprint) : null;

    const page = await contentRepo.groupFeedPage(ctx, groupId, { sort: "newest", limit, after, visibleOnly: true });
    const cards = await assembleCards(ctx, page.rows, viewerForGroup(access, userId));
    const ids = cards.map((c) => c.id);
    const [counts, viaApp] = await Promise.all([
      contentRepo.visibleCommentCounts(ctx, ids),
      viaAppFor(ctx, ids),
    ]);
    const posts = cards.map(
      (card): AppPostWire => ({
        id: String(card.id),
        url: appUrl(groupPath(groupId, `/opslag/${card.id}`)),
        author: authorWire(card.author),
        title: card.title,
        text: plainTextWithBreaks(card.bodyHtml),
        createdAt: card.createdAt,
        editedAt: card.editedAt,
        commentCount: counts.get(card.id) ?? 0,
        attachmentCount: card.attachments.length,
        viaApp: viaApp(card.id),
      }),
    );
    return { posts, nextCursor: nextCursor(page, fingerprint) };
  });
}

export async function listAppComments(
  app: ConnectedAppRow,
  postId: number,
  q: { viewer: string; cursor?: string | undefined; limit?: number | undefined },
): Promise<{ comments: AppPostWire[]; nextCursor: string | null }> {
  const viewer = viewerForSub(q.viewer);
  if (!viewer) throw notFound();
  const limit = limitOf(q);
  return withData(viewer, async (ctx) => {
    // Read as the person: a post in a group they cannot see is not there at all.
    const subject = await contentRepo.findPostForWrite(ctx, postId);
    // A post's thread: not an event's discussion, and not a comment's replies.
    if (!subject || subject.deletedAt || subject.containerType !== "group" || subject.parentId != null) {
      throw notFound();
    }
    const { userId, access } = await requireAppReader(ctx, app, q.viewer, subject.groupId);
    const viewerOnPost = viewerForGroup(access, userId);
    await requireReadableThread(ctx, subject, viewerOnPost);
    // …and held or still transcoding is not readable here, for its author or a moderator either.
    if (subject.hiddenAt != null || subject.publishedAt == null) throw notFound();

    const fingerprint = cursorFingerprint("appComments", postId);
    const after = q.cursor ? decodeCursor(q.cursor, fingerprint) : null;

    const page = await contentRepo.threadPage(ctx, postId, {
      depth: "all",
      limit,
      after,
      includeHidden: false,
      visibleOnly: true,
    });
    const rows = await assembleThread(ctx, page.rows, viewerOnPost, subject.groupId);
    const viaApp = await viaAppFor(
      ctx,
      rows.map((c) => c.id),
    );
    const postUrl = appUrl(groupPath(subject.groupId, `/opslag/${postId}`));
    const comments = rows.map(
      (c): AppPostWire => ({
        id: String(c.id),
        url: `${postUrl}#kommentar-${c.id}`,
        parentId: c.parentId == null ? null : String(c.parentId),
        depth: c.depth,
        author: authorWire(c.author),
        title: null,
        text: plainTextWithBreaks(c.bodyHtml),
        createdAt: c.createdAt,
        editedAt: c.editedAt,
        attachmentCount: c.attachments.length,
        viaApp: viaApp(c.id),
      }),
    );
    return { comments, nextCursor: nextCursor(page, fingerprint) };
  });
}
