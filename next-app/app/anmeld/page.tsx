"use client";

import { Suspense, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ContentReportForm, contentReportTitle, useOpenRoutes, type ReportedContent, type ReportRoutes } from "@/components/ContentReport";
import { TaskPage, useLeaveTaskPage, useStillHere } from "@/components/TaskPage";
import { ReportPersonForm } from "@/app/beskeder/ReportDialog";
import { GroupReportForm } from "@/components/GroupReport";
import { UserReportForm } from "@/components/UserReport";
import userReport from "@/lib/i18n/messages/userReport";
import { useQuery } from "@tanstack/react-query";
import { thetaApi } from "@/lib/api/theta";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import groupReport from "@/lib/i18n/messages/groupReport";
import { useT } from "@/lib/i18n/client";
import { routeBefore } from "@/lib/routeHistory";
import { useFeedItem } from "@/lib/hooks/useFeedItem";
import { isThetaError } from "@theta/api-client";
import common from "@/lib/i18n/messages/common";
import { Loader } from "@/components/ui/Loading";
import report from "@/lib/i18n/messages/cReport";
import postMessages from "@/lib/i18n/messages/cPost";
import dmsReport from "@/lib/i18n/messages/dmsReport";
import dms from "@/lib/i18n/messages/dms";
import feed from "@/lib/i18n/messages/feed";
import linkPreview from "@/lib/i18n/messages/cLinkPreview";

/**
 * ANMELD ON A PHONE (OSO-1532): what is a dialog from `sm` up, given the
 * screen — a form with typing does not belong in something drawn over the
 * page. One page for everything that is reported, by its address:
 *
 *   /anmeld?opslag=5&gruppe=2               a post (`ContentReport`)
 *   /anmeld?kommentar=9[&gruppe=2]          a comment (the group, for its rules)
 *   /anmeld?samtale=4&person=7[&bloker=1]   somebody in a conversation (`ReportDialog`)
 *   /anmeld?gruppe=2                        the group itself, to Theta's team (`GroupReport`, OSO-1527)
 *   /anmeld?profil=7                        a person from their profile, to Theta's team (`UserReport`)
 *
 * The forms are the dialogs' own; only the frame is this page's.
 */
export default function ReportPage() {
  return (
    <Suspense fallback={null}>
      <Report />
    </Suspense>
  );
}

const id = (raw: string | null) => (raw && /^\d+$/.test(raw) ? Number(raw) : null);

function Report() {
  const params = useSearchParams();
  const samtale = id(params?.get("samtale") ?? null);
  if (samtale != null) {
    return (
      <PersonReport
        conversationId={samtale}
        userId={id(params?.get("person") ?? null) ?? undefined}
        defaultBlock={params?.get("bloker") === "1"}
      />
    );
  }
  const profil = id(params?.get("profil") ?? null);
  if (profil != null) return <UserReportPage userId={profil} />;
  const opslag = id(params?.get("opslag") ?? null);
  const kommentar = id(params?.get("kommentar") ?? null);
  const groupId = id(params?.get("gruppe") ?? null);
  const postId = opslag ?? kommentar;
  // A group named alone is the group itself (OSO-1527); beside a post it is the post's, for its rules.
  if (postId == null && groupId != null) return <GroupReportPage groupId={groupId} />;
  if (postId == null) return <BadReportLink />;
  return <ContentReportPage postId={postId} groupId={groupId} kind={opslag != null ? "post" : "comment"} />;
}

/** An address that names nothing to report: said, with the way back, not a blank page. */
function BadReportLink() {
  const t = useT(report);
  const tPost = useT(postMessages);
  const tFeed = useT(feed);
  return (
    <TaskPage title={tPost.report} back={{ href: "/feed", label: tFeed.title }}>
      <p role="alert" className="text-sm text-muted-foreground">
        {t.badLink}
      </p>
    </TaskPage>
  );
}

function GroupReportPage({ groupId }: { groupId: number }) {
  const t = useT(groupReport);
  const tr = useT(report);
  const tc = useT(common);
  const { data: group, error, refetch } = useV1Group(String(groupId));
  const back = `/grupper/${groupId}`;
  const leave = useLeaveTaskPage(back);
  return (
    <TaskPage title={t.reportGroup} back={{ href: back, label: group?.name ?? t.reportGroup }}>
      {group ? (
        <GroupReportForm groupId={groupId} onDone={leave} />
      ) : isThetaError(error, "notFound") ? (
        // A group the reader cannot open is one they cannot report (the server's 404): said, not a form.
        <p role="alert" className="text-sm text-muted-foreground">
          {tr.cannotReport}
        </p>
      ) : error ? (
        <div role="alert" className="space-y-2 text-sm text-muted-foreground">
          <p>{tc.somethingWentWrong}</p>
          <button type="button" onClick={() => void refetch()} className="text-primary underline">
            {tc.tryAgain}
          </button>
        </div>
      ) : (
        <Loader fill={false} />
      )}
    </TaskPage>
  );
}

