"use client";

import type { ReactNode } from "react";
import { SectionFrame, type SectionItem } from "./SectionMenu";
import { Card } from "./ui/Card";
import { PageHeader } from "./ui/PageHeader";
import { Loader } from "./ui/Loading";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/admin";
import mf from "@/lib/i18n/messages/adminFeedback";
import mv from "@/lib/i18n/messages/adminVerification";
import mo from "@/lib/i18n/messages/organisations";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useStaffDmReportCount, useStaffGroupReportCount } from "@/lib/hooks/useStaffDmReports";

/**
 * THE SITE'S OWN ADMINISTRATION — a section with its own pages, framed like
 * the settings (`SectionMenu`): Dashboard, Feedback log, Reports, Users, Verification, Calls, Experiments and Site settings. "Feedback log",
 * not "Feedback": the side menu's Feedback is where anybody writes one.
 * Reports (OSO-1341) carries the number of DM reports, and of reported groups
 * (OSO-1527), waiting for Theta's staff.
 */
function useAdminItems(): SectionItem[] {
  const t = useT(m);
  const tv = useT(mv);
  const to = useT(mo);
  const { data: me } = useMe();
  const waiting = (useStaffDmReportCount() ?? 0) + (useStaffGroupReportCount() ?? 0);
  const items: SectionItem[] = [
    {
      href: "/admin",
      label: t.navDashboard,
      icon: (
        <>
          <rect x="3" y="3" width="7" height="9" rx="1" />
          <rect x="14" y="3" width="7" height="5" rx="1" />
          <rect x="14" y="12" width="7" height="9" rx="1" />
          <rect x="3" y="16" width="7" height="5" rx="1" />
        </>
      ),
    },
    {
      href: "/admin/feedback",
      label: t.navFeedbackLog,
      icon: (
        <>
          <path d="M22 12h-6l-2 3h-4l-2-3H2" />
          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </>
      ),
    },
    {
      href: "/admin/reports",
      label: t.navReports,
      badge: { count: waiting, label: t.waiting(waiting) },
      // A flag.
      icon: (
        <>
          <path d="M4 22V4" />
          <path d="M4 4h12l-2 4 2 4H4" />
        </>
      ),
    },
    {
      // Suspend or delete a person's account.
      href: "/admin/brugere",
      label: t.navUsers,
      // Two people.
      icon: (
        <>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </>
      ),
    },
    {
      // OSO-1577: meeting requests, and granting "Verificeret af Theta".
      href: "/admin/verificering",
      label: tv.nav,
      icon: (
        <>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <polyline points="9 12 11 14 15 10" />
        </>
      ),
    },
    {
      // Organisationskonti (drizzle/0216): the list, and creating one without MitID Erhverv.
      href: "/admin/organisationer",
      label: to.adminTitle,
      // A building.
      icon: (
        <>
          <path d="M3 21h18" />
          <path d="M5 21V7l7-4 7 4v14" />
          <path d="M9 21v-6h6v6" />
        </>
      ),
    },
    {
      // Experiment `calls`: the newest calls with stats, logs and feedback.
      href: "/admin/opkald",
      label: t.navCalls,
      // A phone handset.
      icon: (
        <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
      ),
    },
    {
      href: "/admin/indstillinger",
      label: t.siteSettings,
      icon: <path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4h4v4H7zM13 10h4v4h-4zM7 16h4v4H7z" />,
    },
    {
      href: "/admin/experiments",
      label: t.navExperiments,
      // A flask.
      icon: (
        <>
          <path d="M9 3h6" />
          <path d="M10 3v6.5L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9.5V3" />
          <path d="M7 15h10" />
        </>
      ),
    },
  ];
  // A site moderator has the report queues and nothing else. Until `me` is here: the whole menu, as before.
  return me && !me.can.administerSite ? items.filter((item) => item.href === "/admin/reports") : items;
}

export function AdminFrame({ children }: { children: ReactNode }) {
  const t = useT(m);
  // The dashboard is wide (six figures in a row, three lists side by side).
  return (
    <SectionFrame id="admin-menu-heading" heading={t.sectionHeading} items={useAdminItems()} contentClassName="">
      {children}
    </SectionFrame>
  );
}

