import type { components } from "@theta/api-client";

import type { Call } from "../post/api";
import type { CardPost } from "../post/types";

type S = components["schemas"];
export type ThetaNewsSettings = S["ThetaNewsSettings"];
export type ThetaNewsTop = Omit<S["ThetaNewsTop"], "post"> & { post: CardPost | null };

/**
 * NYHEDER FRA THETA (OSO-2326), spread into `createApi` (src/dm/api.ts): the
 * blog's posts, the feed's card, and the member's two switches. Writing a post
 * is the web's (D16).
 */
export function thetaNewsCalls(call: Call) {
  return {
    thetaNews: (q: { cursor?: string; limit?: number } = {}) => call<CardPost[]>({ method: "GET", path: "/theta-news", query: q }),
    /** The feed's card (D8): the newest post until it is seen, and whether to ask about push. */
    thetaNewsTop: () => call<ThetaNewsTop>({ method: "GET", path: "/theta-news/top" }),
    thetaNewsSeen: (postId: number) => call<null>({ method: "POST", path: "/theta-news/seen", body: { postId } }),
    thetaNewsSettings: () => call<ThetaNewsSettings>({ method: "GET", path: "/me/theta-news" }),
    updateThetaNewsSettings: (patch: { push?: boolean; inFeed?: boolean }) => call<ThetaNewsSettings>({ method: "PUT", path: "/me/theta-news", body: patch }),
  };
}
