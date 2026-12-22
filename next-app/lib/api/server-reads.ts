import { cache } from "react";
import { unstable_rethrow } from "next/navigation";
import {
  isThetaError,
  type FeedEntry,
  type Group,
  type GroupFeedSort,
  type Page,
  type Post,
  type PostCard,
} from "@theta/api-client";
import { thetaServerApi } from "@/lib/api/theta-server";
import { dataOf, pageOf, pollablePageOf } from "@/lib/api/theta";

/**
 * ============================================================================
 * ONE SERVER-SIDE READ PER REQUEST, SHARED BY EVERY ASKER
 * ============================================================================
 *
 * These exist as a module of their own for one reason: `cache()` deduplicates
 * by FUNCTION IDENTITY, and the callers are in different files that Next
 * renders as one request — `app/grupper/[slug]/layout.tsx`, the page under it,
 * and that page's `generateMetadata`. A `cache()` wrapper declared in any one
 * of them would be a different function to the others, and the request would
 * make the same read two or three times over. So the identity has to live
 * somewhere they can all import it from, and this is that place.
 *
 * WHAT THEY ARE FOR. The group and the post were already being fetched
 * server-side to build a share card and then thrown away, while the browser
 * fetched them again after ~470 kB of JavaScript had loaded. The routes now
 * pass these answers down as props and the hooks take them as `initialData`, so
 * the group header, the post and the feed are in the HTML rather than behind a
 * skeleton. NOT a dehydrated cache: `<HydrationBoundary>` does not populate
 * during the SSR pass here — `app/grupper/[slug]/layout.tsx` has the
 * measurement.
 *
 * WHY THEY RETURN `null` RATHER THAN THROW. A 404 is a real answer here (D7) —
 * a secret group, a deleted post and one that never existed are deliberately
 * identical — and a transport failure must not fail the page either, because
 * the client will fetch the same document a moment later and answer for itself.
 * `null` means "seed nothing", and the screens behave exactly as they did before
 * this seeding existed — which for the group layout and, since OSO-691, for the
 * profile means a message and a retry. Anything that is not an `Error` at all is
 * re-thrown: that is a bug, not an answer.
 *
 * AND `unstable_rethrow` COMES FIRST IN EVERY CATCH. Next's own control-flow
 * signals travel as exceptions and are all `instanceof Error` — `notFound()`,
 * `redirect()`, and the dynamic-rendering bailout — so the line below them would
 * quietly turn each into `null`: a redirect swallowed, or an empty feed baked
 * into a prerender instead of forcing a dynamic render. Latent while these
 * routes are dynamic and nothing calls `notFound()` through a loader; live the
 * day PPR or `generateStaticParams` arrives, and it would present as "the
 * seeding broke".
 *
 * PRIVACY IS THE SERVER'S, AS IT ALWAYS WAS. `thetaServerApi()` forwards the
 * viewer's cookie (§5.4), so these reads are answered under the same row-level
 * rules as the browser's own — a post in a private or secret group is a 404 for
 * anyone who is not a member, and seeds nothing.
 *
 * A COOKIELESS CALLER STILL GETS A PUBLIC GROUP. `middleware.ts` lets a
 * non-browser request through with no session so link previews resolve, and
 * `GET /posts/{id}` is viewer-scoped rather than session-required — so for a
 * `public_group` these loaders resolve anonymously and the body lands in the
 * HTML. That is accepted, not accidental: the backend already serves the same
 * document to anyone who asks `/api/v1/posts/{id}` directly. The boundary is
 * the visibility predicate's, not this file's.
 *
 * (An earlier version of this comment said a crawler "seeds nothing at all".
 * That was simply wrong, and it was wrong in three files at once — see
 * `middleware.ts` and the post page, which carry the corrected note.)
 */

/** The first page and its validator belong to this request's viewer. */
export const loadHomeFeed = cache(async () => {
  try {
    const api = await thetaServerApi();
    const result = pollablePageOf<FeedEntry>(
      await api.http.GET("/feed", { params: { query: { sort: "newest" } } })
    );
    return result.unchanged ? null : result;
  } catch (error) {
    unstable_rethrow(error);
    if (!isThetaError(error) && !(error instanceof Error)) throw error;
    return null;
  }
});

/** One group, by slug or id (D8), or `null` if it does not resolve. */
export const loadGroup = cache(async (ref: string): Promise<Group | null> => {
  try {
    const api = await thetaServerApi();
    return await api.group(ref);
  } catch (error) {
    unstable_rethrow(error); // see the header
    if (!isThetaError(error) && !(error instanceof Error)) throw error;
    return null;
  }
});

/** One post, or `null` if it does not resolve for this viewer. */
export const loadPost = cache(async (postId: number): Promise<Post | null> => {
  try {
    const api = await thetaServerApi();
    return dataOf<Post>(
      await api.http.GET("/posts/{id}", { params: { path: { id: postId } } })
    );
  } catch (error) {
    unstable_rethrow(error); // see the header
    if (!isThetaError(error) && !(error instanceof Error)) throw error;
    return null;
  }
});

/**
 * THE FIRST PAGE of a group's feed, in one sort — the last blocking read on the
 * group page (OSO-687).
 *
 * NO `ifChanged` TOKEN IS SENT, so this is always a full document: the token is
 * per-caller memory and the browser has none yet. That is the same trade the
 * post page took — see `useFeedItem`'s note — and it costs one full read the
 * 1 Hz poll was about to make anyway.
 *
 * ONLY THE FIRST PAGE, and deliberately: `useV1GroupPosts` bounds its poll to
 * page one for the reason that hook states, and somebody who has scrolled into
 * history is reading rather than waiting for the screen to appear. The cursor
 * pages stay the client's.
 *
 * The SORT is a parameter because it is part of the cache key, and the caller
 * must seed the sort it will actually render — `GroupFeedClient` holds the sort
 * in client state, so a seed read with one sort and applied to another would be
 * the wrong list under the right key. `app/grupper/[slug]/(diskussion)/page.tsx` passes the
 * default and guards the application.
 */
export const loadGroupPosts = cache(
  async (ref: string, sort: GroupFeedSort): Promise<Page<PostCard> | null> => {
    try {
      const api = await thetaServerApi();
      const result = await api.groupPosts(ref, { sort });
      // `unchanged` is unreachable without a token, and the branch exists only
      // because the type is discriminated.
      return result.unchanged ? null : result.data;
    } catch (error) {
      unstable_rethrow(error); // see the header
      if (!isThetaError(error) && !(error instanceof Error)) throw error;
      return null;
    }
  },
);

/**
 * The first page of "Nyheder fra Theta" (OSO-2326), so `/om/nyheder` has its
 * posts in the HTML like the rest of `/om`. With the viewer's cookie: a site
 * admin's page holds the scheduled ones too. `null` on any failure, and the
 * client reads it again.
 */
export const loadThetaNews = cache(async (): Promise<Page<PostCard> | null> => {
  try {
    const api = await thetaServerApi();
    return pageOf<PostCard>(await api.http.GET("/theta-news", {}));
  } catch (error) {
    unstable_rethrow(error); // see the header
    if (!isThetaError(error) && !(error instanceof Error)) throw error;
    return null;
  }
});
