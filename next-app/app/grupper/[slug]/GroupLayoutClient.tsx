"use client";

import type { ReactNode } from "react";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { isThetaError, type Group } from "@theta/api-client";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useKnownGroup } from "@/lib/hooks/useKnownGroup";
import { useUpdateMembership } from "@/lib/hooks/useMembers";
import { useMarkFollowVisited } from "@/lib/hooks/useFollowGroup";
import { PendingTabProvider, usePendingTab } from "@/components/PendingTab";
import { GroupRouteLoading, GroupTabLoading, isGroupTabPath } from "@/components/GroupTabLoading";
import { useLoadGate } from "@/components/ui/Loading";
import { PendingOutlet } from "@/components/NavigationPending";
import { usePendingNavigation } from "@/components/NavigationPendingContext";
import { GroupFrame, isGroupAdminPath, useAdminPageTitle } from "@/components/GroupFrame";
import { VerificationReturnNotice } from "@/components/interop/VerificationReturnNotice";
import { StaffGroupBar } from "@/components/StaffGroupBar";
import { isComposerRoute } from "@/lib/groupSlug";
import { useChannelMode } from "@/experiments/channels/mode";
import { ChannelTabPage, showsChannelHeader } from "@/experiments/channels/ChannelTabPage";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";
import { useScrollFloor } from "@/lib/hooks/useScrollFloor";

/**
 * THE SLUG IS THE ADDRESS (D8).
 *
 * This layout used to call `useGroupBySlug`, which resolved a slug to an id so
 * that every page under it could ask for the group a second time. `{ref}` is
 * either form in one path segment, so there is one read and the pages below
 * pass the slug straight through.
 *
 * A 404 IS A REAL ANSWER, NOT A FAILURE (D7). A Skjult group reached by its
 * legacy slug by a non-member, a group that was deleted and a group that never
 * existed are byte-identical by design, so this
 * renders "findes ikke" — the same thing a missing group gets — instead of
 * "kunne ikke indlæses" with a retry button. Offering to retry a correct
 * response is how a UI turns a closed disclosure back into an open one: the
 * page that says "something went wrong" for a Skjult group and "does not
 * exist" for a missing one has told the visitor which is which.
 *
 * THE GATE BELOW IS WHY `layout.tsx` IS A SERVER COMPONENT NOW, and why this
 * file exists at all — it is the old `layout.tsx`, unchanged apart from the
 * seed. Nothing under `/grupper/{slug}` renders until this query resolves, so
 * server-rendering the POST on the post page bought nothing on its own: that
 * page is `children` here, and `children` is three returns below a gate that
 * was still waiting on a browser fetch. `layout.tsx` reads the group document
 * server-side and hands it down as `initialGroup`, so `isLoading` is false on
 * the first render and the content below is reached.
 *
 * When the seed is absent — a 404, or a transport failure server-side — the
 * query runs from the browser exactly as it always did and all three states
 * below still mean what they meant.
 */
