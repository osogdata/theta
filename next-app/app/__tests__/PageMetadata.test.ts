import { describe, it, expect, vi } from "vitest";
// Imported statically, not inside the tests: the root layout pulls in the
// whole app shell, and a cold import of it inside a test ran past the 5 s
// test timeout on a busy Jenkins agent. Module load is not timed.
import { metadata as rootMetadata } from "../layout";

// The root layout loads a font at module scope through `next/font/local`, a
// build-time transform with no runtime in vitest. The metadata is the subject
// here, not the font. vi.mock is hoisted above the imports, so it still
// applies to ../layout.
vi.mock("next/font/local", () => ({
  default: () => ({ variable: "inter-mock", className: "inter-mock" }),
}));

/**
 * THE CARD A THETA LINK MAKES WHEN THE PAGE HAS NO PREVIEW KIND — OSO-619
 *
 * A URL the server recognises — a post, a group, an event, an invitation, a
 * document — never reaches the crawler at all; it is resolved from the
 * database. Everything else is fetched and read as a web page, and the crawler
 * takes `og:title` before `twitter:title` before `<title>`
 * (`backend/src/modules/link-previews/fetch.ts`).
 *
 * So a literal `og:title` in the root layout is not a default — it is an
 * override that no page can get past. Somebody shared
 * `/indstillinger/verificering` to tell a group MitID was working again, and
 * the card said "Theta · Find dit fællesskab".
 */
describe("the root layout does not pin the card's title", () => {
  it("leaves og:title and og:description for the page to supply", () => {
    const og = rootMetadata.openGraph as Record<string, unknown> | undefined;

    expect(og).toBeDefined();
    // siteName is the part that really was site-wide, and it stays.
    expect(og?.siteName).toBe("Theta");
    expect(og?.title).toBeUndefined();
    expect(og?.description).toBeUndefined();
  });

  it("still names the site for a page that sets nothing", () => {
    // The title template is what gives an untitled route its "Theta", and it
    // is also what appends " | Theta" to the ones that do set a title.
    expect(rootMetadata.title).toEqual({ default: "Theta", template: "%s | Theta" });
  });
});

/**
 * THE TRAP EVERY PAGE-LEVEL `openGraph` FALLS INTO — and this PR fell into it.
 *
 * Declaring `openGraph` in a segment REPLACES the resolved parent object
 * wholesale. Next re-adds an image only from that segment's own static
 * `opengraph-image` file, and these routes have none — so an `openGraph`
 * without `images` silently drops the root card image and `og:site_name`, and
 * unfurls a title-only card on exactly the surface the metadata was added to
 * improve. `app/invitationer/link/[token]/page.tsx` documents the same trap.
 *
 * Asserting the SHAPE rather than one page's values is the point: the next
 * route that gains metadata gets caught by the same test.
 */
describe("every page-level openGraph carries the parts it replaces", () => {
  const pages: [string, () => Promise<{ metadata: import("next").Metadata }>][] = [
    ["/om", () => import("../om/page")],
    ["/om/nyheder", () => import("../om/nyheder/page")],
    ["/om/nyheder/changelog", () => import("../om/nyheder/changelog/page")],
    ["/indstillinger/verificering", () => import("../indstillinger/verificering/layout")],
  ];

  it.each(pages)("%s keeps the image and the site name", async (_name, load) => {
    const { metadata } = await load();
    const og = metadata.openGraph as Record<string, unknown>;
    expect(og.siteName).toBe("Theta");
    expect(og.type).toBe("website");
    expect(og.images).toBeDefined();
  });
});

describe("a shared page describes itself", () => {
  it("names the verification page rather than the platform", async () => {
    const { metadata } = await import("../indstillinger/verificering/layout");
    const og = metadata.openGraph as Record<string, unknown> | undefined;

    expect(metadata.title).toBe("Verificering");
    expect(og?.title).toBe("Verificering på Theta");
    expect(String(og?.description)).toContain("MitID");
  });

  it("names /om, which is the page worth sharing when something changed", async () => {
    const { metadata } = await import("../om/page");
    const og = metadata.openGraph as Record<string, unknown> | undefined;

    expect(og?.title).toBe("Om Theta");
    expect(String(og?.description)).not.toBe("Find dit fællesskab");
  });
});
