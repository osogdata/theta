import type { components, Page, PostCard } from "@theta/api-client";
import { dataOf, pageOf, thetaApi, unwrapV1 } from "./theta";

/**
 * "NYHEDER FRA THETA" (OSO-2326): the blog's own routes. An article is read
 * and (its body) edited through the ordinary `/posts/{id}` routes, and takes
 * no comment or reaction; these are the index, the slim feed card, the
 * member's two switches and the site admins' composer.
 */

type Schemas = components["schemas"];
export type ThetaNewsTop = Schemas["ThetaNewsTop"];
/** What the slim card reads of the top post (the rest of the card is there for v1 app bundles). */
export type ThetaNewsSlim = Pick<Schemas["ThetaNewsTopPost"], "id" | "headline" | "publishAt">;
export type ThetaNewsSettings = Schemas["ThetaNewsSettings"];
export type CreateThetaNewsInput = Schemas["CreateThetaNewsInput"];
export type UpdateThetaNewsInput = Schemas["UpdateThetaNewsInput"];

/** Published posts newest first; a site admin's list holds the scheduled ones too. */
export async function fetchThetaNews(cursor: string | null): Promise<Page<PostCard>> {
  return pageOf<PostCard>(
    await thetaApi.http.GET("/theta-news", { params: { query: cursor ? { cursor } : {} } }),
  );
}

/** The slim feed card: the newest article the member has not opened or closed, or `null`. */
export async function fetchThetaNewsTop(): Promise<ThetaNewsTop> {
  return dataOf<ThetaNewsTop>(await thetaApi.http.GET("/theta-news/top", {}));
}

export async function markThetaNewsSeen(postId: number): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.POST("/theta-news/seen", {
      body: { postId: postId as Schemas["ThetaNewsSeenInput"]["postId"] },
    }),
  );
}

export async function fetchThetaNewsSettings(): Promise<ThetaNewsSettings> {
  return dataOf<ThetaNewsSettings>(await thetaApi.http.GET("/me/theta-news", {}));
}

export async function updateThetaNewsSettings(
  body: Schemas["UpdateThetaNewsSettingsInput"],
): Promise<ThetaNewsSettings> {
  return dataOf<ThetaNewsSettings>(await thetaApi.http.PUT("/me/theta-news", { body }));
}

/** "Udgiv og send til N": the members who would get the push right now. */
export async function fetchThetaNewsAudience(): Promise<number> {
  return dataOf<Schemas["ThetaNewsAudience"]>(await thetaApi.http.GET("/theta-news/audience", {}))
    .pushCount;
}

export async function createThetaNews(body: CreateThetaNewsInput): Promise<PostCard> {
  return dataOf<PostCard>(await thetaApi.http.POST("/theta-news", { body }));
}

export async function updateThetaNews(id: number, body: UpdateThetaNewsInput): Promise<PostCard> {
  return dataOf<PostCard>(
    await thetaApi.http.PATCH("/theta-news/{id}", { params: { path: { id } }, body }),
  );
}

export async function deleteThetaNews(id: number): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/theta-news/{id}", { params: { path: { id } } }));
}
