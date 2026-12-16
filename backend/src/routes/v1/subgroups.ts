import type { FastifyInstance } from "fastify";
import { refuseOutsideVouchScope } from "../../modules/organisations/vouch-scope.ts";
import { z } from "zod";
import { eventsRepo, groupsRepo, usersRepo } from "../../data/index.ts";
import type { DataContext } from "../../data/context.ts";
import type { GroupAccessRow, Privacy } from "../../data/groups.ts";
import { defineRoute, groupExists } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import { Problem } from "../../http/problems.ts";
import { canAdminister, canModerate } from "../../modules/groups/access.ts";
import { leaveGroup } from "../../modules/groups/leave.ts";
import { groupRender, groupSummary, serializeGroup } from "../../modules/groups/serialize.ts";
import { groupsLost } from "../../modules/groups/tree.ts";
import { joinRequirementsFor } from "../../modules/interop/verification/rules.ts";
import { coverIsPublic, serializeGroupRows } from "./groups.ts";
import type { GroupSummary } from "../../schemas/groups.ts";
import {
  GroupAudienceSchema,
  GroupSchema,
  LeavePreviewSchema,
  MoveGroupBodySchema,
  MovePreviewSchema,
  MoveTargetSchema,
  PRIVACY_LEVELS,
} from "../../schemas/groups.ts";
import { AudiencePreviewSchema } from "../../schemas/memberships.ts";
import { t } from "../../lib/i18n.ts";
import groupMessages from "../../messages/groups.ts";
import problemMessages from "../../messages/problems.ts";

/**
 * THE GROUP TREE — OSO-1452 (audience, D5/D8), OSO-1375 (depth 3) and
 * OSO-1361 (detach / attach, D13).
 *
 * Every operation here is a question about where a group sits and who that
 * removes, so they are one file:
 *
 *   GET  /groups/{ref}/audience-preview              who `open` -> `members_only` removes
 *   GET  /groups/{ref}/membership/leave-preview      what leaving also leaves
 *   GET  /groups/{ref}/members/{userId}/removal-preview  the same, for an expel or ban
 *   GET  /groups/{ref}/move-targets                  where the group may be attached
 *   GET  /groups/{ref}/move-preview                  what a move would do
 *   POST /groups/{ref}/move                          detach or attach
 */

const RefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const MemberParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
  userId: z.coerce.number().int().positive(),
});

const AudiencePreviewQuery = z.strictObject({ audience: GroupAudienceSchema });

/** `?parentGroupId=` empty (or absent) is a detach. */
const MovePreviewQuery = z.strictObject({
  parentGroupId: z
    .preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().optional())
    .optional()
    .meta({ "x-theta-entity": "group", description: "The new parent's id; empty or absent: detach." }),
  privacyLevel: z.enum(PRIVACY_LEVELS).optional(),
});

const MoveTargetsQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
});

