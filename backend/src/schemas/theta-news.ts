import { z } from "zod";
import { THETA_NEWS_HEADLINE_MAX } from "../modules/theta-news/names.ts";
import { entityId, timestamp } from "./common.ts";
import { attachmentAltText, PostCardSchema, postBody } from "./posts.ts";

/**
 * "NYHEDER FRA THETA" (OSO-2326): the team's miniblog at `/om/nyheder`.
 *
 * Its posts are ordinary posts (`PostCard`) carrying `thetaNews`
 * (`ThetaNewsMeta`), read, reacted to and commented on through the ordinary
 * `/posts/{id}` routes. What is here is the blog's own: the list, the feed
 * card, the member's two switches and the site admins' composer.
 */

/** `GET /me/theta-news`, `PUT /me/theta-news`. */
export const ThetaNewsSettingsSchema = z
  .object({
    /**
     * "Notifikationer om nyheder" (v2): a push and a bell row for each new
     * article. ON unless the member turned it off. Never mailed.
     */
    push: z.boolean(),
    /** D9: "Vis i mit feed". Off = never a feed card. Default on. */
    inFeed: z.boolean(),
  })
  .meta({ id: "ThetaNewsSettings" });

/** Each field given is written; absent ones stay. */
export const UpdateThetaNewsSettingsBodySchema = z
  .strictObject({
    push: z.boolean().optional(),
    inFeed: z.boolean().optional(),
  })
  .meta({ id: "UpdateThetaNewsSettings" });

/** The slim feed card's article (v2): "Nyt fra Theta: <headline> →". */
export const ThetaNewsSlimSchema = z
  .object({
    id: entityId("post"),
    headline: z.string(),
    publishAt: timestamp(),
  })
  .meta({ id: "ThetaNewsSlim" });

/**
 * The top card's article: the slim fields (v2) on the whole `PostCard`. App
 * bundles from v1 (the OTA of 2026-12-12 18:08 UTC) draw `post` as a post card
 * and crash on a slim one (THETA-MOBILE-6B); a phone that crashes at launch
 * never takes the OTA that fixes it, so the server answers both. Drop the card
 * part once no v1 bundle is left.
 */
export const ThetaNewsTopPostSchema = PostCardSchema.extend(ThetaNewsSlimSchema.shape).meta({ id: "ThetaNewsTopPost" });

/** `GET /theta-news/top`: the slim feed card (D8, v2). */
export const ThetaNewsTopSchema = z
  .object({
    /**
     * The newest published article, or `null`: when "Vis i mit feed" is off,
     * when the member opened it or closed the card (`POST /theta-news/seen`),
     * when it came out more than 7 days ago, or before they signed up. A newer
     * article brings a card back.
     */
    post: ThetaNewsTopPostSchema.nullable(),
  })
  .meta({ id: "ThetaNewsTop" });

/** `POST /theta-news/seen`: the article was opened, or its feed card closed with ×. */
export const ThetaNewsSeenBodySchema = z
  .strictObject({ postId: entityId("post") })
  .meta({ id: "ThetaNewsSeen" });

const headline = () => z.string().trim().min(1).max(THETA_NEWS_HEADLINE_MAX);

/**
 * `POST /theta-news` (site admins). The body and pictures are a post's
 * (`CreatePost`'s `bodyMarkdown` and `attachments`, uploaded under the
 * `{"type":"theta_news"}` scope). No title, poll, anonymity or group.
 */
export const CreateThetaNewsBodySchema = z
  .strictObject({
    /** D3: required, at most 80 characters. The push text. */
    headline: headline(),
    bodyMarkdown: postBody(),
    attachments: z
      .array(
        z.strictObject({
          uploadId: entityId("upload"),
          altText: attachmentAltText(),
        }),
      )
      .optional(),
    /** D13: absent or in the past = "Udgiv nu"; in the future = scheduled. */
    publishAt: timestamp().optional(),
    dismissedLinkPreviewUrl: z.string().max(2048).nullish(),
  })
  .meta({ id: "CreateThetaNews" });

/**
 * `PATCH /theta-news/{id}` (site admins): what is the blog's own. The body
 * and pictures are edited through `PATCH /posts/{id}`. `publishAt` only
 * while the post is still scheduled (409 after); an edit never pushes again.
 */
export const UpdateThetaNewsBodySchema = z
  .strictObject({
    headline: headline().optional(),
    publishAt: timestamp().optional(),
  })
  .meta({ id: "UpdateThetaNews" });

/** `GET /theta-news/audience`: "Udgiv og send til N" (D13). */
export const ThetaNewsAudienceSchema = z
  .object({
    /** The people an article published now would reach: everybody who has not turned it off. */
    pushCount: z.number().int().nonnegative(),
  })
  .meta({ id: "ThetaNewsAudience" });
