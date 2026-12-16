import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThetaError } from "@theta/api-client";

/**
 * `/opslag/{id}` — THE LINK A POST'S SHARE BUTTON HANDS OUT (OSO-883).
 *
 * It resolves the post and redirects into its group. A post that does not
 * resolve lands on /feed — EXCEPT for a signed-out visitor, who may be a
 * member signed out on this browser: they go through the login and back
 * here, so a private group's shared post is not lost across it.
 */

const GET = vi.fn();
vi.mock("@/lib/api/theta-server", () => ({
  thetaServerApi: async () => ({ http: { GET } }),
}));

let hasSession = false;
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: (name: string) => name === "_t" && hasSession }),
}));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import PostRedirectPage from "../[id]/page";

const POST_ID = "412345678901234";
const open = () => PostRedirectPage({ params: Promise.resolve({ id: POST_ID }) });
const notFound = () =>
  Promise.reject(new ThetaError({ code: "notFound", message: "Findes ikke.", status: 404 }));

beforeEach(() => {
  GET.mockReset();
  hasSession = false;
});

describe("/opslag/{id}", () => {
  it("redirects a post it can read into its group", async () => {
    GET.mockImplementation(async () => ({
      data: { data: { id: Number(POST_ID), group: { slug: "512345678901234" } } },
      response: new Response(null, { status: 200 }),
    }));
    await expect(open()).rejects.toThrow(`REDIRECT /grupper/512345678901234/opslag/${POST_ID}`);
  });

  // OSO-1643: an event's post is under the event; a groupless one's group is a hidden host nobody can open.
  it.each([true, false])("redirects an event's post (groupless: %s) to its permalink under the event", async (groupless) => {
    GET.mockImplementation(async () => ({
      data: {
        data: {
          id: Number(POST_ID),
          group: { slug: "900" },
          discussionEvent: { id: 7, groupless },
          permalink: `/begivenheder/7/opslag/${POST_ID}`,
        },
      },
      response: new Response(null, { status: 200 }),
    }));
    await expect(open()).rejects.toThrow(`REDIRECT /begivenheder/7/opslag/${POST_ID}`);
  });

  // OSO-2326: a "Nyheder fra Theta" post's group is the blog's hidden one; its page is the blog's.
  it("redirects a Nyt post to its page on the blog", async () => {
    GET.mockImplementation(async () => ({
      data: {
        data: {
          id: Number(POST_ID),
          group: { slug: "901" },
          thetaNews: { headline: "Nyt", published: true },
          permalink: `/om/nyheder/${POST_ID}`,
        },
      },
      response: new Response(null, { status: 200 }),
    }));
    await expect(open()).rejects.toThrow(`REDIRECT /om/nyheder/${POST_ID}`);
  });

  it("sends a SIGNED-OUT visitor through the login and back, not to /feed", async () => {
    GET.mockImplementation(notFound);
    await expect(open()).rejects.toThrow(
      `REDIRECT /login?redirect=${encodeURIComponent(`/opslag/${POST_ID}`)}`,
    );
  });

  it("sends a signed-in visitor who cannot read it to /feed, as before", async () => {
    hasSession = true;
    GET.mockImplementation(notFound);
    await expect(open()).rejects.toThrow("REDIRECT /feed");
  });
});
