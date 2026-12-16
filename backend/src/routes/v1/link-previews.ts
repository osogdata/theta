import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import {
  authRepo,
  contentRepo,
  conversationInvitesRepo,
  documentsRepo,
  eventsRepo,
  groupsRepo,
  legacyIdsRepo,
  thetaNewsRepo,
  usersRepo,
} from "../../data/index.ts";
import { appUrl } from "../../modules/mail/templates.ts";
import thetaNewsMessages from "../../messages/theta-news.ts";
import { hashToken } from "../../auth/tokens.ts";
import { expandInviteToken } from "../../modules/auth/tokens.ts";
import { defineRoute, PUBLIC, SIGNED, VIEWER_SCOPED } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";
import { mediaUrlV1, mediaUrlV1VariantOrNull } from "../../modules/media/sign-url.ts";
import { COVER_VARIANT } from "../../modules/media/variants.ts";
import { isPublicTier } from "../../modules/media/tier.ts";
import { parseGroupRef } from "../../modules/groups/ref.ts";
import { displayName } from "../../modules/users/display-name.ts";
import { userSummary } from "../../modules/users/serialize.ts";
import { groupMentions } from "../../modules/groups/serialize.ts";
import { RASTER_EXTENSIONS } from "../../lib/mime.ts";
import { excerptFromHtml } from "../../modules/content/excerpt.ts";
import { renderBody } from "../../lib/markdown.ts";
import {
  LinkPreviewSchema,
  YouTubeVideoSchema,
  type LinkPreview,
  type YouTubeVideo,
} from "../../schemas/link-preview.ts";
import { fetchExternalPreview, fetchGuarded } from "../../modules/link-previews/fetch.ts";
import {
  fetchRemoteImage,
  MAX_IMAGE_URL_LENGTH,
  proxiedImageUrl,
  verifyImageSignature,
  YOUTUBE_ID_PATTERN,
  youtubeThumbnailSource,
} from "../../modules/link-previews/image-proxy.ts";
import { hardenedHeaders } from "../../modules/media/serve.ts";

/**
 * `GET /api/v1/link-previews?url=` — a rich card for a link back into Theta.
 *
 * Why this is a server endpoint and not a client parser. Rendering a link to a.
 * post as "«excerpt» — Ida, in Halsnæs Grønne Gårdlaug" publishes the
 * excerpt, the author and the group name to whoever is looking at the message
 * the link was pasted into. Whether they may have those three facts is the same
 * question the group's own visibility answers, so the resolution has to happen
 * where that predicate is enforced. Every read below goes through the ordinary
 * repository functions, under the caller's own transaction, so a link confers
 * no access its holder did not already have.
 *
 * DENIED AND MISSING ARE THE SAME ANSWER (D7). A link to a secret group and a
 * link to a group that never existed both answer 404 with the same body. A
 * pasted link must not become an existence oracle for the thing it points at.
 *
 * AN EXTERNAL LINK IS ANSWERED HERE TOO, with `kind: "external"`. It needs no
 * session to be correct, so it is not an access question — it is here because
 * Expo has no Next.js route to call, which is the reason §2.9 gave for moving
 * unfurling into the API. The SSRF rules that come with fetching a
 * user-supplied address live in `modules/link-previews/fetch.ts`.
 *
 * A URL WE CANNOT DESCRIBE IS 200 `data: null`, deliberately distinct from the
 * 404. A page with no metadata, one that timed out and one we refused to fetch
 * all answer the same way: the caller renders a plain link. Distinguishing them
 * would let a caller use this endpoint to map an internal network one address
 * at a time.
 */

/**
 * Per-URL cache for external pages only.
 *
 * In-memory, so it does not survive a restart and is not shared between
 * processes. That is deliberately the same guarantee the Next.js route it
 * replaces gave: persisting previews into a table is a separate decision
 * (spec §2.9's pg-boss half), and it buys permanence and a warm cache rather
 * than correctness. Internal previews are NEVER cached here — they depend on
 * who is asking, and one cached answer for many viewers is the bug.
 */
