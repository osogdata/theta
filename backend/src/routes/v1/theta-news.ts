import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { contentRepo, thetaNewsRepo } from "../../data/index.ts";
import { cursorFingerprint, decodeCursor, limitOf, pageInfo, paginationFields } from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute, PUBLIC, STAFF } from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { t } from "../../lib/i18n.ts";
import thetaNewsMessages from "../../messages/theta-news.ts";
import { THETA_NEWS_CARD_DAYS } from "../../modules/theta-news/names.ts";
import { createThetaNewsPost, thetaNewsCards } from "../../modules/theta-news/posts.ts";
import { PostCardSchema } from "../../schemas/posts.ts";
import {
  CreateThetaNewsBodySchema,
  ThetaNewsAudienceSchema,
  ThetaNewsSeenBodySchema,
  ThetaNewsSettingsSchema,
  ThetaNewsTopSchema,
  UpdateThetaNewsBodySchema,
  UpdateThetaNewsSettingsBodySchema,
} from "../../schemas/theta-news.ts";

/**
 * "NYHEDER FRA THETA" (OSO-2326): the team's miniblog. Design:
 * theta-internal/plans/superpowers/specs/2026-12-12-theta-news-design.md.
 *
 * The posts themselves are read, reacted to and commented on at the ordinary
 * `/posts/{id}` addresses; these are the blog's own: its list, the feed card,
 * the member's two switches, and the site admins' composer.
 */

const NewsIdParams = z.object({ id: z.coerce.number().int().positive() });
const CARD_WINDOW_MS = THETA_NEWS_CARD_DAYS * 24 * 3600_000;

