import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import { uploadsRepo } from "../../data/index.ts";
import type { UploadScope } from "../../data/uploads.ts";

/**
 * UPLOAD SCOPES — the ACL that exists before the file is referenced
 *
 * Spec §1.11 / D16:
 *
 *     POST /uploads  multipart: file, scope={"type":"group","id":1487}
 *                                     | {"type":"avatar"}
 *                                     | {"type":"conversation","id":31}
 *                                     | {"type":"document","groupId":1487}
 *
 * WHY A SCOPE AT ALL. `src/data/media.ts` derives an upload's visibility from
 * whatever REFERENCES it — which is the right rule and has one hole in it: an
 * upload that nothing references yet. Between `POST /uploads` and the write
 * that consumes the id, the only classification available is "the uploader,
 * or staff". The scope closes that window from the other end: the caller says
 * what the file is for, the server AUTHORIZES the claim at write time, and
 * `POST /posts` can then refuse an upload that was minted for a different
 * group (§1.11's "owned by the author, unconsumed, and scope-compatible").
 *
 * THE VOCABULARY IS FROZEN — see `UploadScope` in src/data/uploads.ts, which
 * is where the type lives because the value is a COLUMN before it is a wire
 * field. This module is the mapping from the wire shape to that vocabulary,
 * plus the one authorization entry point.
 *
 * THE WIRE SHAPE IS A DISCRIMINATED UNION AND NOT `{type, id}`. §1.11 spells
 * the document scope `{"type":"document","groupId":1487}` and the group scope
 * `{"type":"group","id":1487}`, so the key differs per arm. That is honoured
 * exactly: a union that renamed the key would be a contract the spec does not
 * describe, and the generated client types each arm separately anyway.
 *
 * WHY THE PARSE IS HERE AND NOT IN THE ROUTE. The field arrives as a JSON
 * STRING inside a multipart body — there is no request-body schema for
 * `defineRoute` to validate — so "what is a valid scope" has to live in one
 * place that is not the route's inline code, or the next endpoint that accepts
 * an upload (the feedback dialog, custom emoji) writes a second parser.
 */

/** Re-exported so a consumer needs one import, not two. */
export type { UploadScope } from "../../data/uploads.ts";

/**
 * The scope as it appears on the wire, in both directions.
 *
 * `.meta({id})` on every arm is not decoration: without it the generated
 * client gets an anonymous structural blob where `UploadScope` should be.
 */
export const UploadScopeSchema = z
  .discriminatedUnion("type", [
    /** A post, a comment or the group's media gallery, in this group. */
    z.strictObject({ type: z.literal("group"), id: z.number().int().positive() }),
    /** The uploader's own profile picture. Names no subject. */
    z.strictObject({ type: z.literal("avatar") }),
    /** A DM attachment, in this conversation. */
    z.strictObject({
      type: z.literal("conversation"),
      id: z.number().int().positive(),
    }),
    /**
     * A file for a group's document tab. `groupId`, not `id` — §1.11 spells it
     * that way, and the difference is meaningful: the subject is the GROUP the
     * document will be published into, not a document that does not exist yet.
     */
    z.strictObject({
      type: z.literal("document"),
      groupId: z.number().int().positive(),
    }),
    /** The feedback dialog's voice note or screenshot. Names no subject. */
    z.strictObject({ type: z.literal("feedback") }),
    /** A group's custom emoji image. */
    z.strictObject({ type: z.literal("emoji"), id: z.number().int().positive() }),
    /** A group's or an event's cover image, in this group. */
    z.strictObject({ type: z.literal("cover"), id: z.number().int().positive() }),
    /**
     * The uploader's OWN profile cover. Names no subject.
     *
     * NOT `cover`: that arm is group/event-scoped and demands an active
     * membership in the group it names, so `PATCH /me {coverUploadId}` had no
     * scope it could legally declare — `canWriteToScope("cover", null)` is
     * false by construction. Added by orchestrator ruling after the batch-1
     * review found the hole.
     */
    z.strictObject({ type: z.literal("profile_cover") }),
    /** OSO-1643: a post or comment in this GROUPLESS event's discussion. */
    z.strictObject({ type: z.literal("event"), id: z.number().int().positive() }),
    /** OSO-1643: a groupless event's cover. Names no subject. */
    z.strictObject({ type: z.literal("event_cover") }),
    // OSO-2326: a "Nyheder fra Theta" post's or comment's file. No id.
    z.strictObject({ type: z.literal("theta_news") }),
  ])
  .meta({ id: "UploadScope" });

