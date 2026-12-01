import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { bobRepo, groupFeaturesRepo } from "../../data/index.ts";
import { defineRoute, groupExists, groupVisible } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import { Problem } from "../../http/problems.ts";
import { canAdminister } from "../../modules/groups/access.ts";

/**
 * BOB, THE GROUP'S FETA: the `bob` group experiment. See
 * next-app/experiments/bob/README.md for the whole of it.
 *
 *   GET /groups/{ref}/bob   is he granted, and has an admin switched him on?
 *   PUT /groups/{ref}/bob   the group admins' switch
 *
 * Bob himself lives entirely in the browser: no position, no pokes, nothing
 * about him is stored. These two routes are only the switch.
 *
 * The read answers 200 with `granted: false` rather than 404 for a group
 * without the experiment, because the group page asks it for every group and
 * a refusal there is the normal case, not an error.
 */

const RefParams = z.object({ ref: z.string().min(1).meta({ description: "Group id or slug" }) });

const GroupBobSchema = z
  .object({
    granted: z.boolean().meta({ description: "Staff have given this group the `bob` experiment." }),
    enabled: z.boolean().meta({ description: "The group's admins have switched Bob on. Only meaningful when granted." }),
  })
  .meta({ id: "GroupBob" });

const SetGroupBobBodySchema = z.object({ enabled: z.boolean() }).meta({ id: "SetGroupBobBody" });

export async function bobRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/bob",
    visibility: groupVisible,
    summary: "Gruppens Bob.",
    description:
      "Anyone who may see the group's content. `granted` is the staff grant, `enabled` the group admins' switch; Bob shows when both are true.",
    schema: { params: RefParams },
    response: { data: GroupBobSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      return ok(
        await request.data(async (ctx) => {
          const granted = await groupFeaturesRepo.hasFeature(ctx, access.groupId, "bob");
          return { granted, enabled: granted && (await bobRepo.isOn(ctx, access.groupId)) };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/groups/:ref/bob",
    visibility: groupExists,
    summary: "Tænd eller sluk for Bob i gruppen.",
    description: "Group admins only, and only in a group granted the `bob` experiment (404 otherwise).",
    schema: { params: RefParams, body: SetGroupBobBodySchema },
    response: { data: GroupBobSchema },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      if (!canAdminister(access)) throw new Problem("forbidden");
      const { enabled } = request.body;
      return ok(
        await request.data(async (ctx) => {
          if (!(await groupFeaturesRepo.hasFeature(ctx, access.groupId, "bob"))) throw new Problem("notFound");
          await bobRepo.setOn(ctx, access.groupId, enabled);
          return { granted: true, enabled };
        }),
      );
    },
  });
}
