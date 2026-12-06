"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { getStaffDmReports, resolveStaffDmReport, type AdminDmReport } from "@/lib/api/dmReports";
import { useSetDmStrangersRevoked } from "@/lib/hooks/useAdminUserInvites";
import { useMe } from "@/lib/hooks/useCurrentUser";
import {
  STAFF_CONTENT_REPORTS_KEY,
  STAFF_DM_REPORTS_KEY,
  STAFF_GROUP_REPORTS_KEY,
  useStaffDmReportCount,
  useStaffGroupReportCount,
} from "@/lib/hooks/useStaffDmReports";
import { getStaffContentReports, type AdminContentReport } from "@/lib/api/contentReports";
import illegalMessages from "@/lib/i18n/messages/illegalReport";
import { getStaffGroupReports, resolveStaffGroupReport, type AdminGroupReport } from "@/lib/api/groupReports";
import { GroupCloseControls } from "./GroupCloseControls";
import { TimeAgo } from "@/components/TimeAgo";
import Link from "next/link";
import groupReportMessages from "@/lib/i18n/messages/groupReport";
import dmQueueMessages from "@/lib/i18n/messages/cDms";
import { useTitle } from "@/lib/hooks/useTitle";
import { AdminReportsLoading } from "@/components/AdminSection";
import { DmReportList, ReportHeadline, ReportList } from "@/components/DmReportQueue";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { Card } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import { personNameIn } from "@/app/beskeder/participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/admin";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";

/**
 * `/admin/reports`: Theta's staff queue of DM reports (OSO-1341). A report
 * comes here instead of to a group's admins when the reporter shares no group
 * with the person reported. The list is the group queue's (`DmReportList`):
 * the frozen snapshot, "Markér som behandlet" and "Afvis"; each row adds the
 * staff's switch on the reported person, "Må ikke skrive til fremmede".
 *
 * Under them, the groups reported to Theta's team (OSO-1527): the same tabs
 * and the same "Markér som behandlet" / "Afvis" with a note, and "Luk gruppen"
 * / "Genåbn gruppen" (OSO-1722, `GroupCloseControls`).
 *
 * First, the posts and comments reported as illegal content (OSO-1594): who
 * reported, the category, their words, the group and a link to the content.
 * A plain list for now, with nothing to close and so no tabs and no count in
 * the menu (the verdicts are OSO-1595). A message reported as illegal is in
 * the list under it, with its category.
 */
export default function AdminReportsPage() {
  const t = useT(m);
  useTitle(t.reportsPageTitle);
  const { data: me, isLoading } = useMe();
  const tg = useT(groupReportMessages);
  const pending = useStaffDmReportCount() ?? 0;
  const groupsPending = useStaffGroupReportCount() ?? 0;
  const ti = useT(illegalMessages);
  const td = useT(dmQueueMessages);
  const queryClient = useQueryClient();

  if (isLoading) return <AdminReportsLoading />;
  if (!me?.can.administerSite) {
    return (
      <div className="min-h-screen bg-ground flex items-center justify-center">
        <p className="text-muted-foreground">{t.noAccess}</p>
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title={t.navReports} as="h2" className={PHONE_HIDDEN_TITLE} />
      <section aria-labelledby="reports-content" className="space-y-4">
        <h3 id="reports-content" className="text-lg font-semibold text-foreground">{ti.contentHeading}</h3>
        <p className="text-sm text-muted-foreground">{ti.contentIntro}</p>
        <Card className="overflow-hidden">
          <ContentReports />
        </Card>
      </section>
      <section aria-labelledby="reports-messages" className="space-y-4 pt-4">
        <h3 id="reports-messages" className="text-lg font-semibold text-foreground">{tg.messagesHeading}</h3>
        <p className="text-sm text-muted-foreground">{t.reportsIntro}</p>
        <Card className="overflow-hidden">
          <DmReportList<AdminDmReport>
            source={{
              queryKey: [...STAFF_DM_REPORTS_KEY, "list"],
              list: (status, cursor) => getStaffDmReports({ status, cursor }),
              resolve: resolveStaffDmReport,
              onResolved: () => void queryClient.invalidateQueries({ queryKey: [...STAFF_DM_REPORTS_KEY, "counts"] }),
              pendingTotal: pending,
              actions: (report) => <StrangersSwitch report={report} />,
            }}
            label={(report) =>
              // `?? null`: a server from before the field (a rolling deploy).
              (report.category ?? null) !== null && (
                <p className="text-sm font-medium text-foreground mt-2">{ti.illegalLabel(ti.category(report.category!))}</p>
              )
            }
          />
        </Card>
      </section>
      <section aria-labelledby="reports-groups" className="space-y-4 pt-4">
        <h3 id="reports-groups" className="text-lg font-semibold text-foreground">{tg.groupsHeading}</h3>
        <p className="text-sm text-muted-foreground">{tg.groupsIntro}</p>
        <Card className="overflow-hidden">
          <ReportList<AdminGroupReport>
            emptyText={tg.noGroupReports}
            head={(report) => <GroupReportHead report={report} />}
            buttonNames={(report) => {
              // The genitive only on a real name: "Ukendts anmeldelse" is no Danish.
              const reporter = report.reportedBy?.name?.trim();
              return reporter
                ? { handle: td.markHandledBy(reporter), dismiss: td.dismissReportBy(reporter) }
                : { handle: td.markHandled, dismiss: td.dismissReport };
            }}
            source={{
              queryKey: [...STAFF_GROUP_REPORTS_KEY, "list"],
              list: (status, cursor) => getStaffGroupReports({ status, cursor }),
              resolve: resolveStaffGroupReport,
              onResolved: () => void queryClient.invalidateQueries({ queryKey: [...STAFF_GROUP_REPORTS_KEY, "counts"] }),
              pendingTotal: groupsPending,
              actions: (report) => <GroupCloseControls report={report} />,
            }}
          />
        </Card>
      </section>
    </div>
  );
}

/** The reports of illegal content, newest first: read, not closed (OSO-1595 brings the verdicts). */
function ContentReports() {
  const ti = useT(illegalMessages);
  const td = useT(dmQueueMessages);
  const { data, isLoading, isError, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: [...STAFF_CONTENT_REPORTS_KEY, "list"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => getStaffContentReports(pageParam),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
  });
  const gate = useLoadGate(!isLoading);
  const reports = data?.pages.flatMap((page) => page.items) ?? [];
  if (!gate.show) return <Loader fill={false} className="px-4" />;
  if (isError) return <p role="alert" className="text-center text-destructive text-sm py-12">{td.loadFailed}</p>;
  if (reports.length === 0) return <p className="text-center text-subtle-foreground text-sm py-12">{ti.noContentReports}</p>;
  return (
    <>
      <ul className="divide-y divide-muted">
        {reports.map((report) => (
          <li key={report.id} className="p-4">
            <ContentReportHead report={report} />
          </li>
        ))}
      </ul>
      {hasNextPage && (
        <div className="p-4 text-center">
          <Button variant="secondary" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}>
            {isFetchingNextPage ? td.loading : td.loadMore}
          </Button>
        </div>
      )}
    </>
  );
}

