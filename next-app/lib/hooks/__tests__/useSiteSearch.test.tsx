import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { useSiteSearch } from "../useSiteSearch";

const { book } = vi.hoisted(() => ({ book: { current: [] as unknown[] } }));
vi.mock("../useContacts", () => ({ useContactBook: () => book.current }));

/**
 * `GET /search` IS CURSOR-PAGED AND /soeg HAD NO PAGE TWO.
 *
 * The hook asked for `limit: 20` through a plain `useQuery` and read only
 * `.items`: `page.hasMore` and `nextCursor` were dropped on the floor, so a
 * term matching sixty posts rendered twenty links, with nothing on the screen
 * saying the other forty existed.
 */

const requests: (string | null)[] = [];
const seen: { url: URL; signal: AbortSignal }[] = [];

const server = setupServer(
  http.get("*/api/v1/search", ({ request }) => {
    const cursor = new URL(request.url).searchParams.get("cursor");
    requests.push(cursor);
    seen.push({ url: new URL(request.url), signal: request.signal });
    const first = cursor === null;
    return HttpResponse.json({
      data: [
        {
          resultType: "group",
          id: first ? 1 : 2,
          title: first ? "Første" : "Anden",
          permalink: "/grupper/x",
        },
      ],
      page: { nextCursor: first ? "c1" : null, prevCursor: null, hasMore: first },
      meta: { requestId: "r" },
    });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
  seen.length = 0;
});
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("useSiteSearch", () => {
  it.each([false, true])("discards stale pages and restarts only once (second refusal: %s)", async (again) => {
    const { result } = renderHook(() => useSiteSearch("møde"), { wrapper });
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    server.use(http.get("*/api/v1/search", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      requests.push(cursor);
      if (cursor || again) return HttpResponse.json({ error: { code: "cursorMismatch", message: "stale" } }, { status: 400 });
      return HttpResponse.json({ data: [{ resultType: "group", id: 8, title: "Ny", permalink: "/grupper/ny" }],
        page: { hasMore: false, nextCursor: null }, meta: { requestId: "r" } });
    }));
    act(() => result.current.loadMore());
    await waitFor(() => expect(requests).toEqual([null, "c1", null]));
    await waitFor(() => expect(result.current.isSearching).toBe(false));
    expect(result.current.results.map((r) => r.id)).toEqual(again ? [] : [8]);
    expect(requests).toHaveLength(3);
  });

  it("reports that there is more, and can go and get it", async () => {
    const { result } = renderHook(() => useSiteSearch("møde"), { wrapper });

    await waitFor(() => expect(result.current.results).toHaveLength(1));
    // The half that was thrown away.
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      result.current.loadMore();
    });

    await waitFor(() => expect(result.current.results).toHaveLength(2));
    expect(result.current.hasMore).toBe(false);
    expect(requests).toEqual([null, "c1"]);
  });

  it("asks the server for N of each type when given perType, instead of a limit", async () => {
    const { result } = renderHook(() => useSiteSearch("møde", undefined, { perType: 4 }), { wrapper });
    await waitFor(() => expect(result.current.results).toHaveLength(1));
    expect(seen[0]!.url.searchParams.get("perType")).toBe("4");
    expect(seen[0]!.url.searchParams.has("limit")).toBe(false);
  });

  it("asks for people too, with all three other kinds, only when told to (OSO-1427)", async () => {
    const { result } = renderHook(() => useSiteSearch("asger", undefined, { perType: 4, people: true }), { wrapper });
    await waitFor(() => expect(result.current.results).toHaveLength(1));
    expect(seen[0]!.url.searchParams.get("types")).toBe("posts,groups,events,comments,users");

    const plain = renderHook(() => useSiteSearch("asta", undefined, { perType: 4 }), { wrapper });
    await waitFor(() => expect(plain.result.current.results).toHaveLength(1));
    expect(seen[1]!.url.searchParams.get("types")).toBe("posts,groups,events,comments");

    // The Personer chip: people alone.
    const only = renderHook(() => useSiteSearch("asmus", "users"), { wrapper });
    await waitFor(() => expect(only.result.current.results).toHaveLength(1));
    expect(seen[2]!.url.searchParams.get("types")).toBe("users");

    // The Opslag chip: posts, and the comments whose text matched (OSO-1583).
    const posts = renderHook(() => useSiteSearch("astrid", "posts"), { wrapper });
    await waitFor(() => expect(posts.result.current.results).toHaveLength(1));
    expect(seen[3]!.url.searchParams.get("types")).toBe("posts,comments");
  });

  // OSO-1583: a web deploy can reach readers before the backend, and a backend can be rolled back.
  it("asks again without comments when an older server refuses the types, and only then", async () => {
    const refusal = (path: string) =>
      HttpResponse.json(
        // What a backend sends for an unknown type: `Problem("validationFailed")`, a 422.
        { error: { code: "validationFailed", message: "Ugyldig", fields: [{ path, code: "validationFailed", message: "Ukendt type: comments." }] }, meta: { requestId: "r" } },
        { status: 422 },
      );
    const hits = HttpResponse.json({
      data: [{ resultType: "group", id: 1, title: "Første", permalink: "/grupper/x" }],
      page: { nextCursor: null, prevCursor: null, hasMore: false },
      meta: { requestId: "r" },
    });
    const asked: (string | null)[] = [];
    server.use(
      http.get("*/api/v1/search", ({ request }) => {
        const types = new URL(request.url).searchParams.get("types");
        asked.push(types);
        return types?.includes("comments") ? refusal("types") : hits;
      }),
    );
    const { result } = renderHook(() => useSiteSearch("gammel", undefined, { people: true }), { wrapper });
    await waitFor(() => expect(result.current.results).toHaveLength(1));
    expect(asked).toEqual(["posts,groups,events,comments,users", "posts,groups,events,users"]);
    expect(result.current.failure).toBeNull();

    // Any other refusal is the search's own failure, asked once.
    asked.length = 0;
    server.use(
      http.get("*/api/v1/search", ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("types"));
        return refusal("q");
      }),
    );
    const other = renderHook(() => useSiteSearch("forkert", "posts"), { wrapper });
    await waitFor(() => expect(other.result.current.failure).not.toBeNull());
    expect(asked).toEqual(["posts,comments"]);
  });

  it("abandons the request for a term the reader has typed past", async () => {
    let release: () => void = () => {};
    server.use(
      http.get("*/api/v1/search", async ({ request }) => {
        seen.push({ url: new URL(request.url), signal: request.signal });
        if (new URL(request.url).searchParams.get("q") === "a") {
          await new Promise<void>((resolve) => (release = resolve));
        }
        return HttpResponse.json({
          data: [],
          page: { nextCursor: null, prevCursor: null, hasMore: false },
          meta: { requestId: "r" },
        });
      }),
    );
    const { rerender } = renderHook(({ term }) => useSiteSearch(term), {
      wrapper,
      initialProps: { term: "a" },
    });
    await waitFor(() => expect(seen).toHaveLength(1));
    rerender({ term: "ab" });
    await waitFor(() => expect(seen.map((r) => r.url.searchParams.get("q"))).toEqual(["a", "ab"]), {
      timeout: 2000,
    });
    expect(seen[0]!.signal.aborted).toBe(true);
    expect(seen[1]!.signal.aborted).toBe(false);
    release();
  });

  it("calls a search slow only after a second, and not once it has answered", async () => {
    let release: () => void = () => {};
    server.use(
      http.get("*/api/v1/search", async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return HttpResponse.json({
          data: [],
          page: { nextCursor: null, prevCursor: null, hasMore: false },
          meta: { requestId: "r" },
        });
      }),
    );
    const { result } = renderHook(() => useSiteSearch("x"), { wrapper });
    await waitFor(() => expect(result.current.isSearching).toBe(true));
    expect(result.current.isSlow).toBe(false);
    await waitFor(() => expect(result.current.isSlow).toBe(true), { timeout: 2500 });
    release();
    await waitFor(() => expect(result.current.isSlow).toBe(false));
  });

  it("does not try a search that hit its ceiling again, and reports it", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/v1/search", () => {
        calls += 1;
        return HttpResponse.json(
          { error: { code: "searchTimedOut", message: "Søgningen tog så lang tid, at vi stoppede den. Vi stopper en søgning efter 30 sekunder, så én langsom søgning ikke gør Theta langsom for alle andre.." } },
          { status: 503 },
        );
      }),
    );
    const { result } = renderHook(() => useSiteSearch("x"), { wrapper });
    await waitFor(() => expect(result.current.failure).not.toBeNull(), { timeout: 3000 });
    expect(calls).toBe(1);
    expect(result.current.results).toEqual([]);
  });

  it("is searching again, not failed, while \"Prøv igen\" runs, and slow only after its own second", async () => {
    let calls = 0;
    let release: () => void = () => {};
    server.use(
      http.get("*/api/v1/search", async () => {
        calls += 1;
        // The first try and the hook's two retries.
        if (calls <= 3) return HttpResponse.json({ error: { code: "internalError", message: "x" } }, { status: 500 });
        await new Promise<void>((resolve) => (release = resolve));
        return HttpResponse.json({
          data: [],
          page: { nextCursor: null, prevCursor: null, hasMore: false },
          meta: { requestId: "r" },
        });
      }),
    );
    const { result } = renderHook(() => useSiteSearch("x"), { wrapper });
    // After the hook's own retries, which back off by a second and then two.
    await waitFor(() => expect(result.current.failure).not.toBeNull(), { timeout: 6000 });
    act(() => result.current.tryAgain());
    await waitFor(() => expect(result.current.isSearching).toBe(true));
    expect(result.current.failure).toBeNull();
    expect(result.current.isSlow).toBe(false);
    await waitFor(() => expect(result.current.isSlow).toBe(true), { timeout: 2500 });
    release();
    await waitFor(() => expect(result.current.isSearching).toBe(false));
  }, 12000);

  it("is searching from the first letter, before the pause has let it ask", () => {
    const { result } = renderHook(() => useSiteSearch("a"), { wrapper });
    expect(result.current.isSearching).toBe(true);
    expect(result.current.isSlow).toBe(false);
  });

  it("asks nothing for a blank term", async () => {
    const { result } = renderHook(() => useSiteSearch("   "), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests).toHaveLength(0);
    expect(result.current.results).toEqual([]);
    expect(result.current.hasMore).toBe(false);
  });
});

