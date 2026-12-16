import { z } from "zod";
import { VerificationPolicySchema } from "./verification-policy.ts";
import { timestamp } from "./common.ts";

/**
 * `GET /meta` — survey operation 123, spec §2.1.
 *
 * Everything a client must know that is not a resource: what the server will
 * accept as an upload, which shortcodes it may not reuse, and the policy
 * constants that would otherwise be duplicated as magic numbers in two
 * consumers and drift. It is the endpoint that lets the Expo binary and the
 * web app disagree about NOTHING that the server can decide.
 *
 * It is anonymous, it is cheap, and it never touches the database — which is
 * exactly why §4.1 Step 1 carries it: if the pipeline is wrong, this is where
 * it shows up with no domain risk attached.
 */

export const UploadLimitsSchema = z
  .object({
    /** Images are resized, never refused for dimensions alone. */
    maxImageSizeKb: z.number().int().positive(),
    /**
     * Video is its own class (ruling 6): riding the attachment limit would
     * refuse ~8 seconds of phone video, which is a broken affordance dressed
     * as a limit.
     */
    maxVideoSizeKb: z.number().int().positive(),
    maxAttachmentSizeKb: z.number().int().positive(),
    maxImageMegapixels: z.number().positive(),
    /** Lower-case, no dot. The server refuses anything not in this list. */
    authorizedExtensions: z.array(z.string()),
    /** The subset of the above treated as video. */
    videoExtensions: z.array(z.string()),
    /**
     * WHERE A NEW VIDEO GOES (OSO-645). `local` means the composer POSTs the
     * bytes to `POST /uploads` as it always has; `bunny` means it must call
     * `POST /uploads/video` for a TUS ticket and upload straight to Bunny —
     * `POST /uploads` refuses video bytes in that mode. A client reads this
     * once at start-up and picks the video path from it, so the server owns
     * the rollout switch (V14) and no client ships a hard-coded choice.
     */
    videoHost: z.enum(["local", "bunny"]),
    /**
     * WHICH ROAD A NEW VIDEO TAKES, independent of `videoHost` (OSO-1450).
     * `true`: ask `POST /uploads/video` for a ticket and send the bytes over
     * TUS to its `endpoint` — Bunny's when `videoHost` is `bunny`, this
     * service's own when it is `local`. `false`: multipart `POST /uploads`.
     * New clients read this; builds that predate it read `videoHost`, which
     * is why that field keeps its old meaning.
     */
    videoTus: z.boolean(),
  })
  .meta({ id: "UploadLimits" });

export const GroupRankPolicySchema = z
  .object({
    formula: z.string(),
    weights: z.object({
      sizeWeight: z.number(),
      activePeopleWeight: z.number(),
      joinsWeight: z.number(),
      windowDays: z.number(),
      dormantDays: z.number(),
      dormantMultiplier: z.number(),
      subgroupMultiplier: z.number(),
      nearPostnummer: z.number(),
      nearKommune: z.number(),
      nearRegion: z.number(),
      peopleYouKnowWeight: z.number(),
      knownGroupMaxMembers: z.number(),
    }),
  })
  .meta({ id: "GroupRankPolicy" });

export const PlatformPolicySchema = z
  .object({
    /** A 1:1 DM needs a shared group. `false` since OSO-1341; a group conversation still does. */
    dmRequiresSharedGroup: z.boolean(),
    /** How many levels a group tree may have (3 since OSO-1375: group, undergruppe, under-undergruppe). */
    maxGroupDepth: z.number().int().positive(),
    /**
     * `null` means NO LIMIT IS ENFORCED. The spec lists a number here, but
     * nothing in this backend caps the count today, and publishing a constant
     * the server does not enforce is how a client grows a validation rule the
     * API disagrees with. It becomes a number when a limit is actually
     * implemented — see theta-internal/port/API-V1-BUILD-LOG.md.
     */
    maxAttachmentsPerPost: z.number().int().positive().nullable(),
    /**
     * The `popular` sort, in words, because §1.4 makes the formula
     * server-owned: named sorts, not composed ones. Discourse's `views` term
     * is gone (quirk C7) — it counted topic impressions no Theta surface ever
     * displayed.
     */
    popularSortFormula: z.string(),
    /**
     * `GET /search`'s rank, in words, for the same reason `popularSortFormula`
     * is: §1.4 makes a sort formula SERVER-OWNED and named, not composed by
     * the caller. There was no legacy formula to publish — the old endpoint
     * returned two separate buckets and let the client concatenate them — so
     * this one is invented, stated here, and pinned by a test.
     */
    searchRankFormula: z.string(),
    /**
     * `GET /groups?sort=recommended` ("Anbefalet", OSO-1430): the formula in
     * words and every weight it uses, by name, so the explainer page renders
     * the values the server ranks with. `GROUP_RANK` in
     * src/modules/groups/rank.ts is the one copy.
     */
    groupRank: GroupRankPolicySchema,
  })
  .meta({ id: "PlatformPolicy" });

/**
 * WHICH BUILD IS RUNNING — the whole of `GET /theta/info`, which §2.14 has no
 * row for because it is not deleted, it is FOLDED IN HERE.
 *
 * `app/om/page.tsx` renders "0.8.<commit>" from `{version, commit, built_at}`
 * and fetches it from its own endpoint with `cache: "no-store"`. `/meta`
 * already publishes `build`, which is `THETA_BUILD` and is a different fact
 * from the release version, so the three fields get their own stanza rather
 * than being flattened into names that would collide with the API version
 * (`version: "v1"`) sitting two lines above them.
 *
 * It must never throw: the Om page degrades to "ukendt" if the call fails, and
 * a version banner is not worth a 500.
 */
export const ReleaseSchema = z
  .object({
    /** The product version, e.g. `0.8.0`. NOT the API major. */
    version: z.string(),
    /** The commit the image was built from, or `null` in a dev tree. */
    commit: z.string().nullable(),
    /** When it was built. `null` when the build did not record one. */
    builtAt: timestamp().nullable(),
  })
  .meta({ id: "Release" });

export const PlatformMetaSchema = z
  .object({
    /** The API major. Matches the `/api/v1` path segment (D1). */
    version: z.string(),
    /** Deploy identity: a commit sha where one is configured, else `dev`. */
    build: z.string(),
    /** The running build's product version and commit — see `ReleaseSchema`. */
    release: ReleaseSchema,
    /** VAPID public key for Web Push. `null` when push is not configured. */
    pushPublicKey: z.string().nullable(),
    uploads: UploadLimitsSchema,
    /**
     * Shortcodes a custom emoji may not take, because a standard emoji already
     * renders them. The client uses it to refuse the name in the form instead
     * of after a round trip.
     */
    reservedEmojiShortcodes: z.array(z.string()),
    policy: PlatformPolicySchema,
    /**
     * OSO-1577: whether verification is (going to be) mandatory. Here for a
     * client with no session, such as the launch page; a signed-in one reads
     * `Me.verification`, which also says where the person stands.
     */
    verification: VerificationPolicySchema,
    /**
     * OSO-1682: the newest app version live in each store, e.g. `1.0.13`, or
     * `null` when it is not set. The app compares its own version with its
     * platform's and offers the update; it sends the server nothing about it.
     */
    latestApp: z.object({ ios: z.string().nullable(), android: z.string().nullable() }),
  })
  .meta({ id: "PlatformMeta" });

export type PlatformMeta = z.infer<typeof PlatformMetaSchema>;
