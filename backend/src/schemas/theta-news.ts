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
     * D10: the push answer. `null` = not asked yet (counts as no; the feed
     * card asks), `true` = push and a bell row for each new post, `false` =
     * neither. Never mailed.
     */
    push: z.boolean().nullable(),
    /** D9: "Vis i mit feed". Off = never a feed card. Default on. */
    inFeed: z.boolean(),
  })
  .meta({ id: "ThetaNewsSettings" });

/**
 * Each field given is written; absent ones stay. `push` takes `true` or
 * `false` only: an answer cannot be taken back to "not asked".
 */
export const UpdateThetaNewsSettingsBodySchema = z
  .strictObject({
    push: z.boolean().optional(),
    inFeed: z.boolean().optional(),
  })
  .meta({ id: "UpdateThetaNewsSettings" });

/** `GET /theta-news/top`: the feed card (D8) and the push question (D10). */
export const ThetaNewsTopSchema = z
  .object({
    /**
     * The newest published post, or `null`: when "Vis i mit feed" is off,
     * when the member has seen it (`POST /theta-news/seen`), or when it came
     * out more than 7 days ago. A newer post brings a card back.
     */
    post: PostCardSchema.nullable(),
    /**
     * Ask "Få en notifikation, når vi skriver nyt?" on the card: the member
     * has not answered (`push` is `null`) and there is a card to ask on.
     */
    askPush: z.boolean(),
  })
  .meta({ id: "ThetaNewsTop" });

/** `POST /theta-news/seen`: the card for this post was on screen, or its page opened. */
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
    /** D5: "luk for kommentarer". Default false. */
    commentsClosed: z.boolean().optional(),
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
    commentsClosed: z.boolean().optional(),
  })
  .meta({ id: "UpdateThetaNews" });

/** `GET /theta-news/audience`: "Udgiv og send til N" (D13). */
export const ThetaNewsAudienceSchema = z
  .object({
    /** Members who said yes to the push right now. */
    pushCount: z.number().int().nonnegative(),
  })
  .meta({ id: "ThetaNewsAudience" });
