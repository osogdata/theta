import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { discoveryRepo, groupsRepo, usersRepo } from "../../data/index.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import {
  defineRoute,
  groupExists,
  groupVisible,
} from "../../http/define-route.ts";
import { ok, okPage, unchanged } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import {
  once,
  requestFingerprint,
  requireIdempotencyKey,
} from "../../http/idempotency.ts";
import { Problem } from "../../http/problems.ts";
import { refuseOutsideVouchScope } from "../../modules/organisations/vouch-scope.ts";
import { stateHit, stateOfPayload, stateWithMedia } from "../../http/state.ts";
import { dispatchBroadcast } from "../../modules/discovery/broadcast-job.ts";
import { canBroadcast } from "../../modules/discovery/capabilities.ts";
import { serializeBroadcast } from "../../modules/discovery/serialize.ts";
import {
  BroadcastSchema,
  CreateBroadcastBodySchema,
  type Broadcast,
} from "../../schemas/broadcasts.ts";
import { t } from "../../lib/i18n.ts";
import groupMessages from "../../messages/groups.ts";

/**
 * BROADCASTS — spec §2.13 #129/#130 and the unnumbered history row
 *
 * A mass post from a parent group into its sub-groups. Three operations, and
 * every access decision in all three comes from ONE predicate: `canBroadcast`
 * in src/modules/discovery/capabilities.ts.
 *
 * WHY IT IS NOT `canAdminister`, WHICH WAS THE OBVIOUS CHOICE AND WAS WRONG
 * `canAdminister(access)` used to return TRUE FOR PLATFORM STAFF
 * (`users.admin || users.moderator`). The database did not:
 * `posts_broadcast_insert` (drizzle/0005) admits a fan-out row only when
 * `app_is_group_admin(group_id)`, which has no staff arm at all. A site
 * MODERATOR gated on `canAdminister` would have passed every check here,
 * received a `202`, and then had every one of the fan-out's inserts silently
 * refused — a broadcast that never produces a post and a progress bar stuck
 * at 0/N with no error anywhere. `canBroadcast` asks the question the policy
 * asks, so the two cannot disagree. OSO-517 since removed the staff arm from
 * `canAdminister` as well, so the two predicates now agree; `canBroadcast`
 * stays the one named here because it is the policy's rule, restated.
 * drizzle/0019 adds the matching policies to `broadcasts` itself, which until
 * then had none.
 *
 * 403 ON THE WRITE, 404 ON THE READS — §1.5 and D7, applied per operation
 * The WRITE declares `group:exists` and refuses a non-admin with `403`: the
 * caller is looking at the group's page right now, and a 404 would invent a
 * secret out of a group in front of them. Exactly the reasoning
 * `POST /groups/{ref}/posts` carries.
 *
 * The READS declare `group:content` and answer `404` to a non-admin — NOT the
 * legacy's 403. D7 admits no exception for a read, and "this group has sent
 * broadcasts" is not a fact a plain member is entitled to. Both 404s are
 * byte-identical to a group that does not exist.
 *
 * The legacy `assertBroadcastable` also refused the READS unless the group was
 * top-level WITH sub-groups. That precondition is dropped from the reads: a
 * group with nothing to broadcast to simply has an empty history, which is one
 * fewer probe and one fewer way for a list to 403.
 *
 * Handoff: `can.broadcast` on the group. D11 wants this capability on the
 * group's own `can` block, so a client draws the "massepost" button from the
 * same predicate the route enforces. The rule is `canBroadcast(access) &&
 * access.parentId === null && groupsRepo.hasSubGroups(ctx, id)`. Wiring it in
 * means editing `GroupCapabilitiesSchema`, `groupCapabilities()`'s signature
 * and `modules/groups/serialize.ts` — three files this domain does not own and
 * two other domains are editing in the same batch. It is a handoff rather than
 * a half-landed signature change; see the note in
 * src/modules/discovery/capabilities.ts.
 */

const RefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const BroadcastParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
  id: z.coerce.number().int().positive(),
});

