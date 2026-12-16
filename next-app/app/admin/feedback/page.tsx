"use client";

import { useState } from "react";
import { isThetaError } from "@theta/api-client";
import { useMe } from "@/lib/hooks/useCurrentUser";
import {
  useAdminFeedbacks,
  useAdminFeedbackCounts,
  useUpdateFeedbackStatus,
  useCreateLinearIssue,
  useTranscribeFeedback,
  useReplyToFeedback,
  useSyncLinearFeedbacks,
  useDismissFixReply,
  useLinkLinearIssue,
  type AdminFeedback,
  type FeedbackStatus,
  type FeedbackFilter,
} from "@/lib/hooks/useAdminFeedbacks";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { useTitle } from "@/lib/hooks/useTitle";
import { Avatar } from "@/components/ui/Avatar";
import { Input } from "@/components/ui/Input";
import { Card } from "@/components/ui/Card";
import { FeedbackLogLoading } from "@/components/AdminSection";
import { Loader, LoadGate } from "@/components/ui/Loading";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/adminFeedback";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { SUCCESS_BUTTON } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";

type T = (typeof m)["da"];

const FILTERS = [
  { value: "all", label: "filterAll" },
  { value: "open", label: "filterOpen" },
  // Fixed in Linear, sender not told yet — a slice of "Løste", not a status.
  { value: "fixed", label: "filterFixed" },
  { value: "solved", label: "filterSolved" },
  { value: "ignored", label: "filterIgnored" },
] as const satisfies readonly { value: FeedbackFilter; label: keyof T }[];

