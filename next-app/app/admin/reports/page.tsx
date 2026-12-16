"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { getStaffDmReports, resolveStaffDmReport, type AdminDmReport } from "@/lib/api/dmReports";
import { useSetDmStrangersRevoked } from "@/lib/hooks/useAdminUserInvites";
import { canHandleReports } from "@/lib/api/session";
import { useMe } from "@/lib/hooks/useCurrentUser";
import {
  STAFF_CONTENT_REPORTS_KEY,
  STAFF_DM_REPORTS_KEY,
  STAFF_GROUP_REPORTS_KEY,
  STAFF_USER_REPORTS_KEY,
  useStaffDmReportCount,
  useStaffGroupReportCount,
  useStaffUserReportCount,
} from "@/lib/hooks/useStaffDmReports";
import {
  getStaffReportedContent,
  REPORTED_CONTENT_FILTERS,
  type ReportedContentFilter,
} from "@/lib/api/contentReports";
import illegalMessages from "@/lib/i18n/messages/illegalReport";
import staffVerdictMessages from "@/lib/i18n/messages/staffVerdicts";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";
import { ReportedContentCard } from "./ReportedContentCard";
import { getStaffGroupReports, resolveStaffGroupReport, type AdminGroupReport } from "@/lib/api/groupReports";
import { TimeAgo } from "@/components/TimeAgo";
import Link from "next/link";
import groupReportMessages from "@/lib/i18n/messages/groupReport";
import userReportMessages from "@/lib/i18n/messages/userReport";
import { getStaffUserReports, resolveStaffUserReport, type AdminUserReportCase } from "@/lib/api/userReports";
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
 * and the same "Markér som behandlet" / "Afvis" with a note. Acting on the
 * group itself is done by hand, outside the queue.
 *
 * Then the people reported from their profile, paged by case on the server:
 * one card per person (or per verdict, once closed) with the real count and
 * the newest reports, and one verdict that closes the open ones it showed.
 * Acting on the account is `/admin/brugere?id=`. A site admin's only: a site
 * moderator (drizzle/0218) sees the other queues, not this one.
 *
 * First, the posts and comments reported as illegal content (OSO-1594): one
 * card per post or comment with every report on it, its pictures and Theta's
 * verdict (OSO-1595), filtered by state and starting on the open ones. No
 * count in the menu. A message reported as illegal is in the list under it,
 * with its category.
 */
export default function AdminReportsPage() {
  const t = useT(m);
  useTitle(t.reportsPageTitle);
  const { data: me, isLoading } = useMe();
  const tg = useT(groupReportMessages);
  const pending = useStaffDmReportCount() ?? 0;
  const groupsPending = useStaffGroupReportCount() ?? 0;
  const peoplePending = useStaffUserReportCount() ?? 0;
  const tu = useT(userReportMessages);
  const ti = useT(illegalMessages);
  const td = useT(dmQueueMessages);
  const queryClient = useQueryClient();

  if (isLoading) return <AdminReportsLoading />;
  if (!canHandleReports(me)) {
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
              // The switch answers with the whole admin lookup, so it is a site admin's.
              actions: me?.can.administerSite ? (report) => <StrangersSwitch report={report} /> : undefined,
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
              replyOnDismiss: true,
            }}
          />
        </Card>
      </section>
      {/* Reported people stay a site admin's (drizzle/0224): 0218 opened the other queues to moderators, not this one. */}
      {me?.can.administerSite && (
        <section aria-labelledby="reports-people" className="space-y-4 pt-4">
          <h3 id="reports-people" className="text-lg font-semibold text-foreground">{tu.peopleHeading}</h3>
          <p className="text-sm text-muted-foreground">{tu.peopleIntro}</p>
          <Card className="overflow-hidden">
            {/* One item per case from the server: a person's open reports, or one verdict's. */}
            <ReportList<AdminUserReportCase>
              emptyText={tu.noUserReports}
              head={(item) => <UserReportHead item={item} />}
              buttonNames={(item) => {
                const name = item.reportedUser?.name?.trim() || tu.deletedPerson;
                return { handle: tu.handleAllFor(name), dismiss: tu.dismissAllFor(name) };
              }}
              source={{
                queryKey: [...STAFF_USER_REPORTS_KEY, "list"],
                list: (status, cursor) => getStaffUserReports({ status, cursor }),
                resolve: resolveStaffUserReport,
                onResolved: () => void queryClient.invalidateQueries({ queryKey: [...STAFF_USER_REPORTS_KEY, "counts"] }),
                pendingTotal: peoplePending,
              }}
            />
          </Card>
        </section>
      )}
    </div>
  );
}

/** `?fane=` to a filter; anything else is the open ones. */
function contentFilter(fane: string | null | undefined): ReportedContentFilter {
  return REPORTED_CONTENT_FILTERS.find((f) => f === fane) ?? "open";
}

