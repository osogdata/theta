import type { CustomEmojiRow } from "../../data/reactions.ts";
import { mediaUrlV1Variant } from "../media/sign-url.ts";
import { EMOJI_VARIANT } from "../media/variants.ts";
import { userSummary } from "../users/serialize.ts";
import type { CustomEmoji } from "../../schemas/emoji.ts";
import {
  customEmojiCapabilities,
  type EmojiViewer,
} from "./capabilities.ts";

/**
 * A CUSTOM EMOJI, /api/v1 — spec §2.7
 *
 * `./serialize.ts` is the `/theta/*` shape and is untouched. The two
 * differences are both decisions the spec names:
 *
 *  - ONE USER STANZA. QR10 collapses: the legacy `serialize_emoji` emitted
 *    `{id, username, display_name}` with an id-0 placeholder for a creator
 *    whose account was gone. `createdBy` is `UserSummary | null`, built by
 *    `userSummary()` — the one builder (O-21) — and `null` is what
 *    `created_by_id ON DELETE SET NULL` already stores.
 *  - A `can` BLOCK, from `customEmojiCapabilities`, which is the same
 *    predicate the DELETE route enforces (D11).
 *
 * The URL is a MEDIA url, built from the upload id, so a private group's emoji
 * is authorized like any other of its content rather than being a public file
 * whose address leaks the group.
 *
 * AND IT IS THE v1 BUILDER, WITH THE TIER. It was `mediaUrl()` —
 * `/theta/media/<id>`, which §2.14 deletes at Step 4, and unsigned regardless
 * of the group. `mediaUrlV1` is inside `/api/v1` and signs a protected-tier
 * URL, which is what makes the sentence above true rather than aspirational:
 * an emoji's tier is `groupVisible()` for the ANONYMOUS viewer, so a private
 * group's emoji now actually carries a credential instead of being a
 * world-readable address that names the group.
 */
export function serializeCustomEmoji(
  row: CustomEmojiRow,
  viewer: EmojiViewer,
  /**
   * From `publicTierSet`, batched by the route for the page. Never derived
   * from the group this listing is scoped to: that would be a second statement
   * of `src/data/media.ts`'s predicate, and an emoji's upload can be
   * referenced by more than the emoji row.
   */
  isPublic: boolean,
): CustomEmoji {
  return {
    id: row.id,
    shortcode: row.shortcode,
    url: mediaUrlV1Variant(row.uploadId, EMOJI_VARIANT, isPublic),
    uploadId: row.uploadId,
    createdBy:
      row.createdById == null
        ? null
        : userSummary({
            id: row.createdById,
            name: row.createdByName,
            avatarUploadId: row.createdByAvatarUploadId,
            // A bot never creates a custom emoji in v1.
            isBot: false,
            nameVerified: row.createdByNameVerified ?? false,
          }),
    createdAt: row.createdAt.toISOString(),
    can: customEmojiCapabilities({ createdById: row.createdById }, viewer),
  };
}