/** Who reported a post or a comment as illegal, when, where, the category, their words, and the way to it. */
function ContentReportHead({ report }: { report: AdminContentReport }) {
  const ti = useT(illegalMessages);
  const td = useT(dmQueueMessages);
  const reporter = personNameIn(useLocale())(report.reportedBy);
  const comment = report.kind === "comment";
  return (
    <>
      <p className="font-semibold text-sm text-foreground">
        {comment ? ti.reportedComment(reporter, report.group.name) : ti.reportedPost(reporter, report.group.name)}
      </p>
      <p className="text-xs text-subtle-foreground mt-1">{td.reportedAt(<TimeAgo date={report.createdAt} />)}</p>
      <p className="text-sm text-foreground mt-2">{ti.category(report.category)}</p>
      {report.text && <p className="text-sm italic text-muted-foreground mt-1 whitespace-pre-wrap break-words">{report.text}</p>}
      <Link href={report.permalink} className="inline-block mt-2 text-xs font-medium text-primary hover:underline">
        {comment ? ti.openComment : ti.openPost}
      </Link>
    </>
  );
}

/** Who reported which group, when, why, and what they wrote. */
function GroupReportHead({ report }: { report: AdminGroupReport }) {
  const tg = useT(groupReportMessages);
  const td = useT(dmQueueMessages);
  const reporter = personNameIn(useLocale())(report.reportedBy);
  return (
    <>
      <ReportHeadline status={report.status}>
        {tg.reported(reporter, report.group?.name ?? tg.deletedGroup)}
      </ReportHeadline>
      <p className="text-xs text-subtle-foreground mt-1">{td.reportedAt(<TimeAgo date={report.createdAt} />)}</p>
      <p className="text-sm text-foreground mt-2">{tg.reason(report.reason)}</p>
      {report.text && <p className="text-sm italic text-muted-foreground mt-1 whitespace-pre-wrap break-words">{report.text}</p>}
      {report.group && !report.groupClosedAt && (
        <Link href={`/grupper/${report.group.slug}`} className="inline-block mt-2 text-xs font-medium text-primary hover:underline">
          {report.group.name}
        </Link>
      )}
    </>
  );
}

function StrangersSwitch({ report }: { report: AdminDmReport }) {
  // A deleted account has nobody to switch off.
  if (!report.reportedUser) return null;
  return <StrangersSwitchFor report={report} userId={report.reportedUser.id} />;
}

function StrangersSwitchFor({ report, userId }: { report: AdminDmReport; userId: number }) {
  const t = useT(m);
  const name = personNameIn(useLocale())(report.reportedUser);
  // Every row about this person, and their person card, read anew.
  const toggle = useSetDmStrangersRevoked(userId);
  const id = `strangers-${report.id}`;
  return (
    <div className="flex items-center gap-2 w-full mt-1">
      <Switch
        checked={report.reportedUserStrangersRevoked}
        onChange={(next) => toggle.mutate(next)}
        disabled={toggle.isPending}
        aria-labelledby={id}
        aria-describedby={`${id}-hint`}
      />
      <div className="min-w-0">
        <p id={id} className="text-xs font-medium text-foreground">{t.strangersRevoked}</p>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">{t.strangersRevokedHint(name)}</p>
        {toggle.isError && (
          <p role="alert" className="text-xs text-destructive">{t.strangersRevokedFailed}</p>
        )}
      </div>
    </div>
  );
}
