"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Group } from "@theta/api-client";
import { Avatar } from "@/components/ui/Avatar";
import { FavouriteStar } from "@/components/FavouriteStar";
import { GroupNotificationBell } from "@/components/GroupNotificationBell";
import { groupTabs } from "@/components/GroupHeader";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { flatMembers, useV1Members } from "@/lib/hooks/useMembers";
import { useT } from "@/lib/i18n/client";
import m from "@/experiments/channels/messages";
import { GroupAboutDialog, ICON_BUTTON } from "./GroupAboutDialog";
import mh from "@/lib/i18n/messages/cGroupHeader";


/**
 * A channel's header, after Slack's: the star and `# name` on the left — the
 * name opens the group's Om section — faces, bell and (for admins) the
 * cogwheel to group administration on the right, and the group's own tabs
 * underneath with Beskeder, this stream, first. The tabs are the group page's
 * (`groupTabs`), so hidden tabs and who-sees-what stay one rule — and the
 * tab pages draw this header too (`ChannelTabPage`), so the current tab is
 * read off the address.
 *
 * The header is a size container: the stream column, not the window, is what
 * gets narrow (a phone, or ~1100px with the thread open), and there the name
 * wins — the faces go (Medlemmer is a tab) and the name steps down a size.
 */
export function ChannelHeader({ group }: { group: Group }) {
  const t = useT(m);
  const th = useT(mh);
  const [aboutOpen, setAboutOpen] = useState(false);
  const { data: me } = useCurrentUser();
  const slug = group.slug;
  // An inherited admin (OSO-1508) has no membership here for the star or the bell to change (OSO-1513).
  const isMember = group.viewerMembership?.status === "active" && !group.viewerMembership.isInherited;
  const faces = flatMembers(
    useV1Members(
      slug,
      // The pictured members first, as GroupHeader's faces: the list's own
      // order leads with the admins, who may have no picture.
      { status: "active", limit: 3, sort: "avatarFirst" },
      // The member list is login-only and refused to a non-reader (OSO-695).
      { enabled: group.can.readContent && me != null },
    ).data,
  ).slice(0, 3);
  // Diskussion is this stream; Om is the name.
  const tabs = groupTabs(group).filter((tab) => tab.path !== "" && tab.path !== "/om");
  const pathname = usePathname();
  const onStream = pathname.startsWith("/gruppe-kanal/");

  return (
    <header className="@container shrink-0 border-b border-border bg-surface">
      <div className="flex items-center gap-1 @lg:gap-1.5 px-3 @lg:px-4 h-12">
        <Link href="/gruppe-kanal" aria-label={t.backToGroups} className="lg:hidden p-1 -ml-1 text-muted-foreground">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </Link>
        {isMember && (
          <FavouriteStar slug={slug} isFavourite={group.viewerMembership?.isFavourite ?? false} alwaysVisible />
        )}
        <h1 className="min-w-0">
          <button
            type="button"
            onClick={() => setAboutOpen(true)}
            aria-haspopup="dialog"
            title={t.showAbout(group.name)}
            className="max-w-full truncate rounded-md px-1 text-base @lg:text-lg font-bold text-foreground hover:bg-muted"
          >
            <span aria-hidden="true" className="text-subtle-foreground mr-1">{"#"}</span>
            {group.name}
          </button>
        </h1>

        <div className="ml-auto flex items-center gap-1 shrink-0">
          {faces.length > 0 && (
            <Link
              href={`/grupper/${slug}/medlemmer`}
              aria-label={t.members(group.memberCount)}
              className="hidden @lg:flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-muted"
            >
              <span aria-hidden="true" className="flex -space-x-1.5">
                {faces.map((f) => (
                  <span key={f.user.id} className="rounded-full ring-2 ring-surface">
                    <Avatar url={f.user.avatar.small} name={f.user.name ?? ""} size="xs" />
                  </span>
                ))}
              </span>
              <span aria-hidden="true" className="text-sm text-muted-foreground">{group.memberCount}</span>
            </Link>
          )}
          {isMember && <GroupNotificationBell groupId={group.id} groupSlug={slug} hiddenFromFeed={group.viewerMembership?.hiddenFromFeed ?? false} />}
          {group.can.moderate && (
            <Link href={`/grupper/${slug}/admin`} aria-label={th.administration} title={th.administration} className={ICON_BUTTON}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </Link>
          )}
        </div>
      </div>

      {group.can.readContent && (
        <nav aria-label={t.groupTabs} className="flex gap-1 overflow-x-auto px-3 text-sm">
          <HeaderTab href={`/gruppe-kanal/${slug}`} current={onStream}>
            {t.messagesTab}
          </HeaderTab>
          {tabs.map((tab) => {
            const href = `/grupper/${slug}${tab.path}`;
            return (
              <HeaderTab key={tab.path} href={href} current={pathname === href || pathname.startsWith(`${href}/`)}>
                {th[tab.label]}
              </HeaderTab>
            );
          })}
        </nav>
      )}

      {aboutOpen && <GroupAboutDialog group={group} onClose={() => setAboutOpen(false)} />}
    </header>
  );
}

function HeaderTab({ href, current, children }: { href: string; current: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={`shrink-0 border-b-2 px-2 pb-2 ${
        current ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
      }`}
    >
      {children}
    </Link>
  );
}