type Cache<T> = Map<string, { value: T; expires: number }>;
const externalCache: Cache<LinkPreview | null> = new Map();
/** Keyed by video id, and its own Map so no pasted `?url=` can collide with one (OSO-899). */
const youtubeCache: Cache<YouTubeVideo | null> = new Map();
const EXTERNAL_TTL_MS = 60 * 60 * 1000;
const EXTERNAL_CACHE_MAX = 500;

function cacheGet<T>(cache: Cache<T>, key: string): { hit: true; value: T } | { hit: false } {
  const entry = cache.get(key);
  if (!entry) return { hit: false };
  if (entry.expires < Date.now()) {
    cache.delete(key);
    return { hit: false };
  }
  return { hit: true, value: entry.value };
}

function cacheSet<T>(cache: Cache<T>, key: string, value: T): void {
  // Bounded, oldest-first. A composer is a URL firehose if somebody wants it
  // to be, and an unbounded Map is how that becomes a memory leak.
  if (cache.size >= EXTERNAL_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, { value, expires: Date.now() + EXTERNAL_TTL_MS });
}

/**
 * A video's title and channel, from YouTube's oEmbed — OSO-899. Not the watch
 * page: its `og:title` sits ~700 KB in, past the crawler's read cap.
 */
async function youtubeVideo(videoId: string): Promise<YouTubeVideo | null> {
  const cached = cacheGet(youtubeCache, videoId);
  if (cached.hit) return cached.value;

  const watch = `https://www.youtube.com/watch?v=${videoId}`;
  const res = await fetchGuarded(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
    { accept: "application/json" },
  );
  if (res && [400, 401, 403, 404].includes(res.status)) {
    // Private, deleted or no such video: that answer is worth the hour.
    cacheSet(youtubeCache, videoId, null);
    return null;
  }
  // Any other failure is YouTube's bad minute, not an answer: not cached.
  if (!res || res.status < 200 || res.status >= 300) return null;
  try {
    const json = JSON.parse(res.body) as { title?: unknown; author_name?: unknown };
    const title = typeof json.title === "string" ? json.title.trim() : "";
    const channel = typeof json.author_name === "string" ? json.author_name.trim() : "";
    const value = title ? { title, channel: channel || null } : null;
    cacheSet(youtubeCache, videoId, value);
    return value;
  } catch {
    // A 200 that is not JSON — a consent page — is not an answer either.
    return null;
  }
}

const Query = z.strictObject({
  url: z.string().min(1).max(2048),
});

const ImageQuery = z.strictObject({
  // The builder's cap, not a second opinion about it — see MAX_IMAGE_URL_LENGTH.
  url: z.string().min(1).max(MAX_IMAGE_URL_LENGTH),
  exp: z.coerce.number().int().positive(),
  sig: z.string().min(16).max(128),
});

const ThumbnailParams = z.strictObject({
  videoId: z.string().regex(YOUTUBE_ID_PATTERN),
});

/**
 * THE CARD'S PICTURE, READDRESSED TO US — OSO-770.
 *
 * Applied on the way OUT of the cache and never into it, because the signature
 * expires and the cached preview outlives it by design. See `proxiedImageUrl`.
 * A copy, not a mutation: the cached object is shared with every later reader.
 */
function withProxiedImage(value: LinkPreview | null): LinkPreview | null {
  if (!value || value.kind !== "external") return value;
  return { ...value, imageUrl: proxiedImageUrl(value.imageUrl) };
}

/** The internal routes worth a rich card, as the frontend spells them. */
type Target =
  | { kind: "group"; ref: string }
  | { kind: "post"; id: number }
  | { kind: "event"; id: number }
  | { kind: "invite"; token: string }
  | { kind: "conversationInvite"; token: string }
  | { kind: "document"; id: number }
  | { kind: "profile"; id: number };

