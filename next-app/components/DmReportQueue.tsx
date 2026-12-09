"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import type { Page, UserSummary } from "@theta/api-client";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  getDmReports,
  resolveDmReport,
  type DmReport,
  type DmReportStatusFilter,
} from "@/lib/api/dmReports";
import { invalidateGroupDocuments, useV1Group } from "@/lib/hooks/useGroupPage";
import { personNameIn } from "@/app/beskeder/participants";
import { Avatar } from "./ui/Avatar";
import { UNCHOSEN_TAB } from "./ui/forcedColors";
import { SUCCESS_BUTTON } from "./ui/Button";
import { TimeAgo } from "./TimeAgo";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Textarea } from "./ui/Textarea";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cDms";
import dms from "@/lib/i18n/messages/dms";
import mm from "@/lib/i18n/messages/cModeration";
import { Loader, useLoadGate } from "./ui/Loading";
import { cn } from "./ui/cn";

type StatusKey = "statusPending" | "statusHandled" | "statusDismissed" | "statusAll";

const TABS: { value: DmReportStatusFilter; label: StatusKey }[] = [
  { value: "pending", label: "statusPending" },
  { value: "handled", label: "statusHandled" },
  { value: "dismissed", label: "statusDismissed" },
  { value: "all", label: "statusAll" },
];

const STATUS_LABEL: Record<ClosableReport["status"], StatusKey> = {
  pending: "statusPending",
  handled: "statusHandled",
  dismissed: "statusDismissed",
};

/** One tab of a queue, cached under `[...key, status]`. */
export function reportsQuery<R>(
  key: readonly unknown[],
  list: (status: DmReportStatusFilter, cursor: string | null) => Promise<Page<R>>,
  status: DmReportStatusFilter,
) {
  return {
    queryKey: [...key, status] as const,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }: { pageParam: string | null }) => list(status, pageParam),
    getNextPageParam: (last: Page<R>) => (last.hasMore ? last.nextCursor : undefined),
  };
}

/** One tab of a group's DM reports — shared with the page, which waits for the first (`SpamBody`). */
export function dmReportsQuery(groupSlug: string, status: DmReportStatusFilter) {
  return reportsQuery(
    ["v1", "dm-reports", groupSlug],
    (s, cursor) => getDmReports(groupSlug, { status: s, cursor }),
    status,
  );
}

/**
 * Where a queue's reports come from and go: a group's (below), or Theta's
 * staff's on `/admin/reports` (OSO-1341). One list, so the two queues read
 * and close a report the same way.
 */
export interface DmReportSource<R extends ClosableReport> {
  /** Every tab's cache key starts with this; a verdict reads them all again. */
  queryKey: readonly unknown[];
  list: (status: DmReportStatusFilter, cursor: string | null) => Promise<Page<R>>;
  resolve: (reportId: number, body: { status: "handled" | "dismissed"; note?: string }) => Promise<unknown>;
  /** What else holds the count, read again after a verdict. */
  onResolved?: () => void;
  pendingTotal: number;
  /** The row's own actions, after "Markér som behandlet" and "Afvis". */
  actions?: (report: R) => ReactNode;
}

/**
 * Spam reports filed to this group's admins.
 *
 * Deliberately NOT modelled on ModerationQueue: there is no rendered HTML, no
 * "Vis i kontekst" link and no hide/delete action. A group admin has no power
 * over a private message, and the payload carries no handle into the
 * conversation — only the frozen plaintext snapshot of what the reported person
 * sent. Sanctioning the account happens through the member list.
 *
 * The group is addressed by SLUG here (D8 — the slug is an address, not
 * something to resolve first), and the pending count comes from the group
 * document's `pendingCounts`, which is where §1.3 put it when it took
 * `meta.pending_total` off the collection.
 */
