import { describe, it, expect, beforeEach } from "vitest";
import {
  __resetRouteHistory,
  markPopNavigation,
  recordRoute,
  rememberTitle,
  routeBefore,
  titleOf,
} from "@/lib/routeHistory";

/**
 * ============================================================================
 * WHAT IS BEHIND THIS ENTRY — AND WHEN THE HONEST ANSWER IS "NO IDEA"
 * ============================================================================
 *
 * Every assertion here is really about one button (OSO-630): a `history.back()`
 * offered on a page the reader did not push their way to walks them out of the
 * app. So the interesting half of this file is the `null` cases — a store that
 * only ever got the happy path right would still ship that bug.
 */
const FEED = "/grupper/ddf";
const POST = "/grupper/ddf/opslag/7";

describe("routeHistory", () => {
  beforeEach(__resetRouteHistory);

  it("knows nothing about the first page of a document", () => {
    recordRoute(POST);
    expect(routeBefore(POST)).toBeNull();
  });

  it("names the page a push came from", () => {
    recordRoute(FEED);
    recordRoute(POST);
    expect(routeBefore(POST)).toBe(FEED);
  });

  it("answers before the arriving page has been recorded", () => {
    // The page renders before the effect that records it; both orders have to
    // give the same answer or the reader sees the affordance change under them.
    recordRoute(FEED);
    expect(routeBefore(POST)).toBe(FEED);
  });

  it("forgets nothing on a repeat of the same path", () => {
    recordRoute(FEED);
    recordRoute(POST);
    recordRoute(POST);
    expect(routeBefore(POST)).toBe(FEED);
  });

  it("refuses to answer for a page arrived at by stepping back", () => {
    // feed -> post -> (back) feed: `previous` says "post", and stepping back
    // from the feed leads out of the app, not to the post.
    recordRoute(FEED);
    recordRoute(POST);
    markPopNavigation(FEED);
    recordRoute(FEED);
    expect(routeBefore(FEED)).toBeNull();
  });

  it("refuses to answer while a pop is still landing", () => {
    recordRoute(FEED);
    recordRoute(POST);
    markPopNavigation(FEED);
    expect(routeBefore(FEED)).toBeNull();
  });

  it("answers again for the push that follows a pop", () => {
    recordRoute(FEED);
    recordRoute(POST);
    markPopNavigation(FEED);
    recordRoute(FEED);
    recordRoute(POST);
    expect(routeBefore(POST)).toBe(FEED);
  });

  it("does not take a back that keeps the path for a step to another page", () => {
    // feed -> post -> (back to a #… on the same post): no route change follows,
    // so a flag left set would read the next link as a step back.
    recordRoute(FEED);
    recordRoute(POST);
    expect(markPopNavigation(POST)).toBe(false);
    recordRoute("/grupper/ddf/opslag/8");
    expect(routeBefore("/grupper/ddf/opslag/8")).toBe(POST);
  });
});

describe("the name of the page a link left (OSO-1923)", () => {
  beforeEach(() => __resetRouteHistory());

  it("is the tab's text without the count and Theta's name", () => {
    rememberTitle("/om", "(3) Om Theta | Theta");
    expect(titleOf("/om")).toBe("Om Theta");
  });

  it("is nothing for a page whose tab only says Theta", () => {
    rememberTitle("/feed", "Theta");
    expect(titleOf("/feed")).toBeNull();
  });
});