/**
 * Which Theta thing a URL points at, or null when it points somewhere else.
 *
 * Accepts an absolute URL or a bare path so the composer can hand over exactly
 * what the user pasted. The HOST IS NOT CHECKED against a configured origin on
 * purpose: this resolves nothing an unauthorised caller could not already read,
 * and rejecting a paste of `https://theta.dk/...` on a stage whose host is
 * `port.theta.dk` would make the feature look broken in the one environment
 * anybody tests it in. What the host must not do is smuggle in a foreign path,
 * which is why only the shapes enumerated below match.
 */
export function parseInternalTarget(raw: string): Target | null {
  let path: string;
  if (raw.startsWith("/")) {
    path = raw;
  } else {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    /**
     * HTTP(S) ONLY. The HOST is deliberately not checked (above), but the
     * SCHEME has to be: `new URL("javascript:/invitationer/link/x").pathname`
     * is `/invitationer/link/x`, so without this a non-http scheme parses as a
     * Theta target and is echoed back inside the card.
     */
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    path = parsed.pathname;
  }
  const seg = path.split("?")[0]!.split("#")[0]!.split("/").filter(Boolean);

  if (seg[0] === "grupper" && seg[1]) {
    // `/grupper/{id}/…`, or — pasted in posts from before OSO-883 —
    // `/grupper/{slug}/…`, whose slug still resolves as a ref.
    const rest = seg.slice(2);
    // /grupper/{…} — and only that; the other sub-pages are screens, not things.
    if (rest.length === 0) {
      const ref = safeDecode(seg[1]);
      return ref === null ? null : { kind: "group", ref };
    }
    // /grupper/{…}/opslag/{id}
    if (rest[0] === "opslag" && rest[1]) {
      const id = Number(rest[1]);
      return Number.isInteger(id) && id > 0 ? { kind: "post", id } : null;
    }
    /**
     * /grupper/{…}/dokumenter/{id} — OSO-613.
     *
     * THE EXCEPTION TO "the sub-pages are screens, not things" above, and it
     * is one because OSO-612 made it one: `…/dokumenter` is the tab, a screen,
     * while `…/dokumenter/{id}` is a FILE, at the permanent address that ticket
     * built. The id is what identifies it.
     */
    if (rest[0] === "dokumenter" && rest[1] && rest.length === 2) {
      const id = Number(rest[1]);
      return Number.isInteger(id) && id > 0 ? { kind: "document", id } : null;
    }
    return null;
  }
  // /om/nyheder/{id}: an article from Theta (OSO-2326), a post.
  if (seg[0] === "om" && seg[1] === "nyheder" && seg.length === 3 && /^[1-9][0-9]*$/.test(seg[2]!)) {
    const id = Number(seg[2]);
    return Number.isSafeInteger(id) ? { kind: "post", id } : null;
  }
  // /opslag/{id}
  if (seg[0] === "opslag" && seg[1]) {
    const id = Number(seg[1]);
    return Number.isInteger(id) && id > 0 ? { kind: "post", id } : null;
  }
  // /begivenheder/{id}
  if (seg[0] === "begivenheder" && seg[1]) {
    const id = Number(seg[1]);
    return Number.isInteger(id) && id > 0 ? { kind: "event", id } : null;
  }
  // /profil/{id} — digits only, the profile page's own rule (`parseUserId`, O-21a).
  if (seg[0] === "profil" && seg.length === 2 && /^[1-9][0-9]*$/.test(seg[1]!)) {
    const id = Number(seg[1]);
    return Number.isSafeInteger(id) ? { kind: "profile", id } : null;
  }
  /**
   * /invitationer/link/{token} — an OPEN invitation link (OSO-409).
   *
   * Deliberately not `/invitationer/{token}`, which is the one addressed to a
   * single person: that token is in somebody's mailbox, and a preview card is
   * rendered for whoever the message was pasted in front of. The open link is
   * the one meant to be shared, and this is what makes it look like something
   * when it is (OSO-456).
   */
  if (seg[0] === "invitationer" && seg[1] === "link" && seg[2] && seg.length === 3) {
    const token = safeDecode(seg[2]);
    return token === null ? null : { kind: "invite", token };
  }
  // /invitationer/samtale/{token}: a group conversation's invite link (OSO-1713).
  if (seg[0] === "invitationer" && seg[1] === "samtale" && seg[2] && seg.length === 3) {
    const token = safeDecode(seg[2]);
    return token === null ? null : { kind: "conversationInvite", token };
  }
  return null;
}

