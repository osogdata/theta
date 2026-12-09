import type { FastifyBaseLogger } from "fastify";
import { withData, type DataContext } from "../../data/context.ts";
import { authRepo, dmsRepo, groupsRepo, identityVerificationRepo, usersRepo } from "../../data/index.ts";
import { HELD_MAX_ATTEMPTS, type HeldJoin } from "../../data/identity-verification.ts";
import { Problem } from "../../http/problems.ts";
import { announceAfterSignup } from "../../modules/groups/parent-chain.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { isInteropEnabled } from "../../modules/interop/flag.ts";
import { applyVerificationRules } from "../../modules/interop/verification/rules.ts";
import { isHeldBack } from "../../modules/verification/policy.ts";
import { reportError } from "../../sentry.ts";
import { makeLaunchGroup } from "./group-creation-requests.ts";
import { joinThroughConversationLink } from "./conversation-invite-links.ts";
import { joinThroughInviteLink } from "./invite-links.ts";
import { acceptInvite } from "./invites.ts";
import { requestMembership } from "./memberships.ts";

/**
 * SOMEBODY HAS JUST BEEN VERIFIED: run what was kept for them (OSO-1577).
 *
 * Every held join goes through the ORDINARY path for its kind, as the person:
 * the join button's (`requestMembership`), the open link's
 * (`joinThroughInviteLink`), the e-mail invitation's (`acceptInvite`), and an
 * open-link signup's activation. So an approval-required group gets its join
 * request, its admins their notification and its apps their event exactly as
 * if the person had pressed the button now. Then the groups asked for on the
 * launch page are made.
 *
 * CALLED AFTER THE VERIFICATION HAS COMMITTED, by the MitID binding and by an
 * admin's grant. Its own transactions, because each path decides from the
 * joiner's viewer and the grant runs as the admin. One transaction per item:
 * a join the group now refuses (the link was revoked, the person was banned
 * meanwhile, a question was added) is dropped and the rest still run. Anything
 * else that fails leaves the row for a later attempt: the sweep job
 * (`modules/notifications/held-sweep.ts`, every ten minutes), which also
 * covers a process that died between the verification and this, or
 * `POST /me/verification/complete-held`. The sweep gives a row a few
 * attempts and then leaves it; the person's own call still tries it.
 *
 * It never throws: the verification stands whatever happens here.
 */

export interface CompletedHeld {
  /** The groups a kept join reached, and whether it is a membership or an application. */
  joins: { group: { id: number; slug: string; name: string }; status: "active" | "pending" }[];
  /** The groups made from the launch page's kept requests. */
  createdGroups: { id: number; slug: string; name: string }[];
  /** OSO-1713: the group conversations a kept invite link seated them in (`name` null: unnamed). */
  conversationJoins: { conversation: { id: number; name: string | null } }[];
}

