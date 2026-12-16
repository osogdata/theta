import type { Account, AccountClaims, KoaContextWithOIDC } from "oidc-provider";
import { connectedAppsRepo, interopRepo, oidcRepo, usersRepo, withData, type Viewer } from "../../../data/index.ts";
import { avatarObject } from "../../../http/serialize.ts";
import { appUrl } from "../../mail/templates.ts";
import { displayName } from "../../users/display-name.ts";

/**
 * WHO a Theta account is to a connected app (contracts §3).
 *
 * `sub` is the account's id as a string: `users.id` is already THE public
 * identifier (ruling O-22 — random, on the wire and in every path), so a
 * second, OIDC-only id would be a second identifier to keep in step. Every
 * app sees the same `sub` (no pairwise subjects): the App API addresses people
 * by it (`recipients: [sub]`, `author: { type: "user", sub }`).
 *
 * `preferred_username` is deliberately absent although §3 lists it: Theta has
 * no handle (O-22 dropped `username`), and a name is not one.
 */

export function subForUser(userId: number): string {
  return String(userId);
}

/** The account id a `sub` names, or null for anything that is not one. */
export function userIdForSub(sub: string): number | null {
  if (!/^[1-9][0-9]{0,18}$/.test(sub)) return null;
  const id = Number(sub);
  return Number.isSafeInteger(id) ? id : null;
}

/** The provider reads a person's own rows AS that person — the RLS policies are own-rows. */
export function viewerForSub(sub: string): Viewer | null {
  const id = userIdForSub(sub);
  return id === null ? null : { id, isStaff: false };
}

/** `verifications`: `{ "<provider slug>": { verified_at, claims } }`, live ones only. */
export type VerificationsClaim = Record<string, { verified_at: string; claims: Record<string, unknown> }>;

export interface ThetaClaims extends AccountClaims {
  sub: string;
  name: string;
  picture: string;
  email: string;
  email_verified: boolean;
  verifications?: VerificationsClaim;
  groups?: { id: string; slug: string; name: string; role: string }[];
}

/**
 * All the claims a scope can release. oidc-provider filters them by the
 * granted scopes (provider.ts `claims`), so this only has to avoid the work —
 * the `verifications` read — when nobody asked for it.
 */
export async function claimsFor(
  sub: string,
  scope: string,
  clientId: string | null,
): Promise<ThetaClaims | null> {
  const viewer = viewerForSub(sub);
  if (!viewer) return null;
  return withData(viewer, async (ctx) => {
    const user = await usersRepo.findUserById(ctx, viewer.id!);
    if (!user) return null;
    const name = displayName(user);
    const claims: ThetaClaims = {
      sub,
      name,
      picture: appUrl(avatarObject({ name, avatarUploadId: user.avatarUploadId }).large),
      email: user.email,
      /**
       * `active` means the address was proven: every road to an active
       * account goes through something mailed to it. A code or a link from a
       * mail (the open signup, an activation, a password reset, an event
       * sign-up, a group-creation request), or the invitation mail's own
       * token; a link an admin copied makes the account inactive until its
       * mail is answered (OSO-2228). Accounts migrated from Discourse, and
       * those made through a copied link before OSO-2228, are taken as they
       * are: there is no telling them apart. A bot is active with an `.invalid` address,
       * but never signs in here. Keep it so: an active account on an address
       * nobody confirmed would make this claim false.
       */
      email_verified: user.active,
    };
    if (scope.split(" ").includes("verifications")) {
      const rows = await oidcRepo.activeVerifications(ctx, viewer.id!);
      claims.verifications = Object.fromEntries(
        rows.map((r) => [r.providerSlug, { verified_at: r.verifiedAt.toISOString(), claims: r.claims }]),
      );
    }
    if (scope.split(" ").includes("groups")) {
      // The groups the asking app is installed in, where this person is an
      // active member. No client (not at userinfo) or an unknown one: none.
      const app = clientId ? await interopRepo.findConnectedAppByClientId(ctx, clientId) : null;
      const rows = app ? await connectedAppsRepo.installedMemberships(ctx, app.id, viewer.id!) : [];
      claims.groups = rows.map((g) => ({
        id: String(g.id),
        slug: g.legacySlug ?? String(g.id),
        name: g.name,
        role: g.role,
      }));
    }
    return claims;
  });
}

/**
 * oidc-provider's `findAccount`. Undefined for an account that no longer
 * exists (deleted) or that Theta's staff have suspended (OSO-1596), which ends
 * whatever session or token named it; lifting the suspension brings them back.
 */
export async function findAccount(ctx: KoaContextWithOIDC, sub: string): Promise<Account | undefined> {
  const viewer = viewerForSub(sub);
  if (!viewer) return undefined;
  const exists = await withData(viewer, (ctx) => usersRepo.findUserById(ctx, viewer.id!));
  if (!exists || usersRepo.isSuspended(exists)) return undefined;
  return {
    accountId: sub,
    async claims(_use, scope) {
      return (await claimsFor(sub, scope, ctx.oidc?.client?.clientId ?? null)) ?? { sub };
    },
  };
}