/**
 * An id as it appears in a pasted link: an address from before OSO-883 is
 * mapped to the row's id now; anything else is already current.
 */
async function currentId(
  ctx: DataContext,
  entity: "posts" | "documents" | "events" | "users",
  id: number,
): Promise<number> {
  return (await legacyIdsRepo.resolveLegacyId(ctx, entity, id)) ?? id;
}

/**
 * A path segment, decoded — or `null` when it is not decodable.
 *
 * `decodeURIComponent` THROWS on a malformed escape (`%E0%A4%A`), and this
 * function's whole contract is "null when the URL points somewhere else". An
 * uncaught `URIError` answered 500 to a pasted link, where a URL we cannot
 * describe is supposed to get `200 data: null`.
 */
function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * AN ARTICLE FROM THETA'S CARD (OSO-2326 v2). Its group is hidden and its
 * page is not a post's, so it is not the post card (group name, Kommenter):
 * it is the shape every client already draws for a page on the web, filled
 * from the database, since fetching our own page would be refused by the
 * fetcher's own SSRF guard. The headline, the opening of the text, "Nyheder
 * fra Theta", and the article's first picture, else its drawn link-preview
 * card (`next-app/app/om/nyheder/[id]/opengraph-image.tsx`) at the site's
 * own address, never the pasted host's.
 */
async function articlePreview(
  ctx: DataContext,
  article: { postId: number; headline: string; bodyHtml: string },
  url: string,
): Promise<LinkPreview> {
  const image = (await contentRepo.attachmentsFor(ctx, [article.postId]))
    .get(article.postId)
    ?.find((a) => a.kind === "image" && a.status === "ready" && a.extension != null && RASTER_EXTENSIONS.has(a.extension));
  return {
    kind: "external",
    url,
    title: article.headline,
    description: excerptFromHtml(article.bodyHtml) ?? null,
    imageUrl: image
      ? mediaUrlV1(image.uploadId, "grid", await isPublicTier(ctx, image.uploadId))
      : appUrl(`/om/nyheder/${article.postId}/opengraph-image`),
    siteName: t(thetaNewsMessages).siteName,
  };
}