/** Whether `path` is one of the administration's pages. */
export function isAdminPath(path: string): boolean {
  return /^\/admin(\/|$|\?)/.test(path);
}

/** An administration card: its title and line over its contents. */
export function AdminCard({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <Card className="overflow-hidden p-5">
      <h3 className="text-lg font-bold text-foreground">{title}</h3>
      {subtitle && <p className="text-sm text-muted-foreground mt-0.5">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </Card>
  );
}

/**
 * The dashboard's seven figures. Two to a row on a phone, the seventh across
 * both; from `sm` as many as fit at 10.5rem each, which is room for
 * "1.234.567" in the big type (seven in a row at 2xl left "100.963" 100px
 * where it needs 105).
 */
export const ADMIN_FIGURES_GRID =
  "grid grid-cols-2 [&>*:last-child]:col-span-2 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] sm:[&>*:last-child]:col-span-1 gap-4";

/**
 * The dashboard before its figures (2026-10-23): its heading, and the loader
 * where the figures will be — the page's own loading view, and what a tap on
 * Dashboard draws at once.
 */
export function AdminDashboardLoading() {
  const t = useT(m);
  return (
    <div>
      <PageHeader title={t.heading} as="h2" className={PHONE_HIDDEN_TITLE} />
      <Loader />
    </div>
  );
}

/**
 * The Feedback log before its items: its heading, and the loader — the
 * page's own loading view, and what a tap on Feedback log draws at once.
 */
export function FeedbackLogLoading() {
  const t = useT(mf);
  // As wide as the page itself (`max-w-3xl`), not the whole column.
  return (
    <div className="max-w-3xl space-y-6">
      <h2 aria-hidden className={`text-2xl font-bold text-foreground ${PHONE_HIDDEN_TITLE}`}>{t.heading}</h2>
      <Loader />
    </div>
  );
}

export function SiteSettingsLoading() {
  const t = useT(m);
  return (
    <div>
      <PageHeader title={t.siteSettings} as="h2" className={PHONE_HIDDEN_TITLE} />
      <Loader />
    </div>
  );
}

/** The experiments page before it arrives: its heading, and the loader. */
export function AdminExperimentsLoading() {
  const t = useT(m);
  return (
    <div>
      <PageHeader title={t.navExperiments} as="h2" className={PHONE_HIDDEN_TITLE} />
      <Loader />
    </div>
  );
}

/** `/admin/brugere` before it arrives: its heading, and the loader. */
export function AdminUsersLoading() {
  const t = useT(m);
  return (
    <div>
      <PageHeader title={t.navUsers} as="h2" className={PHONE_HIDDEN_TITLE} />
      <Loader />
    </div>
  );
}

/** `/admin/verificering` before it arrives: its heading, and the loader. */
export function AdminVerificationLoading() {
  const t = useT(mv);
  return (
    <div>
      <PageHeader title={t.nav} as="h2" className={PHONE_HIDDEN_TITLE} />
      <Loader />
    </div>
  );
}

/** The staff report queue before it arrives: its heading, and the loader. */
export function AdminReportsLoading() {
  const t = useT(m);
  return (
    <div>
      <PageHeader title={t.navReports} as="h2" className={PHONE_HIDDEN_TITLE} />
      <Loader />
    </div>
  );
}

/** `/admin/opkald` before it arrives: its heading, and the loader. */
export function AdminCallsLoading() {
  const t = useT(m);
  return (
    <div>
      <PageHeader title={t.navCalls} as="h2" className={PHONE_HIDDEN_TITLE} />
      <Loader />
    </div>
  );
}

/** An administration page before it arrives. */
export function AdminSectionPageLoading({ path }: { path: string }) {
  if (/^\/admin\/feedback/.test(path)) return <FeedbackLogLoading />;
  if (/^\/admin\/reports/.test(path)) return <AdminReportsLoading />;
  if (/^\/admin\/indstillinger/.test(path)) return <SiteSettingsLoading />;
  if (/^\/admin\/experiments/.test(path)) return <AdminExperimentsLoading />;
  if (/^\/admin\/verificering/.test(path)) return <AdminVerificationLoading />;
  if (/^\/admin\/brugere/.test(path)) return <AdminUsersLoading />;
  if (/^\/admin\/opkald/.test(path)) return <AdminCallsLoading />;
  return <AdminDashboardLoading />;
}