export async function completeHeld(
  userId: number,
  log: FastifyBaseLogger,
  /** The sweep leaves out the rows that have failed `HELD_MAX_ATTEMPTS` times. */
  opts: { exhausted: boolean } = { exhausted: true },
): Promise<CompletedHeld> {
  const done: CompletedHeld = { joins: [], createdGroups: [], conversationJoins: [] };
  const viewer = { id: userId, isStaff: false };
  const repo = identityVerificationRepo;
  try {
    const { user, joins, names, creations } = await withData(viewer, async (ctx) => ({
      user: await usersRepo.findUserById(ctx, userId),
      joins: await repo.listHeldJoins(ctx, userId, opts),
      // Read while the rows exist: a Skjult group's name is not the person's
      // to read by any other door until they are in it.
      names: new Map((await repo.listOwnHeldJoins(ctx)).map((h) => [h.groupId, h.groupName])),
      creations: await repo.listHeldGroupCreations(ctx, userId, opts),
    }));
    // Not before the address is proven (OSO-2228): the activation, or the
    // verification after it, runs this then.
    if (!user?.active) return done;

    /** What a taken row turned into; added to the answer only once its transaction has committed. */
    const outcome = async (ctx: DataContext, groupIds: number[]) => {
      const out: CompletedHeld["joins"] = [];
      for (const groupId of groupIds) {
        const status = (await groupsRepo.findMembership(ctx, groupId, userId))?.status ?? null;
        const name = names.get(groupId);
        if ((status === "active" || status === "pending") && name != null) {
          out.push({ group: groupSummary({ id: groupId, name }), status });
        }
      }
      return out;
    };
    const NOTHING = { parents: [] as Awaited<ReturnType<typeof authRepo.joinLinkParentChains>>, entries: [] as CompletedHeld["joins"] };

    // One activation turns on every open-link signup membership at once.
    let linkSignupsRun = false;
    for (const held of joins) {
      if (held.kind === "link_signup" && linkSignupsRun) continue;
      try {
        /**
         * THE ROW IS TAKEN FIRST, IN THE TRANSACTION THAT DOES THE WORK
         * (`claimHeldJoin`). The grant, the sweep and the person's own
         * `complete-held` may all be running for them at once: whoever takes
         * the row runs the join, the others wait on it and find it gone. A
         * failure rolls the taking back with everything else.
         */
        const ran = await withData(viewer, async (ctx) => {
          if (held.kind === "link_signup") {
            const taken = await repo.claimLinkSignupJoins(ctx, userId);
            if (taken.length === 0) return NOTHING;
            const parents = await authRepo.joinLinkParentChains(ctx, userId);
            await authRepo.activateLinkInvitedMemberships(ctx, userId);
            return { parents, entries: await outcome(ctx, taken.map((t) => t.groupId)) };
          }
          const taken = await repo.claimHeldJoin(ctx, held.id);
          if (!taken) return NOTHING;
          await runHeldJoin(ctx, taken, user);
          return { parents: [], entries: await outcome(ctx, [taken.groupId]) };
        });
        done.joins.push(...ran.entries);
        if (held.kind === "link_signup") {
          linkSignupsRun = true;
          // Told after the activation committed, as `POST /registrations/activate` tells them.
          await announceAfterSignup(log, ran.parents.map((p) => ({ ...p, userId })));
        }
      } catch (err) {
        if (err instanceof Problem) {
          // The group no longer takes this join. It is not asked again.
          await withData(viewer, (ctx) => repo.deleteHeldJoin(ctx, held.id));
        } else {
          const attempts = await withData(viewer, (ctx) => repo.countHeldJoinFailure(ctx, held.id));
          failed(log, err, "held-join", { heldJoinId: held.id }, attempts);
        }
      }
    }

    for (const held of creations) {
      try {
        const group = await withData(viewer, async (ctx) => {
          // Taken first, as above: two runs at once must not make the group twice.
          const taken = await repo.claimHeldGroupCreation(ctx, held.id);
          return taken ? makeLaunchGroup(ctx, userId, taken) : null;
        });
        if (group) done.createdGroups.push(group);
      } catch (err) {
        if (err instanceof Problem) {
          await withData(viewer, (ctx) => repo.deleteHeldGroupCreation(ctx, held.id));
        } else {
          const attempts = await withData(viewer, (ctx) => repo.countHeldGroupCreationFailure(ctx, held.id));
          failed(log, err, "held-group-creation", { heldGroupCreationId: held.id }, attempts);
        }
      }
    }

    done.conversationJoins = await completeHeldConversationJoins(userId, log, opts);

    /**
     * And the groups an external verification's rules admit them to
     * (contracts §6): `applyVerificationRules` joins nobody who is held back,
     * so somebody who verified with a provider first is caught up here. It is
     * idempotent, and does nothing with `THETA_INTEROP` off.
     */
    if (isInteropEnabled()) {
      await withData(viewer, (ctx) => applyVerificationRules(ctx, userId));
    }
  } catch (err) {
    log.error({ err }, "held joins could not be completed");
    reportError(err, { where: "held-complete" });
  }
  return done;
}

/**
 * THE ADDRESS HAS JUST BEEN PROVEN, and the account turned on: an activation,
 * an invitation mail's signup finishing an account a link left waiting, a
 * reset that activated it. What its signup form kept (a group conversation's
 * link, OSO-1713; an invitation followed through a copied link, OSO-2228)
 * runs now, unless verification still holds the person back, in which case
 * it waits for that (`completeHeld` then). Called after the proving
 * transaction committed; it never throws, and a row left behind is the
 * sweep's.
 */
