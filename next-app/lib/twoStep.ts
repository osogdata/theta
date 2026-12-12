/**
 * TOTRINSBEKRÆFTELSE ON THE WEB, THE PARTS OUTSIDE REACT (OSO-2225; spec
 * theta-internal/plans/superpowers/specs/2026-12-09-totrinsbekraeftelse-design.md).
 *
 * Two things the API can answer from any screen, so `thetaApi`'s transport
 * (`lib/api/theta.ts`) acts on them, as it does on a refused verification
 * (`lib/verificationSheet.ts`):
 *
 *  - `403 twoStepRequired`: this session has passed one factor of two (D4).
 *    The page goes to the two-step screen, and comes back after.
 *  - `403 twoStepStepUpRequired`: the act needs a fresh check (D6). The
 *    step-up sheet (`TwoStepStepUpHost`, root layout) asks for one, and the
 *    transport sends the request once more.
 */

export const TWO_STEP_PATH = "/login/totrin";

/**
 * Set by `middleware.ts` on a signed-in page load: the page, so a server read
 * refused with `twoStepRequired` can send the reader to the two-step screen
 * and back here after (`lib/api/theta-server.ts`).
 */
export const PAGE_HEADER = "x-theta-page";

/** Indstillinger > Konto > Totrinsbekræftelse. */
export const SETTINGS_PATH = "/indstillinger/konto/totrinsbekraeftelse";

/**
 * THE SETUP (the setup redo, 2026-12-10): one thing per screen in the
 * sign-in steps' frame, from the settings page, the offer after a sign-in,
 * the welcome, the staff lock. `back`: where "Færdig" and the first step's
 * ‹ go.
 */
export const SETUP_PATH = "/indstillinger/totrinsbekraeftelse/opsaet";
export const setupPath = (back: string) => `${SETUP_PATH}?redirect=${encodeURIComponent(back)}`;

/** "Beskyt din konto", the step after a sign-in that `Me.twoStepOffer` asks for. */
export const OFFER_PATH = "/login/beskyt-din-konto";

/**
 * ONE FIELD FOR THE APP'S CODE AND A RECOVERY CODE (decision 9): the app's
 * code is six digits, as an app shows it ("123456", "123 456", "123-456"),
 * and `complete` (sent at once) when all six are there; up to six digits is
 * one on its way. Anything else is a recovery code (`xxxxx-xxxxx`, read
 * generously by the server), sent with the button, its spaces dropped.
 */
export function readTwoStepCode(typed: string): { method: "totp" | "recoveryCode"; code: string; complete: boolean } | null {
  const trimmed = typed.trim();
  if (!trimmed) return null;
  if (/^\d{3}[-\s]?\d{3}$/.test(trimmed)) return { method: "totp", code: trimmed.replace(/\D/g, ""), complete: true };
  if (/^\d{1,6}$/.test(trimmed)) return { method: "totp", code: trimmed, complete: false };
  return { method: "recoveryCode", code: trimmed.replace(/\s+/g, ""), complete: false };
}

/* THE OFFER AFTER A SIGN-IN (decision 6) */

const OFFER_KEY = "theta-two-step-offer";

/**
 * A sign-in whose `Me` says `twoStepOffer`: the next page that is not a
 * sign-in step goes to the offer (`TwoStepOfferHost`), once. Kept for this
 * tab only, so a reload or a new app start does not ask again.
 */
export function noteOfferDue(due: boolean): void {
  try {
    if (due) window.sessionStorage.setItem(OFFER_KEY, "1");
    else window.sessionStorage.removeItem(OFFER_KEY);
  } catch {
    // No storage: no offer this time; the next sign-in asks.
  }
}

/** Pages the offer waits behind: a sign-in step, the welcome (which has its own), the setup, MitID, an app's consent. */
const OFFER_WAITS = ["/login", "/adgang", "/velkommen", SETUP_PATH, "/verificer", "/u/", "/forbind"];
export const offerWaits = (path: string) => OFFER_WAITS.some((p) => path.startsWith(p));

/**
 * Where a sign-in form goes on to: the offer first, when the sign-in noted
 * one (and the page is not one it waits behind), so the page after it is
 * not drawn first. `TwoStepOfferHost` covers the sign-ins that route
 * themselves (the redeems).
 */
