"use client";

import { useId, useState } from "react";
import { infiniteQueryOptions, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import {
  deleteFlaggedPost,
  dismissFlag,
  getHiddenPosts,
  getModerationQueue,
  hideFlaggedPost,
  type Flag,
  type FlagStatus,
  type HiddenPost,
} from "@/lib/api/moderation";
import { unhidePost } from "@/lib/api/posts";
import { groupPostsPrefix, invalidateGroupDocuments } from "@/lib/hooks/useGroupPage";
import { homeFeedKey } from "@/lib/hooks/useHomeFeed";
import { commentsKey } from "@/lib/hooks/useComments";
import { postKey } from "@/lib/hooks/useFeedItem";
import { eventPostsPrefix } from "@/lib/hooks/useEvents";
import { useGroupRules } from "@/lib/hooks/useGroupRules";
import type { GroupRule } from "@/lib/api/groupRules";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { errorText } from "@/lib/errors";
import { personNameIn } from "@/app/beskeder/participants";
import { FlagRuleSelect } from "./FlagRuleSelect";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { HiddenChip } from "./HiddenChip";
import { Avatar } from "./ui/Avatar";
import { TimeAgo } from "./TimeAgo";
import { Input } from "./ui/Input";
import { useSearchParams } from "next/navigation";
import { withModerationReturn, type ModerationReturn } from "@/lib/moderationReturn";
import { useLocale, useT } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/cModeration";
import common from "@/lib/i18n/messages/common";
import { BUTTON_EDGE, CHOSEN_FILL } from "@/components/ui/forcedColors";
import { Button, SUCCESS_BUTTON } from "@/components/ui/Button";
import { Loader, useLoadGate } from "./ui/Loading";
import type { Attachment } from "@theta/api-client";
import { mediaAttachments, readyAttachments } from "@/lib/attachments";
import { ImageLightbox, LightboxThumb } from "./ImageLightbox";
import { AttachedFiles } from "./AttachedFiles";
import mi from "@/lib/i18n/messages/cImage";
import people from "@/lib/i18n/messages/dms";
import { hasBody, stripCopyImages } from "@/lib/reportedBody";
import { unlinkHashtags } from "./PostHtml";
import { describable } from "@/lib/altText";
import { Notice } from "./ui/Notice";
import { useV1Member } from "@/lib/hooks/useMembers";
import { MemberActionMenu, MemberSanctionDialog, canSanction, type MemberAction } from "./MemberSanctions";

type T = (typeof m)["da"];

/**
 * THE MODERATION QUEUE, ON /api/v1 — §2.11
 *
 * THE VERDICTS ARE NAMED FOR WHAT THEY DO NOW. "Approve" meant "approve the
 * report" here and "approve the post" on the settings screen; the Danish
 * labels this queue already showed — Behold / Skjul / Slet — were the honest
 * ones, and the route names finally match them:
 *
 *     approve -> dismiss     the report is closed, the content STANDS
 *     reject  -> hide-post   the report is upheld, the content is hidden
 *     delete  -> delete-post the report is upheld, the content is removed
 *
 * In `approval_mode` "Behold" is what PUBLISHES a post that was held for
 * review, and the response says so through `content.post.isHidden`.
 *
 * THE FLAG EMBEDS WHAT WAS REPORTED as a discriminated union — a live post, a
 * live comment, or a REMOVED row whose attachments and reactions are no longer
 * readable. The old shape was one nullable `post` blob that could not tell a
 * comment from a post and rendered a deleted row as if it were still there.
 *
 * Cursor-paged, no `total`: the pending count has one home, on
 * `Group.pendingCounts.flags`, computed by the same rule this list uses.
 */
/** The "Ingen resultater" box, shared with the loading state so the two are
 *  the same height. */
const EMPTY_STATE_BOX = "text-center text-sm py-8";

const TABS = [
  { value: "pending", label: "statusPending" },
  { value: "dismissed", label: "statusKept" },
  { value: "post_hidden", label: "statusHidden" },
  { value: "post_deleted", label: "statusDeleted" },
  { value: "all", label: "all" },
] as const satisfies readonly { value: FlagStatus | "all"; label: keyof T }[];

/** The tab `?fane=` names, or Afventer. */
export function moderationTab(fane: string | null | undefined): FlagStatus | "all" {
  return TABS.find((t) => t.value === fane)?.value ?? "pending";
}

/**
 * One tab of the queue, as read here and by the page that waits for it
 * before drawing its parts together (`ModerationBody`).
 */
export function moderationQueueQuery(groupRef: string | number, statusFilter: FlagStatus | "all") {
  return infiniteQueryOptions({
    queryKey: ["v1", "moderation-queue", String(groupRef), statusFilter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => getModerationQueue(groupRef, statusFilter, pageParam),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    /**
     * A non-moderator gets 404 here, byte-identical to a group with no queue
     * (D7). That is a real answer; retrying it is retrying a correct response.
     * The shared predicate says the same thing about EVERY 4xx rather than
     * about the one code this call site happened to think of — see
     * `lib/hooks/queryRetry.ts`.
     */
    retry: retryUnlessRefused,
  });
}

/**
 * THE SKJULT TAB LISTS WHAT IS HIDDEN, NOT THE REPORTS THAT HID IT. A post a
 * moderator hid from its own ⋮ menu has no flag, so the `post_hidden` flags
 * never showed it. `GET /groups/{ref}/hidden-posts` lists every hide, however
 * it was made; the tab keeps its `?fane=post_hidden` name.
 *
 * The key sits under the queue's own prefix, so every verdict's invalidation
 * (a Skjul in the queue adds a row here) reaches it too.
 */
export function hiddenPostsQuery(groupRef: string | number) {
  return infiniteQueryOptions({
    queryKey: ["v1", "moderation-queue", String(groupRef), "hidden-posts"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => getHiddenPosts(groupRef, pageParam),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    // 404 for a non-moderator, as the queue (D7): a real answer.
    retry: retryUnlessRefused,
  });
}

export function ModerationQueue({ groupRef }: { groupRef: string | number }) {
  const t = useT(m);
  const tc = useT(common);
  const queryClient = useQueryClient();
  // THE TAB LIVES IN THE ADDRESS (`?fane=`), so "Tilbage til Indhold &
  // moderering" on a post opened from here comes back to the same tab.
  const initialTab = useSearchParams()?.get("fane");
  const [statusFilter, setStatusFilterState] = useState<FlagStatus | "all">(() => moderationTab(initialTab));
  const setStatusFilter = (tab: FlagStatus | "all") => {
    setStatusFilterState(tab);
    const url = new URL(window.location.href);
    if (tab === "pending") url.searchParams.delete("fane");
    else url.searchParams.set("fane", tab);
    window.history.replaceState(window.history.state, "", url);
  };
  const returnTo: ModerationReturn = {
    groupRef: String(groupRef),
    tab: statusFilter === "pending" ? null : statusFilter,
  };
  // Keyed by the CASE, not its newest report: a newer report arriving on a
  // refetch must not drop a note the moderator is typing.
  const [noteForCase, setNoteForCase] = useState<Record<string, string>>({});
  /** The delete verdict awaiting its "er du sikker?" — the app's own dialog,
   *  not `window.confirm` (OSO-663); the ratchet counts the difference. */
  const [confirmDelete, setConfirmDelete] = useState<{
    flagId: number;
    caseKey: string;
    ruleId: GroupRule["id"] | null;
  } | null>(null);
  // The group's numbered rules, for the picker. One bounded read shared with
  // the sidebar and the settings editor.
  const rules = useGroupRules(groupRef).data ?? [];

  const showHidden = statusFilter === "post_hidden";
  const flagQuery = useInfiniteQuery({
    ...moderationQueueQuery(groupRef, statusFilter),
    enabled: !showHidden,
  });
  const hiddenQuery = useInfiniteQuery({ ...hiddenPostsQuery(groupRef), enabled: showHidden });
  const query = showHidden ? hiddenQuery : flagQuery;
  // Nothing for a second, then the loader — up at least half a second once it is.
  const gate = useLoadGate(!query.isLoading);

  const sentinelRef = useInfiniteScrollRef(
    query.hasNextPage,
    query.isFetchingNextPage,
    query.fetchNextPage,
  );

  /**
   * Every verdict answers with the UPDATED FLAG, so the row is written through
   * rather than guessed at; the list is invalidated because a resolved flag
   * belongs under a different tab. `groupPendingCounts` moves with it — the
   * badge lives on the group document now, not on a `meta.total` here.
   */
  function useVerdict(
    run: (
      flagId: number,
      note?: string,
      ruleId?: GroupRule["id"] | null,
    ) => Promise<Flag>,
  ) {
    return useMutation({
      mutationFn: ({
        flagId,
        note,
        ruleId,
      }: {
        flagId: number;
        caseKey: string;
        note?: string;
        ruleId?: GroupRule["id"] | null;
      }) => run(flagId, note, ruleId),
      onSuccess: (_flag, variables) => {
        // ON SUCCESS ONLY: clearing at click time wiped the moderator's note
        // and rule choice before the request settled, so a 422 (the cited
        // rule was deleted meanwhile) lost both with no way to retry.
        clearNote(variables.caseKey);
        queryClient.invalidateQueries({ queryKey: ["v1", "moderation-queue", String(groupRef)] });
        // The badge lives on the group document, and `groupRef` is
        // `string | number` — so this drops every cached spelling of it
        // rather than the one this call site happens to hold (OSO-432).
        invalidateGroupDocuments(queryClient);
      },
    });
  }

  const keep = useVerdict(dismissFlag);
  const hide = useVerdict(hideFlaggedPost);
  const remove = useVerdict(deleteFlaggedPost);

  /**
   * "Vis igen" on the Skjult tab: the same `unhidePost` the post's own ⋮ menu
   * calls, and the same feeds invalidated after it (`useContentModeration`'s
   * callers), plus this list, which the row then leaves.
   */
  const unhide = useMutation({
    mutationFn: (row: HiddenPost) => unhidePost(row.id),
    onSuccess: (_post, row) => {
      queryClient.invalidateQueries({ queryKey: ["v1", "moderation-queue", String(groupRef)] });
      queryClient.invalidateQueries({ queryKey: groupPostsPrefix });
      queryClient.invalidateQueries({ queryKey: homeFeedKey });
      queryClient.invalidateQueries({ queryKey: eventPostsPrefix });
      queryClient.invalidateQueries({ queryKey: postKey(row.id) });
      if (row.content?.state === "comment") {
        const rootId = row.content.comment.rootPostId;
        queryClient.invalidateQueries({ queryKey: commentsKey(rootId) });
        queryClient.invalidateQueries({ queryKey: postKey(rootId) });
      }
    },
    // A 409 or 404 means another moderator got there first: re-read the list,
    // so the row with a button that can only fail goes away.
    onError: (error) => {
      if (isThetaError(error)) {
        queryClient.invalidateQueries({ queryKey: ["v1", "moderation-queue", String(groupRef)] });
      }
    },
  });

  const flags = flagQuery.data ? flagQuery.data.pages.flatMap((p) => p.items) : [];
  const cases = groupFlags(flags);
  const hiddenPosts = hiddenQuery.data ? hiddenQuery.data.pages.flatMap((p) => p.items) : [];
  const rowCount = showHidden ? hiddenPosts.length : flags.length;
  const isPending = keep.isPending || hide.isPending || remove.isPending;
  // A 409 from unhide is not "somebody else handled the report", so it is
  // not one of the `conflict` arms below: it gets the plain error line.
  const verdictError = keep.error ?? hide.error ?? remove.error ?? unhide.error;
  const conflict =
    isThetaError(keep.error, "conflict") ||
    isThetaError(hide.error, "conflict") ||
    isThetaError(remove.error, "conflict");

  function clearNote(caseKey: string) {
    setNoteForCase((prev) => {
      const next = { ...prev };
      delete next[caseKey];
      return next;
    });
  }

  return (
    <div className="p-4 space-y-4">
      {/* Grounds are thrown away in Windows high contrast: there the row gets
          an edge and the chosen filter the system's selection colours. */}
      {/* Wraps onto a second line rather than past the card: long words (Greenlandic) or a
          reader's own letter and word spacing (WCAG 1.4.12) don't fit a phone's width. */}
      <div className="flex flex-wrap gap-1 bg-muted rounded-lg p-1 forced-colors:border forced-colors:border-[color:CanvasText]">
        {TABS.map((tab) => (
          <button
            key={tab.value}
            onClick={() => setStatusFilter(tab.value)}
            aria-pressed={statusFilter === tab.value}
            className={`flex-1 text-xs font-medium px-3 py-1.5 rounded-md transition-colors ${
              statusFilter === tab.value
                ? `bg-white dark:bg-gray-700 text-foreground shadow-sm ${CHOSEN_FILL}`
                : "text-muted-foreground hover:text-gray-700 dark:hover:text-gray-300"
            }`}
          >
            {t[tab.label]}
          </button>
        ))}
      </div>

      {/* A flag that is no longer pending is `409` — somebody else got there
          first. Saying so beats a silent no-op. */}
      {conflict && (
        <Notice tone="warning" className="text-xs">
          {t.alreadyHandled}
        </Notice>
      )}

      {/* Every OTHER failed verdict — a cited rule deleted since the queue
          loaded (422), a dropped connection — used to vanish: nothing was
          hidden, the flag stayed pending, and the moderator got no signal. */}
      {verdictError && !conflict && (
        <p className="text-xs text-destructive-muted-foreground">
          {errorText(verdictError, t.actionFailed)}
        </p>
      )}

      {/**
        * A FAILED READ IS NOT AN EMPTY QUEUE, and until this arm existed it
        * rendered as one. `flags` is `[]` whether the read succeeded with
        * nothing or failed, and only `isLoading` and `flags.length === 0` were
        * consulted — so a 502 (or a dropped connection, or the retry budget
        * running out) told a moderator "Ingen indhold afventer gennemgang"
        * while the sidebar badge beside it, drawn from the already-cached group
        * document, said three were waiting. The reasonable conclusion is that
        * another moderator cleared them, and the tab gets closed.
        *
        * It comes BEFORE the empty check for that reason: "we could not ask"
        * and "we asked and there is nothing" are different sentences, and only
        * one of them is an invitation to stop looking.
        */}
      {/* THE TABS STAY; ONLY THE LIST WAITS. This used to return a bare
          "Indlæser..." in place of the whole queue — tabs included — so the
          tab bar vanished and the page jumped on every first visit to a tab. */}
      {!gate.show ? (
        // Nothing for a second, then the loader — up at least half a second; the tab's content (or
        // "Ingen resultater") fades in when it arrives. In the card's own room.
        <Loader fill={false} />
      ) : query.isError ? (
        <div className="text-center text-sm py-8 space-y-2">
          <p className="text-destructive-muted-foreground">
            {showHidden ? t.hiddenLoadFailed : t.queueLoadFailed}
          </p>
          <button
            onClick={() => void query.refetch()}
            className="text-xs text-primary hover:underline font-medium"
          >
            {tc.tryAgain}
          </button>
        </div>
      ) : rowCount === 0 ? (
        <div key={statusFilter} className={`${EMPTY_STATE_BOX} text-subtle-foreground animate-arrive`}>
          {statusFilter === "pending"
            ? t.nothingPending
            : showHidden
              ? t.noHiddenPosts
              : t.noResults}
        </div>
      ) : showHidden ? (
        <div key={statusFilter} className="space-y-3 animate-arrive">
          {hiddenPosts.map((row) => (
            <HiddenPostCard
              key={row.id}
              row={row}
              onUnhide={() => unhide.mutate(row)}
              isPending={unhide.isPending && unhide.variables?.id === row.id}
              returnTo={returnTo}
            />
          ))}
        </div>
      ) : (
        // Fades in, per tab, so a tab's content arrives rather than snaps in.
        <div key={statusFilter} className="space-y-3 animate-arrive">
          {cases.map(({ key, reports }) => {
            const flag = reports[0]!;
            return (
              <FlagCard
                key={key}
                reports={reports}
                rules={rules}
                note={noteForCase[key] ?? ""}
                onNoteChange={(val) => setNoteForCase((prev) => ({ ...prev, [key]: val }))}
                onKeep={() => {
                  keep.mutate({ flagId: flag.id, caseKey: key, note: noteForCase[key] });
                }}
                onHide={(ruleId) => {
                  hide.mutate({ flagId: flag.id, caseKey: key, note: noteForCase[key], ruleId });
                }}
                onDelete={(ruleId) => {
                  setConfirmDelete({ flagId: flag.id, caseKey: key, ruleId: ruleId ?? null });
                }}
                isPending={isPending}
                returnTo={returnTo}
              />
            );
          })}
        </div>
      )}

      <div ref={sentinelRef} className="h-1" />
      {query.isFetchingNextPage && <Loader fill={false} label={t.loadingMore} className="py-4" />}

      <ConfirmDialog
        open={confirmDelete !== null}
        title={t.deletePostTitle}
        description={t.deletePostBody}
        confirmLabel={tc.delete}
        onConfirm={() => {
          if (!confirmDelete) return;
          remove.mutate({
            flagId: confirmDelete.flagId,
            caseKey: confirmDelete.caseKey,
            note: noteForCase[confirmDelete.caseKey],
            ruleId: confirmDelete.ruleId,
          });
          setConfirmDelete(null);
        }}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}

/**
 * WHERE "VIS I KONTEKST" GOES — and why it is NOT `content.permalink`
 *
 * The serializer sets every embedded row's `permalink` to this queue's own url
 * plus `#anmeldelse-{flagId}` (`queuePermalink`, and `api-v1-moderation.test`
 * pins the string). That is deliberate and it is an ANCHOR: `PostCard`'s
 * `permalink` means "where this card lives", and for a card living in the
 * queue the answer is the queue — a link that navigates a moderator out of it
 * loses their place. `FlagCard` renders the matching `id=` below, so the
 * server's deep links land.
 *
 * It is therefore the wrong href for a link labelled "see this in context",
 * which is the opposite request: take me to the content, in its thread.
 * Rendering the anchor there gave a same-document fragment navigation to an id
 * that did not exist, so the moderator's only route from a flagged comment —
 * shown here as bare `bodyHtml` in a `max-h-40` box, with no thread around it
 * — to the words around it did nothing at all.
 *
 * NOTHING IS RESOLVED TO BUILD IT. The embedded row already carries its
 * `group` and its ids, which is exactly what C13 put there: a comment names
 * the `rootPostId` it hangs under (a comment has no page of its own — C4
 * removed `post_number`), and `#kommentar-{id}` is the anchor `CommentItem`
 * renders and `CommentThread` scrolls to. A REMOVED row gets `null`: the post
 * it names is soft-deleted, `GET /posts/{id}` answers 404 for it, and a second
 * dead link is not better than none.
 *
 * ONE HREF PER CONTAINER, NOT ONE HREF (OSO-416)
 * This built the group form for EVERY flag. A post inside an event container —
 * the case group moderation was deliberately widened into, and where
 * `approval_mode`'s automatic flags land — has no address under
 * `/grupper/{slug}/opslag/` at all: `GET /posts/{id}` filters
 * `container_type = 'group'` and answers 404, so the queue's only route to the
 * flagged content went nowhere for that whole class of flag. `content.
 * container` is the server's answer to which one it is; `/begivenheder/{id}
 * /opslag/{postId}` is the event post's own page, the address the events
 * domain mints for its own cards (`eventPostPermalink`), and this is the same
 * string. A comment points at its root post's page and the comment in it,
 * `#kommentar-{id}`, in both containers: event posts take comments too.
 */
function contextHref(content: NonNullable<Flag["content"]>): string | null {
  if (content.state === "post") {
    return content.container.type === "event"
      ? `/begivenheder/${content.container.eventId}/opslag/${content.post.id}`
      : `/grupper/${content.post.group.slug}/opslag/${content.post.id}`;
  }
  if (content.state === "comment") {
    const { group, rootPostId, id } = content.comment;
    return content.container.type === "event"
      ? `/begivenheder/${content.container.eventId}/opslag/${rootPostId}#kommentar-${id}`
      : `/grupper/${group.slug}/opslag/${rootPostId}#kommentar-${id}`;
  }
  return null;
}

/** The post or comment a flag reports, or null when its row could not be read. */
function reportedId(flag: Flag): number | null {
  const content = flag.content;
  if (!content) return null;
  return content.state === "post" ? content.post.id : content.state === "comment" ? content.comment.id : content.removed.id;
}

/**
 * ONE CARD PER REPORTED POST OR COMMENT. Several members reporting the same
 * thing arrive as several flags; they are one case, and the server closes the
 * open ones together when a verdict is given on any of them. A CLOSED report
 * joins only the reports closed by the same verdict (same status and moment),
 * so a ruling made separately keeps its own card and its own note. The newest
 * flag leads (the list is newest first): the card's buttons and ruling are its.
 */
export function groupFlags(flags: Flag[]): { key: string; reports: Flag[] }[] {
  const cases = new Map<string, Flag[]>();
  for (const flag of flags) {
    const id = reportedId(flag);
    const key =
      id == null ? `flag:${flag.id}` : flag.status === "pending" ? `pending:${id}` : `${flag.status}:${id}:${flag.reviewedAt}`;
    const reports = cases.get(key);
    if (reports) reports.push(flag);
    else cases.set(key, [flag]);
  }
  return [...cases].map(([key, reports]) => ({ key, reports }));
}

/** Who reported, the rule they named and why — one line per report on the card. */
function ReportMeta({ flag, t, locale }: { flag: Flag; t: T; locale: Locale }) {
  return (
    <>
      <span className="text-xs text-muted-foreground">{reporterLabel(flag, t, locale)}</span>
      {flag.reportedRule && (
        <span className="text-xs text-muted-foreground">
          {t.ruleRef(flag.reportedRule.position, flag.reportedRule.title)}
        </span>
      )}
      {flag.reason && <span className="text-xs text-muted-foreground">{flag.reason}</span>}
    </>
  );
}

/** The three shapes `flag.content` can take, flattened into what this card renders. */
/**
 * WHO RAISED THIS FLAG — the first thing a moderator asks, and the one thing
 * the queue never said. `Flag.reportedBy` has been on the wire since the port.
 *
 * THREE STATES, NOT TWO. `reportedBy: null` carries two different facts and
 * `isAutomatic` is what tells them apart (the distinction is stored, not
 * inferred — see `FlagSchema` in `backend/src/schemas/moderation.ts`):
 *
 *   isAutomatic                     the wordlist or approval mode raised it,
 *                                   and no person did
 *   !isAutomatic && reportedBy      a member reported it, by name
 *   !isAutomatic && !reportedBy     a member really did report it and their
 *                                   account has since been deleted or erased
 *
 * Collapsing the last into the first would tell a moderator a machine raised
 * a report a person actually filed.
 *
 * The name is shown here because the schema says the reporter's identity is
 * visible to the group's moderators by design — and this queue is behind
 * `/grupper/{slug}/admin/`. It is never shown to the reported author.
 */
function reporterLabel(flag: Flag, t: T, locale: Locale): string {
  if (flag.isAutomatic) return t.automatic;
  if (!flag.reportedBy) return t.reportedByDeletedUser;
  return t.reportedBy(personNameIn(locale)(flag.reportedBy));
}

/**
 * WHY THE CARD IS SHOWING A COPY AND NOT THE CONTENT (OSO-699).
 *
 * The server sends `reportedCopy` on the occasions the content has stopped
 * being the evidence — the author deleted it, so its words are gone; edited
 * it since, so the card would otherwise show the moderator text nobody
 * reported; or the content could not be read at all (`"unavailable"`, e.g.
 * the event it lived in was deleted). Every sentence ends the same way,
 * because the copy is the TEXT: images, files and polls are not in it, and a
 * moderator ruling on a reported picture has to know that is why they cannot
 * see it.
 */
function copyNote(copy: NonNullable<Flag["reportedCopy"]>, isComment: boolean, t: T): string {
  const what =
    copy.because === "deleted"
      ? t.copyDeleted(isComment)
      : copy.because === "edited"
        ? t.copyEdited(isComment)
        : t.copyUnavailable;
  return `${what} ${t.copyTextOnly}`;
}

type Described = NonNullable<ReturnType<typeof describeContent>>;

/**
 * What a card draws of the embedded row. A flag passes its `reportedCopy`; a
 * hidden post (the Skjult tab) has none and passes `null`.
 */
function describeContent(content: Flag["content"], copy: Flag["reportedCopy"], t: T) {
  if (!content) {
    // `content: null` with a copy: the row itself could not be read (its
    // event was deleted, say) and the copy is the only evidence there is.
    // Without a copy there is nothing to draw at all.
    if (!copy) return null;
    return {
      author: null,
      showAuthor: false,
      title: copy.title,
      bodyHtml: stripCopyImages(copy.bodyHtml),
      attachments: [] as Attachment[],
      isHidden: false,
      isComment: false,
      removed: true,
      label: t.reportedContent,
      contextHref: null,
      copyNote: copyNote(copy, false, t),
    };
  }
  const base =
    content.state === "post"
      ? {
          showAuthor: true,
          author: content.post.author,
          title: content.post.title,
          bodyHtml: content.post.bodyHtml,
          attachments: content.post.attachments,
          isHidden: content.post.isHidden,
          isComment: false,
          removed: false,
          label: t.post,
        }
      : content.state === "comment"
        ? {
            showAuthor: true,
            author: content.comment.author,
            title: null,
            bodyHtml: content.comment.bodyHtml,
            attachments: content.comment.attachments,
            isHidden: content.comment.isHidden,
            isComment: true,
            removed: false,
            label: t.comment,
          }
        : {
            showAuthor: true,
            author: content.removed.author,
            title: content.removed.title,
            bodyHtml: content.removed.bodyHtml,
            // A removed row's files are no longer readable (the API sends none).
            attachments: [] as Attachment[],
            isHidden: true,
            isComment: content.removed.isComment,
            removed: true,
            label: content.removed.isComment ? t.deletedComment : t.deletedPost,
          };

  return {
    ...base,
    contextHref: contextHref(content),
    // The copy REPLACES the body it is a copy of: two bodies on one card
    // would leave the moderator deciding which one they are ruling on.
    // Its note says pictures and files are not in it, so the live ones are not shown either.
    ...(copy ? { title: copy.title, bodyHtml: stripCopyImages(copy.bodyHtml), attachments: [] } : {}),
    copyNote: copy ? copyNote(copy, base.isComment, t) : null,
  };
}

function FlagCard({
  reports,
  rules,
  note,
  onNoteChange,
  onKeep,
  onHide,
  onDelete,
  isPending,
  returnTo,
}: {
  /** Every report on one post or comment, newest first; the first leads. */
  reports: Flag[];
  rules: GroupRule[];
  note: string;
  onNoteChange: (val: string) => void;
  onKeep: () => void;
  onHide: (ruleId: GroupRule["id"] | null) => void;
  onDelete: (ruleId: GroupRule["id"] | null) => void;
  isPending: boolean;
  /** Where "Tilbage til Indhold & moderering" on the opened post leads. */
  returnTo: ModerationReturn;
}) {
  const flag = reports[0]!;
  const t = useT(m);
  const tc = useT(common);
  const locale = useLocale();
  // A note already written for this case (kept across a refetch or a tab
  // switch) is shown, never sent unseen.
  const [showNote, setShowNote] = useState(note !== "");
  const noteHintId = useId();
  /**
   * The rule this card's Skjul/Slet will cite (OSO-648) — seeded from the
   * REPORTER's claim so upholding a report is one click. Local to the card:
   * it survives a failed verdict, and the tri-state parent map this replaces
   * needed a resolver just to say what the select already shows.
   */
  const [ruleId, setRuleId] = useState<GroupRule["id"] | null>(
    reports.find((r) => r.reportedRule)?.reportedRule?.id ?? null,
  );
  /**
   * ONLY WHAT THE SELECT SHOWS IS SENT. Until the rules list has loaded the
   * select is not rendered, and a seeded claim submitted invisibly would be
   * the claim-into-ruling leak the separate `reported_rule_id` column exists
   * to prevent; a claimed rule DELETED since the queue loaded renders as the
   * placeholder, so it must not be sent either.
   */
  const citedRuleId = rules.some((r) => r.id === ruleId) ? ruleId : null;
  const content = describeContent(flag.content, flag.reportedCopy, t);
  // Behold/Skjul/Slet say whose post they rule on; a copy-only card names nobody (OSO-1339).
  const verdictName = (verb: string) =>
    content?.showAuthor ? t.verdictOn(verb, content.isComment, content.author?.name ?? t.anonymous) : undefined;

  return (
    /**
     * THE TARGET OF THE SERVER'S `#anmeldelse-{flagId}` DEEP LINK.
     *
     * `queuePermalink` mints that fragment for every row it serialises, and it
     * named nothing on this page — so a link built to keep a moderator on the
     * screen they are working landed them at the top of it, and the `scroll-mt`
     * that keeps a target clear of the sticky header had nothing to apply to.
     * One id per FLAG, not per post: two members reporting the same post
     * share this card, and each of the others has its anchor on its own line.
     */
    <div id={`anmeldelse-${flag.id}`} className="bg-surface-2/50 rounded-lg p-4 space-y-3 scroll-mt-20">
      <div className="flex items-start justify-between gap-2">
        {/* Wraps: the reporter's name made this row long enough to push the
            timestamp off a phone. */}
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <StatusBadge status={flag.status} />
          <ReportMeta flag={flag} t={t} locale={locale} />
        </div>
        <TimeAgo date={flag.createdAt} />
      </div>
      {/* The other reports on the same post or comment: one case, one verdict. */}
      {reports.length > 1 && (
        <ul className="space-y-1">
          {reports.slice(1).map((r) => (
            <li key={r.id} id={`anmeldelse-${r.id}`} className="flex items-start justify-between gap-2 scroll-mt-20">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <ReportMeta flag={r} t={t} locale={locale} />
              </div>
              <TimeAgo date={r.createdAt} />
            </li>
          ))}
        </ul>
      )}

      {content && <EmbeddedContent content={content} returnTo={returnTo} />}

      {flag.reviewedBy && flag.reviewedAt && (
        <div className="text-xs text-muted-foreground border-t border-border pt-2">
          {t.reviewedBy(
            STATUS_LABELS[flag.status] ? t[STATUS_LABELS[flag.status]] : flag.status,
            <span className="font-medium">{flag.reviewedBy.name ?? t.aModerator}</span>,
          )}
          {flag.rule && (
            <>
              {" "}{t.ruleRef(flag.rule.position, flag.rule.title)}
            </>
          )}
          {flag.reviewNote && <> — {flag.reviewNote}</>}
        </div>
      )}

      {/* The three buttons are drawn from `flag.can`, which carries the same
          predicates the three routes enforce — including "this flag is still
          pending". Nothing here re-derives them from a role. */}
      {(flag.can.dismiss || flag.can.hidePost || flag.can.deletePost) && (
        <div className="space-y-2 border-t border-border pt-3">
          {/* Cite a rule with Skjul/Slet (OSO-648): the author's notification
              then names it. Only offered where the group has rules and a
              removing verdict is available — Behold never cites one. */}
          {(flag.can.hidePost || flag.can.deletePost) && (
            <FlagRuleSelect
              rules={rules}
              value={citedRuleId}
              onChange={setRuleId}
              placeholder={t.citeRuleOptional}
              ariaLabel={t.citeRuleOnHideOrDelete}
              className="w-full rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            />
          )}
          {showNote && (
            <>
              <Input
                type="text"
                value={note}
                onChange={(e) => onNoteChange(e.target.value)}
                aria-label={t.noteLabel}
                aria-describedby={noteHintId}
                placeholder={t.noteOptional}
                className="w-full text-sm rounded-lg border border-border-strong bg-surface px-3 py-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
              />
              <p id={noteHintId} className="text-xs text-subtle-foreground">
                {t.noteHint}
              </p>
            </>
          )}
          {/* The verdicts wrap rather than push the last one out of the card (long words, WCAG 1.4.12). */}
          <div className="flex flex-wrap items-center gap-2">
            {flag.can.dismiss && (
              <button
                onClick={onKeep}
                aria-label={verdictName(t.keep)}
                disabled={isPending}
                className={`px-3 py-1.5 text-xs ${SUCCESS_BUTTON} rounded-lg font-medium transition-colors disabled:opacity-50`}
              >
                {t.keep}
              </button>
            )}
            {flag.can.hidePost && (
              <button
                onClick={() => onHide(citedRuleId)}
                aria-label={verdictName(tc.hide)}
                disabled={isPending}
                className={`px-3 py-1.5 text-xs bg-amber-500 ${BUTTON_EDGE} text-gray-950 rounded-lg hover:bg-amber-400 font-medium transition-colors disabled:opacity-50`}
              >
                {tc.hide}
              </button>
            )}
            {flag.can.deletePost && (
              <button
                onClick={() => onDelete(citedRuleId)}
                aria-label={verdictName(tc.delete)}
                disabled={isPending}
                className={`px-3 py-1.5 text-xs bg-destructive-solid ${BUTTON_EDGE} text-destructive-foreground rounded-lg hover:bg-destructive-solid-hover font-medium transition-colors disabled:opacity-50`}
              >
                {tc.delete}
              </button>
            )}
            {!showNote && (
              <button
                onClick={() => setShowNote(true)}
                className="px-3 py-1.5 text-xs text-muted-foreground hover:text-gray-700 dark:hover:text-gray-300 font-medium transition-colors"
              >
                {t.addNote}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * THE EMBEDDED ROW, AS A CARD DRAWS IT: author, text, pictures and files, and
 * "Vis i kontekst". One piece for the report card and the Skjult tab's row, so
 * a moderator sees hidden content exactly as they see reported content.
 */
function EmbeddedContent({
  content,
  returnTo,
  hiddenChip = true,
}: {
  content: Described;
  /** Where "Tilbage til Indhold & moderering" on the opened post leads. */
  returnTo: ModerationReturn;
  /** Off on the Skjult tab, where every row is hidden (as in the app). */
  hiddenChip?: boolean;
}) {
  const t = useT(m);
  /**
   * WHAT WAS REPORTED, PICTURES INCLUDED (OSO-1204): a post that is only a
   * photo drew an empty grey box, and the moderator had to open it to see
   * what they were ruling on. Small thumbnails open the lightbox.
   */
  const ti = useT(mi);
  const media = readyAttachments(mediaAttachments(content.attachments));
  const [lightbox, setLightbox] = useState<number | null>(null);

  return (
    <div className="space-y-2">
      {/* An unreadable row (the copy-only card) has no author to draw:
          "Anonym" there would be a claim about a post that may not be
          anonymous at all, so the header is the label alone. */}
      {content.showAuthor ? (
        <div className="flex flex-wrap items-center gap-2">
          {/* The letter comes from the DISPLAY NAME now — `username` is gone
              from the wire (O-21/O-22) and was what the old avatar fell back
              to. An anonymous post has no author row at all. */}
          <Avatar url={content.author?.avatar.small} name={content.author?.name ?? t.anonymous} size="sm" />
          <span className="text-sm font-medium text-foreground">
            {content.author?.name ?? t.anonymous}
          </span>
          <span className="text-xs text-muted-foreground">{content.label}</span>
          {hiddenChip && content.isHidden && !content.removed && <HiddenChip />}
          {content.author && <AuthorSanctions groupRef={returnTo.groupRef} author={content.author} />}
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">{content.label}</div>
      )}

      {content.copyNote && (
        <p className="text-xs text-muted-foreground rounded-md border border-border bg-surface px-2 py-1">
          {content.copyNote}
        </p>
      )}

      {content.title && (
        <p className="text-sm font-semibold text-foreground">{content.title}</p>
      )}

      {hasBody(content.bodyHtml) ? (
        <div
          /* The other body injected without RichContent — see ImageLightbox. */
          className="text-sm text-foreground bg-surface rounded-lg p-3 border border-border max-h-40 overflow-y-auto prose prose-sm dark:prose-invert prose-p:my-1 prose-headings:my-2 theta-emoji-scale"
          dangerouslySetInnerHTML={{ __html: unlinkHashtags(content.bodyHtml) }}
        />
      ) : (
        content.removed &&
        !content.copyNote && <p className="text-sm text-muted-foreground">{t.removedGone}</p>
      )}

      {media.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {media.map((a, i) => (
            <button
              key={a.id}
              type="button"
              aria-label={(a.kind === "video" ? ti.playVideo : ti.showImage)(i + 1, media.length)}
              onClick={() => setLightbox(i)}
              className="w-16 h-16 rounded-lg overflow-hidden border border-border hover:opacity-90"
            >
              <LightboxThumb item={a} />
            </button>
          ))}
        </div>
      )}
      {/* WHAT EACH PICTURE IS SAID TO SHOW (OSO-1339), in words the moderator
          can read: a description is the author's text too, held to the
          word list, and a thumbnail does not show it. Numbered as the
          thumbnails are. */}
      {media.some((a) => describable(a.kind) && a.altText) && (
        <ul className="space-y-1">
          {media.map((a, i) =>
            describable(a.kind) && a.altText ? (
              <li key={a.id} className="text-xs text-muted-foreground wrap-anywhere">
                <span className="font-medium text-foreground">
                  {a.kind === "video" ? t.videoDescription(i + 1) : t.pictureDescription(i + 1)}
                </span>{" "}
                {a.altText}
              </li>
            ) : null,
          )}
        </ul>
      )}
      <AttachedFiles attachments={content.attachments} gap="" />
      {lightbox !== null && media[lightbox] && (
        <ImageLightbox
          items={media}
          initialIndex={lightbox}
          onClose={() => setLightbox(null)}
          sidebar={<p className="p-4 text-sm text-muted-foreground">{content.label}</p>}
        />
      )}

      {/* Built from the flag's own post reference — see `contextHref`. NOT
          `content.permalink`, which the serializer deliberately points at
          this queue. A removed row has no live address, so it gets no
          link. */}
      {content.contextHref && (
        <a
          href={withModerationReturn(content.contextHref, returnTo)}
          className="inline-flex items-center gap-1 text-xs text-primary hover:text-primary-muted-foreground hover:underline font-medium"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            <polyline points="15 3 21 3 21 9" />
            <line x1="10" y1="14" x2="21" y2="3" />
          </svg>
          {t.showInContext}
        </a>
      )}
    </div>
  );
}

/**
 * ONE ROW OF THE SKJULT TAB: what was hidden, drawn as a report card draws
 * it, with who hid it, when and why above it. Its id is the target of the
 * server's `?fane=post_hidden#skjult-{postId}` permalink. "Vis igen" is
 * offered on `can.unhide`, the same predicate `POST /posts/{id}/unhide` checks.
 */
function HiddenPostCard({
  row,
  onUnhide,
  isPending,
  returnTo,
}: {
  row: HiddenPost;
  onUnhide: () => void;
  isPending: boolean;
  returnTo: ModerationReturn;
}) {
  const t = useT(m);
  const locale = useLocale();
  const content = describeContent(row.content, null, t);
  return (
    <div id={`skjult-${row.id}`} className="bg-surface-2/50 rounded-lg p-4 space-y-3 scroll-mt-20">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="text-xs text-muted-foreground">
            {row.hiddenBy ? t.hiddenBy(personNameIn(locale)(row.hiddenBy)) : t.hiddenByUnknown}
          </span>
          {row.reason && <span className="text-xs text-muted-foreground">{row.reason}</span>}
        </div>
        <TimeAgo date={row.hiddenAt} />
      </div>

      {content && <EmbeddedContent content={content} returnTo={returnTo} hiddenChip={false} />}

      {row.can.unhide && (
        <div className="border-t border-border pt-3">
          <Button
            variant="outline"
            size="sm"
            onClick={onUnhide}
            disabled={isPending}
            aria-label={
              content?.showAuthor
                ? t.showAgainOn(content.isComment, content.author?.name ?? t.anonymous)
                : undefined
            }
          >
            {t.showAgain}
          </Button>
        </div>
      )}
    </div>
  );
}

const STATUS_LABELS = {
  pending: "statusPending",
  dismissed: "statusKept",
  post_hidden: "statusHidden",
  post_deleted: "statusDeleted",
} as const satisfies Record<FlagStatus, keyof T>;

const STATUS_STYLES: Record<FlagStatus, string> = {
  pending: "bg-yellow-100 dark:bg-yellow-900/30 text-yellow-900 dark:text-yellow-400 high-contrast:text-warning-muted-foreground",
  dismissed: "bg-success-muted text-success-muted-foreground",
  post_hidden: "bg-warning-muted text-warning-muted-foreground",
  post_deleted: "bg-destructive-muted text-destructive-muted-foreground",
};

/**
 * THE AUTHOR'S SANCTIONS, FROM THE FLAGGED ITEM: the same ⋮ menu and dialog as
 * Medlemmer & roller, for whoever wrote what is being ruled on. Drawn only
 * when their membership allows something, so a 404 (they left the group), the
 * viewer's own post and an admin's post seen by a moderator draw nothing. An
 * anonymous post has no author here and never reaches this.
 */
function AuthorSanctions({ groupRef, author }: { groupRef: string; author: { id: number; name: string | null } }) {
  const tp = useT(people);
  const read = useV1Member(groupRef, author.id);
  const member = read.data;
  const [action, setAction] = useState<MemberAction | null>(null);
  // A re-read that finds them gone (a lifted suspension of somebody who left
  // deletes the row) leaves the old row in `data`, so the 404 is asked about.
  // A passing server error keeps the menu.
  if (isThetaError(read.error, "notFound") || !member || !canSanction(member.can)) return null;
  return (
    <span className="ml-auto">
      <MemberActionMenu name={author.name ?? tp.unknownPerson} can={member.can} onAction={setAction} />
      {action && (
        <MemberSanctionDialog slug={groupRef} member={member} action={action} onClose={() => setAction(null)} />
      )}
    </span>
  );
}

function StatusBadge({ status }: { status: FlagStatus }) {
  const t = useT(m);
  return (
    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${STATUS_STYLES[status] ?? STATUS_STYLES.pending}`}>
      {STATUS_LABELS[status] ? t[STATUS_LABELS[status]] : status}
    </span>
  );
}

