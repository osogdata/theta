/**
 * THE ONE VERIFICATION SHEET, AND WHO MAY OPEN IT (OSO-1577)
 *
 * Once verification is mandatory, an unverified account is read-only. Every
 * blocked control opens the same sheet, and so does any write the server
 * refuses with `403 identityVerificationRequired`: the catch-all for group
 * admin actions and for whatever no component thought to intercept.
 *
 * A module store rather than a context because the second caller is not a
 * component: `thetaApi`'s transport (`lib/api/theta.ts`) reports the refusal
 * from outside React. `VerificationSheetHost` in the root layout draws it.
 */

/**
 * THE RULE, AS `/me` LAST SAID IT: `Me.verification`, noted by `useMe`'s read
 * (`lib/hooks/useConversations.ts`) every time the document arrives. It is
 * kept here, outside the query cache, because the gate is read by nearly every
 * write surface in the app, and several of those are drawn where there is no
 * `QueryClientProvider` to read `/me` through. `undefined` is "not known":
 * signed out, or `/me` not here yet, and never read-only.
 */
export type VerificationRule = {
  isVerified: boolean;
  method: "mitid" | "theta" | null;
  requiredFrom: string | null;
  enforced: boolean;
};

let rule: VerificationRule | undefined;
const ruleListeners = new Set<() => void>();

export function setVerificationRule(next: VerificationRule | null | undefined) {
  const same =
    rule?.isVerified === next?.isVerified &&
    rule?.method === next?.method &&
    rule?.requiredFrom === next?.requiredFrom &&
    rule?.enforced === next?.enforced &&
    !rule === !next;
  // The same object for the same rule: a snapshot that changed identity would re-render every gate on every poll.
  if (same) return;
  rule = next ?? undefined;
  ruleListeners.forEach((l) => l());
}
export const verificationRule = () => rule;
export function subscribeToVerificationRule(l: () => void) {
  ruleListeners.add(l);
  return () => ruleListeners.delete(l);
}

/** `write`: a blocked action. `held`: a join the server kept until verification. */
/**
 * THE GROUPS WHOSE JOIN IS KEPT until the reader is verified, as the server
 * last listed them (`GET /me/verification`). Written by the sheet's host in
 * the root layout, read by every join button (`useIsJoinKept`): a store and
 * not a query in each button, so a button needs nothing around it to render.
 */
let keptJoins: readonly string[] = [];
const keptListeners = new Set<() => void>();
export function setKeptJoins(refs: readonly string[]) {
  if (refs.length === keptJoins.length && refs.every((ref, i) => ref === keptJoins[i])) return;
  keptJoins = refs;
  keptListeners.forEach((l) => l());
}
export const keptJoinRefs = () => keptJoins;
export function subscribeToKeptJoins(l: () => void) {
  keptListeners.add(l);
  return () => keptListeners.delete(l);
}

/** `scope`: an organisation's vouch counts in its groups only, and this was elsewhere (drizzle/0217). */
export type VerificationSheetView = "write" | "held" | "scope";

let view: VerificationSheetView | null = null;
const listeners = new Set<() => void>();

function set(next: VerificationSheetView | null) {
  if (view === next) return;
  view = next;
  listeners.forEach((l) => l());
}

export const openVerificationSheet = (v: VerificationSheetView = "write") => set(v);
export const closeVerificationSheet = () => set(null);
export const verificationSheetView = () => view;
export function subscribeToVerificationSheet(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/**
 * Called with every 403 the API answers. The body is read off a clone, so the
 * caller still gets its `ThetaError`. Two codes are deliberately not here:
 * `groupCreationHeld`, for which the launch page draws its own step, and
 * `joinHeld`, where the join button's own line opens the sheet once it has
 * taken focus (`HeldJoinStatus`), so the sheet has somewhere to give focus back.
 */
export async function noteRefusal(response: Response): Promise<void> {
  try {
    const body = (await response.clone().json()) as { error?: { code?: string } };
    if (body.error?.code === "identityVerificationRequired") openVerificationSheet("write");
    // Verified by an organisation's vouch, writing outside its groups (backend drizzle/0217).
    if (body.error?.code === "organisationScopeOnly") openVerificationSheet("scope");
  } catch {
    // Not the contract's JSON (a proxy's 403): nothing to say about verification.
  }
}
