import type { DataContext } from "../../../data/context.ts";
import { isHeldBack } from "../../verification/policy.ts";
import { groupsRepo, organisationVouchesRepo, verificationsRepo } from "../../../data/index.ts";
import type { ProviderPublicRow, RuleRow } from "../../../data/verifications.ts";
import { leaveGroup } from "../../groups/leave.ts";
import { MAX_GROUP_DEPTH } from "../../groups/tree.ts";
import { isInteropEnabled } from "../flag.ts";
import { onMembershipChanged } from "./membership-changed.ts";

/**
 * GROUP RULES OVER VERIFICATION CLAIMS (contracts §6)
 *
 * A rule is `{ group, provider, kind, claim_path, equals }`, and it holds for a
 * person when they have a LIVE verification with that provider whose claim at
 * the dot path is JSON-equal to `equals`.
 *
 *   - `require`:   joining the group needs every require rule to hold.
 *   - `auto_join`: the rules join the person to every group where an auto_join
 *                  rule holds AND every require rule holds, as an active plain
 *                  member with `memberships.source = 'verification'`; and take
 *                  such a membership away again (Theta's "leave",
 *                  `modules/groups/leave.ts`) once that stops being true.
 *
 * Manual memberships — `source` NULL — are never touched. Nor is a row that
 * says a moderator decided something (banned, expelled) or an invitation: the
 * rules only ever add a row, admit a pending application, or remove a row
 * they made.
 */

/** The value at a dot path, or `undefined`. `a.b` reads `{a: {b: …}}`. */
export function claimAt(claims: unknown, path: string): unknown {
  let here: unknown = claims;
  for (const key of path.split(".")) {
    if (here === null || typeof here !== "object" || Array.isArray(here)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(here, key)) return undefined;
    here = (here as Record<string, unknown>)[key];
  }
  return here;
}

/** JSON equality: same type and value, objects by their keys whatever the order. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => jsonEqual(v, bb[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  );
}

/** A person's live claims, by provider id. */
export type ClaimsByProvider = ReadonlyMap<number, Record<string, unknown>>;

export function ruleHolds(rule: Pick<RuleRow, "providerId" | "claimPath" | "equals">, claims: ClaimsByProvider): boolean {
  const mine = claims.get(rule.providerId);
  return mine !== undefined && jsonEqual(claimAt(mine, rule.claimPath), rule.equals);
}

/**
 * Do one group's rules keep (or make) a person a member by verification? An
 * `auto_join` rule holds AND every `require` rule holds. The one test both the
 * rules run (below) and `interop-admin remove` (modules/interop/admin.ts) ask:
 * a membership the rules made is one they take away exactly when this is
 * false, so `remove` turns those memberships manual instead of leaving them
 * for the next run to remove.
 */
export function rulesAdmit(
  rules: readonly Pick<RuleRow, "kind" | "providerId" | "claimPath" | "equals">[],
  claims: ClaimsByProvider,
): boolean {
  const required = rules.filter((r) => r.kind === "require").every((r) => ruleHolds(r, claims));
  const matched = rules.some((r) => r.kind === "auto_join" && ruleHolds(r, claims));
  return matched && required;
}

function groupRules(rules: RuleRow[]): Map<number, RuleRow[]> {
  const by = new Map<number, RuleRow[]>();
  for (const r of rules) by.set(r.groupId, [...(by.get(r.groupId) ?? []), r]);
  return by;
}

export interface RulesOutcome {
  /** Group ids (as on the wire) the person was joined to, round by round, each round by depth, then id (P15). */
  joined: string[];
  /** Group ids the person was taken out of, in the same order. */
  left: string[];
}

/**
 * Bring one person's verification-made memberships in line with their live
 * verifications. Idempotent: a second run with the same claims changes
 * nothing and returns two empty lists.
 *
 * RUNS AS THE PERSON: `ctx.viewer.id` must be `userId`. Their verifications
 * are own rows (`user_verifications_own`), and their memberships are theirs
 * to write under `memberships_*`. The callback and `DELETE /me/verifications`
 * have that viewer already; an inbound provider event resolves the user first
 * (`verificationsRepo.verificationUserForSub`) and then opens one.
 *
 * Each change is reported to `onMembershipChanged` inside this transaction.
 */
