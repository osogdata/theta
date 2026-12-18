import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import type { GroupAccessRow } from "../../data/groups.ts";
import { groupsRepo } from "../../data/index.ts";
import { defineRoute, STAFF } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import groupMessages from "../../messages/groups.ts";
import { parseGroupRef } from "../../modules/groups/ref.ts";
import { deleteGroupAsTheta } from "../../modules/moderation/staff-group-removal.ts";
import { requireFreshTwoStep } from "../../modules/two-step/service.ts";
import { timestamp } from "../../schemas/common.ts";

/**
 * THETA'S STAFF AND A GROUP THEY ARE NOT IN (drizzle/0220). Two acts, both
 * `STAFF` (admin or moderator with a recent two-step, the report queues'
 * gate since 0218), both with a reason that is logged:
 *
 *  - OPEN the group read-only for two hours (`staff_group_peeks`). The group
 *    page then reads as it does for a member, minus every write: the read
 *    guard and `can.readContent` admit the peek (`contentReadAllows`), the
 *    database admits it through SELECT-only policies, and nothing else does.
 *  - DELETE it: the same hard delete as the group's own admin's, its admins
 *    and moderators told (`modules/moderation/staff-group-removal.ts`).
 *
 * The group is resolved under the PAGE rule, which every live group passes
 * for staff, so a 404 means it does not exist.
 */

const StaffGroupParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id" }),
});

/** Why. Required: it is the audit row's point. */
const StaffReasonBody = z.strictObject({
  reason: z.string().trim().min(1).max(1000),
});

const StaffGroupPeekSchema = z
  .object({
    /** When the read-only access ends. */
    peekingUntil: timestamp(),
  })
  .meta({ id: "StaffGroupPeek" });

async function groupOr404(ctx: DataContext, raw: string): Promise<GroupAccessRow> {
  const ref = parseGroupRef(raw);
  if (!ref) throw new Problem("notFound");
  const access = await groupsRepo.loadGroupAccessByRef(ctx, ref);
  if (!access) throw new Problem("notFound");
  return access;
}

export async function staffGroupRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/admin/groups/:ref/peek",
    visibility: STAFF,
    tier: "internal",
    summary: "Åbn en gruppe som Theta-moderator, kun til læsning.",
    description:
      "Theta's staff, site moderators included. Opens the group READ-ONLY to " +
      "the caller for two hours: its posts, comments, media, documents and " +
      "members, as a member sees them, and no write of any kind. Every call " +
      "writes an audit row with the `reason` (who, which group, when, why); " +
      "nobody in the group is told. Calling again starts a new two hours. " +
      "Answers when the access ends; `404` for a group that does not exist.",
    schema: { params: StaffGroupParams, body: StaffReasonBody },
    response: { data: StaffGroupPeekSchema },
    handler: async (request) => {
      const until = await request.data(async (ctx) => {
        const access = await groupOr404(ctx, request.params.ref);
        const opened = await groupsRepo.staffOpenGroup(ctx, access.groupId, request.body.reason);
        if (!opened) throw new Problem("notFound");
        return opened;
      });
      request.log.info(
        { staffId: request.optionalUser()?.id, groupRef: request.params.ref, action: "peek" },
        "staff opened a group",
      );
      return ok({ peekingUntil: until.toISOString() });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/admin/groups/:ref",
    visibility: STAFF,
    tier: "internal",
    summary: "Slet en gruppe som Theta.",
    description:
      "Theta's staff, site moderators included, with a fresh two-step. The " +
      "same HARD delete as the group admin's `DELETE /groups/{ref}`: posts, " +
      "memberships, documents and emoji go with it. The group's admins and " +
      "moderators are told first, with the `reason`, by a notification and an " +
      "email. Whoever has a pending report about the group gets a notification " +
      "without the reason. The deletion, the reason, who ran the group and a " +
      "copy of the reports about it are logged. A " +
      "group with SUB-GROUPS is `422` until those are dealt with. `204`, no body.",
    schema: { params: StaffGroupParams, body: StaffReasonBody },
    response: { noContent: true },
    handler: async (request) => {
      requireFreshTwoStep(request);
      const groupId = await request.data(async (ctx) => {
        const access = await groupOr404(ctx, request.params.ref);
        const outcome = await deleteGroupAsTheta(ctx, request.log, {
          groupId: access.groupId,
          groupName: access.name,
          reason: request.body.reason,
        });
        if (outcome === "has_sub_groups") {
          throw new Problem("validationFailed", { message: t(groupMessages).deleteSubgroupsFirst });
        }
        if (outcome === "not_found") throw new Problem("notFound");
        return access.groupId;
      });
      request.log.info(
        { staffId: request.optionalUser()?.id, groupId, action: "delete" },
        "staff deleted a group",
      );
    },
  });
}
