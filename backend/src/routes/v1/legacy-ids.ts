import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { groupsRepo, legacyIdsRepo } from "../../data/index.ts";
import type { LegacyEntity } from "../../data/legacy-ids.ts";
import { defineRoute, VIEWER_SCOPED } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";

/**
 * `GET /legacy-ids/{kind}/{old}` — WHERE AN ADDRESS FROM BEFORE OSO-883 POINTS NOW.
 *
 * Every link made before the random ids — in sent mail, on social media, pasted
 * into posts — names a group by its old slug and everything else by its old
 * sequential id. next-app turns those into redirects, forever, and this is
 * what it asks. It answers the id and nothing else: whether the viewer may
 * see the row is the row's own page's decision, exactly as for the new id.
 *
 * A GROUP resolves under the LISTED rule, by legacy slug or by old number
 * alike: a Skjult group's page opens for anybody holding its random id, but an
 * old slug or number was guessable, so it resolves for the group's members and
 * is a 404 for everybody else (OSO-932). Any other old number resolves through
 * `legacy_ids`, which holds only rows that existed then, so this re-opens no
 * enumeration of anything created since.
 */

const KINDS = {
  group: "groups",
  post: "posts",
  user: "users",
  event: "events",
  document: "documents",
  conversation: "conversations",
  notification: "notifications",
} as const satisfies Record<string, LegacyEntity>;

const Params = z.object({
  kind: z.enum(Object.keys(KINDS) as [keyof typeof KINDS, ...(keyof typeof KINDS)[]]),
  old: z.string().min(1).max(200),
});

const ResolvedSchema = z
  .object({ id: z.number().int().positive() })
  .meta({ id: "LegacyIdResolution" });

export async function legacyIdRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/legacy-ids/:kind/:old",
    visibility: VIEWER_SCOPED,
    summary: "Hvor en adresse fra før de tilfældige id'er peger hen nu.",
    description:
      "Maps an address made before OSO-883 to the row's id now: an old " +
      "sequential id for any kind, or — for `group` — its old slug, resolved " +
      "under the caller's visibility. 404 when there is nothing to map.",
    schema: { params: Params },
    response: { data: ResolvedSchema },
    handler: async (request) => {
      const { kind, old } = request.params;
      const id = await request.data(async (ctx) => {
        if (!/^[0-9]+$/.test(old)) {
          if (kind !== "group") return null;
          const access = await groupsRepo.loadGroupAccessByRef(ctx, { kind: "slug", slug: old });
          return access?.groupId ?? null;
        }
        const newId = await legacyIdsRepo.resolveLegacyId(ctx, KINDS[kind], Number(old));
        if (newId == null || kind !== "group") return newId;
        // A group resolves under the LISTED rule by NUMBER too, not only by
        // slug: walking /legacy-ids/group/1..N must not hand out the random
        // ids of Skjult groups the caller is not in.
        return (await groupsRepo.isGroupListed(ctx, newId)) ? newId : null;
      });
      if (id == null) throw new Problem("notFound");
      return ok({ id });
    },
  });
}
