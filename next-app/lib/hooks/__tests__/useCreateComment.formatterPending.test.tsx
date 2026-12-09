import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

/**
 * The formatter for the placeholder is a separate download. Sending a comment
 * must not wait for it: here it never arrives, and the comment still goes out
 * at once, drawn as the escaped text typed until the server's row lands.
 */
vi.mock("@/lib/markdownPreview", () => new Promise(() => {}));

import { useComments } from "../useComments";
import { useCreateComment } from "../useCreateComment";
import { useCurrentUser } from "../useCurrentUser";

const server = setupServer();
const meta = { requestId: "req_test" };
const ROOT = 8123;
let posted = 0;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("sending a comment before the formatter has loaded", () => {
  it("sends at once and draws the text typed, escaped", async () => {
    server.use(
      http.get("/api/v1/me", () =>
        HttpResponse.json({
          data: { id: 7, name: "Test", avatar: { small: "", medium: "", large: "" }, can: { administerSite: false } },
          meta,
        }),
      ),
      http.post("/api/v1/posts/:parent/comments", () => {
        posted += 1;
        return new Promise<never>(() => {});
      }),
    );
    const { result } = renderHook(
      () => ({
        thread: useComments(ROOT, { seed: [], live: false }),
        write: useCreateComment({ rootPostId: ROOT, postedTo: ROOT }),
        viewer: useCurrentUser().data,
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.viewer).toBeTruthy());

    act(() => {
      result.current.write.mutate({ bodyMarkdown: "**fed** <b>", attachments: [] });
    });

    await waitFor(() => expect(posted).toBe(1));
    expect(result.current.thread.data!.at(-1)!.bodyHtml).toBe("<p>**fed** &lt;b></p>");
  });
});
