import { useSyncExternalStore } from "react";

import type { Me } from "../auth/AuthProvider";

/**
 * `GET /me/verification`'s one cache entry, per member: the sheet, Indstillinger
 * → Verificering and the feed's MitID box read it. Here, not in the sheet, so a
 * screen the sheet imports can read it without an import cycle.
 */
export const verificationKey = (userId: number | undefined) => ["verification", userId] as const;

/**
 * VERIFICATION IS REQUIRED TO TAKE PART (OSO-1577). From the date the server
 * names (`me.verification.requiredFrom`), an account that is not verified,
 * with MitID or by Theta, is READ-ONLY: it reads what it could read before,
 * and every write that others would see is refused by the server.
 *
 * ONE GATE, ONE SHEET. A control that would be refused looks as it always
 * did; its press asks `gateBlocks()` first, which opens the verification sheet
 * (`VerificationSheet`) and answers true, so nothing is written, typed or
 * shown optimistically. What no screen asked about (an admin's action, a
 * control that was missed) is caught where every answer comes back
 * (`gateRefusal`, src/dm/api.ts): the same sheet, instead of an error toast
 * or alert (`refusalInFlight`).
 *
 * ONLY ADDING IS GATED. Taking your own back (a reaction, a vote, a post, a
 * comment, a message, an answer to an event) and stepping back (leaving,
 * declining) are still the account's to do, and the server allows them
 * (`OPEN_TO_UNVERIFIED`, ./openWrites.ts): a control that removes never asks.
 *
 * Nothing of the shell is imported here (src/dm/api.ts and the toast read this
 * file, and the shell reads them): the hook is `useVerificationGate.ts`.
 *
 * No React state here: the sheet is one for the whole app, so what it shows is
 * module state that the one `VerificationSheet` subscribes to.
 */

export type Verification = NonNullable<Me["verification"]>;

/** Read-only: the date has come and the account is not verified. A server from before the rule says nothing. */
export const isReadOnly = (v: Me["verification"]): boolean => !!v && v.enforced && !v.isVerified;

/** Announced: a date is set and the account is not verified yet, whether or not the date has come. */
export const isAnnounced = (v: Me["verification"]): boolean => !!v && !!v.requiredFrom && !v.isVerified;

/** The rule's date ("2027-01-15") as a reader's: "15. januar 2027". Noon, so no time zone moves the day. */
export const ruleDate = (requiredFrom: string, intlTag: string): string =>
  new Intl.DateTimeFormat(intlTag, { day: "numeric", month: "long", year: "numeric" }).format(new Date(`${requiredFrom.slice(0, 10)}T12:00:00`));

/** What the sheet is up for: nothing in particular, or a join the server is holding until the person is verified. */
export type GateAsk = { heldGroup?: string | null; heldCreation?: boolean; /** A group conversation's name, or "en gruppesamtale" (OSO-1713). */ heldConversation?: string };

let asked: GateAsk | null = null;
/** When the server last refused a write for the rule (`gateRefusal`). */
let refusedAt = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

export function openVerificationSheet(ask: GateAsk = {}): void {
  asked = ask;
  listeners.forEach((l) => l());
}

export function closeVerificationSheet(): void {
  if (!asked) return;
  asked = null;
  listeners.forEach((l) => l());
}

/**
 * Whether the signed-in account is read-only, as `/me` last said: kept here (by `VerificationSheet`,
 * which the shell mounts) so that a plain function with no screen context (`openComposer`, a hook's
 * write) can ask.
 */
let readOnlyNow = false;
export const setGateReadOnly = (v: boolean): void => void (readOnlyNow = v);

/**
 * First in a write control's press: `if (gateBlocks()) return;`. A read-only account gets the
 * sheet and true, so nothing is written, typed or shown optimistically; anybody else gets false.
 */
export function gateBlocks(ask?: GateAsk): boolean {
  if (!readOnlyNow) return false;
  openVerificationSheet(ask);
  return true;
}

/**
 * For a control that both adds and takes back (a reaction pill, a poll): only adding asks.
 * `if (gateBlocksAdding(add)) return;` Taking your own back goes through for everybody.
 */
export const gateBlocksAdding = (adds: boolean, ask?: GateAsk): boolean => adds && gateBlocks(ask);

export function useGateAsk(): GateAsk | null {
  return useSyncExternalStore(subscribe, () => asked);
}

/**
 * THE REFUSED WRITE'S OWN "DET MISLYKKEDES" SAYS NOTHING THE SHEET DOES NOT.
 * A write the server refused for the rule rejects on to its caller, whose
 * catch then toasts or alerts. Both ask here first (src/ui/Toast.tsx,
 * ./quietAlerts.ts) and stay quiet for that one refusal: true only in the
 * moment after `gateRefusal`, which is when that catch runs, and only once
 * (`takeRefusal`). A sheet opened by a press (`gateBlocks`) silences nothing;
 * neither does anything later (MitID's own "bekræftet" toast), a write that
 * went through meanwhile (`writeWentThrough`), or an alert that asks
 * something (`isPlainAlert`).
 */
