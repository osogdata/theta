import { describe, it, expect } from "vitest";
import type { ErrorEvent, StackFrame } from "@sentry/nextjs";
import { dropBrowserNoise } from "../sentry-noise";

/**
 * The events below are the shapes Sentry actually recorded, not invented ones —
 * THETA-APP-3/4/6 (injected WebView logger), THETA-APP-5 (aborted fetch) and
 * THETA-APP-2 (Safari's EmptyRanges).
 * The iOS case is the one worth keeping honest: its frames are attributed to
 * OUR page URL, so a test built from the Android event alone would pass while
 * the filter missed half of what it was written for.
 */
function errorEvent(
  type: string,
  value: string,
  frames: StackFrame[] = [],
): ErrorEvent {
  return {
    type: undefined,
    exception: { values: [{ type, value, stacktrace: { frames } }] },
  } as ErrorEvent;
}

describe("dropBrowserNoise", () => {
  it("drops Android's injected logger, which names its own script", () => {
    const event = errorEvent("Error", "Error invoking postMessage: Java object is gone", [
      {
        filename: "app://navigation_performance_logger_android",
        function: "sendDataToNative",
      },
    ]);

    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("drops the iOS one, whose frames claim to be our own page", () => {
    const event = errorEvent(
      "TypeError",
      "undefined is not an object (evaluating 'window.webkit.messageHandlers')",
      [
        { filename: "app:///invitationer/link/0792957f81", function: "sendDataToNative" },
        {
          filename: "app:///invitationer/link/0792957f81",
          function: "processLargestContentfulPaintEvent",
        },
      ],
    );

    // Nothing here but the function name says this is not ours — which is why
    // the rule cannot be a `denyUrls` on the script filename.
    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("drops Facebook iOS's login-form logger, posting through dispatchToBridge", () => {
    // THETA-APP-9V as recorded: our page URL on every frame but the native one.
    const event = errorEvent("InvalidAccessError", "The object does not support the operation or argument.", [
      { filename: "app:///grupper/707153674757271", lineno: 1, colno: 13300 },
      { filename: "app:///grupper/707153674757271", function: "logLoginFormFocused", lineno: 1, colno: 5393 },
      { filename: "app:///grupper/707153674757271", function: "sendPostMessage", lineno: 1, colno: 4593 },
      { filename: "app:///grupper/707153674757271", function: "dispatchToBridge", lineno: 1, colno: 4222 },
      { filename: "[native code]", function: "postMessage", in_app: false },
    ]);

    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("drops a bridge frame that lost its function name but kept the script", () => {
    const event = errorEvent("Error", "Script error.", [
      { abs_path: "app://navigation_performance_logger_android" },
    ]);

    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("drops the fetch a member cancelled by navigating away", () => {
    // Wrapped: the type is `Error` and the message carries the real name, so
    // matching on `value.type` alone would keep reporting these.
    const event = errorEvent("Error", "AbortError: The operation was aborted.");

    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("drops an AbortError that arrives with its own type", () => {
    expect(dropBrowserNoise(errorEvent("AbortError", "The operation was aborted."))).toBeNull();
  });

  it("drops iOS Safari's EmptyRanges, from a script with no source of its own", () => {
    // THETA-APP-2 as recorded: an onerror ReferenceError whose one frame has
    // no file and no function — nothing in it points at our bundle.
    const event = errorEvent("ReferenceError", "Can't find variable: EmptyRanges", [
      { filename: "undefined", lineno: 1705, colno: 541 },
    ]);

    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("reports any other missing variable", () => {
    const event = errorEvent("ReferenceError", "Can't find variable: EmptyRangesForPost");

    expect(dropBrowserNoise(event)).toBe(event);
  });

  it("reports an ordinary error from our own code", () => {
    const event = errorEvent("TypeError", "Cannot read properties of undefined", [
      { filename: "app:///feed", function: "FeedPage" },
    ]);

    expect(dropBrowserNoise(event)).toBe(event);
  });

  it("reports an error that merely mentions an abort", () => {
    // Anchored matching: the rule is for the abort itself, not for every
    // message with the word in it.
    const event = errorEvent("Error", "Kunne ikke afbryde uploadet: AbortError ikke understøttet");

    expect(dropBrowserNoise(event)).toBe(event);
  });

  it("drops Firefox for iOS's injected __firefox__ object", () => {
    // THETA-APP-13 and THETA-APP-2H as recorded.
    expect(
      dropBrowserNoise(
        errorEvent("TypeError", "undefined is not an object (evaluating 'window.__firefox__.reader')"),
      ),
    ).toBeNull();
    expect(
      dropBrowserNoise(errorEvent("ReferenceError", "Can't find variable: __firefox__")),
    ).toBeNull();
  });

  it("drops an in-app browser's webkit.messageHandlers bridge, whatever function threw", () => {
    // THETA-APP-22: Sentry's wrapper and one of our chunks are the only frames.
    const event = errorEvent(
      "TypeError",
      "undefined is not an object (evaluating 'window.webkit.messageHandlers[e].postMessage')",
      [{ filename: "app:///_next/static/chunks/08w7voq-an75c.js", function: "n" }],
    );

    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("drops other injected bridges: SCDynimacBridge and the numbered Friendly one", () => {
    expect(
      dropBrowserNoise(errorEvent("ReferenceError", "Can't find variable: SCDynimacBridge")),
    ).toBeNull();
    expect(
      dropBrowserNoise(
        errorEvent(
          "TypeError",
          "undefined is not an object (evaluating 'window.__41854_Friendly.mediaPlayerBridge')",
        ),
      ),
    ).toBeNull();
  });

  it("drops an error thrown in an extension's executor script (M_ID)", () => {
    // THETA-APP-2J as recorded.
    const event = errorEvent("TypeError", "Cannot read properties of undefined (reading 'M_ID')", [
      { filename: "app:///executors/200.js", function: "h", in_app: true },
      { filename: "app:///executors/200.js", function: "C", in_app: true },
    ]);

    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("drops a Chrome extension's js/content.js reading chrome.runtime.onMessage", () => {
    // THETA-APP-94 as recorded: every frame is the extension's script.
    const event = errorEvent("TypeError", "Cannot read properties of undefined (reading 'onMessage')", [
      { filename: "app:///js/content.js", function: "Object.<anonymous>", in_app: true },
      { filename: "app:///js/content.js", function: "Tb", in_app: true },
      { filename: "app:///js/content.js", in_app: true },
      { filename: "app:///js/content.js", in_app: true },
    ]);

    expect(dropBrowserNoise(event)).toBeNull();
  });

  it("drops MetaMask's inpage.js and an extension URL, skipping Sentry's wrapper", () => {
    const metamask = errorEvent("i", "Failed to connect", [
      { filename: "app:///_next/static/chunks/x.js", function: "n", in_app: true },
      { filename: "app:///scripts/inpage.js", function: "Object.connect", in_app: true },
      { filename: "@sentry/browser/src/helpers.ts", function: "r", in_app: false },
    ]);
    const extension = errorEvent("Error", "x", [
      { filename: "chrome-extension://abcdef/content.js", function: "f" },
    ]);

    expect(dropBrowserNoise(metamask)).toBeNull();
    expect(dropBrowserNoise(extension)).toBeNull();
  });

  it("reports our error when an extension frame is only in the middle of the stack", () => {
    // Extensions wrap fetch and listeners; the frame that threw is what counts.
    const event = errorEvent("TypeError", "Cannot read properties of undefined (reading 'id')", [
      { filename: "app:///scripts/inpage.js", function: "wrapped", in_app: true },
      { filename: "app:///_next/static/chunks/feed.js", function: "FeedPage", in_app: true },
    ]);

    expect(dropBrowserNoise(event)).toBe(event);
  });

  it("drops an extension's own message, also when wrapped as a non-Error rejection", () => {
    expect(
      dropBrowserNoise(errorEvent("Error", "Invalid call to runtime.sendMessage(). Tab not found.")),
    ).toBeNull();
    expect(
      dropBrowserNoise(
        errorEvent(
          "UnhandledRejection",
          "Non-Error promise rejection captured with value: no secure channel (conf.eventName is still the default marker) - IPC will be lost",
        ),
      ),
    ).toBeNull();
  });

  it("reports an event with no exception at all", () => {
    const event = { type: undefined } as ErrorEvent;

    expect(dropBrowserNoise(event)).toBe(event);
  });
});