export async function applyVerificationRules(
  ctx: DataContext,
  userId: number,
): Promise<RulesOutcome> {
  if (ctx.viewer.id !== userId) {
    throw new Error("applyVerificationRules must run as the person whose rules these are");
  }
  const verifications = await verificationsRepo.ownActiveVerifications(ctx, userId);
  const claims: ClaimsByProvider = new Map(verifications.map((v) => [v.providerId, v.claims]));

  /**
   * OSO-1577: verification with a PROVIDER is not identity verification. While
   * the person is held back (mandatory, and neither MitID nor "Verificeret af
   * Theta"), the rules join them nowhere; taking a membership away still
   * runs. `completeHeld` calls this again once they are verified.
   */
  // An organisation's vouch (drizzle/0217) is no verification for a provider's rules either.
  const heldBack = (await isHeldBack(ctx, userId)) || (await organisationVouchesRepo.isVouchedOnly(ctx, userId));
  const joined: number[] = [];
  const left: number[] = [];
  const done = new Set<number>();
  /**
   * IN ROUNDS, ANCESTORS FIRST (OSO-1452, P15). A members-only sub-group
   * admits only its parent's members, and is not even visible to anybody
   * else, so it becomes a candidate only once the join into its parent (made
   * by an earlier round) has opened it. Within a round, groups go by depth,
   * then id. A tree is at most `MAX_GROUP_DEPTH` deep, so that many rounds
   * reach every level.
   */
  for (let round = 0; round < MAX_GROUP_DEPTH; round += 1) {
    const candidates = (await verificationsRepo.candidateGroupIds(ctx, userId, [...claims.keys()])).filter(
      (id) => !done.has(id),
    );
    if (candidates.length === 0) break;
    const depths = await groupsRepo.groupDepths(ctx, candidates);
    const groupIds = [...candidates].sort(
      (a, b) => (depths.get(a) ?? 1) - (depths.get(b) ?? 1) || a - b,
    );

    const rulesBy = groupRules(await verificationsRepo.rulesForGroups(ctx, groupIds));
    const own = new Map(
      (await verificationsRepo.ownMembershipsIn(ctx, userId, groupIds)).map((m) => [m.groupId, m]),
    );

    for (const groupId of groupIds) {
      done.add(groupId);
      const rules = rulesBy.get(groupId) ?? [];
      const membership = own.get(groupId);

      if (rulesAdmit(rules, claims)) {
        if (heldBack) continue;
        /**
         * P15: never raise inside the MitID callback (the verification itself
         * would roll back). A members-only sub-group whose parent they are not
         * in — asked afresh, after the joins above — is skipped, not joined.
         */
        if ((!membership || membership.status === "pending") && (await groupsRepo.closedToViewer(ctx, groupId))) {
          continue;
        }
        if (!membership) {
          // `null`: a concurrent run for the same person got there first.
          if ((await verificationsRepo.insertVerificationMembership(ctx, userId, groupId)) != null) {
            joined.push(groupId);
          }
        } else if (membership.status === "pending") {
          if (await verificationsRepo.admitPendingByVerification(ctx, membership.id)) joined.push(groupId);
        }
        continue;
      }

      if (membership && membership.source === "verification" && membership.status === "active") {
        /**
         * Not a parent admin's group to keep: `parentAdmin: false` means a
         * verification-made ADMIN who is their group's last stays (the
         * last-admin guard), which strands nothing. Anything else leaves exactly
         * as the person pressing "Forlad gruppen" would. A sub-group row the
         * cascade (D8) already removed answers `notFound`, not `left`.
         */
        const outcome = await leaveGroup(ctx, membership, { parentAdmin: false });
        if (outcome === "left") left.push(groupId);
      }
    }
  }

  for (const groupId of joined) {
    await onMembershipChanged(ctx, { groupId, userId, change: "joined", source: "verification" });
  }
  for (const groupId of left) {
    await onMembershipChanged(ctx, { groupId, userId, change: "left", source: "verification" });
  }
  return { joined: joined.map(String), left: left.map(String) };
}

// --- What a group asks of a joiner ----------------------------------------------

export interface JoinRequirement {
  provider: {
    slug: string;
    name: string;
    shortName: string;
    verifyLabel: string;
    signupLabel: string | null;
  };
  /** Every require rule of the group holds for the viewer. */
  satisfied: boolean;
}

function providerRef(p: ProviderPublicRow): JoinRequirement["provider"] {
  return {
    slug: p.slug,
    name: p.name,
    shortName: p.shortName,
    verifyLabel: p.verifyLabel,
    signupLabel: p.signupLabel,
  };
}

/**
 * Each group's join requirement for the viewer, or no entry when it has no
 * `require` rule. The provider named is the first one whose rule the viewer
 * does not meet — the one to send them to — or, when all hold, the first.
 * Everything is empty with `THETA_INTEROP` off.
 */
export async function joinRequirementsFor(
  ctx: DataContext,
  groupIds: number[],
): Promise<Map<number, JoinRequirement>> {
  const out = new Map<number, JoinRequirement>();
  if (!isInteropEnabled() || groupIds.length === 0) return out;
  const requires = (await verificationsRepo.rulesForGroups(ctx, [...new Set(groupIds)])).filter(
    (r) => r.kind === "require",
  );
  if (requires.length === 0) return out;

  const providers = new Map((await verificationsRepo.listProviders(ctx)).map((p) => [p.id, p]));
  const viewerId = ctx.viewer.id;
  const claims: ClaimsByProvider =
    viewerId == null
      ? new Map()
      : new Map(
          (await verificationsRepo.ownActiveVerifications(ctx, viewerId)).map((v) => [v.providerId, v.claims]),
        );

  for (const [groupId, rules] of groupRules(requires)) {
    const failing = rules.find((r) => !ruleHolds(r, claims));
    const provider = providers.get((failing ?? rules[0]!).providerId);
    if (!provider) continue;
    out.set(groupId, { provider: providerRef(provider), satisfied: failing === undefined });
  }
  return out;
}