export type UploadScopeInput = z.infer<typeof UploadScopeSchema>;

/**
 * The stored pair: the frozen enum value, and the subject id it names.
 *
 * `null` for the scopes that name nothing. It is a real `null` in the column
 * rather than a sentinel 0, so `scope_id = <group>` is never accidentally true.
 */
export function storedScope(input: UploadScopeInput): {
  scopeType: UploadScope;
  scopeId: number | null;
} {
  switch (input.type) {
    case "avatar":
    case "feedback":
    case "profile_cover":
    case "event_cover":
    case "theta_news":
      return { scopeType: input.type, scopeId: null };
    case "document":
      return { scopeType: "document", scopeId: input.groupId };
    case "group":
    case "conversation":
    case "emoji":
    case "cover":
    case "event":
      return { scopeType: input.type, scopeId: input.id };
  }
}

/**
 * Turn a stored pair back into the wire shape. `null` when the row predates
 * the vocabulary (`legacy`) — every migrated row and every `/theta`-era upload
 * is one, and inventing a scope for them would be a lie in the contract.
 */
export function wireScope(row: {
  scopeType: string;
  scopeId: number | null;
}): UploadScopeInput | null {
  switch (row.scopeType) {
    case "avatar":
    case "feedback":
    case "profile_cover":
    case "event_cover":
    case "theta_news":
      return { type: row.scopeType };
    case "document":
      return row.scopeId == null
        ? null
        : { type: "document", groupId: row.scopeId };
    case "group":
    case "conversation":
    case "emoji":
    case "cover":
    case "event":
      return row.scopeId == null
        ? null
        : { type: row.scopeType, id: row.scopeId };
    default:
      return null;
  }
}

/**
 * MAY THIS VIEWER UPLOAD INTO THIS SCOPE? (spec §1.11, ruling R6.)
 *
 * The one entry point every upload path calls — `POST /uploads` today, and
 * `PATCH /me {avatarUploadId}` in the users domain, which has to be able to
 * ask "is this upload scoped to an avatar" without importing the repository.
 *
 * A refusal is a 403 on a WRITE (§1.5): the caller is signed in and is being
 * told no, and the subject of a group scope is one whose shell they can
 * already see. A scope naming a group that does not exist — or a SECRET one —
 * is indistinguishable from one that refuses them, and answers the same way,
 * because a 404-vs-403 split here would be an existence oracle for exactly the
 * groups D7 protects. The route therefore treats `false` as one answer.
 */
export function canWriteToScope(
  ctx: DataContext,
  scope: UploadScope,
  target: number | null,
): Promise<boolean> {
  return uploadsRepo.canWriteToScope(ctx, scope, target);
}

/**
 * IS THIS UPLOAD USABLE HERE? — the read side of the same rule.
 *
 * `POST /posts`, `POST /groups/{ref}/documents` and `PATCH /me` each hold an
 * upload id and a place to put it; this answers whether the row's declared
 * scope admits that place. `legacy` rows — everything that predates the
 * vocabulary — are ACCEPTED, because refusing them would break every migrated
 * file the moment a member re-attaches one, and they carry the same ownership
 * check they always did.
 */
export function scopeAdmits(
  row: { scopeType: string; scopeId: number | null },
  wanted: { scope: UploadScope; target: number | null },
): boolean {
  if (row.scopeType === "legacy") return true;
  if (row.scopeType !== wanted.scope) return false;
  return row.scopeId === wanted.target;
}
