import type { ErrorEvent, StackFrame } from "@sentry/nextjs";

/**
 * BROWSER EVENTS THAT ARE NOT A BUG IN THIS APP
 *
 * Sentry's browser SDK catches everything that reaches `window.onerror`, and
 * on a mobile web app that is more than our own code. The rules below drop
 * what has turned up so far and would otherwise arrive forever, because
 * nothing we can change stops it.
 *
 * THIS IS A BROWSER-ONLY FILE, deliberately, which is why it is not in
 * `sentry-shared.ts` with the options the three runtimes agree on. Rule 2 in
 * particular is only safe on the client — see its note.
 *
 * The bar for adding a rule here is that the event is NOT ACTIONABLE BY US and
 * we know why. A filter added because an error was noisy hides the next real
 * one that happens to look like it.
 */

/**
 * RULE 1 — script the in-app browser injected into our page.
 *
 * Facebook and Instagram render links inside their own WebView and inject a
 * performance logger into the page. When the user leaves, the native object
 * that logger posts to is torn down before the logger stops calling it, and
 * the resulting throw lands in our page's global scope — so our SDK reports it
 * as ours. It is not: `sendDataToNative` exists nowhere in this repository.
 *
 * Both platforms produced it (THETA-APP-3/4 Android, THETA-APP-6 iOS), and the
 * one that matters is the invitation link: an invitation arrives in a social
 * app, so an invited member opening it is the ordinary case, not the odd one.
 *
 * MATCH ON THE FUNCTION, NOT THE URL. The Android frames carry a distinctive
 * `app://navigation_performance_logger_android` filename, but the iOS ones are
 * attributed to OUR page URL (`app:///invitationer/link/<token>`), so a
 * `denyUrls` on the script name catches Android and misses iOS. The function
 * name is the only thing all three have in common.
 *
 * Facebook's iOS browser has a second bridge: its login-form logger posts
 * through `dispatchToBridge`, and the native `postMessage` under it throws
 * `InvalidAccessError` (THETA-APP-9V, frames attributed to our page URL like
 * the iOS ones above). Not in this repository either.
 *
 * IF WE EVER SHIP OUR OWN NATIVE BRIDGE, do not give its function one of these
 * names. The mobile port would then have its real errors swallowed here.
 */
const INJECTED_BRIDGE_FUNCTIONS = ["sendDataToNative", "dispatchToBridge"];

/** Android's injected logger, kept as a second signal for frames with no function name. */
const INJECTED_BRIDGE_SCRIPT = "navigation_performance_logger";

/** Every frame of every exception on the event, in one list. */
function framesOf(event: ErrorEvent): StackFrame[] {
  return (
    event.exception?.values?.flatMap((value) => value.stacktrace?.frames ?? []) ?? []
  );
}

function isInjectedBridgeNoise(event: ErrorEvent): boolean {
  return framesOf(event).some(
    (frame) =>
      INJECTED_BRIDGE_FUNCTIONS.includes(frame.function ?? "") ||
      [frame.filename, frame.abs_path].some((path) =>
        path?.includes(INJECTED_BRIDGE_SCRIPT),
      ),
  );
}

/**
 * RULE 2 — a fetch aborted because the member navigated away.
 *
 * react-query cancels a query when its component unmounts, which on a phone is
 * what "tapped a link before the feed finished loading" looks like. The
 * rejection is an `AbortError` with no stack, attributed to whichever page they
 * left (THETA-APP-5, `/feed`, Mobile Safari). Nothing failed.
 *
 * SAFE ONLY IN THE BROWSER, and this is the reason the file is client-only:
 * an `AbortError` can also mean a REAL timeout, and every timeout-driven abort
 * we have is server-side — `AbortSignal.timeout` in the backend's link-preview
 * fetch, Linear calls, transcription and JWKS. Those report through
 * `backend/src/sentry.ts` and are untouched by this. No browser code aborts on
 * a timer (`useUserSearch` dropped the last hand-rolled `AbortController`), so
 * a browser AbortError is always a teardown. Add one and this rule stops being
 * true.
 *
 * The SDK reports these wrapped — type `Error`, message `AbortError: …` — so
 * the type alone does not match. Anchored to the start of the message, which
 * keeps an error that merely MENTIONS an abort reportable.
 */
function isTeardownAbort(event: ErrorEvent): boolean {
  return (event.exception?.values ?? []).some(
    (value) =>
      value.type === "AbortError" || /^AbortError\b/.test(value.value ?? ""),
  );
}