export async function linkPreviewRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/link-previews",
    // Anonymous is a viewer: a link to a public group previews signed out, and
    // everything else resolves to the 404 that a stranger would get anyway.
    visibility: VIEWER_SCOPED,
    summary: "Et rigt kort for et link, der peger ind i Theta.",
    description:
      "Resolves an internal Theta URL to a group, post, event, open " +
      "invitation, DOCUMENT or PROFILE card UNDER " +
      "THE CALLER'S OWN VISIBILITY. A target the caller may not see answers " +
      "404, identically to one that does not exist. A URL that is not a Theta " +
      "link answers 200 with `data: null` — fetch that one yourself.",
    schema: { querystring: Query },
    response: { data: LinkPreviewSchema.nullable() },
    handler: async (request) => {
      const target = parseInternalTarget(request.query.url);

      if (!target) {
        const url = request.query.url;
        const cached = cacheGet(externalCache, url);
        if (cached.hit) return ok(withProxiedImage(cached.value));

        const meta = await fetchExternalPreview(url);
        const value: LinkPreview | null = meta
          ? { kind: "external", url, ...meta }
          : null;
        cacheSet(externalCache, url, value);
        return ok(withProxiedImage(value));
      }

      const preview = await request.data<LinkPreview | null>(async (ctx) => {
        if (target.kind === "group") {
          const ref = parseGroupRef(target.ref);
          if (!ref) return null;
          const access = await groupsRepo.loadGroupAccessByRef(ctx, ref);
          if (!access) return null;
          const row = await groupsRepo.findGroupById(ctx, access.groupId);
          if (!row) return null;
          return {
            kind: "group",
            url: request.query.url,
            id: row.id,
            slug: String(row.id),
            name: row.name,
            // The description is markdown (OSO-1226): a card shows its text,
            // rendered as the group page renders it and flattened, as a post's
            // excerpt is.
            description: row.description?.trim()
              ? excerptFromHtml(renderBody(row.description, { mentions: await groupMentions(ctx, [{ description: row.description }]) }).bodyHtml)
              : null,
            privacyLevel: row.privacyLevel,
            memberCount: row.memberCount ?? null,
            /**
             * THE v1 BUILDER, AND THE TIER. This was `mediaUrlOrNull` —
             * `/theta/media/<id>`, which §2.14 deletes at Step 4, unsigned
             * whatever the group. A link preview is the one place a media URL
             * is most likely to be pasted somewhere else, so an unsigned
             * address for a private group's cover is exactly the leak D16's
             * signature exists to close. `coverTier` asks the ONE predicate.
             */
            imageUrl: await coverTier(ctx, row.coverImageId),
          };
        }

        if (target.kind === "invite") {
          /**
           * THE SAME LOOKUP `GET /invite-links/token/{token}` PERFORMS, and it
           * has to be: the reader may be anonymous, may be a stranger to the
           * group, and the group may be secret — all three are ordinary for a
           * link posted in a group elsewhere — so the capability function is
           * what resolves it, not the table (A10, drizzle/0027). A REVOKED
           * link resolves to nothing, falls to the 404 below, and the composer
           * renders a plain link: revocation takes the group's name back out
           * of every card, which is the whole of revocation.
           *
           * The name and NOTHING else. See `InvitePreviewSchema`.
           */
          const link = await authRepo.findGroupInviteLinkByTokenHash(
            ctx,
            hashToken(expandInviteToken("group-invite-link", target.token)),
          );
          if (!link) return null;
          return {
            kind: "invite",
            url: request.query.url,
            /**
             * THE ADDRESS THE CARD LINKS TO, BUILT HERE — NOT THE PASTED ONE.
             *
             * Every other internal kind is rendered as a path assembled from
             * what this handler resolved (`/grupper/{slug}`, `/opslag/{id}`);
             * `url` is echoed and never followed. The invite card first
             * followed `url`, and that made this endpoint a phishing
             * primitive: the HOST is deliberately not checked (see
             * `parseInternalTarget`), so
             * `https://phish.example/invitationer/link/<a real token>`
             * resolved against the PATH and came back as a
             * first-party-looking "Du er inviteret til {gruppe}" card — with
             * no domain shown anywhere, unlike the external card — whose link
             * left the site.
             *
             * The token is re-encoded rather than trusted: it has just been
             * proven to name a live link, but this is a path either way.
             */
            path: `/invitationer/link/${encodeURIComponent(target.token)}`,
            groupName: link.groupName,
          };
        }

        if (target.kind === "conversationInvite") {
          /**
           * A GROUP CONVERSATION'S INVITE LINK (OSO-1713), ON THE SAME CARD:
           * `kind: "invite"`, so a client from before it draws "Du er
           * inviteret til …" with the chat's name ("en gruppesamtale" when it
           * has none) rather than meeting a kind it does not know. The same
           * lookup as `GET /conversation-invite-links/token/{token}`, as the
           * viewer: a link that is dead for them is a plain link. The path
           * is built here, for the reason above.
           */
          const link = await conversationInvitesRepo.resolveByTokenHash(
            ctx,
            hashToken(expandInviteToken("conversation-invite-link", target.token)),
          );
          if (!link) return null;
          return {
            kind: "invite",
            url: request.query.url,
            path: `/invitationer/samtale/${encodeURIComponent(target.token)}`,
            groupName: link.name ?? t(conversationMessages).unnamedGroupConversation,
          };
        }

        /**
         * A FILE IN A GROUP'S DOCUMENT TAB — OSO-613.
         *
         * FROM THE ROW, NOT FROM A FETCH. `fetchExternalPreview` is the
         * outward crawler and it blocks loopback and private addresses on
         * purpose; aiming it at our own host would be refused by its own SSRF
         * guard and would be the wrong mechanism anyway — every field below is
         * already in `documents` and its join, one query away, under the
         * caller's own transaction.
         *
         * WHICH IS ALSO WHAT MAKES IT THE READER'S CARD AND NOT THE SHARER'S.
         * `findDocumentById` carries the group content rule, so this resolves
         * to `null` — and then to the 404 below, and then to a plain link in
         * the client — for anybody who may not read the group. A card built
         * from the sharer's view would put a private group's FILENAMES in
         * front of whoever the link was forwarded to. Same rule as NP6.
         */
        if (target.kind === "document") {
          const row = await documentsRepo.findDocumentById(
            ctx,
            await currentId(ctx, "documents", target.id),
          );
          if (!row) return null;
          return {
            kind: "document",
            url: request.query.url,
            id: row.id,
            title: row.title,
            extension: row.extension,
            filesize: row.filesize,
            /**
             * THE NAME, not the folder. A preview card prints "ligger i
             * Referater"; it has nothing to do with the id, and a card that
             * carried one would be the only place in this surface where a
             * folder is addressable without the group that owns it.
             */
            folder: row.folder?.name ?? null,
            groupName: row.groupName,
            groupSlug: String(row.groupId),
          };
        }

        /**
         * A PROFILE — OSO-769. The answer `GET /users/{id}` gives: nobody
         * signed out gets a person (OSO-695), and a staged invite placeholder
         * is nobody's profile. Before this the URL fell through to the
         * anonymous crawler, which the page answers with the generic card.
         */
        if (target.kind === "profile") {
          if (ctx.viewer.id == null) return null;
          const profile = await usersRepo.findUserProfileById(
            ctx,
            await currentId(ctx, "users", target.id),
          );
          if (!profile || profile.staged) return null;
          return {
            kind: "profile",
            url: request.query.url,
            user: userSummary(profile),
            bio: profile.bioText?.trim() || null,
          };
        }

        if (target.kind === "post") {
          const article = await thetaNewsRepo.findThetaNewsArticle(ctx, await currentId(ctx, "posts", target.id));
          if (article) return await articlePreview(ctx, article, request.query.url);
          const row = await contentRepo.findFeedItem(
            ctx,
            await currentId(ctx, "posts", target.id),
          );
          /**
           * HELD OR STILL TRANSCODING IS NO CARD, for anybody (OSO-929).
           * `findFeedItem` admits a held post to its author and the group's
           * moderators and an unpublished one to its author — right for the
           * feed, where it is labelled as such, wrong for a card dropped into
           * somebody else's thread, which carries no such label. An
           * unpublished post gets its card once its video lands.
           */
          if (!row || row.hiddenAt != null || row.publishedAt == null) return null;
          /**
           * AN ANONYMOUS POST HAS NO AUTHOR HERE EITHER — the feed card's rule
           * (`author: null`, serialize.ts). This branch used to name one.
           * A post with no author row at all (`ON DELETE SET NULL`) is the
           * same null.
           */
          const author =
            row.isAnonymous || row.authorId == null
              ? null
              : userSummary({
                  id: row.authorId,
                  name: row.authorName,
                  avatarUploadId: row.authorAvatarUploadId,
                  isBot: row.authorIsBot ?? false,
                  nameVerified: row.authorNameVerified ?? false,
                });
          /**
           * THE FIRST PICTURE, OSO-760 — out of the attachments the feed card
           * would show this caller (`attachmentsFor` under the same
           * transaction as `findFeedItem`), raster only, since that is what
           * a rendition can be made from — and at the feed's own `grid`
           * rendition, not a 2048 px `cover` for a 400 px card.
           */
          const image = (await contentRepo.attachmentsFor(ctx, [row.id]))
            .get(row.id)
            ?.find(
              (a) =>
                a.kind === "image" &&
                a.status === "ready" &&
                a.extension != null &&
                RASTER_EXTENSIONS.has(a.extension),
            );
          return {
            kind: "post",
            url: request.query.url,
            id: row.id,
            // An image-only post has no text at all; the card falls back to
            // the group name rather than showing an empty line.
            excerpt: excerptFromHtml(row.bodyHtml) ?? "",
            // `displayName` — the one label rule (O-21/O-22). It used to
            // fall back to the handle, which no longer exists; a nameless
            // author is `Bruger {id}`, and a post with no author at all
            // (deleted account, `ON DELETE SET NULL`) has no name to give.
            // Nor does an anonymous post: the feed hides its author from
            // everybody, and a pasted link must not undo that (OSO-884).
            authorName:
              row.isAnonymous || row.authorId == null
                ? ""
                : displayName({ id: row.authorId, name: row.authorName }),
            author,
            isAnonymous: row.isAnonymous,
            groupName: row.groupName ?? null,
            groupSlug: row.groupId == null ? null : String(row.groupId),
            imageUrl: image
              ? mediaUrlV1(image.uploadId, "grid", await isPublicTier(ctx, image.uploadId))
              : null,
            createdAt: new Date(row.createdAt).toISOString(),
            isPublic: row.isPublic,
          };
        }

        const ev = await eventsRepo.findEvent(ctx, await currentId(ctx, "events", target.id));
        if (!ev) return null;
        return {
          kind: "event",
          url: request.query.url,
          id: ev.id,
          title: ev.title,
          startsAt: new Date(ev.startsAt).toISOString(),
          location: ev.location?.trim() || null,
          imageUrl: await coverTier(ctx, ev.coverImageId),
        };
      });

      // Not visible and not there are one answer (D7).
      if (!preview) throw new Problem("notFound");
      return ok(preview);
    },
  });

  /* ------------------------------------------------- the picture, proxied */

  defineRoute(app, {
    method: "GET",
    url: "/link-previews/image",
    /**
     * `signed`, for the reason `GET /media/:id/:rendition` is: anonymous may
     * call it, and what authorizes the call is the URL's own signature rather
     * than a session. Here the signature does not protect the BYTES — they are
     * a public image on somebody else's website — it bounds WHICH addresses
     * this service can be made to fetch. See `image-proxy.ts`.
     */
    visibility: SIGNED,
    summary: "Hent billedet til et linkkort gennem os.",
    description:
      "Serves the `og:image` of an external link preview from this origin, so " +
      "that rendering a feed does not send every reader's IP address to every " +
      "site anybody has linked to. `?url=&exp=&sig=` is minted by " +
      "`GET /link-previews`; a bad, missing or expired signature is a 404.",
    schema: { querystring: ImageQuery },
    response: { bytes: true, contentType: "image/*" },
    handler: async (request, reply) => {
      const { url, exp, sig } = request.query;
      if (!verifyImageSignature(url, exp, sig)) throw new Problem("notFound");

      const image = await fetchRemoteImage(url);
      if (!image) throw new Problem("notFound");

      hardenedHeaders(reply);
      return reply
        .header("cache-control", publicCacheFor(exp))
        .type(image.contentType)
        .send(image.bytes);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/link-previews/youtube-thumbnail/:videoId",
    /**
     * GENUINELY PUBLIC, and unsigned where the sibling above is signed: the
     * route builds the address itself out of an 11-character video id, so the
     * set of things it can be made to fetch is "YouTube thumbnails". There is
     * nothing a signature would narrow — the same argument `letter-avatars`
     * makes, where the image is a pure function of the path.
     */
    visibility: PUBLIC,
    summary: "Plakatbilledet til en YouTube-video.",
    description:
      "The still behind the click-to-play facade, fetched from YouTube by us " +
      "rather than by the reader — so a post with a video contacts Google for " +
      "the first time when the reader presses play. 404 for a video with no " +
      "thumbnail.",
    schema: { params: ThumbnailParams },
    response: { bytes: true, contentType: "image/jpeg" },
    handler: async (request, reply) => {
      const image = await fetchRemoteImage(
        youtubeThumbnailSource(request.params.videoId),
      );
      if (!image) throw new Problem("notFound");

      hardenedHeaders(reply);
      return reply
        .header("cache-control", "public, max-age=86400")
        .type(image.contentType)
        .send(image.bytes);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/link-previews/youtube/:videoId",
    /**
     * Not an answer from `GET /link-previews`: every composer renders a card
     * for whatever that one answers, so it would put a second card beside
     * every player.
     */
    visibility: PUBLIC,
    summary: "Titel og kanal for en YouTube-video.",
    description:
      "The click-to-play facade's title and channel, from YouTube's oEmbed " +
      "fetched by us (OSO-899). `data: null` when there is nothing to print.",
    schema: { params: ThumbnailParams },
    response: { data: YouTubeVideoSchema.nullable() },
    handler: async (request, reply) => {
      const video = await youtubeVideo(request.params.videoId);
      // Browsers keep only a title: a null may be YouTube's bad minute.
      if (video) reply.header("cache-control", "public, max-age=3600");
      return ok(video);
    },
  });
}

/**
 * `Cache-Control` for a proxied card image.
 *
 * `public`, unlike `privateCacheFor`'s media answer, because the bytes are a
 * public image and the signature is in the URL — so a shared cache keyed on
 * that URL serves exactly the readers who were entitled to ask. Bounded by the
 * credential's own remaining life for the reason media is: a cache entry that
 * outlives its signature revalidates into a 404.
 */
function publicCacheFor(expiresAt: number, now: number = Date.now()): string {
  const remaining = expiresAt - Math.floor(now / 1000) - 1;
  return `public, max-age=${Math.max(0, remaining)}`;
}

/**
 * A cover image URL for a preview card, on the signed v1 builder.
 *
 * `null` in, `null` out — and no query for a target with no cover, because
 * there is no URL to sign. Otherwise the tier is `modules/media/tier.ts`, the
 * one canonical predicate, never the group's privacy level or the event's
 * `isPrivate` flag: those are a SECOND statement of a rule `src/data/media.ts`
 * states once, and they answer differently (a PRIVATE group's cover is public
 * tier — the shell rule — while a SECRET group's is not).
 */
async function coverTier(
  ctx: DataContext,
  coverImageId: number | null,
): Promise<string | null> {
  if (coverImageId == null) return null;
  /**
   * `cover`, not `full`. This is the FIFTH cover producer — the other four are
   * the group, profile and event serializers — and it has the same problem
   * they had: `full` is the original bytes, and there is no dimension cap at
   * upload (D4), so a 12 MP photo named as a group cover would arrive whole
   * inside a link-preview card. See COVER_VARIANT in `modules/media/variants.ts`.
   *
   * `cover` and not `card`, even though this card is the smallest surface a
   * cover is painted into: it is the SAME image the group page just rendered at
   * `cover`, so reusing that name is one stored rendition and one browser cache
   * entry instead of two. The ceiling is the point here, not per-surface fit.
   */
  return mediaUrlV1VariantOrNull(
    coverImageId,
    COVER_VARIANT,
    await isPublicTier(ctx, coverImageId),
  );
}
