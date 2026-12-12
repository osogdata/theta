import type { DocumentRow } from "../../data/documents.ts";
import type { GroupAccessRow } from "../../data/groups.ts";
import { userSummary } from "../users/serialize.ts";
import type { Document } from "../../schemas/documents.ts";
import { mediaUrlV1 } from "../media/sign-url.ts";
import { documentCapabilities } from "./capabilities.ts";

/**
 * The `Document` resource.
 *
 * `url` IS SIGNED OR NOT ACCORDING TO THE UPLOAD'S TIER, batched for the whole
 * page by the route through `modules/media/tier.ts` — never resolved per row,
 * which on a twenty-row document list would be twenty statements.
 *
 * The uploader is a frozen `UserSummary` (D9) and `null` when the account is
 * gone: the file survives its uploader, the attribution does not. Every other
 * embedded user in the surface has this exact shape, which is what lets a
 * client have one `UserSummary` type instead of a dozen.
 */
export function serializeDocument(
  row: DocumentRow & { uploadedById?: number | null },
  input: {
    access: GroupAccessRow;
    viewerId: number | null;
    /** Upload ids the anonymous viewer may have. From `publicTierSet`. */
    publicUploads: ReadonlySet<number>;
  },
): Document {
  const isPublic = input.publicUploads.has(row.uploadId);

  return {
    id: row.id,
    title: row.title,
    uploadId: row.uploadId,
    filename: row.filename,
    extension: row.extension,
    filesize: row.filesize,
    url: mediaUrlV1(row.uploadId, "full", isPublic),
    /**
     * NO `username` ON THE WIRE — ruling O-21. `UserSummarySchema` is `id`,
     * `name` and `avatar` and nothing else, and `userSummary()` is the one
     * builder for it, so a publisher with no `users.name` still gets a label.
     *
     * `null` here means BOTH "published by an account since deleted" and
     * "never had an uploader row", deliberately indistinguishable: the join
     * filters `users.deleted_at`, so a soft-deleted member's name stops being
     * served while the document itself keeps listing.
     */
    uploadedBy:
      row.uploaderId == null
        ? null
        : userSummary({
            id: row.uploaderId,
            name: row.uploaderName,
            avatarUploadId: row.uploaderAvatarUploadId,
            // A bot never uploads a document in v1.
            isBot: false,
            nameVerified: row.uploaderNameVerified ?? false,
          }),
    /**
     * One level, or `null` for a file that sits loose in the tab (OSO-587).
     * The id AND the name since OSO-716 — the row is what a client moves the
     * file with, and it is already joined, so this costs no second read.
     */
    folder: row.folder,
    createdAt: row.createdAt.toISOString(),
    /**
     * THE SAME CALL `DELETE /documents/{id}` MAKES (D11). `uploadedById` is
     * the raw column and `uploaderId` is the JOINED user — they differ for a
     * document whose uploader was soft-deleted, and the PERMISSION must read
     * the raw one or a deleted account silently loses its own row.
     */
    can: documentCapabilities(
      { uploadedById: row.uploadedById ?? row.uploaderId },
      input.access,
      input.viewerId,
    ),
  };
}