/**
 * RULE 3 — iOS Safari's `EmptyRanges`.
 *
 * A `ReferenceError: Can't find variable: EmptyRanges` from Mobile Safari
 * (THETA-APP-2, first seen 2026-08-28, back on 2026-10-04 from one iPhone).
 * The name is in neither our build output nor any installed dependency, and
 * the one frame has no file and no function: a script evaluated in our page by
 * the browser or an extension, not one we ship.
 *
 * The WHOLE message has to match, so a missing variable of our own whose name
 * merely starts like this one still gets reported.
 */
function isSafariEmptyRanges(event: ErrorEvent): boolean {
  return (event.exception?.values ?? []).some(
    (value) => value.value === "Can't find variable: EmptyRanges",
  );
}

/**
 * RULE 4: a global that an in-app browser injects, and we never define.
 *
 * Firefox for iOS injects `window.__firefox__` (reader mode, YouTube quality),
 * iOS in-app browsers post to `window.webkit.messageHandlers`, and a few others
 * bring their own bridge object. When the browser tears the object down while
 * its own script still runs, the throw lands in our page. None of these names
 * occurs in our source (2026-12-12: about 1,700 events a week, mostly
 * `__firefox__`; THETA-APP-13/14/2G/2H/2V/2X/22/34 and their kin).
 *
 * IF WE EVER USE ONE OF THESE GLOBALS OURSELVES, take it out of this list.
 */
const INJECTED_GLOBALS = [
  /\b__firefox__\b/,
  /\bwindow\.webkit\.messageHandlers\b/,
  /\bSCDynimacBridge\b/,
  /\b__\d+_Friendly\./,
];

function isInjectedGlobal(event: ErrorEvent): boolean {
  return (event.exception?.values ?? []).some((value) =>
    INJECTED_GLOBALS.some((pattern) => pattern.test(value.value ?? "")),
  );
}

/**
 * RULE 5: thrown inside a browser extension's script.
 *
 * Extensions run content scripts in our page, and their errors carry their own
 * script as the frame that threw: MetaMask's `scripts/inpage.js`
 * (THETA-APP-3A), an extension's `executors/<n>.js` reading `M_ID` (THETA-APP-
 * 2J/68, about 3,900 events a week), `assets/js/ff-content.js` and `page.js`,
 * and a Chrome extension's `js/content.js` reading `chrome.runtime.onMessage`
 * (THETA-APP-94). Our own code is only ever served from `/_next/`.
 *
 * ONLY THE FRAME THAT THREW COUNTS, not any frame: extensions wrap `fetch` and
 * event listeners, so their scripts also turn up in the middle of stacks whose
 * error is ours. Sentry's own wrapper frames (not in app) are skipped.
 */
const EXTENSION_SCRIPT = new RegExp(
  [
    "^(chrome|moz|safari|safari-web)-extension://",
    "^app:///scripts/inpage\\.js$",
    "^app:///executors/\\d+\\.js$",
    "^app:///assets/js/ff-content\\.js$",
    "^app:///page\\.js$",
    "^app:///js/content\\.js$",
  ].join("|"),
);

function thrownInExtension(event: ErrorEvent): boolean {
  return (event.exception?.values ?? []).some((value) => {
    const frames = (value.stacktrace?.frames ?? []).filter((frame) => frame.in_app !== false);
    const top = frames[frames.length - 1];
    return [top?.filename, top?.abs_path].some((path) => path && EXTENSION_SCRIPT.test(path));
  });
}

/**
 * RULE 6: an extension's own message, arriving without a stack.
 *
 * Wallet and helper extensions reject with these and no usable frames
 * (THETA-APP-1D/3A/6G/6H/7A/8W, about 150 events a week). Each is a fixed
 * string from the extension, matched as a substring because the SDK wraps some
 * as "Non-Error promise rejection captured with value: …".
 */
const EXTENSION_MESSAGES = [
  "Failed to connect to MetaMask",
  "Invalid call to runtime.sendMessage(). Tab not found.",
  "No secure channel available",
  "no secure channel (conf.eventName",
  'Window message "chrome: call method" timed out',
  "Talisman extension has not been configured",
];

function isExtensionMessage(event: ErrorEvent): boolean {
  return (event.exception?.values ?? []).some((value) =>
    EXTENSION_MESSAGES.some((message) => (value.value ?? "").includes(message)),
  );
}

/**
 * `beforeSend`: return the event to report it, `null` to drop it. Dropping also
 * drops the session replay that would have been attached, which is the point —
 * a masked recording of somebody's screen is not worth keeping for an error we
 * have already decided we will not act on.
 */
export function dropBrowserNoise(event: ErrorEvent): ErrorEvent | null {
  return isInjectedBridgeNoise(event) ||
    isTeardownAbort(event) ||
    isSafariEmptyRanges(event) ||
    isInjectedGlobal(event) ||
    thrownInExtension(event) ||
    isExtensionMessage(event)
    ? null
    : event;
}
