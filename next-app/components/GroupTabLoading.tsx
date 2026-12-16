"use client";

import type { Group } from "@theta/api-client";
import { Loader } from "./ui/Loading";
import { GroupFrame, useAdminPageTitle } from "./GroupFrame";
import { PendingTabProvider } from "./PendingTab";
import { AdminPageTitle, useAdminPageTitleFor } from "./GroupAdminFrame";
import { PostPageLoading } from "./PostPageLoading";
import { BotIntro } from "./BotIntro";
import { useChannelMode } from "@/experiments/channels/mode";
import { useKnownGroup } from "@/lib/hooks/useKnownGroup";

/**
 * A GROUP PAGE ON ITS WAY (2026-10-21): the group card and its tabs stay, the
 * tapped tab already marked; under them nothing for a second, then the loader
 * (`ui/Loading`). The page fades in when it comes. An administration page's
 * title is its frame: it is there at once, where the page has it, the loader
 * under it (2026-10-23).
 */

/**
 * The group's own pages under its card — the tabs and the admin pages — that
 * `GroupTabLoading` stands in for. Not a post, a composer, or anything newer.
 */
const TAB_SECTIONS = new Set(["", "chat", "om", "medlemmer", "medier", "begivenheder", "undergrupper", "dokumenter", "emojis", "admin"]);

export function isGroupTabPath(basePath: string, path: string): boolean {
  if (path !== basePath && !path.startsWith(`${basePath}/`)) return false;
  const [section = "", sub] = path.slice(basePath.length).replace(/^\//, "").replace(/\/$/, "").split("/");
  return TAB_SECTIONS.has(section) && (section === "admin" || sub === undefined);
}

/**
 * The group page at `href` (below the group card) before it arrives.
 * `adminTitle` names an admin page — the tapped tab's own label.
 */
export function GroupTabLoading({
  basePath,
  href,
  adminTitle,
}: {
  basePath: string;
  href: string;
  adminTitle?: string;
}) {
  const [section, page = ""] = href.slice(basePath.length).replace(/^\//, "").split("/");
  const titleFor = useAdminPageTitleFor();
  if (section !== "admin") return <Loader />;
  return (
    <div className="space-y-4">
      <AdminPageTitle title={titleFor(page) ?? adminTitle ?? ""} />
      {page === "bot" && <BotIntro />}
      <Loader />
    </div>
  );
}

/** `/grupper/{slug}/opslag/{id}` — a post's own page, not its editor. */
const POST_PATH = /^\/grupper\/[^/]+\/opslag\/[^/]+\/?$/;

/**
 * Whichever group page `pathname` is, before its group arrives: nothing for a
 * second, then the loader. A group this browser already knows — from the side
 * menu, or a visit before — has its frame at once, card and tabs, with the
 * loader under them (2026-10-22). A post's own page has its own frame — the
 * way back and the loader (`PostPageLoading`).
 */
export function GroupRouteLoading({ pathname }: { pathname: string }) {
  const slug = pathname.split("/")[2] ?? "";
  const group = useKnownGroup(slug);
  const channelMode = useChannelMode();
  if (POST_PATH.test(pathname)) return <PostPageLoading />;
  const basePath = `/grupper/${slug}`;
  // Not a channel's header, or a composer's page, which has no frame.
  if (!group || channelMode || !isGroupTabPath(basePath, pathname)) return <Loader />;
  return <KnownGroupLoading group={group} pathname={pathname} />;
}

function KnownGroupLoading({ group, pathname }: { group: Group; pathname: string }) {
  const adminTitle = useAdminPageTitle(group);
  return (
    <PendingTabProvider>
      <GroupFrame group={group} path={pathname}>
        <GroupTabLoading basePath={`/grupper/${group.slug}`} href={pathname} adminTitle={adminTitle(pathname)} />
      </GroupFrame>
    </PendingTabProvider>
  );
}
