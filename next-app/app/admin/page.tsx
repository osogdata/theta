"use client";

import Link from "next/link";
import { PageHeader } from "@/components/ui/PageHeader";
import { ADMIN_FIGURES_GRID, AdminCard as Card, AdminDashboardLoading } from "@/components/AdminSection";
import { LoadGate } from "@/components/ui/Loading";
import { Avatar } from "@/components/ui/Avatar";
import { Card as Frame } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { TimeAgo } from "@/components/TimeAgo";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useAdminStats } from "@/lib/hooks/useAdminStats";
import type { NewUser, NewGroup, ActiveGroup, ActivityDay, AdminTotals } from "@/lib/hooks/useAdminStats";
import { useTitle } from "@/lib/hooks/useTitle";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/admin";
import { GroupInitial } from "@/components/GroupInitial";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";

export default function AdminPage() {
  const t = useT(m);
  useTitle(t.title);
  const { data: me, isLoading: userLoading } = useMe();
  const { data: stats, isLoading: statsLoading } = useAdminStats();

  // Before anything is known: the dashboard's heading and the loader (`AdminSection`).
  if (userLoading) return <AdminDashboardLoading />;
  // `can.administerSite` is the server's own predicate — the same one
  // `GET /admin/stats` enforces in SQL — not a role the client re-derives (D11).
  if (!me?.can.administerSite) {
    return (
      <div className="min-h-screen bg-ground flex items-center justify-center">
        <p className="text-muted-foreground">{t.noAccess}</p>
      </div>
    );
  }

  // The frame and the menu (Dashboard, Feedback log, Experiments) are the layout's.
  return (
    <div className="pb-6">
        <PageHeader title={t.heading} as="h2" className={PHONE_HIDDEN_TITLE} />
        <div className="space-y-6">

        {/* The figures fade in when they came after a wait (2026-10-23). */}
        <LoadGate ready={!statsLoading} once className="space-y-6">
          {() =>
            stats ? (
              <>
                <StatsCards totals={stats.totals} />
                <ActivityChart data={stats.activity} days={stats.activityDays} />
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <NewUsers users={stats.newUsers} />
                  <NewGroups groups={stats.newGroups} />
                  <TopGroups groups={stats.mostActiveGroups} days={stats.topDays} />
                </div>
              </>
            ) : null
          }
        </LoadGate>
        </div>
    </div>
  );
}

function StatsCards({ totals }: { totals: AdminTotals }) {
  const t = useT(m);
  const locale = useLocale();
  const cards = [
    { label: t.users, value: totals.userCount },
    { label: t.groups, value: totals.groupCount },
    { label: t.posts, value: totals.postCount },
    { label: t.comments, value: totals.commentCount },
    { label: t.events, value: totals.eventCount },
    { label: t.memberships, value: totals.membershipCount },
    { label: t.dmMessages, value: totals.dmMessageCount },
  ];
  return (
    // As many in a row as fit at a width that holds "1.234.567" (`AdminSection`).
    <div className={ADMIN_FIGURES_GRID}>
      {cards.map((c) => (
        <Frame key={c.label} className="p-4 text-center">
          {/* A figure an older server does not send yet reads "–", not a crash. */}
          <p className="text-xl sm:text-2xl font-bold text-foreground tabular-nums">
            {typeof c.value === "number" ? c.value.toLocaleString(INTL_TAG[locale]) : "–"}
          </p>
          <p className="text-xs text-muted-foreground mt-1">{c.label}</p>
        </Frame>
      ))}
    </div>
  );
}