export function afterSignIn(to: string): string {
  if (!offerDue() || offerWaits(to)) return to;
  noteOfferDue(false);
  return `${OFFER_PATH}?redirect=${encodeURIComponent(to)}`;
}

export function offerDue(): boolean {
  try {
    return window.sessionStorage.getItem(OFFER_KEY) === "1";
  } catch {
    return false;
  }
}

/** Where the two-step screen sends the reader once passed (checked again there by `safeRedirect`). */
export function twoStepPath(next: string): string {
  return next && next !== "/" ? `${TWO_STEP_PATH}?redirect=${encodeURIComponent(next)}` : TWO_STEP_PATH;
}

/**
 * Where the reader was going: the page they are on, or, on a sign-in page,
 * the page that one was going to send them to.
 */
function destination(): string {
  const { pathname, search } = window.location;
  if (!pathname.startsWith("/login")) return `${pathname}${search}`;
  return new URLSearchParams(search).get("redirect") ?? "/";
}

let leaving = false;

// A page restored from the back/forward cache kept `leaving` from the visit
// that went to the two-step screen; it may need to go again.
if (typeof window !== "undefined") {
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) leaving = false;
  });
}

/**
 * To the two-step screen, as a full load: everything read so far was read as
 * nobody, and the screen after it should start clean. Once per page.
 *
 * `assign` from a sign-in (Back returns to the form), `replace` from a page
 * whose requests were refused: Back from the two-step screen should not land
 * on a page that only sends the reader forward again.
 */
export function goToTwoStep(next?: string, how: "assign" | "replace" = "replace"): void {
  if (typeof window === "undefined" || leaving) return;
  if (window.location.pathname === TWO_STEP_PATH) return;
  leaving = true;
  window.location[how](twoStepPath(next ?? destination()));
}

/**
 * A REDEEM THAT DID NOT ACT YET (OSO-2223 review): confirming a community or
 * an event sign-up for an account with two-step signs in as pending, answers
 * `403 twoStepRequired`, and keeps the token or code good. The two-step
 * screen sends it again once passed (`takeResume`). Kept for this tab only,
 * read once, and dropped by any other sign-in or a sign-out (`forgetResume`).
 * The 403 names no account, so it cannot be tied to one: those drops are what
 * keep it from being sent for somebody else.
 */
export type TwoStepResume =
  | { kind: "eventSignup"; token: string }
  | { kind: "groupCreation"; token: string }
  | { kind: "groupCreationCode"; email: string; code: string };

const RESUME_KEY = "theta-two-step-resume";

/**
 * The redeems that answer `twoStepRequired` to the caller, which keeps the
 * redeem before going on (`pendingTwoStep`); the transport leaves them be.
 */
const CALLER_KEEPS = ["/event-signups/redeem", "/group-creation-requests/redeem", "/group-creation-requests/redeem-code"];

/** Drop a kept redeem: signed out, signed in anew, or passed somewhere else. */
export function forgetResume(): void {
  try {
    window.sessionStorage.removeItem(RESUME_KEY);
  } catch {
    // No storage: nothing was kept.
  }
}

/** The redeem to send again, and the page it was pressed on; gone once read. */
export function takeResume(): { resume: TwoStepResume; from: string } | null {
  try {
    const raw = window.sessionStorage.getItem(RESUME_KEY);
    window.sessionStorage.removeItem(RESUME_KEY);
    return raw ? (JSON.parse(raw) as { resume: TwoStepResume; from: string }) : null;
  } catch {
    return null;
  }
}

/**
 * A sign-in answered a PENDING session: off to the two-step screen, and the
 * caller never resolves, so its button keeps saying "Logger ind…" until the
 * page is gone (rather than routing on to a page that would refuse it). The
 * redeem to send again is written first; any older one is dropped.
 */
export function pendingTwoStep(next?: string, resume?: TwoStepResume): Promise<never> {
  if (typeof window !== "undefined") {
    forgetResume();
    if (resume) {
      try {
        const from = `${window.location.pathname}${window.location.search}`;
        window.sessionStorage.setItem(RESUME_KEY, JSON.stringify({ resume, from }));
      } catch {
        // No storage: after the two-step screen the reader presses again.
      }
    }
  }
  goToTwoStep(next, "assign");
  return new Promise<never>(() => {});
}

/**
 * Any request refused with `twoStepRequired`, but for a redeem the caller
 * keeps (`CALLER_KEEPS`). Not on a sign-in page: one may
 * have been reached by Back from the two-step screen, and pushing the reader
 * forward again would trap them there (the screen has "Log ud").
 */
