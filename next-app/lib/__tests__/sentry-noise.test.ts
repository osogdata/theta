import { describe, it, expect } from "vitest";
import type { ErrorEvent, StackFrame } from "@sentry/nextjs";
import { dropBrowserNoise } from "../sentry-noise";

/**
 * The events below are the shapes Sentry actually recorded, not invented ones —
 * THETA-APP-3/4/6 (injected WebView logger), THETA-APP-5 (aborted fetch) and
 * THETA-APP-2 (Safari's EmptyRanges), THETA-APP-35/37, 3A and 3B (scripts
 * from Firefox/Brave for iOS, MetaMask and DuckDuckGo).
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

  it("drops Firefox and Brave for iOS's injected __firefox__ scripts", () => {
    // THETA-APP-35/37 as recorded: the one frame is our page's "global code".
    const page = [{ filename: "app:///beskeder", function: "global code", lineno: 1 }];
    for (const [type, value] of [
      ["ReferenceError", "Can't find variable: __firefox__"],
      ["TypeError", "undefined is not an object (evaluating 'window.__firefox__.reader')"],
      [
        "TypeError",
        "undefined is not an object (evaluating 'window.__firefox__.refresh_youtube_quality_A5C51D9B')",
      ],
    ]) {
      expect(dropBrowserNoise(errorEvent(type, value, page))).toBeNull();
    }
  });

  it("drops MetaMask's in-page script and DuckDuckGo's feature lookup", () => {
    // THETA-APP-3A (two linked errors) and THETA-APP-3B.
    const metamask = {
      type: undefined,
      exception: {
        values: [
          { type: "i", value: "Failed to connect to MetaMask" },
          { type: "Error", value: "MetaMask extension not found" },
        ],
      },
    } as ErrorEvent;
    expect(dropBrowserNoise(metamask)).toBeNull();
    expect(dropBrowserNoise(errorEvent("Error", "feature named `pageContext` was not found"))).toBeNull();
  });

  it("reports a message that only starts like an injected script's", () => {
    const event = errorEvent("Error", "feature named `pageContext` was not found in the group settings");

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

  it("reports an event with no exception at all", () => {
    const event = { type: undefined } as ErrorEvent;

    expect(dropBrowserNoise(event)).toBe(event);
  });
});