export async function thetaNewsRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/theta-news",
    visibility: PUBLIC,
    summary: "Nyheder fra Theta: opslagene, nyeste først.",
    description:
      "Public (D7): the published posts, newest first by `thetaNews.publishAt`, " +
      "as `PostCard`s carrying `thetaNews`. A site admin's list holds the " +
      "scheduled posts too, at their place in time (`thetaNews.published: " +
      "false`). Cursor-paged.",
    schema: { querystring: z.strictObject({ ...paginationFields }) },
    response: { collection: PostCardSchema },
    handler: async (request) => {
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("theta-news", "v1");
      const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;
      const result = await request.data(async (ctx) => {
        const page = await thetaNewsRepo.thetaNewsPage(ctx, { limit, after });
        const cards = await thetaNewsCards(
          ctx,
          page.rows.map((r) => r.postId),
        );
        return { page, cards };
      });
      return okPage(
        result.cards,
        pageInfo({ limit, hasMore: result.page.hasMore, fingerprint, last: result.page.last }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/theta-news/top",
    visibility: AUTHENTICATED,
    summary: "Kortet øverst i feedet: det nyeste opslag fra Theta.",
    description:
      "The feed card (D8), never inside `/feed`: the newest published post, " +
      "or `post: null` when the member turned \"Vis i mit feed\" off, has " +
      "seen it (`POST /theta-news/seen`), it came out more than 7 days " +
      "ago, or before the member signed up. A newer post brings a card back. `askPush` (D10): the member has " +
      "not answered the push question and there is a card to ask it on.",
    response: { data: ThetaNewsTopSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const top = await request.data(async (ctx) => {
        const state = await thetaNewsRepo.readerState(ctx, user.id);
        if (!state.inFeed) return { post: null, askPush: false };
        const newest = await thetaNewsRepo.newestPublished(ctx);
        if (!newest) return { post: null, askPush: false };
        if (Date.now() - newest.publishAt.getTime() > CARD_WINDOW_MS) return { post: null, askPush: false };
        // A newcomer's first screen is their welcome, not news from before
        // they came: the next post is their first card (and push question).
        if (state.signedUpAt && state.signedUpAt.getTime() > newest.publishAt.getTime()) {
          return { post: null, askPush: false };
        }
        if (state.seenAt && state.seenAt.getTime() >= newest.publishAt.getTime()) {
          return { post: null, askPush: false };
        }
        const [card] = await thetaNewsCards(ctx, [newest.postId]);
        if (!card) return { post: null, askPush: false };
        return { post: card, askPush: state.push === null };
      });
      return ok(top);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/theta-news/seen",
    visibility: AUTHENTICATED,
    unverified: "allowed",
    summary: "Kortet fra Theta er set.",
    description:
      "204. The card for `postId` was on screen for about a second, or its " +
      "page was opened (D8): `GET /theta-news/top` answers `post: null` until " +
      "a newer post comes out. Idempotent; a mark for an older post than one " +
      "already seen changes nothing. 404 for a post the viewer cannot read.",
    schema: { body: ThetaNewsSeenBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      await request.data(async (ctx) => {
        const post = await thetaNewsRepo.findThetaNewsPost(ctx, request.body.postId);
        if (!post || !post.published) throw new Problem("notFound");
        await thetaNewsRepo.markSeen(ctx, user.id, post.publishAt);
      });
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/theta-news",
    visibility: AUTHENTICATED,
    summary: "Mine valg for Nyheder fra Theta.",
    description:
      "The member's two switches (D9, D10, D12): the push answer (`null` = not " +
      "asked, counts as no) and \"Vis i mit feed\". The same values on " +
      "`/om/nyheder` and in Indstillinger › Notifikationer.",
    response: { data: ThetaNewsSettingsSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const state = await request.data((ctx) => thetaNewsRepo.readerState(ctx, user.id));
      return ok({ push: state.push, inFeed: state.inFeed });
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/me/theta-news",
    visibility: AUTHENTICATED,
    unverified: "allowed",
    summary: "Gem mine valg for Nyheder fra Theta.",
    description:
      "Each field given is written, absent ones stay. `push: true` is the " +
      "card's \"Ja tak\" (the client then asks for the OS or browser push " +
      "permission as it does elsewhere), `push: false` its \"Nej tak\"; either " +
      "answer removes the question for good. Answers with the new values.",
    schema: { body: UpdateThetaNewsSettingsBodySchema },
    response: { data: ThetaNewsSettingsSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const body = request.body;
      const state = await request.data(async (ctx) => {
        await thetaNewsRepo.setReaderState(ctx, user.id, {
          ...(body.push !== undefined ? { push: body.push } : {}),
          ...(body.inFeed !== undefined ? { inFeed: body.inFeed } : {}),
        });
        return thetaNewsRepo.readerState(ctx, user.id);
      });
      return ok({ push: state.push, inFeed: state.inFeed });
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/theta-news/audience",
    visibility: STAFF,
    summary: "Hvor mange en ny nyhed bliver sendt til.",
    description:
      "Site admins only. \"Udgiv og send til N\" (D13): the members who said " +
      "yes to the push right now.",
    response: { data: ThetaNewsAudienceSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const pushCount = await request.data((ctx) => thetaNewsRepo.pushAudienceCount(ctx));
      return ok({ pushCount });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/theta-news",
    visibility: STAFF,
    status: 201,
    summary: "Skriv en nyhed fra Theta.",
    description:
      "Site admins only (D4). The body and pictures are a post's; pictures " +
      "are uploaded under `{\"type\":\"theta_news\"}`. `publishAt` absent or " +
      "past: published now; future: scheduled, seen by site admins only " +
      "until then. Either way the members who said yes are pushed within a " +
      "minute of its time, once. Answers the card; `Location` is the post.",
    schema: { body: CreateThetaNewsBodySchema },
    response: { data: PostCardSchema },
    handler: async (request, reply) => {
      requireSiteAdmin(request);
      const user = request.optionalUser()!;
      const card = await request.data((ctx) => createThetaNewsPost(ctx, user.id, request.body));
      void reply.header("Location", `/api/v1/posts/${card.id}`);
      return ok(card);
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/theta-news/:id",
    visibility: STAFF,
    summary: "Ret overskrift, tidspunkt eller kommentarer på en nyhed.",
    description:
      "Site admins only (D4, D13). The body and pictures are edited through " +
      "`PATCH /posts/{id}`. `publishAt` only while the post is scheduled " +
      "(409 after it is out); a time in the past publishes it now. An edit " +
      "never pushes again. Answers the card.",
    schema: { params: NewsIdParams, body: UpdateThetaNewsBodySchema },
    response: { data: PostCardSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const postId = request.params.id;
      const body = request.body;
      const card = await request.data(async (ctx) => {
        const row = await thetaNewsRepo.lockThetaNewsPost(ctx, postId);
        const post = row ? await contentRepo.findPostForWrite(ctx, postId) : null;
        if (!row || !post || post.deletedAt) throw new Problem("notFound");
        // A time in the past publishes it now, on the database's clock.
        let publishAt: Date | undefined;
        if (body.publishAt !== undefined) {
          if (row.pushedAt != null || row.published) {
            throw new Problem("conflict", { message: t(thetaNewsMessages).alreadyPublished });
          }
          publishAt = new Date(body.publishAt);
        }
        await thetaNewsRepo.updateThetaNewsPost(ctx, postId, {
          ...(body.headline !== undefined ? { headline: body.headline } : {}),
          ...(publishAt ? { publishAt } : {}),
          ...(body.commentsClosed !== undefined ? { commentsClosed: body.commentsClosed } : {}),
        });
        const [updated] = await thetaNewsCards(ctx, [postId]);
        if (!updated) throw new Problem("internalError");
        return updated;
      });
      return ok(card);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/theta-news/:id",
    visibility: STAFF,
    summary: "Slet en nyhed fra Theta.",
    description:
      "Site admins only (D4, D13). Deletes the post, its card everywhere, and " +
      "a scheduled post's push. 204.",
    schema: { params: NewsIdParams },
    response: { noContent: true },
    handler: async (request) => {
      requireSiteAdmin(request);
      const user = request.optionalUser()!;
      const postId = request.params.id;
      await request.data(async (ctx) => {
        await contentRepo.lockPostRemoval(ctx, postId);
        const row = await thetaNewsRepo.lockThetaNewsPost(ctx, postId);
        const post = row ? await contentRepo.findPostForWrite(ctx, postId) : null;
        if (!row || !post || post.deletedAt) throw new Problem("notFound");
        await contentRepo.softDeletePost(ctx, postId, user.id);
      });
    },
  });
}