export async function subgroupRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/audience-preview",
    visibility: groupExists,
    summary: "Se hvem der fjernes, hvis undergruppen bliver kun for overgruppens medlemmer.",
    description:
      "OSO-1452 (D5). A DRY RUN of `PATCH /groups/{ref} {audience}`: the real " +
      "write in a savepoint that is rolled back. `removed` is the group's own " +
      "rows of people who are not members of the parent (at most 100, " +
      "`removedCount` exact); `descendantRemovedCount` the rows the cascade " +
      "also takes below it; `withdrawnInviteCount` is always 0 since OSO-1495 " +
      "(an open invitation now joins the parent too, so the switch keeps it); `actorRemoved` that the acting admin is one of " +
      "them (the switch is then refused). `?audience=open` is always empty. " +
      "404 unless the viewer administers the group; 422 on a top-level group.",
    schema: { params: RefParams, querystring: AudiencePreviewQuery },
    response: { data: AudiencePreviewSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const viewerId = request.viewer.id;
      if (viewerId == null || !canAdminister(access)) throw new Problem("notFound");
      const parentId = access.parentId;
      if (parentId == null) throw audienceOnTopLevel();
      if (request.query.audience === "open") {
        return ok({ removed: [], removedCount: 0, descendantRemovedCount: 0, withdrawnInviteCount: 0, actorRemoved: false });
      }
      const preview = await request.data(async (ctx) => {
        const removed = await groupsRepo.previewAudienceFlip(ctx, access.groupId);
        const own = removed.filter((r) => r.groupId === access.groupId);
        const shown = own.slice(0, AUDIENCE_PREVIEW_LIMIT);
        const people = await usersRepo.userSummariesByIds(ctx, shown.map((r) => r.userId));
        return {
          removed: shown.flatMap((r) => {
            const user = people.get(r.userId);
            return user ? [{ user, status: r.status }] : [];
          }),
          removedCount: own.length,
          descendantRemovedCount: removed.length - own.length,
          // Always 0 since OSO-1495: open invitations survive the switch.
          withdrawnInviteCount: 0,
          actorRemoved: removed.some((r) => r.userId === viewerId),
        };
      });
      return ok(preview);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/membership/leave-preview",
    visibility: groupExists,
    summary: "Se hvilke undergrupper du også forlader.",
    description:
      "OSO-1452 (D8): leaving a group also leaves every members-only " +
      "sub-group below it. The groups listed are those the viewer is an " +
      "active member of, parent before child, as far as the viewer may list " +
      "them (a pending request is withdrawn too, but not listed). 404 without a membership of your own.",
    schema: { params: RefParams },
    response: { data: LeavePreviewSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const viewerId = request.viewer.id;
      if (viewerId == null) throw new Problem("unauthenticated");
      const alsoLeaves = await request.data(async (ctx) => {
        const membership = await groupsRepo.findMembership(ctx, access.groupId, viewerId);
        if (!membership) throw new Problem("notFound");
        // The real leave, undone (P7): the cascade is the trigger's own.
        const lost = await groupsRepo.inDryRun(ctx, async () => {
          const before = await groupsRepo.memberRowsInSubtree(ctx, viewerId, access.groupId);
          const outcome = await leaveGroup(ctx, membership, { parentAdmin: access.parentAdmin });
          if (outcome !== "left") return [];
          const after = await groupsRepo.memberRowsInSubtree(ctx, viewerId, access.groupId);
          // "Du forlader også …" names groups they are IN: a pending request
          // the cascade withdraws is not a group they leave.
          return groupsLost(before, after, { onlyActive: true });
        });
        return listedInTreeOrder(ctx, access.groupId, lost);
      });
      return ok({ alsoLeaves });
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/members/:userId/removal-preview",
    visibility: groupExists,
    summary: "Se hvilke undergrupper personen også fjernes fra.",
    description:
      "OSO-1452 (D8, P14): expelling or banning somebody from a group also " +
      "removes them from every members-only sub-group below it. Same shape " +
      "as the leave preview. 404 unless the viewer moderates the group.",
    schema: { params: MemberParams },
    response: { data: LeavePreviewSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      if (request.viewer.id == null || !canModerate(access)) throw new Problem("notFound");
      const userId = request.params.userId;
      const alsoLeaves = await request.data(async (ctx) => {
        const membership = await groupsRepo.findMembership(ctx, access.groupId, userId);
        if (!membership) throw new Problem("notFound");
        // The real expel, undone (P7). A ban removes from the same groups: both
        // end the row's standing as a member, and the cascade reads only that.
        const lost = await groupsRepo.inDryRun(ctx, async () => {
          const before = await groupsRepo.memberRowsInSubtree(ctx, userId, access.groupId);
          const changed = await groupsRepo.updateMembership(ctx, membership.id, {
            status: "expelled",
            role: "member",
          });
          if (!changed) return [];
          const after = await groupsRepo.memberRowsInSubtree(ctx, userId, access.groupId);
          // Groups they are removed from, as with the leave preview.
          return groupsLost(before, after, { onlyActive: true });
        });
        return listedInTreeOrder(ctx, access.groupId, lost);
      });
      return ok({ alsoLeaves });
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/move-targets",
    visibility: groupExists,
    summary: "Grupper denne gruppe kan flyttes ind under.",
    description:
      "OSO-1361 (D13), OSO-1572. At most 50, pickable first, then by name: " +
      "the groups the viewer administers (an inherited admin too; platform " +
      "staff no differently), matching `?q=`. Never the group itself, its own " +
      "sub-groups or its current parent. `unavailableReason` says why a row " +
      "cannot be picked: `tooDeep` (the moved tree would pass the depth cap); " +
      "`null` when it can. The move itself refuses it. 404 unless `can.move`.",
    schema: { params: RefParams, querystring: MoveTargetsQuery },
    response: { data: z.array(MoveTargetSchema) },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const viewerId = request.viewer.id;
      if (viewerId == null || !mayMove(access)) throw new Problem("notFound");
      const q = request.query.q;
      const targets = await request.data(async (ctx) => {
        const listed = await groupsRepo.listMoveTargets(ctx, access.groupId, { q });
        const groups = await serializeGroupRows(ctx, listed.map((t) => t.row), viewerId);
        return groups.map((g, i) => ({ ...g, unavailableReason: listed[i]!.unavailable }));
      });
      return ok(targets);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/move-preview",
    visibility: groupExists,
    summary: "Se hvad en flytning af gruppen vil gøre.",
    description:
      "OSO-1361 (D13). A dry run of `POST /groups/{ref}/move` with the same " +
      "query as its body (`parentGroupId` empty or absent = detach), answering " +
      "the same `403`/`422` the move would. `audience` is what the group " +
      "becomes (`null` on a detach), `removedCount` the membership rows the " +
      "move removes in the moved tree. 404 unless `can.move`.",
    schema: { params: RefParams, querystring: MovePreviewQuery },
    response: { data: MovePreviewSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const viewerId = request.viewer.id;
      if (viewerId == null || !mayMove(access)) throw new Problem("notFound");
      const parentGroupId = request.query.parentGroupId ?? null;
      const privacy = request.query.privacyLevel ?? null;
      const preview = await request.data(async (ctx) => {
        const target = await checkMove(ctx, access, parentGroupId, privacy);
        if (target === "unchanged") {
          return { audience: access.parentId == null ? null : access.audience, removedCount: 0, actorRemoved: false };
        }
        const result = await groupsRepo.previewMoveGroup(ctx, access.groupId, parentGroupId, privacy);
        return {
          audience: result.audience,
          removedCount: result.removed.length,
          actorRemoved: result.removed.some((r) => r.userId === viewerId),
        };
      });
      return ok(preview);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/move",
    visibility: groupExists,
    summary: "Gør gruppen selvstændig, eller flyt den ind under en anden gruppe.",
    description:
      "OSO-1361 (D13). `parentGroupId: null` detaches the group: it becomes " +
      "top-level with the `privacyLevel` the body names (required). Otherwise " +
      "it moves, with its own sub-groups, under that group, and becomes " +
      "members-only when everybody in it is a member of the new parent " +
      "(else open). Detaching needs admin of the group (an ancestor's admin " +
      "counts); attaching also needs admin of the new parent. Platform staff " +
      "may always do both. `422 groupTooDeep` / `groupCycle` on an invalid " +
      "tree. Moving to the current parent changes nothing.",
    schema: { params: RefParams, body: MoveGroupBodySchema },
    response: { data: GroupSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      // A denied WRITE on a group the caller can see is a 403 (§1.5).
      if (!mayMove(access)) throw new Problem("forbidden");
      const parentGroupId = request.body.parentGroupId;
      const privacy = request.body.privacyLevel ?? null;

      const moved = await request.data(async (ctx) => {
        // On an organisation's vouch, the new parent is one of its groups too (drizzle/0217).
        if (parentGroupId != null) await refuseOutsideVouchScope(request, ctx, "group", [parentGroupId]);
        const target = await checkMove(ctx, access, parentGroupId, privacy);
        if (target !== "unchanged") {
          await groupsRepo.moveGroup(ctx, access.groupId, parentGroupId, privacy);
          // OSO-1209, as PATCH does: a group made more open must not keep the
          // card of an event its new readers may not list.
          if (privacy != null && privacy !== access.privacyLevel) {
            await eventsRepo.syncGroupEventCards(ctx, access.groupId);
          }
        }
        // The group as the actor sees it NOW. A detached group is top-level,
        // so its shell is theirs to see, though an ancestor's admin who
        // detached it no longer administers it (`can.administer` false).
        const fresh = await groupsRepo.loadGroupAccess(ctx, access.groupId);
        const row = await groupsRepo.findGroupById(ctx, access.groupId);
        if (!fresh || !row) throw new Problem("notFound");
        const requirement = (await joinRequirementsFor(ctx, [row.id])).get(row.id) ?? null;
        return serializeGroup(row, fresh, user.id, await coverIsPublic(ctx, row), requirement, await groupRender(ctx, [row]));
      });
      return ok(moved);
    },
  });
}

/** `audience` names a sub-group's relationship to its parent; a top-level group has none. */
export function audienceOnTopLevel(): Problem {
  return new Problem("validationFailed", {
    fields: [
      {
        path: "audience",
        code: "validationFailed",
        message: t(groupMessages).audienceTopLevel,
      },
    ],
  });
}

/** At most this many named people in an audience preview; the count is exact. */
const AUDIENCE_PREVIEW_LIMIT = 100;

/** `can.move` (D13): an admin of the group (an ancestor's admin counts), or platform staff. */
function mayMove(access: GroupAccessRow): boolean {
  return canAdminister(access) || access.viewerIsStaff;
}

/**
 * THE MOVE'S OWN CHECKS, shared by the move and its preview so both answer
 * alike, before anything is written. `"unchanged"`: already there, no write.
 * `app_move_group` states the authority rule again in the database, and the
 * depth trigger the tree rules (both mapped by `toProblem`).
 */
async function checkMove(
  ctx: DataContext,
  access: GroupAccessRow,
  parentGroupId: number | null,
  privacy: Privacy | null,
): Promise<"move" | "unchanged"> {
  if (parentGroupId == null) {
    if (privacy == null) {
      throw new Problem("validationFailed", {
        fields: [{ path: "privacyLevel", code: "validationFailed", message: t(groupMessages).detachNeedsPrivacy }],
      });
    }
    return access.parentId == null ? "unchanged" : "move";
  }
  if (parentGroupId === access.parentId) return "unchanged";
  if (parentGroupId === access.groupId) {
    throw new Problem("groupCycle", {
      fields: [{ path: "parentGroupId", code: "groupCycle", message: t(problemMessages).groupCycle }],
    });
  }
  // A new parent the actor cannot open is a parent that does not exist.
  const parent = await groupsRepo.loadGroupAccess(ctx, parentGroupId);
  if (!parent) {
    throw new Problem("validationFailed", {
      fields: [{ path: "parentGroupId", code: "notFound", message: t(groupMessages).groupNotFound }],
    });
  }
  if (!access.viewerIsStaff && !(canAdminister(access) && canAdminister(parent))) {
    throw new Problem("forbidden", { message: t(groupMessages).moveNeedsBothAdmin });
  }
  return "move";
}

/**
 * `ids` as `GroupSummary`s in TREE PRE-ORDER under `rootId`, and only those
 * the viewer may LIST: a preview never names a group its reader may not
 * know of (a Skjult child stays out of a moderator's removal preview).
 */
async function listedInTreeOrder(ctx: DataContext, rootId: number, ids: number[]): Promise<GroupSummary[]> {
  const wanted = new Set(ids.filter((id) => id !== rootId));
  if (wanted.size === 0) return [];
  const { rows } = await groupsRepo.listSubtree(ctx, rootId);
  return rows.filter((row) => wanted.has(row.id)).map((row) => groupSummary(row));
}
