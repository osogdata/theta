"use client";

import { errorText } from "@/lib/errors";
import { useState, type Ref } from "react";
import Link from "next/link";
import { isThetaError, type Group } from "@theta/api-client";
import { useV1Members, flatMembers } from "@/lib/hooks/useMembers";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { Loader, useLoadGate } from "./ui/Loading";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { Avatar } from "./ui/Avatar";
import { BotBadge } from "./BotBadge";
import { NameBadge } from "./NameBadge";
import { Input } from "./ui/Input";
import { AffiliationChip } from "./AffiliationChip";
import { ProfileHoverCard } from "./ProfileHoverCard";
import { memberCountLabel } from "@/lib/counts";
import { SignInToSee } from "./SignInToSee";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cMembers";
import suspension from "@/lib/i18n/messages/suspension";
import { formatDate } from "@/lib/dates";
import { Badge } from "./ui/Badge";
import common from "@/lib/i18n/messages/common";

const ROLE_LABELS: Record<string, "roleAdmin" | "roleModerator" | "roleMember"> = {
  admin: "roleAdmin",
  moderator: "roleModerator",
  member: "roleMember",
};

const ROLE_COLORS: Record<string, string> = {
  admin: "bg-primary-muted/50 text-primary-muted-foreground",
  moderator: "bg-warning-muted text-warning-muted-foreground high-contrast:shadow-[inset_0_0_0_1px_currentColor]",
  member: "bg-muted text-muted-foreground",
};

/**
 * The member list.
 *
 * YOU ARE AT THE TOP, if you are a member: your own row first, wherever the
 * list would have put you — found by your name, since the list is paged and
 * you may be on a later page — and not again further down. While a search is
 * typed the list is the search's, you included where you match.
 *
 * `meta.total` IS GONE (D4) and with it the "N medlemmer i alt" line that used
 * to be computed from a COUNT(*) alongside the page. The number is on the
 * group document — the same `memberCount` the header and every card show — so
 * the figure at the bottom of this list and the figure at the top of the page
 * can no longer disagree, which they could and did whenever the two queries
 * ran either side of a join.
 *
 * `?page=` is gone too: this walks cursors, so the list no longer silently
 * stops at thirty.
 */