function ActivityChart({ data, days }: { data: ActivityDay[]; days: number }) {
  const t = useT(m);
  return (
    <Card title={t.activity} subtitle={t.lastDays(days)}>
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
            <XAxis
              dataKey="date"
              tickFormatter={(d: string) => d.slice(5)}
              tick={{ fontSize: 11 }}
              stroke="#9ca3af"
            />
            <YAxis tick={{ fontSize: 11 }} stroke="#9ca3af" />
            <Tooltip
              contentStyle={{ backgroundColor: "#1f2937", border: "none", borderRadius: 8, fontSize: 12 }}
              labelStyle={{ color: "#f3f4f6" }}
              itemStyle={{ color: "#f3f4f6" }}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Line type="monotone" dataKey="userCount" name={t.newUsers} stroke="#6e31ff" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="postCount" name={t.posts} stroke="#10b981" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="commentCount" name={t.comments} stroke="#f59e0b" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="eventCount" name={t.events} stroke="#2b7e65" strokeWidth={2} dot={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}


const ROW_CLASS =
  "flex items-center gap-3 px-2 py-2 rounded-lg hover:bg-surface-2 transition-colors";

function NewUsers({ users }: { users: NewUser[] }) {
  const t = useT(m);
  return (
    <Card title={t.newUsers}>
      <div className="space-y-1">
        {/* A `UserSummary` with a finished avatar URL per rendition — no
            `{size}` template to interpolate — and NO `username`: people are
            id-addressed (O-21/O-22) and the name is what shows. */}
        {users.map(({ user, createdAt }) => (
          <Link key={user.id} href={`/profil/${user.id}`} className={ROW_CLASS}>
            <Avatar url={user.avatar.small} name={user.name ?? ""} size="sm" />
            <p className="flex-1 min-w-0 text-sm font-medium text-foreground truncate">
              {user.name || t.unknownUser}
            </p>
            <span className="shrink-0">
              <TimeAgo date={createdAt} />
            </span>
          </Link>
        ))}
        {users.length === 0 && <p className="text-sm text-subtle-foreground">{t.noData}</p>}
      </div>
    </Card>
  );
}

/** The group's cover, or its initial on its own colour (`GroupInitial`, as the side menu draws it) when it has none. */
function GroupThumb({ id, name, url }: { id: number; name: string; url: string | null }) {
  return url ? (
    <img src={url} alt="" className="w-10 h-10 rounded-lg object-cover shrink-0" />
  ) : (
    <GroupInitial id={id} name={name} className="w-10 h-10 rounded-lg text-sm font-bold shrink-0" />
  );
}

function NewGroups({ groups }: { groups: NewGroup[] }) {
  const t = useT(m);
  return (
    <Card title={t.newGroups}>
      <div className="space-y-1">
        {groups.map(({ group, coverImageUrl, memberCount, createdAt }) => (
          <Link key={group.id} href={`/grupper/${group.slug}`} className={ROW_CLASS}>
            <GroupThumb id={group.id} name={group.name} url={coverImageUrl} />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground truncate">{group.name}</p>
              <p className="text-xs text-subtle-foreground">{t.members(memberCount)}</p>
            </div>
            <span className="shrink-0">
              <TimeAgo date={createdAt} />
            </span>
          </Link>
        ))}
        {groups.length === 0 && <p className="text-sm text-subtle-foreground">{t.noData}</p>}
      </div>
    </Card>
  );
}

/** Each row carries a bar for its share of the busiest group's posts. */
function TopGroups({ groups, days }: { groups: ActiveGroup[]; days: number }) {
  const t = useT(m);
  const most = Math.max(1, ...groups.map((g) => g.postCount));
  return (
    <Card title={t.mostActiveGroups} subtitle={t.lastDays(days)}>
      <div className="space-y-1">
        {groups.map(({ group, coverImageUrl, memberCount, postCount }) => (
          <Link key={group.id} href={`/grupper/${group.slug}`} className={ROW_CLASS}>
            <GroupThumb id={group.id} name={group.name} url={coverImageUrl} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <p className="flex-1 min-w-0 text-sm font-medium text-foreground truncate">
                  {group.name}
                </p>
                <Badge tone="primary" className="tabular-nums">
                  {t.groupPosts(postCount)}
                </Badge>
              </div>
              <p className="text-xs text-subtle-foreground">{t.members(memberCount)}</p>
              <div className="mt-1.5 h-1 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${(postCount / most) * 100}%` }}
                />
              </div>
            </div>
          </Link>
        ))}
        {groups.length === 0 && <p className="text-sm text-subtle-foreground">{t.noData}</p>}
      </div>
    </Card>
  );
}