export function DmReportQueue({ groupSlug }: { groupSlug: string }) {
  const t = useT(m);
  const locale = useLocale();
  const queryClient = useQueryClient();
  const { data: group } = useV1Group(groupSlug);
  return (
    <DmReportList
      source={{
        queryKey: ["v1", "dm-reports", groupSlug],
        list: (status, cursor) => getDmReports(groupSlug, { status, cursor }),
        resolve: (reportId, body) => resolveDmReport(groupSlug, reportId, body),
        // The tab's count and the sidebar's badge live on the group document
        // now, so it has to be re-read when a report leaves the queue —
        // whichever spelling of the ref it is cached under (OSO-432).
        onResolved: () => invalidateGroupDocuments(queryClient),
        pendingTotal: group?.pendingCounts?.spamReports ?? 0,
        // A deleted account (OSO-1614) is no member to look up.
        actions: (report) => report.reportedUser && (
          <Link
            href={`/grupper/${groupSlug}/admin/medlemmer?search=${encodeURIComponent(
              personNameIn(locale)(report.reportedUser)
            )}`}
            className="px-3 py-1.5 text-xs text-primary rounded-lg hover:bg-violet-50 dark:hover:bg-violet-950 font-medium transition-colors"
          >
            {t.seeMember}
          </Link>
        ),
      }}
    />
  );
}

export function DmReportList<R extends DmReport>({
  source,
  label,
}: {
  source: DmReportSource<R>;
  /** A line under the headline: what the staff queue says an illegal-content report is (OSO-1594). */
  label?: (report: R) => ReactNode;
}) {
  const t = useT(m);
  const tm = useT(mm);
  const deleted = useT(dms).deletedPerson;
  const locale = useLocale();
  // A report outlives the accounts it names (OSO-1614): null is a deleted one.
  const nameOf = (user: UserSummary | null) => (user ? personNameIn(locale)(user) : deleted);
  return (
    <ReportList<R>
      source={source}
      emptyText={t.noReportsYet}
      buttonNames={(report) => ({
        handle: t.markHandledOf(nameOf(report.reportedUser)),
        dismiss: t.dismissReportOf(nameOf(report.reportedUser)),
      })}
      leading={(report) => (
        <Avatar url={report.reportedUser?.avatar.medium} name={nameOf(report.reportedUser)} />
      )}
      head={(report) => {
        const reportedName = nameOf(report.reportedUser);
        return (
          <>
            <ReportHeadline status={report.status}>
              {t.reported(nameOf(report.reportedBy), reportedName)}
            </ReportHeadline>
            <p className="text-xs text-subtle-foreground mt-1">
              {t.reportedAt(<TimeAgo date={report.createdAt} />)}
            </p>
            {label?.(report)}

            {report.reason && (
              <p className="text-sm italic text-muted-foreground mt-2">
                {report.reason}
              </p>
            )}

            {report.messages.length > 0 && (
              <div className="mt-3 space-y-2 bg-surface-2/50 rounded-lg p-3">
                {report.messages.map((message, i) => (
                  <blockquote
                    key={`${report.id}-${i}`}
                    className="text-sm text-foreground whitespace-pre-wrap break-words"
                  >
                    {message.text}
                    {/* What each picture was said to show (OSO-1339), frozen with the words. */}
                    {/* `?? []`: a server from before the field (a rolling deploy). */}
                    {(message.pictureDescriptions ?? []).map((words, k) => (
                      <span key={k} className="block text-xs text-muted-foreground mt-1">
                        <span className="font-medium text-foreground">{tm.pictureDescription(k + 1)}</span> {words}
                      </span>
                    ))}
                    <span className="block text-xs text-subtle-foreground mt-0.5">
                      <TimeAgo date={message.createdAt} />
                    </span>
                  </blockquote>
                ))}
              </div>
            )}

            <p className="text-xs text-subtle-foreground mt-2">
              {t.onlyTheirMessages(reportedName)}
            </p>
          </>
        );
      }}
    />
  );
}