export default function AdminFeedbackPage() {
  const t = useT(m);
  useTitle(t.title);
  const { data: me, isLoading: userLoading } = useMe();
  // Open first: the page is a triage queue, and what is waiting is the job.
  const [filter, setFilter] = useState<FeedbackFilter>("open");
  const [noLinearOnly, setNoLinearOnly] = useState(false);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search);
  const query = useAdminFeedbacks(filter, noLinearOnly, debouncedSearch);
  // The tabs' numbers, under the same two narrowing filters as the list —
  // never `status`, which is the axis they face. See `useAdminFeedbackCounts`.
  const counts = useAdminFeedbackCounts(noLinearOnly, debouncedSearch);
  const syncLinear = useSyncLinearFeedbacks();

  /**
   * CURSOR PAGES, NOT NUMBERED ONES (§1.3). `?page=`, `total` and `per_page`
   * are gone from the contract, so "3 / 12" and its Forrige/Næste buttons had
   * nothing left to compute; the queue scrolls.
   */
  const items = query.data ? query.data.pages.flatMap((p) => p.items) : [];
  const sentinelRef = useInfiniteScrollRef(
    query.hasNextPage,
    query.isFetchingNextPage,
    query.fetchNextPage,
  );

  // Before anything is known: the page's heading and the loader (`AdminSection`).
  if (userLoading) return <FeedbackLogLoading />;
  // The server's own predicate, not `user.admin` re-derived on the client.
  if (!me?.can.administerSite) {
    return (
      <div className="min-h-screen bg-ground flex items-center justify-center">
        <p className="text-muted-foreground">{t.noAccess}</p>
      </div>
    );
  }

  // The frame and the menu (Dashboard, Feedback log) are the layout's.
  return (
    <div className="max-w-3xl space-y-6">
        <h2 className={`text-2xl font-bold text-foreground ${PHONE_HIDDEN_TITLE}`}>{t.heading}</h2>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label={t.searchLabel}
            placeholder={t.searchPlaceholder}
            className="w-full sm:w-64 px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground placeholder-gray-400"
          />
          <button
            onClick={() => syncLinear.mutate()}
            disabled={syncLinear.isPending}
            title={t.syncHint}
            className="px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors"
          >
            {syncLinear.isPending ? t.syncing : t.sync}
          </button>
        </div>

        {/* ONE UNREADABLE LINEAR ISSUE IS SKIPPED, NOT FATAL, so a partial
            failure and a clean run are otherwise the same 200. The skipped
            count is the only thing that tells them apart, and it is reported
            here rather than swallowed into a success line. */}
        {syncLinear.isSuccess && (
          <p className={syncLinear.data.skipped > 0 ? "rounded-lg px-3 py-2 text-xs bg-warning-muted text-warning-muted-foreground" : "text-xs text-muted-foreground"}>
            {t.syncResult(
              syncLinear.data.checked,
              syncLinear.data.moved.length,
              syncLinear.data.skipped,
            )}
          </p>
        )}
        {syncLinear.isError && (
          <p className="text-xs text-destructive">
            {t.syncFailed}
          </p>
        )}

        {/* THE COUNTS ARE A RESOURCE, NOT A `total` (OSO-433). `counts{}` on
            the collection is what §1.3 forbids — it rode page 1 and disagreed
            with itself from page 2 — so the numbers come from
            `GET /admin/feedbacks/counts`, which applies the SAME search and
            Linear filters as the list. Counting `items` here instead would
            count one cursor page and call it the backlog.

            A number appears only once it has been read: a placeholder 0 on a
            queue with work in it is a wrong answer, and this whole ticket is
            about a screen that could not say how much was waiting. */}
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => {
            const active = filter === f.value;
            const count = counts.data?.[f.value === "fixed" ? "awaitingFixReply" : f.value];
            return (
              <button
                key={f.value}
                onClick={() => setFilter(f.value)}
                aria-pressed={active}
                className={`px-3 py-1.5 text-sm rounded-lg border transition-colors ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-surface text-foreground hover:bg-surface-2"
                }`}
              >
                {t[f.label]}
                {/* A REAL SPACE, not only the margin below: the margin is
                    invisible to the accessible name, and "Ignorerede1" is
                    what a screen reader would otherwise read out. */}
                {count !== undefined && " "}
                {count !== undefined && (
                  <span
                    className={`ml-1.5 tabular-nums ${
                      active ? "text-primary-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}

          <button
            onClick={() => setNoLinearOnly((v) => !v)}
            aria-pressed={noLinearOnly}
            className={`px-3 py-1.5 text-sm rounded-lg border transition-colors ${
              noLinearOnly
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-surface text-foreground hover:bg-surface-2"
            }`}
          >
            {t.notInLinear}
          </button>
        </div>

        {/* The items fade in when they came after a wait — a filter's own
            wait too (2026-10-23). */}
        <LoadGate ready={!query.isLoading}>
          {() =>
            items.length === 0 ? (
              <Card className="p-8 text-center">
                <p className="text-subtle-foreground">
                  {filter === "all" ? t.emptyAll : filter === "fixed" ? t.emptyFixed : t.emptyFilter}
                </p>
              </Card>
            ) : (
              <div className="space-y-2">
                {items.map((item) => (
                  <FeedbackCard key={item.id} item={item} />
                ))}
              </div>
            )
          }
        </LoadGate>

        <div ref={sentinelRef} className="h-8" />
        {query.isFetchingNextPage && <Loader fill={false} label={t.loadingMore} className="py-4" />}
    </div>
  );
}

const STATUS_BADGE: Record<FeedbackStatus, { label: "statusOpen" | "statusSolved" | "statusIgnored"; className: string }> = {
  open: {
    label: "statusOpen",
    className: "bg-blue-100 text-blue-900 dark:bg-blue-900/40 dark:text-blue-200",
  },
  solved: {
    label: "statusSolved",
    className: "bg-success-muted text-success-muted-foreground",
  },
  ignored: {
    label: "statusIgnored",
    className: "bg-muted text-subtle-foreground",
  },
};

/**
 * Who sent it. `username` IS GONE FROM THE WIRE (O-21/O-22) — the display name
 * is what a person is shown as, and an anonymised or erased submitter has no
 * `submittedBy` row at all rather than a placeholder handle.
 */
function submitterName(item: AdminFeedback, t: T): string {
  return item.submittedBy?.name || t.unknownUser;
}

// One line describing a feedback item, for the collapsed row.
function summarize(item: AdminFeedback, t: T) {
  const who = submitterName(item, t);
  const text = item.message?.trim() || item.transcript?.trim();
  if (text) return `${who}: ${text}`;
  if (item.voiceUrl) return t.summaryVoice(who);
  if (item.imageUrls.length > 0) {
    return t.summaryImages(who, item.imageUrls.length);
  }
  return who;
}

function FeedbackCard({ item }: { item: AdminFeedback }) {
  const t = useT(m);
  const locale = useLocale();
  const displayName = submitterName(item, t);
  const date = new Date(item.createdAt).toLocaleString(INTL_TAG[locale], {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const updateStatus = useUpdateFeedbackStatus();
  const createIssue = useCreateLinearIssue();
  const transcribe = useTranscribeFeedback();
  const dismissFixReply = useDismissFixReply();
  // `draft` = the reply form opened from the "fixed" banner, pre-filled.
  const [replyOpen, setReplyOpen] = useState<false | "blank" | "draft">(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const status = item.status ?? "open";
  const badge = STATUS_BADGE[status] ?? STATUS_BADGE.open;
  // A fixed row nobody has answered is still work: it is not dimmed or folded.
  const dimmed = status !== "open" && !item.awaitingFixReply;
  const dateOf = (iso: string) =>
    new Date(iso).toLocaleDateString(INTL_TAG[locale], {
      day: "numeric",
      month: "long",
      year: "numeric",
    });

  // Handled feedback — solved or ignored — collapses to a single thin line so
  // the list stays about what still needs attention.
  if (dimmed && !expanded) {
    return (
      <button
        onClick={() => setExpanded(true)}
        className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-800 bg-white/60 dark:bg-gray-900/50 text-left hover:bg-surface transition-colors"
      >
        <span
          className={`text-xs shrink-0 ${status === "solved" ? "text-success-muted-foreground" : "text-subtle-foreground"}`}
        >
          {status === "solved" ? "✓" : "✕"}
        </span>
        <span className="text-xs text-muted-foreground truncate flex-1">
          {summarize(item, t)}
        </span>
        {item.linearIssueIdentifier && (
          <span className="text-[0.6875rem] text-primary shrink-0">
            {item.linearIssueIdentifier}
          </span>
        )}
        <span className="text-[0.6875rem] text-subtle-foreground shrink-0">
          {new Date(item.createdAt).toLocaleDateString(INTL_TAG[locale], { day: "numeric", month: "short" })}
        </span>
      </button>
    );
  }

  return (
    <Card className={`p-5 space-y-4 ${dimmed ? "opacity-60" : ""}`}>
      <div className="flex items-center gap-3">
        <Avatar url={item.submittedBy?.avatar.small} name={displayName} size="md" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-foreground">{displayName}</p>
          <p className="text-xs text-subtle-foreground">
            {item.submittedBy ? `#${item.submittedBy.id} · ` : ""}{date}
          </p>
          {item.clientInfo && (
            <p className="text-xs text-subtle-foreground break-words">{t.device(item.clientInfo)}</p>
          )}
        </div>
        <span className={`px-2 py-0.5 rounded-full text-xs font-medium shrink-0 ${badge.className}`}>
          {t[badge.label]}
        </span>
        {dimmed && (
          <button
            onClick={() => setExpanded(false)}
            title={t.collapse}
            className="text-xs text-subtle-foreground hover:text-foreground shrink-0 px-1"
          >
            ▲
          </button>
        )}
      </div>

      {/* FIXED, NOT YET TOLD: the issue was completed in Linear and nobody
          has answered since. The draft is the server's, in the SENDER's
          language; it opens in the reply form to be read and edited. */}
      {item.awaitingFixReply && (
        <div className="rounded-lg border border-havgroen-200 dark:border-havgroen-800 bg-success-muted p-3 space-y-2">
          <p className="text-sm text-success-muted-foreground">
            {t.fixedBanner(item.fixedAt ? dateOf(item.fixedAt) : "")}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setReplyOpen("draft")}
              disabled={!item.can.reply}
              title={item.submittedByEmail ? t.emailTo(item.submittedByEmail) : t.noEmail}
              className={`px-3 py-1.5 text-sm rounded-lg ${SUCCESS_BUTTON} disabled:opacity-50 transition-colors`}
            >
              {t.writeFixReply}
            </button>
            <button
              onClick={() => dismissFixReply.mutate({ id: item.id, dismissed: true })}
              disabled={dismissFixReply.isPending || !item.can.setStatus}
              className="px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors"
            >
              {t.dismissFixReply}
            </button>
          </div>
        </div>
      )}

      {item.message && (
        <p className="text-sm text-foreground whitespace-pre-wrap">{item.message}</p>
      )}

      {item.voiceUrl && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-subtle-foreground">{t.voiceMessage}</p>
            <button
              onClick={() => transcribe.mutate(item.id)}
              disabled={transcribe.isPending || !item.can.transcribe}
              className="px-2.5 py-1 text-xs rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors"
            >
              {transcribe.isPending
                ? t.transcribing
                : item.transcribedAt
                  ? t.transcribeAgain
                  : t.transcribe}
            </button>
          </div>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption -- a voice note has no caption track; the Transcribe button below gives its text */}
          <audio controls src={item.voiceUrl} className="w-full" />
          {/* THREE UPSTREAMS, AND THE CODE SAYS WHICH ONE GAVE WAY — the
              upload store, ffmpeg, or the transcriber. One opaque sentence for
              all three is not something a staff user can act on. */}
          {transcribe.isError && (
            <p className="text-xs text-destructive">{transcribeError(transcribe.error, t)}</p>
          )}
          {item.transcribedAt &&
            (item.transcript ? (
              <p className="text-sm text-foreground whitespace-pre-wrap bg-surface-2/50 rounded-lg p-3">
                {item.transcript}
              </p>
            ) : (
              <p className="text-xs text-subtle-foreground italic">{t.noSpeech}</p>
            ))}
        </div>
      )}

      {item.imageUrls.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-subtle-foreground">{t.images(item.imageUrls.length)}</p>
          <div className="flex flex-wrap gap-2">
            {item.imageUrls.map((url, i) => (
              <a key={i} href={url} target="_blank" rel="noopener noreferrer">
                <img
                  src={url}
                  alt={t.imageAlt(i + 1)}
                  className="max-h-48 rounded-lg border border-border object-cover"
                />
              </a>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
        {item.status !== "solved" && item.can.setStatus && (
          <button
            onClick={() => updateStatus.mutate({ id: item.id, status: "solved" })}
            aria-label={t.markSolvedFor(displayName)}
            disabled={updateStatus.isPending}
            className={`px-3 py-1.5 text-sm rounded-lg ${SUCCESS_BUTTON} disabled:opacity-50 transition-colors`}
          >
            {t.markSolved}
          </button>
        )}
        {item.status !== "ignored" && item.can.setStatus && (
          <button
            onClick={() => updateStatus.mutate({ id: item.id, status: "ignored" })}
            aria-label={t.ignoreFor(displayName)}
            disabled={updateStatus.isPending}
            className="px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors"
          >
            {t.ignore}
          </button>
        )}
        {item.status !== "open" && item.can.setStatus && (
          <button
            onClick={() => updateStatus.mutate({ id: item.id, status: "open" })}
            aria-label={t.reopenFor(displayName)}
            disabled={updateStatus.isPending}
            className="px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors"
          >
            {t.reopen}
          </button>
        )}
        {/* `can.reply` is the route's own predicate — it is false when the
            submitter has no address and when the mail kill switch is off, both
            of which used to be a 422 discovered after clicking Send. */}
        <button
          onClick={() => setReplyOpen((o) => (o ? false : "blank"))}
          disabled={!item.can.reply}
          title={item.submittedByEmail ? t.emailTo(item.submittedByEmail) : t.noEmail}
          className="px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 disabled:opacity-40 transition-colors"
        >
          {item.repliedAt ? t.replyAgain : t.replyByEmail}
        </button>

        <div className="ml-auto flex items-center gap-2">
          {item.linearIssueUrl ? (
            <a
              href={item.linearIssueUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 text-sm rounded-lg bg-violet-50 dark:bg-violet-900/30 text-primary-muted-foreground hover:bg-violet-100 dark:hover:bg-violet-900/50 transition-colors"
            >
              Linear · {item.linearIssueIdentifier ?? t.openIssue} ↗{/* i18n-ignore: the product name */}
            </a>
          ) : (
            <>
              {/* A second report of a known bug joins the existing issue, so
                  everybody who reported it is answered when it is fixed. */}
              <button
                onClick={() => setLinkOpen((o) => !o)}
                disabled={!item.can.linkLinearIssue}
                aria-expanded={linkOpen}
                className="px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors"
              >
                {t.linkIssue}
              </button>
              <button
                onClick={() => createIssue.mutate(item.id)}
                disabled={createIssue.isPending || !item.can.createLinearIssue}
                className={`px-3 py-1.5 text-sm rounded-lg bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
              >
                {createIssue.isPending ? t.creating : t.createIssue}
              </button>
            </>
          )}
        </div>
      </div>

      {createIssue.isError && (
        <p className="text-xs text-destructive">{linearError(createIssue.error, t)}</p>
      )}

      {linkOpen && !item.linearIssueUrl && (
        <LinkIssueForm item={item} onDone={() => setLinkOpen(false)} />
      )}

      {/* THE REPLY LOG, oldest first (drizzle/0132). "Sendt" means QUEUED,
          not delivered — `sentAt` says so on the wire. With a Linear issue,
          each reply says whether it is a comment there yet. */}
      {item.replies.length > 0 && !replyOpen && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-subtle-foreground">{t.repliesHeading(item.replies.length)}</p>
          {item.replies.map((r) => (
            <div key={r.id} className="rounded-lg bg-surface-2/50 p-3 space-y-1">
              <p className="text-xs text-subtle-foreground">
                {t.replySent(dateOf(r.sentAt), r.repliedBy?.name || null, r.subject || null)}
                {item.linearIssueUrl && (
                  <Badge tone={r.postedToLinear ? "primary" : "warning"} className="ml-2">
                    {r.postedToLinear ? t.postedToLinear : t.notPostedToLinear}
                  </Badge>
                )}
              </p>
              <p className="text-sm text-muted-foreground whitespace-pre-wrap">{r.body}</p>
            </div>
          ))}
        </div>
      )}

      {replyOpen && (
        <ReplyForm
          item={item}
          draft={replyOpen === "draft" ? item.fixReplyDraft : null}
          onDone={() => setReplyOpen(false)}
        />
      )}
    </Card>
  );
}

function ReplyForm({
  item,
  draft,
  onDone,
}: {
  item: AdminFeedback;
  /** The "it's fixed" draft, in the sender's language, to start from. */
  draft: { subject: string; body: string } | null;
  onDone: () => void;
}) {
  const reply = useReplyToFeedback();
  const t = useT(m);
  const [subject, setSubject] = useState(draft?.subject ?? item.replySubject ?? t.defaultSubject);
  const [body, setBody] = useState(draft?.body ?? "");

  const canSend = subject.trim().length > 0 && body.trim().length > 0 && !reply.isPending;

  return (
    <div className="rounded-lg border border-border p-3 space-y-3">
      {/* The reply goes FROM the Theta identity with the acting admin's own
          address as Reply-To — the server knows both, so the configured
          `reply_to` the legacy payload shipped is gone. */}
      <p className="text-xs text-subtle-foreground">
        {t.replyTo(submitterName(item, t), item.submittedByEmail ?? null)}
      </p>

      <Input
        type="text"
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
        aria-label={t.subject}
        placeholder={t.subject}
        className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-surface text-foreground placeholder-gray-400"
      />

      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={5}
        aria-label={t.messageLabel}
        placeholder={t.messagePlaceholder}
        className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-surface text-foreground placeholder-gray-400 resize-y"
      />

      <div className="flex items-center gap-2">
        <button
          onClick={() =>
            reply.mutate({ id: item.id, subject: subject.trim(), body: body.trim() }, { onSuccess: onDone })
          }
          disabled={!canSend}
          className={`px-3 py-1.5 text-sm rounded-lg bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
        >
          {reply.isPending ? t.sending : t.sendEmail}
        </button>
        <button
          onClick={onDone}
          className="px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 transition-colors"
        >
          {t.cancel}
        </button>
      </div>

      {reply.isError && (
        <p className="text-xs text-destructive">{replyError(reply.error, t)}</p>
      )}
    </div>
  );
}

/** `OSO-123` or the issue's URL; the server parses both. */
function LinkIssueForm({ item, onDone }: { item: AdminFeedback; onDone: () => void }) {
  const linkIssue = useLinkLinearIssue();
  const t = useT(m);
  const [issue, setIssue] = useState("");

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (issue.trim()) {
          linkIssue.mutate({ id: item.id, issue: issue.trim() }, { onSuccess: onDone });
        }
      }}
    >
      <Input
        type="text"
        value={issue}
        onChange={(e) => setIssue(e.target.value)}
        placeholder={t.linkPlaceholder}
        aria-label={t.linkIssue}
        className="flex-1 min-w-48 px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground placeholder-gray-400"
      />
      <button
        type="submit"
        disabled={!issue.trim() || linkIssue.isPending}
        className={`px-3 py-1.5 text-sm rounded-lg bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
      >
        {linkIssue.isPending ? t.linking : t.link}
      </button>
      <button
        type="button"
        onClick={onDone}
        className="px-3 py-1.5 text-sm rounded-lg border border-border bg-surface text-foreground hover:bg-surface-2 transition-colors"
      >
        {t.cancel}
      </button>
      {linkIssue.isError && (
        <p className="w-full text-xs text-destructive">{linkError(linkIssue.error, t)}</p>
      )}
    </form>
  );
}

/**
 * THE ERROR SENTENCES, KEYED ON THE PROBLEM CODE
 *
 * Never a string match on a message (§3.4): the vocabulary is closed, so each
 * of these narrows with `isThetaError` and falls back to one generic sentence
 * for a code this build has not heard of. What that buys is the difference
 * between "kunne ikke transskribere" and knowing WHICH of the three upstreams
 * failed — which is the difference between an admin retrying and an admin
 * filing a ticket.
 */
function transcribeError(error: unknown, t: T): string {
  if (isThetaError(error, "nothingToTranscribe")) return t.nothingToTranscribe;
  if (isThetaError(error, "integrationNotConfigured")) return t.transcriptionNotConfigured;
  if (isThetaError(error, "mediaUnreadable")) return t.mediaUnreadable;
  if (isThetaError(error, "audioTranscodeFailed")) return t.transcodeFailed;
  if (isThetaError(error, "transcriptionUnavailable")) return t.transcriptionUnavailable;
  return t.transcribeFailed;
}

function linearError(error: unknown, t: T): string {
  // Safe to retry, and it answers with the issue once the first request lands.
  if (isThetaError(error, "linearIssueInFlight")) return t.linearInFlight;
  if (isThetaError(error, "integrationNotConfigured")) return t.linearNotConfigured;
  if (isThetaError(error, "linearUnavailable")) return t.linearUnavailable;
  return t.linearFailed;
}

function linkError(error: unknown, t: T): string {
  // A bad or unknown issue is `validationFailed` on the `issue` field; one
  // already linked elsewhere is the generic `conflict`.
  if (isThetaError(error, "validationFailed")) return t.linkNotFound;
  if (isThetaError(error, "conflict")) return t.linkAlreadyLinked;
  if (isThetaError(error, "linearIssueInFlight")) return t.linearInFlight;
  if (isThetaError(error, "linearUnavailable")) return t.linearUnavailable;
  return t.linkFailed;
}

function replyError(error: unknown, t: T): string {
  if (isThetaError(error, "noRecipientAddress")) return t.noRecipientAddress;
  if (isThetaError(error, "emailDisabled")) return t.emailDisabled;
  return t.replyFailed;
}
