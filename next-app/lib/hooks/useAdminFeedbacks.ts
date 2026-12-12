"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { components, Page } from "@theta/api-client";
import { thetaApi, dataOf, pageOf, unwrapV1 } from "@/lib/api/theta";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";

type Schemas = components["schemas"];

/**
 * The feedback queue — `/admin/feedbacks` (ruling O-20b: ported for real).
 *
 * The four integration endpoints — linear-issue, transcribe, reply,
 * sync-linear — all return the updated row, so every mutation here writes its
 * answer into the cache instead of invalidating the list and refetching it.
 *
 * What §1.3 took away, and is not coming back:
 *  - `?page=`, `total` and `per_page`. The queue is cursor-paged on
 *    `(createdAt, id)`; the screen scrolls instead of numbering pages.
 *  - The `counts{}` block the filter buttons showed a number from. A total on a
 *    collection is what D4 forbids: it rode page 1 of a cursor walk and
 *    disagreed with itself from page 2. The numbers came back in OSO-433 as
 *    `GET /admin/feedbacks/counts` — an aggregate resource beside the list, the
 *    way `/group-locations` sits beside `/groups?location=` — never as a field
 *    on the collection. See `useAdminFeedbackCounts`.
 *  - `reply_to`, the configured Reply-To address. The reply goes from the Theta
 *    identity with the acting admin's address as `Reply-To`, which the server
 *    knows and the client need not be told.
 *
 * `can` gates the buttons: `setStatus`, `createLinearIssue`, `transcribe` and
 * `reply` come from the same predicates the routes enforce, so a drawn button
 * is one that can succeed.
 */
export type AdminFeedback = Schemas["AdminFeedback"];
export type FeedbackStatus = AdminFeedback["status"];
/**
 * `fixed` is "Fikset – mangler svar": not a status but a slice of `solved`
 * (`?awaitingFixReply=true`), with its own tab and count.
 */
export type FeedbackFilter = FeedbackStatus | "all" | "fixed";

export const adminFeedbacksKey = ["v1", "admin-feedbacks"] as const;
export const adminFeedbackCountsKey = ["v1", "admin-feedback-counts"] as const;

export type AdminFeedbackCounts = Schemas["AdminFeedbackCounts"];

type FeedbackPages = { pages: Page<AdminFeedback>[]; pageParams: unknown[] };

/**
 * The capability gates the request, not only the screen — the same note as on
 * `useAdminStats`. `app/admin/feedback/page.tsx` calls this above its
 * `can.administerSite` guard, so without `enabled` a non-admin issued the
 * staff-only read and the global `retry: 1` sent the correct refusal twice.
 */