export function MemberGrid({
  groupRef,
  groupId,
  memberCount,
  group,
  searchRef,
}: {
  groupRef: string;
  /** Makes the hover card group-scoped: role, "medlem siden". */
  groupId?: number;
  memberCount: number;
  /** The group itself: whether you are in it, and whether you may leave it. */
  group?: Group;
  /** The search field, for the page to put focus on (OSO-1252: after the last request). */
  searchRef?: Ref<HTMLInputElement>;
}) {
  const locale = useLocale();
  const t = useT(m);
  const ts = useT(suspension);
  const tc = useT(common);
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 250);
  /**
   * SIGNED OUT, THE LIST IS SIGNED-IN ONLY — OSO-695, public group or not.
   * `enabled` gates on the session the same way `GroupHeader`'s facepile
   * does, so a signed-out reader costs no doomed 401; the arm below also
   * reads the 401 itself, for the session that lapses on the page. The count
   * is the group document's and stays; the names do not.
   */
  const signedIn = useSignedIn();
  const query = useV1Members(
    groupRef,
    {
      q: q || undefined,
      includeInherited: true,
    },
    { enabled: signedIn === true },
  );
  /**
   * THE GROUP'S BOT, IN A SPOT OF ITS OWN (drizzle/0104). It is not one of
   * the members the list and `memberCount` count, but it posts and answers
   * here, so the page says it is here and what it is. Not while searching:
   * the search box asks about people.
   */
  const botQuery = useV1Members(
    groupRef,
    { bots: "only" },
    { enabled: signedIn === true && !q },
  );
  const bot = q ? undefined : flatMembers(botQuery.data)[0];
  const { data: me } = useCurrentUser();
  const isMember = group?.viewerMembership?.status === "active";
  const ownQuery = useV1Members(
    groupRef,
    { q: me?.name ?? undefined, includeInherited: true },
    { enabled: signedIn === true && isMember && !!me?.name && !q },
  );
  const own = !q && isMember ? flatMembers(ownQuery.data).find((row) => row.user.id === me?.id) : undefined;
  const members = [
    ...(own ? [own] : []),
    ...flatMembers(query.data).filter((row) => !own || row.user.id !== own.user.id),
  ];

  // The search field comes with the first rows; a search reloads only the rows.
  const arrival = useLoadGate(!query.isPending, { once: true });
  const rows = useLoadGate(!query.isPending);

  if (signedIn === false || isThetaError(query.error, "unauthenticated")) {
    return (
      <div>
        <SignInToSee what={t.theGroupsMembers} />
        <p className="text-xs text-subtle-foreground text-center mt-4">
          {t.inTotal(memberCountLabel(memberCount, locale))}
        </p>
      </div>
    );
  }

  if (!arrival.show) return <Loader />;

  return (
    <div className={arrival.fade ? "animate-arrive" : undefined}>
      <Input
        ref={searchRef}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t.searchMembers}
        className="w-full border border-border bg-surface text-foreground rounded-lg px-4 py-2 text-sm mb-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
      />

      {/* `isPending`, not `isLoading`: the server renders a query that has not
          started as idle (`isLoading` false) while the browser's first render
          already counts it as fetching (`isLoading` true), so the placeholders
          came and went between the two and React threw the list away and drew
          it again (a hydration mismatch). Pending is the same in both. */}
      {bot && (
        <section aria-labelledby="group-bot-heading" className="mb-4 rounded-lg bg-muted px-3 py-2">
          <h3 id="group-bot-heading" className="text-xs font-medium text-subtle-foreground">
            {t.theGroupsBot}
          </h3>
          <div className="flex items-center gap-3 py-2">
            <ProfileHoverCard userId={bot.user.id} categoryId={groupId}>
              <Link href={`/profil/${bot.user.id}`} tabIndex={-1} aria-hidden>
                <Avatar url={bot.user.avatar.medium} name={bot.user.name ?? ""} />
              </Link>
            </ProfileHoverCard>
            <div className="flex items-center gap-1.5 min-w-0">
              <ProfileHoverCard userId={bot.user.id} categoryId={groupId} className="min-w-0">
                <Link href={`/profil/${bot.user.id}`} className="block min-w-0">
                  <p className="font-medium text-sm text-foreground truncate hover:underline">
                    {bot.user.name}
                  </p>
                </Link>
              </ProfileHoverCard>
              <BotBadge className="shrink-0" />
            </div>
          </div>
        </section>
      )}

      {!rows.show && <Loader />}

      <div className={`divide-y divide-muted${rows.fade ? " animate-arrive" : ""}`} hidden={!rows.show}>
        {members.map((member) => (
          <div key={member.user.id} className="flex items-center gap-3 py-3">
            {/* `/profil/{id}` — the only profile address (O-21a). */}
            <ProfileHoverCard userId={member.user.id} categoryId={groupId}>
              {/* Mouse target only, as in PostCard: the name is the same
                  link, so keyboard and screen reader meet the member once. */}
              <Link href={`/profil/${member.user.id}`} tabIndex={-1} aria-hidden>
                <Avatar url={member.user.avatar.medium} name={member.user.name ?? ""} />
              </Link>
            </ProfileHoverCard>
            <div className="flex-1 min-w-0">
              {/* The group's bot has its own spot above (drizzle/0104); the
                  badge stays for a backend from before that, which still
                  lists it here — a name and an avatar in a roster read as a
                  person. */}
              <div className="flex items-center gap-1.5 min-w-0">
                <ProfileHoverCard userId={member.user.id} categoryId={groupId} className="min-w-0">
                  <Link href={`/profil/${member.user.id}`} className="block min-w-0">
                    <p className="font-medium text-sm text-foreground truncate hover:underline">
                      {member.user.name}
                    </p>
                  </Link>
                </ProfileHoverCard>
                <NameBadge nameVerified={member.user.nameVerified} />
                {member.user.isBot && <BotBadge className="shrink-0" />}
                {/* OSO-1105. The server sends `suspendedUntil` to moderators and
                    to the member themselves only; everybody else sees an
                    ordinary member, which is the point. */}
                {member.suspendedUntil && (
                  <Badge tone="warning" className="shrink-0">
                    {ts.suspendedUntilShort(formatDate(member.suspendedUntil, locale))}
                  </Badge>
                )}
              </div>
              {/* AN INHERITED ROW IS AN ANCESTOR'S ADMIN, and `inheritedFrom`
                  is the nearest ancestor they actively admin (OSO-1375: the
                  root or the middle group), named by the server. See
                  `blockedOn`: a DIRECT member who also administers the parent
                  is no longer distinguishable here. */}
              {member.isInherited && member.inheritedFrom && (
                <AffiliationChip affiliation={member.inheritedFrom} inherited className="mt-1" />
              )}
            </div>
            {/* Your own role too is only a label: the way out of the group is
                the membership button beside the bell (`GroupHeader`). */}
            <span
              className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${
                ROLE_COLORS[member.role] || ROLE_COLORS.member
              }`}
            >
              {ROLE_LABELS[member.role] ? t[ROLE_LABELS[member.role]] : member.role}
            </span>
          </div>
        ))}
      </div>

      {query.hasNextPage && (
        <button
          type="button"
          onClick={() => query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
          className="w-full py-3 text-sm text-primary hover:underline disabled:opacity-50"
        >
          {query.isFetchingNextPage ? t.loadingDots : tc.showMore}
        </button>
      )}

      {/* The server gives somebody outside the group the first rows only
          (`PEOPLE_PAGE`, backend people-allowance.ts): say so, or a short list
          reads as the whole group. */}
      {!q && !isMember && !query.isPending && !query.hasNextPage && members.length < memberCount && (
        <p className="text-sm text-subtle-foreground text-center mt-4">{t.onlyMembersSeeAll}</p>
      )}
      {isThetaError(query.error, "rateLimited") && (
        <p role="status" className="text-sm text-subtle-foreground text-center mt-4">
          {errorText(query.error, t.memberListsToday)}
        </p>
      )}

      {!query.isPending && (
        <p className="text-xs text-subtle-foreground text-center mt-4">
          {t.inTotal(memberCountLabel(memberCount, locale))}
        </p>
      )}
    </div>
  );
}
