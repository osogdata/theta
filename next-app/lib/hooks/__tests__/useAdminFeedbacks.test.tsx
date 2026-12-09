import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSyncLinearFeedbacks, useTranscribeFeedback } from "../useAdminFeedbacks";
import type { ReactNode } from "react";

/**
 * REPLACES `useTranscribeFeedback.test.tsx`.
 *
 * That file asserted one thing — a POST to the transcribe endpoint returns the
 * transcript — and it still holds, so it is here rather than deleted; only the
 * route and the envelope changed. What is NEW is the sync-linear coverage: the
 * sweep is cursor-paged over the candidate set, and a client that read only
 * the first page would sync a prefix of the queue and report success. Both
 * facts are pinned below because neither is visible from the call site.
 */
const meta = { requestId: "req_test" };

function feedback(over: Record<string, unknown> = {}) {
  return {
    id: 7,
    submittedBy: null,
    submittedByEmail: null,
    message: null,
    voiceUrl: null,
    imageUrls: [],
    transcript: null,
    transcribedAt: null,
    clientInfo: null as string | null,
    status: "open",
    linearIssueIdentifier: null,
    linearIssueUrl: null,
    repliedBy: null,
    replySubject: null,
    replyBody: null,
    repliedAt: null,
    createdAt: "2026-06-24T10:00:00Z",
    can: { setStatus: true, createLinearIssue: true, transcribe: true, reply: true },
    ...over,
  };
}

const server = setupServer(
  http.post("/api/v1/admin/feedbacks/:id/transcribe", () =>
    HttpResponse.json({
      data: feedback({ transcript: "Hej med dig", transcribedAt: "2026-06-24T10:00:00Z" }),
      meta,
    })
  )
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

describe("useTranscribeFeedback", () => {
  it("posts to the transcribe endpoint and returns the updated row", async () => {
    const { result } = renderHook(() => useTranscribeFeedback(), {
      wrapper: createWrapper(),
    });

    act(() => result.current.mutate(7));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.transcript).toBe("Hej med dig");
  });
});

describe("useSyncLinearFeedbacks", () => {
  it("walks every page of the sweep and sums the side-effect counters", async () => {
    const cursors: (string | null)[] = [];
    server.use(
      http.post("/api/v1/admin/feedbacks/sync-linear", ({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        cursors.push(cursor);
        if (cursor === null) {
          return HttpResponse.json({
            data: [feedback({ id: 1, status: "solved" })],
            page: { nextCursor: "c2", prevCursor: null, hasMore: true, limit: 1 },
            meta: { ...meta, sideEffects: { linearIssuesChecked: 2, linearIssuesSkipped: 1 } },
          });
        }
        return HttpResponse.json({
          data: [feedback({ id: 2, status: "ignored" })],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 1 },
          meta: { ...meta, sideEffects: { linearIssuesChecked: 3, linearIssuesSkipped: 0 } },
        });
      })
    );

    const { result } = renderHook(() => useSyncLinearFeedbacks(), {
      wrapper: createWrapper(),
    });

    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(cursors).toEqual([null, "c2"]);
    expect(result.current.data).toEqual({
      checked: 5,
      skipped: 1,
      moved: [expect.objectContaining({ id: 1 }), expect.objectContaining({ id: 2 })],
    });
  });

  /**
   * ONE UNREADABLE LINEAR ISSUE IS SKIPPED, NOT FATAL — so a partial failure
   * and a clean run are the same 200, and `linearIssuesSkipped` is the only
   * thing that separates them. Losing it is losing the difference between "the
   * queue is up to date" and "the queue silently stopped moving".
   */
  it("reports skipped issues rather than swallowing them into a success", async () => {
    server.use(
      http.post("/api/v1/admin/feedbacks/sync-linear", () =>
        HttpResponse.json({
          data: [],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta: { ...meta, sideEffects: { linearIssuesChecked: 4, linearIssuesSkipped: 4 } },
        })
      )
    );

    const { result } = renderHook(() => useSyncLinearFeedbacks(), {
      wrapper: createWrapper(),
    });

    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.skipped).toBe(4);
    expect(result.current.data?.moved).toEqual([]);
  });
});
