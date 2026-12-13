import { z } from "zod";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { postBody } from "./posts.ts";
import { UserSummarySchema } from "./user.ts";

/**
 * Broadcasts — spec §2.13 #129/#130, a mass post from a parent group.
 *
 * One authored message becomes one post in each targeted sub-group, each with
 * its own comment thread. The fan-out is a JOB — 300 sub-groups is 300 post
 * inserts plus mention rows and notifications — so the write answers `202
 * Accepted` and the client polls this resource until `status` is `completed`.
 * 202 exists in §1.5's status table for broadcasts and for nothing else.
 *
 * `title` IS `string | null` AND `null` MEANS NO TITLE (§1.12, C3).
 * The legacy `serializeBroadcast` filled a missing title with an EXCERPT of
 * the body, so every broadcast in the history list appeared to have been given
 * a heading its author never typed. That is not ported. A client that wants to
 * show something in the heading slot has `bodyMarkdown`.
 *
 * Why there is no `can` block on a broadcast:
 * D11 attaches capabilities to the representation an operation ACTS ON, and
 * nothing acts on a broadcast: it cannot be edited, cancelled, retried or
 * deleted. The only capability in this domain is "may I send one from this
 * group", which is a fact about the GROUP and belongs on the group's own `can`
 * block — see the handoff note in src/modules/discovery/capabilities.ts about
 * wiring it into `GroupCapabilities`. Inventing a `can` here to
 * satisfy a checklist would publish a capability with no operation behind it,
 * which is the failure D11 is written against.
 */

export const BROADCAST_STATUSES = [
  "pending",
  "processing",
  "completed",
  "failed",
] as const;

export const BroadcastSchema = z
  .object({
    id: entityId("broadcast"),
    /** The parent group the message was sent FROM. */
    group: GroupSummarySchema,
    /** `null` means the author typed no heading. Never an excerpt (C3). */
    title: z.string().nullable(),
    bodyMarkdown: z.string(),
    status: z.enum(BROADCAST_STATUSES),
    /**
     * How many sub-groups the fan-out was asked to reach.
     *
     * ONLY EVER SERIALIZED TO THE PARENT GROUP'S ADMINS, and that is enforced
     * twice: `canBroadcast` refuses every other principal with the
     * missing-group 404, and underneath, `theta_app` cannot SELECT the column
     * from `broadcasts` at all — it reaches this schema through the
     * `broadcast_admin_details` view, gated on `app_is_group_admin`. It is a
     * cardinality oracle over the same set `filters` names, secret sub-groups
     * included, which is why it carries `filters`' restriction rather than
     * `status`'. See drizzle/0021.
     */
    targetCount: z.number().int().nonnegative(),
    /**
     * How many posts it has produced so far — the progress bar's numerator.
     *
     * It comes from `app_broadcast_created_count()`, a SECURITY DEFINER
     * function, and that is not an optimisation: the produced posts sit in
     * sub-groups the parent's admin is frequently not a member of, so a plain
     * `count(*)` is filtered away by RLS and the progress bar sticks below
     * `targetCount` forever (DS8).
     */
    createdCount: z.number().int().nonnegative(),
    /** `null` when the author's account has since been erased. */
    sentBy: UserSummarySchema.nullable(),
    createdAt: timestamp(),
  })
  .meta({ id: "Broadcast" });

export type Broadcast = z.infer<typeof BroadcastSchema>;

/**
 * `targetGroupIds` is REQUIRED and has no default.
 *
 * The legacy body accepted `category_ids?` and `min_members?`, and with both
 * absent it fanned out to EVERY sub-group. A mass post to an unnamed audience
 * is the one mistake in this feature that cannot be undone, so the caller says
 * who. The massepost page has always sent explicit ids; `min_members` had no
 * caller anywhere in `next-app` and is deleted rather than ported.
 *
 * The ids are INTERSECTED SERVER-SIDE against this parent's own sub-groups, so
 * a broadcast can never reach outside the tree its author administers however
 * the client is driven.
 */
export const CreateBroadcastBodySchema = z
  .strictObject({
    bodyMarkdown: postBody(),
    title: z.string().nullish(),
    targetGroupIds: z.array(entityId("group")),
  })
  .meta({ id: "CreateBroadcast" });

export type CreateBroadcastBody = z.infer<typeof CreateBroadcastBodySchema>;
