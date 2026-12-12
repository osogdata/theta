import type { components } from "@theta/api-client";

import type { Call } from "../post/api";
import type { CardPost } from "../post/types";

type S = components["schemas"];
export type ThetaNewsSettings = S["ThetaNewsSettings"];
export type ThetaNewsTop = S["ThetaNewsTop"];

/**
 * NYHEDER FRA THETA (OSO-2326), spread into `createApi` (src/dm/api.ts): the
 * articles (PostCards carrying `thetaNews`), the feed's slim card, and the
 * member's two switches. Writing an article is the web's.
 */
export function thetaNewsCalls(call: Call) {
  return {
    thetaNews: (q: { cursor?: string; limit?: number } = {}) => call<CardPost[]>({ method: "GET", path: "/theta-news", query: q }),
    /** The feed's slim card: the newest article until it is opened or closed, or null. */
    thetaNewsTop: () => call<ThetaNewsTop>({ method: "GET", path: "/theta-news/top" }),
    thetaNewsSeen: (postId: number) => call<null>({ method: "POST", path: "/theta-news/seen", body: { postId } }),
    thetaNewsSettings: () => call<ThetaNewsSettings>({ method: "GET", path: "/me/theta-news" }),
    updateThetaNewsSettings: (patch: { push?: boolean; inFeed?: boolean }) => call<ThetaNewsSettings>({ method: "PUT", path: "/me/theta-news", body: patch }),
  };
}