/**
 * OSO-2363 (Kontakter R15): your contacts the term matches show at once, at
 * the top, wherever people are searched; the server's hits follow, a contact
 * it found too in that contact's place, nobody twice.
 */
describe("useSiteSearch with contacts", () => {
  const avatar = { small: "", medium: "", large: "" };
  const niels = { id: 5, name: "Niels Ørbæk Chemnitz", avatar, nameVerified: false, sharedGroups: null, isContact: true };
  afterEach(() => {
    book.current = [];
  });

  it("shows a matching contact before the answer, and the server's row for them after it", async () => {
    book.current = [niels];
    server.use(
      http.get("*/api/v1/search", () =>
        HttpResponse.json({
          data: [
            { resultType: "user", id: 5, title: niels.name, user: niels, sharedGroups: { groups: [], total: 2 }, permalink: "/profil/5" },
            { resultType: "group", id: 5, title: "Chemi", permalink: "/grupper/chemi" },
          ],
          page: { nextCursor: null, prevCursor: null, hasMore: false },
          meta: { requestId: "r" },
        }),
      ),
    );
    const { result } = renderHook(() => useSiteSearch("chem ni", undefined, { people: true }), { wrapper });
    expect(result.current.results.map((r) => `${r.resultType}:${r.id}`)).toEqual(["user:5"]);
    await waitFor(() => expect(result.current.results).toHaveLength(2));
    expect(result.current.results.map((r) => `${r.resultType}:${r.id}`)).toEqual(["user:5", "group:5"]);
    expect(result.current.results[0]).toMatchObject({ sharedGroups: { total: 2 } });
  });

  const cleanupQueries = () => queryClient.clear();
  const answer = (data: unknown[]) =>
    server.use(
      http.get("*/api/v1/search", () =>
        HttpResponse.json({ data, page: { nextCursor: null, prevCursor: null, hasMore: false }, meta: { requestId: "r" } }),
      ),
    );
  const person = (id: number, name: string) => ({ id, name, avatar, nameVerified: false, sharedGroups: null, isContact: true });
  const userHit = (u: ReturnType<typeof person>) => ({ resultType: "user", id: u.id, title: u.name, user: u, sharedGroups: null, permalink: `/profil/${u.id}` });

  it("keeps the contacts under an answer that searched no people (one letter, as folded)", async () => {
    book.current = [person(7, "Jens Holm")];
    answer([]);
    for (const term of ["j", "j."]) {
      const { result } = renderHook(() => useSiteSearch(term, "users"), { wrapper });
      await waitFor(() => expect(result.current.isSearching).toBe(false));
      expect([term, result.current.results.map((r) => r.id)]).toEqual([term, [7]]);
    }
  });

  it("drops an unlisted contact only under an answer below the cap, or with a stranger in it", async () => {
    const [a, b, c] = [person(1, "Kim Alfa"), person(2, "Kim Beta"), person(3, "Kim Gamma")];
    book.current = [a, b, c];
    // The header's two people a kind, both contacts: the cap, so Alfa may be past it, and stays.
    answer([userHit(c), userHit(b)]);
    const capped = renderHook(() => useSiteSearch("kim", undefined, { perType: 2, people: true }), { wrapper });
    await waitFor(() => expect(capped.result.current.isSearching).toBe(false));
    expect(capped.result.current.results.map((r) => r.id)).toEqual([1, 2]);
    cleanupQueries();
    // Under the cap, the answer named every contact it would show: Alfa and Gamma go.
    answer([userHit(b)]);
    const under = renderHook(() => useSiteSearch("kim", "users"), { wrapper });
    await waitFor(() => expect(under.result.current.isSearching).toBe(false));
    await waitFor(() => expect(under.result.current.results.map((r) => r.id)).toEqual([2]));
  });

  it("leaves contacts out where people are not searched", () => {
    book.current = [niels];
    const { result } = renderHook(() => useSiteSearch("chem", "groups"), { wrapper });
    expect(result.current.results).toEqual([]);
  });
});