function UserReportPage({ userId }: { userId: number }) {
  const t = useT(userReport);
  const tr = useT(report);
  const tc = useT(common);
  // The profile page's own read and cache key, for the name and its 404.
  const { data: person, error, refetch } = useQuery({
    queryKey: ["v1", "user", userId] as const,
    queryFn: () => thetaApi.user(userId),
    retry: retryUnlessRefused,
  });
  const back = `/profil/${userId}`;
  const leave = useLeaveTaskPage(back);
  // Your own profile has no Anmeld: the server would refuse it.
  const own = person?.can.edit === true;
  return (
    <TaskPage title={t.reportPerson} back={{ href: back, label: person?.name ?? t.reportPerson }}>
      {person && !own ? (
        <UserReportForm userId={userId} onDone={leave} />
      ) : own || isThetaError(error, "notFound") ? (
        <p role="alert" className="text-sm text-muted-foreground">
          {tr.cannotReport}
        </p>
      ) : error ? (
        <div role="alert" className="space-y-2 text-sm text-muted-foreground">
          <p>{tc.somethingWentWrong}</p>
          <button type="button" onClick={() => void refetch()} className="text-primary underline">
            {tc.tryAgain}
          </button>
        </div>
      ) : (
        <Loader fill={false} />
      )}
    </TaskPage>
  );
}

function ContentReportPage(content: ReportedContent) {
  const t = useT(report);
  const tFeed = useT(feed);
  const tKind = useT(linkPreview);
  const tc = useT(common);
  // One place for the link and for leaving when done: the post, or for a
  // comment the feed — its own address is its post's, which this page does
  // not know.
  const back =
    content.kind === "post" ? { href: `/opslag/${content.postId}`, label: tKind.post } : { href: "/feed", label: tFeed.title };
  const leave = useLeaveTaskPage(back.href);
  /**
   * THE MENU'S OWN GATE, `can.flag` and `can.reportIllegal`, read off the
   * post or comment itself (`useFeedItem`, the post page's own read; a
   * comment is a post row): one the reader may not report — their own, one
   * gone — gets no form the server would refuse, and one they may only report
   * to Theta (one they moderate, a public post in a group they are not in,
   * one already reported to the group) gets that route alone (OSO-1594).
   */
  const { data: post, isPending, error, refetch } = useFeedItem(content.postId, undefined, { live: false });
  /**
   * DECIDED ONCE, on the first ANSWER: a form the reader is typing in is not
   * taken away by a later read (a refetch elsewhere that says `can.flag:
   * false` now — this very report, say). A 404 is an answer (gone, so not
   * reportable); any other failure is not, and offers to try again.
   */
  const answered = !isPending && (error == null || isThetaError(error, "notFound"));
  const [can, setCan] = useState<ReportRoutes | null>(null);
  // `=== true`: a server from before `reportIllegal` (a rolling deploy).
  if (can === null && answered) setCan({ rules: post?.can.flag === true, illegal: post?.can.reportIllegal === true });
  // Less what the reader already filed from this document (the menu's own store).
  const routes = useOpenRoutes(content.postId, can ?? { rules: false, illegal: false });
  // Decided once, as `can`: the report sent from here closes its route and must keep its receipt.
  const [allowed, setAllowed] = useState<boolean | null>(null);
  if (allowed === null && can !== null) setAllowed(routes.rules || routes.illegal);
  const failed = allowed === null && !isPending && !answered;
  return (
    <TaskPage title={contentReportTitle(t, content.kind)} back={back}>
      {failed ? (
        <div role="alert" className="space-y-2 text-sm text-muted-foreground">
          <p>{tc.somethingWentWrong}</p>
          <button type="button" onClick={() => void refetch()} className="text-primary underline">
            {tc.tryAgain}
          </button>
        </div>
      ) : allowed === null ? (
        <Loader fill={false} />
      ) : allowed ? (
        <ContentReportForm {...content} routes={routes} onDone={leave} />
      ) : (
        <p className="text-sm text-muted-foreground">{t.cannotReport}</p>
      )}
    </TaskPage>
  );
}

function PersonReport({
  conversationId,
  userId,
  defaultBlock,
}: {
  conversationId: number;
  userId?: number;
  defaultBlock: boolean;
}) {
  const t = useT(dmsReport);
  const tDms = useT(dms);
  const router = useRouter();
  const back = `/beskeder/${conversationId}`;
  const here = useStillHere();
  const leave = useLeaveTaskPage(back, here);
  /**
   * BLOCKED, OR A REQUEST DECLINED: the conversation is gone, so the inbox is where the reader lands,
   * as the dialog's `onGone` sends them — and IN PLACE of the conversation:
   * left behind this page, Back would reopen what they just blocked. So when
   * the conversation is the page behind, step back onto it and replace it
   * with the inbox; otherwise replace this page.
   */
  const gone = useRef(false);
  const leaveGone = () => {
    // Gone back to the conversation while it sent: it is still left for the inbox.
    if (!here.current) {
      if (window.location.pathname === back) router.replace("/beskeder");
      return;
    }
    if (routeBefore(window.location.pathname) !== back) {
      router.replace("/beskeder");
      return;
    }
    window.addEventListener("popstate", () => router.replace("/beskeder"), { once: true });
    router.back();
  };
  return (
    <TaskPage title={t.title} back={{ href: "/beskeder", label: tDms.heading }}>
      <ReportPersonForm
        conversationId={conversationId}
        userId={userId}
        defaultBlock={defaultBlock}
        onReported={(result) => {
          gone.current = result.blocked || result.declined;
        }}
        onClose={() => (gone.current ? leaveGone() : leave())}
        frame={(body, footer) => (
          <>
            {body}
            <div className="mt-4 flex justify-end">{footer}</div>
          </>
        )}
      />
    </TaskPage>
  );
}
