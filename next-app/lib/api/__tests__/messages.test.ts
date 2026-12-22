// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { MAX_PAGE_LIMIT } from "../theta";
import {
  getBlocks,
  getConversation,
  getConversations,
  getMessageReactors,
  getMessages,
  searchRecipients,
} from "../messages";

/**
 * THE DM QUERY STRING — the half of the contract a generated type cannot check
 *
 * `schema.d.ts` proves the SHAPE of a request: a path that does not exist and
 * a query parameter a route does not take are both compile errors. What it
 * cannot prove is a RANGE — OpenAPI's `maximum: 100` on `?limit=` has no
 * TypeScript representation, so `limit: 200` typechecks and 422s. These
 * assertions are that missing half, on the one boundary every DM read crosses.
 */

const server = setupServer();

const meta = { requestId: "req_test" };

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** Records the query string of one GET and answers an empty collection. */
function capture(path: string) {
  const seen: URLSearchParams[] = [];
  server.use(
    http.get(path, ({ request }) => {
      seen.push(new URL(request.url).searchParams);
      return HttpResponse.json({
        data: [],
        page: { nextCursor: null, prevCursor: null, hasMore: false },
        meta,
      });
    }),
  );
  return seen;
}

describe("the route's page maximum", () => {
  it("clamps every DM read that takes a limit", async () => {
    const messages = capture("/api/v1/conversations/:id/messages");
    const conversations = capture("/api/v1/conversations");
    const reactors = capture("/api/v1/messages/:id/reactions");
    const blocks = capture("/api/v1/me/blocks");

    await getMessages(1, { limit: 500 });
    await getConversations({ limit: 200 });
    await getMessageReactors(3, { limit: 101 });
    await getBlocks({ limit: 1_000 });

    for (const seen of [messages, conversations, reactors, blocks]) {
      expect(seen[0].get("limit")).toBe(String(MAX_PAGE_LIMIT));
    }
  });

  it("leaves a limit the route will serve alone, and omits an absent one", async () => {
    const seen = capture("/api/v1/conversations/:id/messages");

    await getMessages(1, { limit: 50 });
    await getMessages(1, {});

    expect(seen[0].get("limit")).toBe("50");
    expect(seen[1].has("limit")).toBe(false);
  });
});

describe("getMessages", () => {
  it("names a stable range with `after`, and never sends an empty one", async () => {
    const seen = capture("/api/v1/conversations/:id/messages");

    // 0 is a real anchor — `?after=0` is "everything", not "unanchored" — so
    // it has to survive the falsy check that drops an absent parameter.
    await getMessages(7, { after: 0, limit: 50, ifChanged: "tok" });

    expect(seen[0].get("after")).toBe("0");
    expect(seen[0].get("ifChanged")).toBe("tok");
  });
});

describe("post cards (OSO-1612)", () => {
  it("asks for them on the inbox, the conversation and the thread", async () => {
    const messages = capture("/api/v1/conversations/:id/messages");
    const conversation = capture("/api/v1/conversations/:id");
    const conversations = capture("/api/v1/conversations");

    await getMessages(1, {});
    await getConversation(1);
    await getConversations({});

    for (const seen of [messages, conversation, conversations]) {
      expect(seen[0].get("kinds")).toBe("post_card");
    }
  });
});

describe("searchRecipients", () => {
  it("asks for the route's maximum rather than accepting the default page", async () => {
    // §1.4 makes the scope mandatory and `hasMore: false` is the "complete,
    // filter locally" signal — which only means anything if the page asked for
    // is the biggest one the route will serve. On the default 20 the picker
    // silently hid everyone past the twentieth match.
    const seen = capture("/api/v1/users");

    await searchRecipients("Anne");

    expect(seen[0].get("q")).toBe("Anne");
    expect(seen[0].get("messageableBy")).toBe("me");
    expect(seen[0].get("limit")).toBe(String(MAX_PAGE_LIMIT));
    // Only "Ny besked" asks for the viewer too.
    expect(seen[0].has("includeSelf")).toBe(false);
  });

  it("asks for the viewer too when told to", async () => {
    const seen = capture("/api/v1/users");
    await searchRecipients("Anne", undefined, true);
    expect(seen[0].get("includeSelf")).toBe("true");
  });

  it("keeps to whom an event's Inviter personer would add when given the event (OSO-2342)", async () => {
    const seen = capture("/api/v1/users");
    await searchRecipients("", undefined, false, false, undefined, 7);
    expect(seen[0].get("invitableToEvent")).toBe("7");
    expect(seen[0].get("messageableBy")).toBe("me");
  });
});