/** What every queue's report has: its state, who closed it and when, and whether it may be closed. */
export interface ClosableReport {
  id: number;
  status: "pending" | "handled" | "dismissed";
  handledBy: UserSummary | null;
  handledAt: string | null;
  note: string | null;
  can: { resolve: boolean };
}

/** Reports with the same `key`, in the list's order (newest first), one array each. */
export function foldCases<R>(reports: R[], key: (report: R) => string): R[][] {
  const cases = new Map<string, R[]>();
  for (const report of reports) {
    const k = key(report);
    const same = cases.get(k);
    if (same) same.push(report);
    else cases.set(k, [report]);
  }
  return [...cases.values()];
}

/** A report's first line, with its state beside it once it is closed. */
export function ReportHeadline({ status, children }: { status: ClosableReport["status"]; children: ReactNode }) {
  const t = useT(m);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-semibold text-sm text-foreground">{children}</span>
      {status !== "pending" && (
        <span className="rounded-full bg-muted px-2 py-0.5 text-[0.625rem] font-medium text-muted-foreground">
          {t[STATUS_LABEL[status]]}
        </span>
      )}
    </div>
  );
}

/**
 * A QUEUE OF REPORTS, WHATEVER IS REPORTED: the status tabs, the rows, "Markér
 * som behandlet" and "Afvis" with their note, and "Indlæs flere". A DM report
 * (above) and a group reported to Theta's team (OSO-1527, `/admin/reports`)
 * each draw their own `head`; closing one is the same everywhere.
 *
 * `caseOf` folds several reports into ONE CARD, newest leading: a person
 * reported to Theta's team by many (`/admin/reports`), where the server
 * closes every open report on them when the card's verdict is given on its
 * lead. `head` gets the lead and the rest.
 */
