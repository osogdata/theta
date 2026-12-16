import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isThetaError, type Post } from "@theta/api-client";
import { thetaServerApi } from "@/lib/api/theta-server";
import { dataOf } from "@/lib/api/theta";
import { parsePostId } from "@/lib/postHref";

/**
 * The bare `/opslag/{id}` address, kept working because it is what every link
 * shared before posts lived under their group.
 *
 * `GET /posts/{id}` carries the group it belongs to, so the bespoke
 * `/theta/topics/{id}/category-slug` route — one endpoint whose whole job was
 * to answer half of a document — has nothing left to answer. The read goes
 * through the server client so the viewer's cookie is forwarded (§5.4): a post
 * in a private group must resolve for a member and 404 for anybody else, and
 * an anonymous fetch would silently make it 404 for everyone.
 *
 * A 404 is the answer for "does not exist" and for "you may not see it",
 * deliberately identically (D7). Both land on the feed, which is what the old
 * fallback did and is the only thing this page can usefully do with either.
 */
export default async function PostRedirectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  /**
   * `parsePostId`, NOT `Number(id)` — one rule for one segment. This route and
   * `/grupper/{slug}/opslag/{id}` address the same post, and while this file
   * parsed with `Number` they disagreed: `/opslag/7e2` redirected to post 700
   * while `/grupper/x/opslag/7e2` answered "findes ikke". `lib/postHref.ts` has
   * why the strict form is the right one.
   */
  const postId = parsePostId(id);

  let target: string | null = null;
  if (postId !== null) {
    try {
      const api = await thetaServerApi();
      const post = dataOf<Post>(
        await api.http.GET("/posts/{id}", { params: { path: { id: postId } } })
      );
      // An event's post lives under the event, not its (possibly hidden) group: its permalink says where (OSO-1643).
      // So does a "Nyheder fra Theta" post, under the blog (OSO-2326).
      target = post.discussionEvent || post.thetaNews ? post.permalink : `/grupper/${post.group.slug}/opslag/${postId}`;
    } catch (error) {
      /**
       * A denied read and a missing post are the same answer, and neither is
       * worth a retry. A TRANSPORT failure lands in the same place, which is
       * what this comment always said and what the code did not do: it
       * re-threw anything that was not a `ThetaError`.
       *
       * That became load-bearing when `thetaServerApi` grew a five-second
       * `AbortSignal.timeout` — a slow-but-working backend turned a shared link
       * into a 500 here, while every other caller degraded. A `TimeoutError` is
       * an `Error`, not a `ThetaError`, so it now falls through to `/feed` like
       * the rest. Anything that is not an `Error` at all is still a bug and
       * still re-thrown.
       */
      if (!isThetaError(error) && !(error instanceof Error)) throw error;
    }
  }

  if (target) redirect(target);
  /**
   * SIGNED OUT, A POST THAT DID NOT RESOLVE MAY BE ONE THEY CAN READ ONCE IN.
   * This is the link a post's share button hands out (OSO-883), so a private
   * group's post shared with a member who is signed out on this browser lands
   * here — and sending them to /feed would lose the post across the login.
   * The login page comes back to this address, which then resolves.
   */
  if (postId !== null && !(await cookies()).has("_t")) {
    redirect(`/login?redirect=${encodeURIComponent(`/opslag/${postId}`)}`);
  }
  redirect("/feed");
}