export function useAdminFeedbacks(
  filter: FeedbackFilter = "all",
  noLinearOnly = false,
  search = "",
) {
  const { data: me } = useMe();

  return useInfiniteQuery({
    queryKey: [...adminFeedbacksKey, filter, noLinearOnly, search],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      pageOf<AdminFeedback>(
        await thetaApi.http.GET("/admin/feedbacks", {
          params: {
            query: {
              ...(filter === "all"
                ? {}
                : filter === "fixed"
                  ? { awaitingFixReply: "true" as const }
                  : { status: filter }),
              ...(noLinearOnly ? { hasLinearIssue: "false" as const } : {}),
              ...(search ? { q: search } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    enabled: me?.can.administerSite === true,
    retry: retryUnlessRefused,
    staleTime: 30 * 1000,
  });
}

/**
 * The filter tabs' numbers (OSO-433).
 *
 * Not a count off the loaded page: the queue is cursor-paged, so the rows in
 * hand are a prefix and counting them would report "Åbne 20" for a backlog of
 * two hundred — confidently wrong, which is worse than no number.
 *
 * The server's aggregate takes the same two narrowing filters as the list and
 * applies them identically, so `status` is the only axis it facets, which is
 * why it is not passed here. Counts and list always describe the same rows, and
 * switching a tab changes which number is bold, not which numbers are shown.
 */
export function useAdminFeedbackCounts(noLinearOnly = false, search = "") {
  const { data: me } = useMe();

  return useQuery({
    queryKey: [...adminFeedbackCountsKey, noLinearOnly, search],
    queryFn: async () =>
      dataOf<AdminFeedbackCounts>(
        await thetaApi.http.GET("/admin/feedbacks/counts", {
          params: {
            query: {
              ...(noLinearOnly ? { hasLinearIssue: "false" as const } : {}),
              ...(search ? { q: search } : {}),
            },
          },
        }),
      ),
    // The same gate the list carries: `can.administerSite` is the server's own
    // predicate, and a 403 is a decision rather than a blip.
    enabled: me?.can.administerSite === true,
    retry: retryUnlessRefused,
    staleTime: 30 * 1000,
  });
}

/**
 * Splice one updated row into every loaded page of every filter's cache.
 *
 * The row is the server's own answer, so this is a write-through, not an
 * optimistic guess to reconcile later. It touches every cached filter because a
 * row whose status just changed appears under a different one.
 */
function useWriteThroughRow<TArgs>(mutationFn: (args: TArgs) => Promise<AdminFeedback>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (row) => {
      queryClient.setQueriesData<FeedbackPages>(
        { queryKey: adminFeedbacksKey },
        (old) =>
          old
            ? {
                ...old,
                pages: old.pages.map((page) => ({
                  ...page,
                  items: page.items.map((item) => (item.id === row.id ? row : item)),
                })),
              }
            : old,
      );
      // The status filters partition the same rows, so a row that moved has to
      // leave the list it is no longer in. Only the lists are refetched; the
      // row the user is looking at is already correct above.
      queryClient.invalidateQueries({ queryKey: adminFeedbacksKey });
      // And the tabs' numbers move with it. Nothing to write through — the
      // aggregate is not derivable from one row without knowing which status it
      // left — so this one is a refetch.
      queryClient.invalidateQueries({ queryKey: adminFeedbackCountsKey });
    },
  });
}

/**
 * PUT became PATCH (§1.7): the body names only what changes, and an empty body
 * is a no-op that returns the row rather than a 422 for asking for nothing.
 */
export function useUpdateFeedbackStatus() {
  return useWriteThroughRow(({ id, status }: { id: number; status: FeedbackStatus }) =>
    thetaApi.http
      .PATCH("/admin/feedbacks/{id}", { params: { path: { id } }, body: { status } })
      .then((r) => dataOf<AdminFeedback>(r)),
  );
}

/** "Intet svar nødvendigt" (`true`), or putting it back in the queue. */
export function useDismissFixReply() {
  return useWriteThroughRow(({ id, dismissed }: { id: number; dismissed: boolean }) =>
    thetaApi.http
      .PATCH("/admin/feedbacks/{id}", {
        params: { path: { id } },
        body: { fixReplyDismissed: dismissed },
      })
      .then((r) => dataOf<AdminFeedback>(r)),
  );
}

/** Link to an existing issue: `OSO-123` or its Linear URL. */
export function useLinkLinearIssue() {
  return useWriteThroughRow(({ id, issue }: { id: number; issue: string }) =>
    thetaApi.http
      .POST("/admin/feedbacks/{id}/linear-issue/link", {
        params: { path: { id } },
        body: { issue },
      })
      .then((r) => dataOf<AdminFeedback>(r)),
  );
}

/**
 * ONE ISSUE PER SUBMISSION, ENFORCED BY THE DATABASE. A submission that
 * already carries a `linearIssueUrl` is returned untouched; one whose issue is
 * being created right now — another admin, a double-click, a repeat of this
 * request — is `409 linearIssueInFlight`, which is SAFE TO RETRY and answers
 * 200 with the issue once the first request lands. The transcript is folded
 * into the issue body, so transcribe first.
 */
export function useCreateLinearIssue() {
  return useWriteThroughRow((id: number) =>
    thetaApi.http
      .POST("/admin/feedbacks/{id}/linear-issue", { params: { path: { id } } })
      .then((r) => dataOf<AdminFeedback>(r)),
  );
}

/**
 * `repliedAt` MEANS QUEUED, NOT DELIVERED — the field says so on the wire.
 * `Idempotency-Key` is REQUIRED here (D13) and the client mints one: an email
 * cannot be unsent.
 */
export function useReplyToFeedback() {
  return useWriteThroughRow(
    ({ id, subject, body }: { id: number; subject: string; body: string }) =>
      thetaApi.http
        .POST("/admin/feedbacks/{id}/reply", {
          params: { path: { id } },
          body: { subject, body },
        })
        .then((r) => dataOf<AdminFeedback>(r)),
  );
}

/**
 * Three upstreams, and the error says WHICH one gave way: `mediaUnreadable`
 * (the upload store), `audioTranscodeFailed` (ffmpeg) and
 * `transcriptionUnavailable` (the transcriber). Re-running overwrites.
 */
export function useTranscribeFeedback() {
  return useWriteThroughRow((id: number) =>
    thetaApi.http
      .POST("/admin/feedbacks/{id}/transcribe", { params: { path: { id } } })
      .then((r) => dataOf<AdminFeedback>(r)),
  );
}

/**
 * The result of a Linear sweep, as the screen reports it.
 *
 * `skipped` IS NOT AN AGGREGATE OF NOTHING. One unreadable Linear issue is
 * SKIPPED, not fatal, so a partial failure and a clean run are otherwise the
 * same 200 — `meta.sideEffects.linearIssuesSkipped` is the only thing that
 * tells them apart, and swallowing it into "synkronisering færdig" is how an
 * admin comes to trust a queue that has quietly stopped moving.
 */
export interface SyncLinearResult {
  checked: number;
  skipped: number;
  /** The rows whose Linear issue reached a terminal state and were moved. */
  moved: AdminFeedback[];
}

/**
 * Reads the Linear state of every OPEN, Linear-linked submission and applies
 * the terminal ones back — `completed` -> `solved`, `canceled` -> `ignored`.
 *
 * IT IS CURSOR-PAGED OVER THE CANDIDATE SET, one Linear round trip per
 * candidate, so a backlog is walked in bounded requests rather than in one
 * that times out. Reading only the first page would silently sync a prefix of
 * the queue and report success, so this walks every page and sums the
 * side-effect counters as it goes. Forward-only and re-runnable, so no
 * `Idempotency-Key` (§1.8).
 */
/** One sweep page: the rows it moved, the counters, and where to continue. */
interface SyncPage {
  moved: AdminFeedback[];
  checked: number;
  skipped: number;
  nextCursor: string | null;
}

/**
 * A named function with an explicit return type rather than a closure inside
 * the loop below: `openapi-fetch` infers the response from the request, the
 * cursor for the NEXT request comes out of that response, and inferring both
 * in one expression is a cycle TypeScript refuses (TS7022).
 */
async function syncLinearPage(cursor: string | null): Promise<SyncPage> {
  const envelope = unwrapV1<AdminFeedback[] | null>(
    await thetaApi.http.POST("/admin/feedbacks/sync-linear", {
      // The largest page: the server reads Linear once per page (in batches
      // of up to 100 issues), so bigger pages mean fewer Linear requests.
      params: { query: cursor ? { cursor, limit: 100 } : { limit: 100 } },
    }),
  );

  return {
    moved: envelope.data ?? [],
    checked: envelope.meta.sideEffects?.linearIssuesChecked ?? 0,
    skipped: envelope.meta.sideEffects?.linearIssuesSkipped ?? 0,
    nextCursor: envelope.page?.hasMore ? envelope.page.nextCursor : null,
  };
}

export function useSyncLinearFeedbacks() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (): Promise<SyncLinearResult> => {
      const moved: AdminFeedback[] = [];
      let checked = 0;
      let skipped = 0;
      let cursor: string | null = null;

      for (;;) {
        const page = await syncLinearPage(cursor);
        moved.push(...page.moved);
        checked += page.checked;
        skipped += page.skipped;
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }

      return { checked, skipped, moved };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminFeedbacksKey });
      // A sweep moves rows from `open` to `solved`/`ignored` in bulk, which is
      // the biggest single jump the tab counts ever make.
      queryClient.invalidateQueries({ queryKey: adminFeedbackCountsKey });
    },
  });
}