export default function GroupLayoutClient({
  children,
  params,
  initialGroup,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
  initialGroup?: Group | null;
}) {
  const t = useT(m);
  const { slug } = use(params);
  const pathname = usePathname();
  const incoming = usePendingNavigation()?.split("?")[0];
  // Known before this page came (the side menu's list, a visit before): its
  // frame was drawn while the page was on its way.
  // Read before `useV1Group` below puts this one in the cache.
  const knownBefore = !!useKnownGroup(slug);
  const [framed] = useState(knownBefore);
  const { data: group, isLoading, error, refetch } = useV1Group(slug, initialGroup);
  const channelMode = useChannelMode();

  /**
   * CLEARING THE UNREAD BADGE IS AN ACT NOW, not a side effect of reading.
   *
   * The legacy by-slug read stamped `last_visited_at` on its way past; §1.6
   * forbids a GET with a side effect, so `PATCH …/membership {hasVisited:
   * true}` is the explicit replacement. It is sent once per group per mount,
   * and only when there is something to clear and a membership to clear it on
   * — the route's WHERE clause carries `status = 'active'`, so a pending
   * applicant or an inherited parent admin would get a 404 for asking.
   */
  const markVisited = useUpdateMembership(slug);
  const stamped = useRef<string | null>(null);
  // Not from a composer route: opening the form is not reading the group.
  const canStamp =
    group?.viewerMembership?.status === "active" &&
    // An admin of a group above has no membership here to stamp (OSO-1528).
    !group.viewerMembership.isInherited &&
    group.unreadCount > 0 &&
    !isComposerRoute(pathname);
  useEffect(() => {
    if (!canStamp || stamped.current === slug) return;
    stamped.current = slug;
    markVisited.mutate({ hasVisited: true });
    // `markVisited` is a fresh object every render; the ref is the guard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canStamp, slug]);
  // OSO-1524: a follower's own count under Følger clears the same way, on its own address.
  const markFollowVisited = useMarkFollowVisited(slug);
  const followStamped = useRef<string | null>(null);
  const canStampFollow = !!group?.isFollowing && group.unreadCount > 0 && !isComposerRoute(pathname);
  useEffect(() => {
    if (!canStampFollow || followStamped.current === slug) return;
    followStamped.current = slug;
    markFollowVisited.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canStampFollow, slug]);

  // The group comes in whole — card, tabs and page — and fades in when the
  // reader waited for it.
  const arrival = useLoadGate(!isLoading && !!group, { once: true });

  if (isThetaError(error, "notFound")) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-2 text-center text-subtle-foreground">
        <div className="text-foreground font-semibold">{t.groupNotFound}</div>
        <div className="text-sm">{t.linkOutdated}</div>
      </div>
    );
  }

  // `!group`, not `!isLoading` (OSO-727, the fix OSO-691 made on the profile
  // page): the seed survives a failed background refetch, and react-query
  // keeps it in `data` while `status` goes to `error`. A group on screen must
  // not be swapped for this card. `!isLoading` never guarded anything —
  // `error` is only set once `isPending` is false.
  if (error && !group) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-2 text-center text-subtle-foreground">
        <div>{t.groupLoadFailed}</div>
        <div className="text-sm">{t.checkConnection}</div>
        <button
          type="button"
          onClick={() => refetch()}
          className="text-primary underline"
        >
          {t.tryAgain}
        </button>
      </div>
    );
  }

  // Nothing for a second, then the loader (or a post page's own placeholder).
  if (isLoading || !group || !arrival.show) return <GroupRouteLoading pathname={pathname} />;

  // Where you are — or, a link to another of the group's pages on its way,
  // where you are going: the card or the back link above it follows at once.
  const shownPath =
    incoming && (incoming === `/grupper/${group.slug}` || incoming.startsWith(`/grupper/${group.slug}/`))
      ? incoming
      : pathname;

  // The composer routes keep the gate above — they need the group — but not
  // the header: the page is the form and nothing else.
  if (isComposerRoute(pathname)) return children;

  // Channel mode (OSO-855): a member's tab pages wear the channel's header.
  if (channelMode && showsChannelHeader(group, pathname)) {
    return <ChannelTabPage group={group}>{children}</ChannelTabPage>;
  }

  return (
    <PendingTabProvider>
      {/* A group already drawn while it was on its way (`GroupRouteLoading`)
          keeps its frame still: only the page under it fades in. */}
      {/* Back from a verification provider (contracts §6): "Du er nu
          verificeret som …-medlem og meldt ind i …", above the card, where
          the person lands. */}
      <GroupFrame
        group={group}
        path={shownPath}
        className={arrival.fade && !framed ? "animate-arrive" : undefined}
        notice={
          <>
            <VerificationReturnNotice />
            <StaffGroupBar group={group} />
          </>
        }
      >
        <TabPage basePath={`/grupper/${group.slug}`} group={group} arrive={arrival.fade && framed}>
          {children}
        </TabPage>
      </GroupFrame>
    </PendingTabProvider>
  );
}

/**
 * The page under the tabs — or, from the tap on a tab until its page arrives,
 * nothing for a second and then the loader (`PendingTab`, `GroupTabLoading`):
 * the tapped tab shows at once that it was taken, and the page fades in.
 */
function TabPage({
  basePath,
  group,
  arrive,
  children,
}: {
  basePath: string;
  group: Group;
  /** The page came with its group, under a frame that was there already: it fades in. */
  arrive: boolean;
  children: ReactNode;
}) {
  const pending = usePendingTab();
  const pathname = usePathname();
  // A LINK TO ANOTHER OF THE GROUP'S PAGES — the faces to Medlemmer,
  // "Administration ›" — stands here too, like a tab (`NavigationPending`):
  // from one tab page to another, not from a post, which has no card above it.
  const ownTab = useCallback(
    (path: string) => isGroupTabPath(basePath, path.split("?")[0]) && isGroupTabPath(basePath, pathname),
    [basePath, pathname],
  );
  const adminTitle = useAdminPageTitle(group);
  // THE PAGE FADES IN WHERE IT WAS AWAITED: from a tap on a tab, or a link
  // to another of the group's pages, until the page has come. Decided while
  // adjusting state in render, so the arriving page's first paint has it.
  const incoming = usePendingNavigation()?.split("?")[0];
  const placeholderUp = !!pending || (!!incoming && ownTab(incoming));
  const [fadeIn, setFadeIn] = useState<{ waiting: boolean; path: string | null }>({ waiting: false, path: null });
  if (placeholderUp && !fadeIn.waiting) setFadeIn({ waiting: true, path: null });
  if (!placeholderUp && fadeIn.waiting) setFadeIn({ waiting: false, path: pathname });

  // NEVER SHORTER THAN WHERE THE READER STANDS. Swapping a long page for its
  // placeholder — or for a shorter page — made the document shorter than where
  // the reader stood, and the browser pulled them up: the "jump to the top" on
  // a tab tap. The floor holds the page there, and no taller, so a page that
  // fits on the screen does not scroll (`useScrollFloor`).
  const floor = useScrollFloor<HTMLDivElement>();
  return (
    <div ref={floor}>
      <PendingOutlet
        claims={ownTab}
        placeholder={(path) => (
          <GroupTabLoading basePath={basePath} href={path.split("?")[0]} adminTitle={adminTitle(path)} />
        )}
      >
        {pending ? (
          <GroupTabLoading basePath={basePath} href={pending.href} adminTitle={pending.label} />
        ) : (
          // An administration page's title was there from the tap
          // (`GroupTabLoading`), so it does not fade in again: only what is
          // under it does, by itself (`AdminCard`).
          <div
            key={pathname}
            className={(fadeIn.path === pathname || arrive) && !isGroupAdminPath(pathname) ? "animate-arrive" : undefined}
          >
            {children}
          </div>
        )}
      </PendingOutlet>
    </div>
  );
}