export const refusalInFlight = (): boolean => Date.now() - refusedAt < REFUSAL_QUIET_MS;

/**
 * Asked by the toast and the alert about to be shown: true ONCE for a refusal, which is then
 * spent, so one refused write silences one "det mislykkedes" and nothing after it.
 */
export function takeRefusal(): boolean {
  if (!refusalInFlight()) return false;
  refusedAt = 0;
  return true;
}

/**
 * Another write went through: whatever is said next is about that one ("Gemt"), not about the
 * refusal before it. Told by src/dm/api.ts for every answered write.
 */
export const writeWentThrough = (): void => void (refusedAt = 0);

/**
 * Whether an alert is the plain "it failed" kind that may be left out: a title, a message, and at
 * most one button that does nothing but close it. An alert that ASKS (two buttons: "Kassér
 * opslag?", "Slet?", a confirm) or whose button or dismissal runs something is never dropped:
 * the press that asked for it would then do nothing at all.
 */
export function isPlainAlert(buttons?: readonly { onPress?: unknown }[] | null, options?: { onDismiss?: unknown } | null): boolean {
  if (options?.onDismiss) return false;
  if (!buttons || buttons.length === 0) return true;
  return buttons.length === 1 && !buttons[0]?.onPress;
}

/**
 * A screen that goes somewhere else before the sheet may show (the Ansøg page closes on a kept
 * join) asks for the sheet NOT to come up by itself for its next kept join, and has the page it
 * returns to open it instead (`keepHeldFor` / `takeHeldFor`). Otherwise the sheet would come up
 * over the page that is leaving and be closed by the change of page.
 */
let sheetDeferred = false;
export const deferHeldSheet = (v: boolean): void => void (sheetDeferred = v);

let pendingHeld: { groupId: number; name: string; at: number } | null = null;
/** A join of this group was just kept: its own page says so when it is in front again. */
export const keepHeldFor = (groupId: number, name: string): void => void (pendingHeld = { groupId, name, at: Date.now() });
/** The group's name if its page should open the sheet now; once, and only shortly after (not on a visit later). */
export function takeHeldFor(groupId: number): string | null {
  const p = pendingHeld;
  if (!p || p.groupId !== groupId) return null;
  pendingHeld = null;
  return Date.now() - p.at < HELD_PAGE_MS ? p.name : null;
}
export const HELD_PAGE_MS = 5000;
/** Long enough for the rejected promise to reach its catch (through a write queue, a mutation's batch), no longer. */
export const REFUSAL_QUIET_MS = 300;

/** The three refusals that are the rule and not a failure. */
export type GateCode = "identityVerificationRequired" | "joinHeld" | "groupCreationHeld";

export function gateCode(status: number, body: unknown): GateCode | null {
  if (status !== 403) return null;
  // `{ error: { code } }`, read here and not through src/auth/http.ts: this file stays free of the app's modules.
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  return code === "identityVerificationRequired" || code === "joinHeld" || code === "groupCreationHeld" ? code : null;
}

/**
 * Every refused answer passes here on its way to becoming an `ApiError`. The
 * sheet comes up for each; for a kept join it does not know which group, so
 * the screen that asked says so after it (`heldJoin`).
 */
export function gateRefusal(status: number, body: unknown): void {
  const code = gateCode(status, body);
  if (code) refusedAt = Date.now();
  if (code === "identityVerificationRequired") openVerificationSheet();
  else if (code === "joinHeld" && !sheetDeferred) openVerificationSheet({ heldGroup: null });
  else if (code === "groupCreationHeld") openVerificationSheet({ heldCreation: true });
}

/** A caught error's code when it is one of the rule's refusals (an `ApiError`: `status` and `body`), else null. */
export function refusalCode(err: unknown): GateCode | null {
  const e = err as { status?: number; body?: unknown } | null;
  return e && typeof e.status === "number" ? gateCode(e.status, e.body) : null;
}

/**
 * In a write's `catch`, before its own "det mislykkedes": true when the refusal was the rule, so
 * the sheet (already up) is the whole answer. For a join the server kept (`403 joinHeld`), `groupName`
 * goes into the sheet: "Du bliver medlem af Fælleshaven, så snart du er verificeret."
 */
export function heldJoin(err: unknown, groupName?: string | null): boolean {
  const code = refusalCode(err);
  if (code === "joinHeld" && groupName) openVerificationSheet({ heldGroup: groupName });
  return code !== null;
}