export function noteTwoStepRequired(url: string): void {
  if (typeof window === "undefined" || window.location.pathname.startsWith("/login")) return;
  if (window.location.pathname === MITID_PATH && (mitidResetUnderWay() || backFromMitid())) return;
  if (CALLER_KEEPS.some((path) => new URL(url, window.location.origin).pathname.endsWith(path))) return;
  goToTwoStep();
}

/* THE MITID RESET (D7.2) */

/**
 * MitID runs on `/verificer`, the redirect URI registered at Idura, with
 * `?formaal=` saying it is for a reset. The pending session's other reads
 * are refused there meanwhile, and must not send the reader back to the
 * two-step screen in the middle of it.
 */
const MITID_PATH = "/verificer";
export const MITID_RESET_PURPOSE = "nulstil-totrin";
const MITID_RESET_KEY = "theta-two-step-mitid-reset";

/** `/verificer` with MitID's answer in the URL: whatever it says is the page's to show. */
function backFromMitid(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.has("code") || params.has("error");
}

/**
 * The MitID flow on this tab is a two-step reset: set on the way out, read
 * on the way back, and kept while a failed reset is on screen (its page's
 * reads are still refused). Cleared by a reset that worked, or a visit that
 * starts a verification.
 */
export function mitidResetUnderWay(): boolean {
  try {
    return window.sessionStorage.getItem(MITID_RESET_KEY) === "1";
  } catch {
    return false;
  }
}

export function markMitidReset(underWay: boolean): void {
  try {
    if (underWay) window.sessionStorage.setItem(MITID_RESET_KEY, "1");
    else window.sessionStorage.removeItem(MITID_RESET_KEY);
  } catch {
    // No storage: the callback reads as a verification, which refuses a pending session.
  }
}

/** From the two-step screen's help: MitID instead, then on to `next`. */
export function startMitidReset(next: string): void {
  markMitidReset(true);
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load: the page goes straight on to MitID
  window.location.assign(`${MITID_PATH}?formaal=${MITID_RESET_PURPOSE}&return=${encodeURIComponent(next)}`);
}

/* RECOVERY CODES LEFT (D7) */

const CODES_LEFT_KEY = "theta-two-step-codes-left";

/**
 * A recovery code was just spent: how many are left is said on the next
 * page (`TwoStepStepUpHost`, in every page's layout), since the two-step
 * screen leaves with a full load. Kept for this tab only.
 */
export function keepCodesLeft(left: number): void {
  try {
    window.sessionStorage.setItem(CODES_LEFT_KEY, String(left));
  } catch {
    // No storage: the count is still on the settings page.
  }
}

/** The count kept by `keepCodesLeft`, once. */
export function takeCodesLeft(): number | null {
  try {
    const kept = window.sessionStorage.getItem(CODES_LEFT_KEY);
    window.sessionStorage.removeItem(CODES_LEFT_KEY);
    const left = kept === null ? NaN : Number(kept);
    return Number.isInteger(left) && left >= 0 ? left : null;
  } catch {
    return null;
  }
}

/* THE STEP-UP SHEET */

let stepUp: { promise: Promise<boolean>; resolve: (passed: boolean) => void } | null = null;
let passedAt = 0;

/**
 * A step-up was passed after `sentAt` (`Date.now()` when a refused request
 * went out): the refusal is older than the check, so the request is simply
 * sent again rather than asking a second time.
 */
export function stepUpPassedSince(sentAt: number): boolean {
  return passedAt > sentAt;
}
const listeners = new Set<() => void>();

/**
 * Open the step-up sheet, or join the one already open: resolves `true` once
 * the reader has passed it, `false` when they closed it.
 */
export function requestStepUp(): Promise<boolean> {
  if (stepUp) return stepUp.promise;
  let resolve!: (passed: boolean) => void;
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  stepUp = { promise, resolve };
  listeners.forEach((l) => l());
  return promise;
}

/** The sheet is done: passed, or closed. */
export function finishStepUp(passed: boolean): void {
  const open = stepUp;
  if (!open) return;
  stepUp = null;
  if (passed) passedAt = Date.now();
  listeners.forEach((l) => l());
  open.resolve(passed);
}

export const stepUpOpen = () => stepUp !== null;
export function subscribeToStepUp(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
