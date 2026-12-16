import { describe, it, expect } from "vitest";
import { activeGroupSlug, isComposerRoute } from "../groupSlug";

/**
 * The sidebars' "which group am I on" rule, tested where it lives: the one
 * component that calls it (`GroupSidebar`) renders only on `/feed` and
 * `/begivenheder`, where no row can ever be current, and `app/**` is outside
 * coverage — so a regression to `pathname.includes` would otherwise ship green.
 */
describe("activeGroupSlug", () => {
  it("takes the first segment, whole, however deep the path goes", () => {
    expect(activeGroupSlug("/grupper/laesekredsen")).toBe("laesekredsen");
    expect(activeGroupSlug("/grupper/laesekredsen-vesterbro/opslag/7")).toBe("laesekredsen-vesterbro");
    expect(activeGroupSlug("/grupper/laesekredsen/admin/medlemmer")).toBe("laesekredsen");
  });

  it("does not let one slug answer for another it prefixes (OSO-553)", () => {
    // The bug: `"/grupper/laesekredsen-vesterbro".includes("/grupper/laesekredsen")` is true.
    expect(activeGroupSlug("/grupper/laesekredsen-vesterbro")).not.toBe("laesekredsen");
  });

  it("answers null where there is no group — including the two reserved routes", () => {
    expect(activeGroupSlug("/grupper")).toBeNull();
    expect(activeGroupSlug("/grupper/opret")).toBeNull();
    expect(activeGroupSlug("/grupper/mine")).toBeNull();
    expect(activeGroupSlug("/feed")).toBeNull();
    // Not a prefix match on the collection either.
    expect(activeGroupSlug("/grupperinger/x")).toBeNull();
  });
});

describe("isComposerRoute", () => {
  it("is the two form-only routes and nothing below or beside them", () => {
    expect(isComposerRoute("/grupper/haven/skriv")).toBe(true);
    expect(isComposerRoute("/grupper/haven/opslag/7/rediger")).toBe(true);
    expect(isComposerRoute("/grupper/haven/opslag/7/rediger/")).toBe(true);
    expect(isComposerRoute("/grupper/haven/inviter")).toBe(true);

    expect(isComposerRoute("/grupper/haven")).toBe(false);
    expect(isComposerRoute("/grupper/haven/opslag/7")).toBe(false);
    expect(isComposerRoute("/grupper/haven/skriv/mere")).toBe(false);
    expect(isComposerRoute("/grupper/skriv")).toBe(false);
  });
});