export async function completeHeldOnceProven(userId: number, log: FastifyBaseLogger): Promise<void> {
  try {
    const held = await withData({ id: userId, isStaff: false }, (ctx) => isHeldBack(ctx, userId));
    if (!held) await completeHeld(userId, log);
  } catch (err) {
    reportError(err, { where: "proven-held-joins" });
  }
}

/**
 * THE KEPT JOINS OF GROUP CONVERSATIONS (OSO-1713), each through the link's
 * ordinary join, as the person, by the rules above: the row is taken in the
 * transaction that does the work, a link that no longer takes them (revoked,
 * its creator gone, the conversation full) drops the row, and anything else
 * leaves it for a later attempt.
 *
 * Its own function because an ACTIVATION runs it too: an account made through
 * the link keeps its row from the signup form on, and when nothing holds the
 * person back (verification is not enforced) proving the address is all that
 * was missing.
 */
export async function completeHeldConversationJoins(
  userId: number,
  log: FastifyBaseLogger,
  opts: { exhausted: boolean } = { exhausted: true },
): Promise<CompletedHeld["conversationJoins"]> {
  const viewer = { id: userId, isStaff: false };
  const repo = identityVerificationRepo;
  const done: CompletedHeld["conversationJoins"] = [];
  /**
   * IT NEVER THROWS: whoever calls it has already committed what the person
   * came for (an activation, a verification), and a kept row that could not
   * be read or settled now is still there for the sweep.
   */
  let rows: Awaited<ReturnType<typeof repo.listHeldConversationJoins>>;
  try {
    rows = await withData(viewer, (ctx) => repo.listHeldConversationJoins(ctx, userId, opts));
  } catch (err) {
    reportError(err, { where: "held-conversation-join-list" });
    return done;
  }
  for (const held of rows) {
    try {
      const joined = await withData(viewer, async (ctx) => {
        const taken = await repo.claimHeldConversationJoin(ctx, held.id);
        if (!taken) return null;
        const { conversationId } = await joinThroughConversationLink(ctx, taken.tokenHash, userId, {
          allowUnverified: true,
        });
        // Seated now, so the name is theirs to read.
        const view = await dmsRepo.findConversationV1(ctx, conversationId);
        return { conversation: { id: conversationId, name: view?.name ?? null } };
      });
      if (joined) done.push(joined);
    } catch (err) {
      try {
        if (err instanceof Problem) {
          await withData(viewer, (ctx) => repo.deleteHeldConversationJoin(ctx, held.id));
        } else {
          const attempts = await withData(viewer, (ctx) => repo.countHeldConversationJoinFailure(ctx, held.id));
          failed(log, err, "held-conversation-join", { heldConversationJoinId: held.id }, attempts);
        }
      } catch (settleErr) {
        reportError(settleErr, { where: "held-conversation-join-settle" });
      }
    }
  }
  return done;
}

/**
 * A kept row failed for a reason that is not the group's refusal. Logged
 * every time; REPORTED ONCE, when it has failed `HELD_MAX_ATTEMPTS` times and
 * the sweep stops trying it. A fault that repeats every ten minutes is one
 * fault, and a Sentry event per tick is how it stops being read.
 */
function failed(
  log: FastifyBaseLogger,
  err: unknown,
  where: string,
  ids: Record<string, number>,
  attempts: number | null,
): void {
  log.error({ err, ...ids, attempts }, "a kept join or group could not be run");
  if (attempts === HELD_MAX_ATTEMPTS) reportError(err, { where });
}

async function runHeldJoin(
  ctx: DataContext,
  held: HeldJoin,
  user: { id: number; email: string },
): Promise<void> {
  switch (held.kind) {
    case "join": {
      const access = await groupsRepo.loadGroupAccess(ctx, held.groupId);
      if (!access) throw new Problem("notFound");
      await requestMembership(ctx, access, user.id, held.applicationAnswers ?? undefined);
      return;
    }
    case "invite_link":
      if (held.tokenHash == null) throw new Problem("notFound");
      await joinThroughInviteLink(ctx, held.tokenHash, user.id);
      return;
    case "invite":
      if (held.tokenHash == null) throw new Problem("notFound");
      await acceptInvite(ctx, held.tokenHash, user);
      return;
    default:
      throw new Problem("notFound");
  }
}