/**
 * The posts and comments reported as illegal, one card each, newest report
 * first, with Theta's verdict (OSO-1595). THE FILTER LIVES IN THE ADDRESS
 * (`?fane=`, none for the open ones), as on a group's moderation queue.
 */
function ContentReports() {
  const t = useT(staffVerdictMessages);
  const td = useT(dmQueueMessages);
  const initial = useSearchParams()?.get("fane");
  const [filter, setFilterState] = useState<ReportedContentFilter>(() => contentFilter(initial));
  const setFilter = (next: ReportedContentFilter) => {
    setFilterState(next);
    const url = new URL(window.location.href);
    if (next === "open") url.searchParams.delete("fane");
    else url.searchParams.set("fane", next);
    window.history.replaceState(window.history.state, "", url);
  };
  const { data, isLoading, isError, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: [...STAFF_CONTENT_REPORTS_KEY, "list", filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => getStaffReportedContent(filter, pageParam),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
  });
  const gate = useLoadGate(!isLoading);
  const items = data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <div className="p-4 pb-0">
        {/* Grounds are thrown away in Windows high contrast: there the row gets
            an edge and the chosen filter the system's selection colours. Wraps
            rather than running past the card (WCAG 1.4.12). */}
        <div
          role="group"
          aria-label={t.filterLabel}
          className="flex flex-wrap gap-1 bg-muted rounded-lg p-1 forced-colors:border forced-colors:border-[color:CanvasText]"
        >
          {REPORTED_CONTENT_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              aria-pressed={filter === f}
              className={`flex-1 text-xs font-medium px-3 py-1.5 rounded-md transition-colors ${
                filter === f
                  ? `bg-surface text-foreground shadow-sm ${CHOSEN_FILL}`
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.filter(f)}
            </button>
          ))}
        </div>
      </div>
      {!gate.show ? (
        <Loader fill={false} className="px-4" />
      ) : isError ? (
        <p role="alert" className="text-center text-destructive text-sm py-12">{td.loadFailed}</p>
      ) : items.length === 0 ? (
        <p className="text-center text-subtle-foreground text-sm py-12">{t.empty(filter)}</p>
      ) : (
        <>
          <ul className="divide-y divide-muted">
            {items.map((item) => (
              <li key={item.postId} className="p-4">
                <ReportedContentCard item={item} />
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
      )}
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
      {report.group && (
        <Link href={`/grupper/${report.group.slug}`} className="inline-block mt-2 text-xs font-medium text-primary hover:underline">
          {report.group.name}
        </Link>
      )}
    </>
  );
}

/**
 * One case: who, how many reports in all, and the newest ones' reason,
 * reporter, time and words. The person's profile is a link, and acting on the
 * account is `/admin/brugere?id=`, shown only while the account exists. An
 * erased account's reports stay one case, "En slettet konto", by its id.
 */
function UserReportHead({ item }: { item: AdminUserReportCase }) {
  const tu = useT(userReportMessages);
  const name = personNameIn(useLocale());
  const id = item.reportedUserId;
  return (
    <>
      <ReportHeadline status={item.status}>
        {item.reportedUser ? (
          <Link href={`/profil/${id}`} className="hover:underline">
            {name(item.reportedUser)}
          </Link>
        ) : (
          tu.deletedPerson
        )}
      </ReportHeadline>
      <p className="text-xs text-subtle-foreground mt-1">
        {tu.reportCount(item.reportCount)} · {tu.personId(id)}
        {item.reportedUser && (
          <>
            {" · "}
            <Link href={`/admin/brugere?id=${id}`} className="font-medium text-primary hover:underline">
              {tu.openInUsers}
            </Link>
          </>
        )}
      </p>
      {item.reportCount > 1 && (
        <p className="text-xs text-subtle-foreground mt-1">
          {item.reasons.map((x) => tu.reasonCount(x.reason, x.count)).join(" · ")}
        </p>
      )}
      <ul className="mt-2 space-y-2">
        {item.reports.map((r) => (
          <li key={r.id} className="text-sm">
            <span className="font-medium text-foreground">{tu.reason(r.reason)}</span>{" "}
            <span className="text-xs text-subtle-foreground">
              {tu.reportedBy(name(r.reportedBy))} · <TimeAgo date={r.createdAt} />
            </span>
            {r.text && <p className="italic text-muted-foreground mt-0.5 whitespace-pre-wrap break-words">{r.text}</p>}
          </li>
        ))}
      </ul>
      {item.reportCount > item.reports.length && (
        <p className="text-xs text-subtle-foreground mt-2">{tu.olderNotShown(item.reportCount - item.reports.length, item.status === "pending")}</p>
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