export function ReportList<R extends ClosableReport>({
  source,
  head,
  leading,
  emptyText,
  buttonNames,
  caseOf,
}: {
  source: DmReportSource<R>;
  head: (report: R, rest: R[]) => ReactNode;
  caseOf?: (report: R) => string;
  leading?: (report: R) => ReactNode;
  emptyText: string;
  /** What a screen reader hears on a row's two buttons: which report they close (OSO-1339). */
  buttonNames?: (report: R) => { handle: string; dismiss: string };
}) {
  const t = useT(m);
  const locale = useLocale();
  const [status, setStatus] = useState<DmReportStatusFilter>("pending");
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const { data, isLoading, isError, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useInfiniteQuery(reportsQuery(source.queryKey, source.list, status));
  // Nothing for a second, then the loader — up at least half a second once it is.
  const gate = useLoadGate(!isLoading);
  const pendingTotal = source.pendingTotal;

  const resolve = useMutation({
    mutationFn: (vars: {
      reportId: number;
      status: "handled" | "dismissed";
      note?: string;
    }) =>
      source.resolve(vars.reportId, {
        status: vars.status,
        note: vars.note,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: source.queryKey });
      source.onResolved?.();
    },
  });

  // The report being closed, while its note is asked for. Cancelling the
  // dialog leaves the report untouched.
  const [resolving, setResolving] = useState<{
    reportId: number;
    status: "handled" | "dismissed";
  } | null>(null);
  const [note, setNote] = useState("");

  function askResolve(reportId: number, next: "handled" | "dismissed") {
    setNote("");
    setError(null);
    setResolving({ reportId, status: next });
  }

  async function handleResolve() {
    if (!resolving) return;
    setError(null);
    try {
      await resolve.mutateAsync({
        reportId: resolving.reportId,
        status: resolving.status,
        note: note.trim() || undefined,
      });
      setResolving(null);
    } catch {
      // The dialog stays open with the note, so trying again is one click.
      setError(t.updateFailed);
    }
  }

  const reports = data?.pages.flatMap((page) => page.items) ?? [];
  const cases = caseOf ? foldCases(reports, caseOf) : reports.map((r) => [r]);

  return (
    <div>
      {/* Four tabs at phone width: never wrapped, the row scrolls instead. */}
      <div className="flex gap-1 px-2 sm:px-4 pt-3 border-b border-border overflow-x-auto">
        {TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            onClick={() => setStatus(tab.value)}
            className={`shrink-0 whitespace-nowrap px-3 sm:px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              status === tab.value
                ? "border-violet-600 text-primary"
                : `border-transparent ${UNCHOSEN_TAB} text-muted-foreground hover:text-gray-700 dark:hover:text-gray-300`
            }`}
          >
            {t[tab.label]}
            {tab.value === "pending" && pendingTotal > 0 ? ` (${pendingTotal})` : ""}
          </button>
        ))}
      </div>

      {/* Another tab on its way: under the tabs, in the card's own room. */}
      {!gate.show && <Loader fill={false} className="px-4" />}

      {isError && gate.show && (
        <div className="text-center text-destructive text-sm py-12">
          {t.loadFailed}
        </div>
      )}

      {gate.show && !isError && reports.length === 0 && (
        <div className={cn("text-center text-subtle-foreground text-sm py-12", gate.fade && "animate-arrive")}>
          {emptyText}
        </div>
      )}

      <div className={cn("divide-y divide-muted", gate.fade && "animate-arrive")}>
        {gate.show && cases.map(([report, ...rest]) => report && (
          <div key={report.id} className="p-4">
            <div className="flex items-start gap-3">
              {leading?.(report)}
              <div className="flex-1 min-w-0">
                {head(report, rest)}

                {report.handledBy && (
                  <p className="text-xs text-subtle-foreground mt-1">
                    {t.handledBy(
                      personNameIn(locale)(report.handledBy),
                      report.handledAt ? <TimeAgo date={report.handledAt} /> : null,
                    )}
                    {report.note ? `: ${report.note}` : ""}
                  </p>
                )}

                <div className="flex flex-wrap gap-2 mt-3">
                  {/* `can.resolve` is false for a report that is already
                      closed — a second PATCH is a 409, and it would
                      overwrite who closed the case, when, and their note. */}
                  {report.can.resolve && (
                    <>
                      <button
                        type="button"
                        onClick={() => askResolve(report.id, "handled")}
                        aria-label={buttonNames?.(report).handle}
                        disabled={resolve.isPending}
                        className={`px-3 py-1.5 text-xs ${SUCCESS_BUTTON} rounded-lg font-medium transition-colors disabled:opacity-50`}
                      >
                        {t.markHandled}
                      </button>
                      <button
                        type="button"
                        onClick={() => askResolve(report.id, "dismissed")}
                        aria-label={buttonNames?.(report).dismiss}
                        disabled={resolve.isPending}
                        className="px-3 py-1.5 text-xs bg-muted text-foreground rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 font-medium transition-colors disabled:opacity-50"
                      >
                        {t.dismissReport}
                      </button>
                    </>
                  )}
                  {source.actions?.(report)}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {hasNextPage && (
        <div className="p-4 text-center">
          <button
            type="button"
            onClick={() => fetchNextPage()}
            disabled={isFetchingNextPage}
            className="px-4 py-2 text-sm font-medium text-foreground bg-muted rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
          >
            {isFetchingNextPage ? t.loading : t.loadMore}
          </button>
        </div>
      )}

      <ConfirmDialog
        open={resolving !== null}
        title={resolving?.status === "dismissed" ? t.dismissReport : t.markHandled}
        description={resolving?.status === "dismissed" ? t.noteDismissed : t.noteHandled}
        confirmLabel={resolving?.status === "dismissed" ? t.dismissReport : t.markHandled}
        variant="primary"
        pending={resolve.isPending}
        onConfirm={handleResolve}
        onCancel={() => setResolving(null)}
      >
        <Textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          aria-label={resolving?.status === "dismissed" ? t.noteDismissed : t.noteHandled}
          rows={3}
          autoFocus
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