/**
 * The progress poll's cadence (§1.10 / D12). One second while the fan-out is
 * running — this is a progress bar and nothing else is on the screen — and NO
 * hint once the broadcast is terminal, which is how the server tells a client
 * to stop polling without the client owning that rule.
 *
 * ON BOTH BRANCHES. A conditional read that hits (`unchanged`) is the branch a
 * polling client spends all its time in, so it is the branch where "stop"
 * actually has to be said; deriving the hint from a document the hit path does
 * not build told every such client to keep going forever.
 */
const BROADCAST_POLL_AFTER_MS = 1_000;

const PollQuery = z.strictObject({
  /** §1.10. A stale or unknown token simply MISSES and gets the document. */
  ifChanged: z.string().optional(),
});

const ListQuery = z.strictObject({ ...paginationFields });

export async function broadcastRoutes(app: FastifyInstance): Promise<void> {
  /* the write */

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/broadcasts",
    /**
     * EXISTENCE, not content: a denied WRITE is a 403. Same split as
     * `POST /groups/{ref}/posts`.
     */
    visibility: groupExists,
    status: 202,
    summary: "Send et masseopslag fra overgruppen til dens undergrupper.",
    description:
      "202 Accepted: the fan-out is a job (one post per target group, plus " +
      "mention rows and notifications), so the response is the `pending` " +
      "broadcast and the client polls `GET /groups/{ref}/broadcasts/{id}`. " +
      "Requires an `Idempotency-Key` (D13); a replay returns the original " +
      "broadcast, `meta.idempotentReplay`, and does NOT fan out a second " +
      "time. `targetGroupIds` is required and is intersected server-side " +
      "against every group below this one, at any depth (OSO-1452). Only a " +
      "top-level group broadcasts.",
    schema: { params: RefParams, body: CreateBroadcastBodySchema },
    response: { data: BroadcastSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      const { access } = requireGroupScope(request);
      const body = request.body;

      /**
       * THE CALLER'S CAPABILITY IS DECIDED BEFORE THE TARGET'S STATE.
       *
       * A non-admin is refused here, before anything reads the group's shape
       * or the ids in the body. With the order the other way round, "this
       * group cannot broadcast" and "these ids are not sub-groups" would both
       * answer a caller who was never entitled to ask, and the difference
       * between the two refusals would be an oracle for the group tree.
       */
      if (!canBroadcast(access)) {
        throw new Problem("forbidden", {
          message: t(groupMessages).onlyAdminsBroadcast,
        });
      }

      // Only a TOP-LEVEL group broadcasts, and it reaches every level below
      // it (D14). A depth-2 group with sub-groups of its own does not.
      if (access.parentId !== null) {
        throw new Problem("forbidden", {
          message: t(groupMessages).onlyParentGroupsBroadcast,
        });
      }

      const bodyMarkdown = body.bodyMarkdown.trim();
      const title = body.title?.trim() || null;
      if (bodyMarkdown === "") throw new Problem("bodyEmpty");

      if (body.targetGroupIds.length === 0) {
        throw new Problem("validationFailed", {
          fields: [
            {
              path: "targetGroupIds",
              code: "validationFailed",
              message: t(groupMessages).chooseSubgroup,
            },
          ],
        });
      }

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          { userId: user.id, key, requestHash, status: 202 },
          async (): Promise<{ broadcast: Broadcast; targetIds: number[] }> => {
            /**
             * TARGETS ARE INTERSECTED SERVER-SIDE. The client resolves
             * location filters (it holds the Danish location dataset) and
             * sends ids; only ids that really are sub-groups of THIS parent
             * survive, so a broadcast can never reach outside the tree its
             * author administers however the client is driven.
             */
            // The WHOLE subtree since OSO-1452 (D14), not just the children.
            const subGroups = await discoveryRepo.listSubtreeGroups(
              ctx,
              access.groupId,
            );
            const wanted = new Set(body.targetGroupIds);
            const targets = subGroups.filter((group) => wanted.has(group.id));
            // On an organisation's vouch, every group it reaches is one the organisation runs (drizzle/0217).
            await refuseOutsideVouchScope(request, ctx, "group", targets.map((g) => g.id));

            if (targets.length === 0) {
              throw new Problem("validationFailed", {
                fields: [
                  {
                    path: "targetGroupIds",
                    code: "validationFailed",
                    message: t(groupMessages).notSubgroups,
                  },
                ],
              });
            }

            const group = await groupsRepo.findGroupById(ctx, access.groupId);
            if (!group) throw new Problem("notFound");

            const row = await discoveryRepo.createBroadcast(ctx, {
              parentGroupId: access.groupId,
              authorId: user.id,
              title,
              bodyRaw: bodyMarkdown,
              // The `filters` jsonb records WHAT WAS ASKED FOR, which is the
              // audit of a fan-out. `min_members` is gone: it had no caller.
              //
              // IT IS WRITE-ONLY FROM HERE. `filters` names every target
              // including SECRET sub-groups — the fact D7/Q5 exist to protect
              // — and drizzle/0021 revoked SELECT on the column from
              // `theta_app` outright: a query that tries raises `permission
              // denied for table broadcasts` rather than answering. NOTHING
              // READS IT BACK THROUGH THE APPLICATION ROLE — the grep is
              // written out in drizzle/0021, and its only two exceptions run
              // as the table OWNER on purpose (the ETL loader, which copies
              // the column in, and the test that asserts the row really does
              // record a secret sub-group's id before asserting that no
              // application principal can read it back).
              // The "who did this go to" screen, when it is built,
              // reads `broadcast_admin_details` — which is gated on
              // `app_is_group_admin(parent_group_id)`, the same predicate
              // `canBroadcast` enforces three lines up.
              filters: { targetGroupIds: targets.map((t) => t.id) },
              targetCount: targets.length,
            });

            const author = (
              await usersRepo.userSummariesByIds(ctx, [user.id])
            ).get(user.id);

            return {
              broadcast: serializeBroadcast({
                row,
                group,
                author: author ?? null,
              }),
              targetIds: targets.map((t) => t.id),
            };
          },
        ),
      );

      /**
       * THE DISPATCH IS AFTER THE COMMIT AND ONLY WHEN THE CLAIM WAS NEW
       * After the commit, because the job opens its own transaction and
       * dispatching inside this one would race a rollback into a fan-out of a
       * broadcast that does not exist.
       *
       * ONLY WHEN THE CLAIM WAS NEW, because `once()` records the answer
       * INSIDE the transaction: a client retry replays the stored 202, and a
       * dispatch outside the claim would fan out a SECOND time. The post
       * inserts would survive that (`ON CONFLICT DO NOTHING` on
       * `posts_broadcast_id_group_id_key`), but phase 2 — the mention
       * notifications — is explicitly not idempotent and would notify
       * everybody twice.
       *
       * WHAT THIS COSTS, STATED RATHER THAN HIDDEN: if the process dies
       * between the commit and the dispatch, the broadcast stays `pending`
       * forever and a retry under the same key replays the 202 without
       * re-dispatching. The failure is VISIBLE — a progress bar at 0/N with a
       * `pending` status — and recoverable by re-sending under a NEW key,
       * which the fan-out's own `ON CONFLICT DO NOTHING` makes safe. A
       * duplicate notification storm is not visible and not recoverable, so
       * this is the trade taken.
       */
      if (!created.replay) {
        await dispatchBroadcast({
          broadcastId: created.result.broadcast.id,
          authorId: user.id,
          groupIds: created.result.targetIds,
          title,
          bodyRaw: bodyMarkdown,
        });
      }

      void reply.header(
        "Location",
        `/api/v1/groups/${access.groupId}/broadcasts/${created.result.broadcast.id}`,
      );
      return ok(
        created.result.broadcast,
        created.replay ? { idempotentReplay: true } : {},
      );
    },
  });

  /* the progress */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/broadcasts/:id",
    visibility: groupVisible,
    pollable: true,
    summary: "Ét masseopslags fremdrift. Kan pollet med ?ifChanged=.",
    description:
      "One of §1.10's pollable reads: pass the previous `meta.state` as " +
      "`?ifChanged=` and receive `{data: null, meta: {unchanged: true}}` " +
      "while nothing moves. `meta.pollAfterMs` is present while the fan-out " +
      "is running and ABSENT once it is terminal — on the `unchanged` branch " +
      "as well — which is how the server tells a client to stop. The token " +
      "is a hash of the whole document, so a renamed group or a renamed " +
      "author moves it too. A non-admin gets 404, byte-identical to a " +
      "broadcast that does not exist.",
    schema: { params: BroadcastParams, querystring: PollQuery },
    /**
     * `.nullable()`, and it is not decoration. `responseSchemaFor` only
     * consults `pollable` on the COLLECTION arm; a `{data: X}` route always
     * becomes `envelope(X)`, which is not nullable — so `unchanged()`'s
     * `{data: null}` would fail serialization at runtime and answer 500. The
     * same trap is waiting for every other pollable single resource.
     */
    response: { data: BroadcastSchema.nullable() },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      // A denied READ is a 404 (D7). Decided from the CALLER'S CAPABILITY
      // before the broadcast is looked up, so the 404 cannot be used to tell
      // an existing broadcast id from a missing one.
      if (!canBroadcast(access)) throw new Problem("notFound");

      const result = await request.data(async (ctx) => {
        const row = await discoveryRepo.findBroadcast(
          ctx,
          access.groupId,
          request.params.id,
        );
        if (!row) throw new Problem("notFound");

        /**
         * The document is built before the token is compared, and the token
         * is a hash of it — `stateOfPayload`, not `stateOfParts`.
         * src/http/state.ts names the two ways to build a token and says when
         * each is right: hash the payload when producing it is CHEAP, and use a
         * hand-enumerated fingerprint query only when producing the document is
         * the expensive part (the feed, a comment tree). This document is one
         * row, one group row and one user summary. It is the cheap case, and
         * the hand-enumerated version had exactly the defect §1.10 warns about:
         *
         *   `stateOfParts("broadcast", id, status, createdCount, targetCount,
         *    authorId)` covers the FAN-OUT's moving parts and nothing else,
         *   while `serializeBroadcast` also renders `group` (the parent's name
         *   and slug) and `sentBy` (the author's name and avatar). Rename the
         *   parent group, or let the author change their display name, on a
         *   broadcast whose status is already `completed`, and every one of
         *   those five inputs is frozen: a client polling with `?ifChanged=`
         *   is told "unchanged" while the row on its screen is wrong.
         *
         * Hashing the payload makes completeness structural rather than a claim
         * somebody has to maintain: if a rendered field moves, the hash moves,
         * because the field IS the input. The cost is the two small reads below
         * on the unchanged path as well as the changed one — three cheap
         * statements per poll instead of one, for a token that cannot lie.
         */
        const [group, authors] = await Promise.all([
          groupsRepo.findGroupById(ctx, access.groupId),
          usersRepo.userSummariesByIds(
            ctx,
            row.authorId == null ? [] : [row.authorId],
          ),
        ]);
        if (!group) throw new Problem("notFound");

        const document = serializeBroadcast({
          row,
          group,
          author: row.authorId == null ? null : authors.get(row.authorId) ?? null,
        });

        /**
         * THE STATUS IS CARRIED OUT OF THE TRANSACTION ON ITS OWN, from
         * `row.status` rather than from the document. The `unchanged` branch
         * SENDS no document — `{data: null}` is the whole point of it — and
         * the cadence hint has to be answerable there too. See the note under
         * `running` below, which is the bug this line exists to prevent.
         */
        return {
          state: stateOfPayload(document),
          status: row.status,
          document,
        };
      });

      /**
       * THE CADENCE HINT COMES FROM THE ROW'S STATUS, ON BOTH BRANCHES
       * This route's own contract (and §1.10) is that `pollAfterMs` is present
       * while the fan-out is running and ABSENT once it is terminal, which is
       * how the server tells a client to STOP without the client owning that
       * rule. The first version computed it from `result.document`, which is
       * `null` on the `unchanged` branch BY CONSTRUCTION — so the ternary's
       * "null means we did not look, assume it is running" arm fired on every
       * conditional read, and a client holding a COMPLETED or FAILED
       * broadcast's token was told to come back in one second, forever. The
       * status is in hand either way; nothing about it is unknown here.
       */
      const running =
        result.status === "pending" || result.status === "processing";

      /**
       * `stateHit`, not `===`: a token may carry the deadline of the signed
       * media URLs in the payload it was minted for (src/http/state.ts). A
       * broadcast document carries none today — a group stanza and an author
       * summary, both unsigned — so this read behaves exactly as it did; the
       * check is uniform across the nine pollable reads on purpose, so the
       * next field added here cannot reintroduce the hole.
       */
      if (stateHit(request.query.ifChanged, result.state)) {
        // `unchanged()` re-sends the token even though it did not change, so a
        // client that persists only the last response still has one.
        return unchanged(
          request.query.ifChanged as string,
          running ? BROADCAST_POLL_AFTER_MS : undefined,
        );
      }

      return ok(result.document, {
        // `hashesTheDocument`: `result.state` is `stateOfPayload(document)`
        // above, and the only media address this serializer EMITS is the
        // author's avatar — bare, and public tier unconditionally
        // (`data/media.ts` gives `users.avatar_upload_id` no predicate), so
        // the only thing that can take it away is the reference going away,
        // which rewrites the address inside the hashed document. The group
        // stanza carries no cover to lose: it is `{id, slug, name}`, as the
        // note fifteen lines up already says. A field that CAN sign would be
        // covered too — a tier flip turns its URL from bare into signed and
        // `canonicalJson` hashes those differently on purpose.
        //
        // What the flag does give up here is `bodyMarkdown`: a media address
        // an admin pasted into the body as text is no longer deadlined,
        // because nothing resolved a tier for it. That is bounded by this
        // route's own contract — `pollAfterMs` is absent once the broadcast is
        // terminal, so the client stops polling rather than sitting on the
        // token. See src/http/state.ts.
        state: stateWithMedia(result.state, result.document, {
          hashesTheDocument: true,
        }),
        ...(running ? { pollAfterMs: BROADCAST_POLL_AFTER_MS } : {}),
      });
    },
  });

  /* the history */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/broadcasts",
    visibility: groupVisible,
    summary: "Tidligere masseopslag fra denne overgruppe, nyeste først.",
    description:
      "Cursor-paged on `(createdAt, id)` (§1.3) — the legacy endpoint was a " +
      "flat `LIMIT 50` with no cursor and no `hasMore`. A non-admin gets " +
      "404, not the legacy 403. A group with no sub-groups has an empty " +
      "history rather than a refusal.",
    schema: { params: RefParams, querystring: ListQuery },
    response: { collection: BroadcastSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      if (!canBroadcast(access)) throw new Problem("notFound");

      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("broadcasts", access.groupId);
      const cursor = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const result = await request.data(async (ctx) => {
        const page = await discoveryRepo.listBroadcastsPage(ctx, access.groupId, {
          limit,
          after: cursor ? { key: cursor.key, id: cursor.id } : null,
        });

        const group = await groupsRepo.findGroupById(ctx, access.groupId);
        if (!group) throw new Problem("notFound");

        // ONE identity query for the whole page, never one per row.
        const authors = await usersRepo.userSummariesByIds(
          ctx,
          page.rows.map((row) => row.authorId).filter((id): id is number => id != null),
        );

        return {
          page,
          items: page.rows.map((row) =>
            serializeBroadcast({
              row,
              group,
              author: row.authorId == null ? null : authors.get(row.authorId) ?? null,
            }),
          ),
        };
      });

      return okPage(
        result.items,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
      );
    },
  });
}
