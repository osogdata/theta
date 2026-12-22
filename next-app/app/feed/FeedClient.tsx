"use client";

import { Fragment, useRef, useEffect, useState } from "react";
import Link from "next/link";
import type { GroupFeedSort } from "@theta/api-client";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useHomeFeed, type HomeFeedSeed } from "@/lib/hooks/useHomeFeed";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { useFrozenFeedOrder } from "@/lib/hooks/useFrozenFeedOrder";
import { PostCard } from "@/components/PostCard";
import { FeedSortMenu } from "@/components/FeedSortMenu";
import { FeedTabs, useFeedTab } from "@/experiments/news/FeedTabs";
import { NewsPanel } from "@/experiments/news/NewsTab";
import { SideMenu } from "@/components/SideMenu";
import { FeedAside } from "@/components/FeedAside";
import { Button } from "@/components/ui";
import { SignInToSee } from "@/components/SignInToSee";
import type { DayCounts } from "@/lib/changelog";
import { ProfileCompletionNudge } from "@/components/ProfileCompletionNudge";
import { WelcomePosts } from "@/components/WelcomePosts";
import { ThetaNewsFeedCard, useThetaNewsCardSettled } from "@/components/thetaNews/ThetaNewsFeedCard";
import { useWelcomePosts } from "@/lib/hooks/useWelcomePosts";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { useExperiment } from "@/experiments/core";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/feed";
import { Card } from "@/components/ui/Card";
import { PageHeader, SECTION_PAGE_TITLE } from "@/components/ui/PageHeader";
import { MenuColumnOutlet } from "@/components/NavigationPending";
import { MENU_COLUMN, READING_COLUMN } from "@/components/pageColumns";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";

/**
 * ONE SLOT AT THE TOP OF THE FEED, AND AT MOST ONE CARD IN IT (OSO-764)
 *
 * The welcome card, `ProfileCompletionNudge` and the empty-feed copy all want
 * that space, and OSO-430 is why they never share it: one prompt, one surface.
 *
 * THE CARD IS FOR A MEMBER OF NO GROUPS, until they join one or dismiss it. A
 * count cannot tell "new" from "settled with one group", so it stopped being
 * asked to: "new" is not on the wire here (`createdAt` is on `GET /users/{id}`,
 * not `/me`) — nor a newcomer from somebody who LEFT their last group, which
 * is why the card states the situation rather than greeting anybody.
 *
 * A member of one QUIET group gets the empty-feed copy below instead, which
 * greets nobody. The old card told them they were "ikke medlem af nogen
 * grupper endnu" — false, because `/api/v1/feed` is my-groups-only
 * (`routes/v1/feed.ts`): an empty feed never meant an empty membership list.
 */
const WELCOME_DISMISSED_KEY = "welcome_guide_dismissed";

/** Wrapped for the reasons `ProfileCompletionNudge` sets out at length: the
 *  `localStorage` ACCESSOR throws where site data is blocked, and this read
 *  happens in an effect — an uncaught throw there takes the whole feed down. */
function readWelcomeDismissed(): boolean {
  try {
    return localStorage.getItem(WELCOME_DISMISSED_KEY) === "true";
  } catch {
    return false;
  }
}

function rememberWelcomeDismissed(): void {
  try {
    localStorage.setItem(WELCOME_DISMISSED_KEY, "true");
  } catch {
    // Quota or privacy mode: the card still goes away for this page load.
  }
}

export default function FeedClient({ recentDays, seed }: { recentDays: DayCounts[]; seed?: HomeFeedSeed }) {
  const t = useT(m);
  useTitle(t.title);
  const { data: user, isLoading: userLoading } = useCurrentUser();
  // Tri-state: `undefined` is "/me unanswered or failed" — not "signed out".
  const signedIn = useSignedIn();
  /**
   * NYHEDER IS AN OPT-IN EXPERIMENT (OSO-854, OSO-1075), granted per person by
   * a site admin and switched on by them under /indstillinger/eksperimentelt.
   * Active, the feed gets two tabs, Grupper (`/feed`, this feed exactly) and
   * Nyheder (`/feed/nyheder`, OSO-1119), chosen by the address. Not active
   * (everybody's default), there are no tabs and nothing of the news
   * experiment mounts, whatever the address.
   */
  const newsExperiment = useExperiment("news").active;
  const tab = useFeedTab();
  // The group feed's three orders, from the same menu at the top right.
  const [sort, setSort] = useState<GroupFeedSort>("newest");
  // Whether the reader has changed the sort on this visit (see `postsReady`).
  const [sortSwitched, setSortSwitched] = useState(false);
  function chooseSort(next: GroupFeedSort) {
    if (next === sort) return;
    setSortSwitched(true);
    setSort(next);
  }
  const {
    data,
    // NOT `dataUpdatedAt`: that stamp bumps on every poll completion, and a
    // tracked prop that moves per tick re-renders this component and every
    // card under it on content-unchanged ticks — the per-poll churn the
    // freeze design forbids (OSO-622). The boolean flips exactly once.
    isFetchedAfterMount,
    seeded,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading: feedLoading,
    isError,
    isFetching,
  } = useHomeFeed(sort, sortSwitched ? null : seed);
  const fresh = seeded || isFetchedAfterMount;
  /**
   * ANOTHER SORT WAITS FOR ITS OWN FRESH ANSWER, behind the loader: pages
   * kept from an earlier pick would show at once, unfrozen, and the refetch
   * behind them would then freeze a newer order — the cards jumping right
   * after the switch (OSO-622). `isFetchedAfterMount` is per sort: false
   * after a switch until that sort's first fetch since lands.
   */
  // A read that failed is ready too: its error card shows, not a loader that never ends.
  // Only once it is not reading again, so an order whose last read failed still waits for this one.
  const postsReady = !feedLoading && (!sortSwitched || isFetchedAfterMount || (isError && !isFetching));
  const gate = useLoadGate(postsReady);
  // The slot above the posts is settled by the FIRST load; another sort
  // loading must not take the welcome card or the nudge away and back.
  const [feedLoadedOnce, setFeedLoadedOnce] = useState(false);
  if (!feedLoading && !feedLoadedOnce) setFeedLoadedOnce(true);

  const observerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = observerRef.current;
    if (!el || !hasNextPage) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && hasNextPage && !isFetchingNextPage) {
          fetchNextPage();
        }
      },
      { threshold: 0.1 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // `FeedEntry` wraps the card with the timestamp the feed was sorted on, so
  // the sort key is the server's and no client re-sorts what it was handed —
  // the freeze layer below only PINS the order it was handed for the length of
  // the visit, it never invents one (OSO-622; see useFrozenFeedOrder.ts for
  // the self-bump story and every rule the pin encodes).
  const live = data?.pages.flatMap((page) => page.items) ?? [];
  const { entries, pendingCount, reveal } = useFrozenFeedOrder(live, fresh, sort);

  // `enabled` per the hook's rule: `GET /groups?member=me` 401s without a
  // session. No request of its own — `SideMenu` mounts it beside us.
  const { data: myGroups, isLoading: groupsLoading } = useMyGroups({
    enabled: !!user,
  });
  // `null` until the effect has read it: `localStorage` does not exist during
  // SSR, and reading it in render would be a hydration mismatch.
  const [welcomeDismissed, setWelcomeDismissed] = useState<boolean | null>(null);
  const [dismissedThisLoad, setDismissedThisLoad] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWelcomeDismissed(readWelcomeDismissed());
  }, []);

  /**
   * NOTHING IN THE SLOT UNTIL THE CHOICE CAN BE MADE, and it names EVERY query
   * the outcome depends on — `/me`, the memberships, the feed — because each
   * one left out produced the same flash in turn: "not the welcome card YET"
   * renders as the nudge, which paints, jumps the layout, spends a
   * `GET /users/{id}` and is swapped out.
   *
   * `isLoading`, not `data === undefined`: data also stays undefined for a
   * disabled query and after an error, and the nudge is entitled to the
   * surface in both (react-query 5's `isLoading` is `isPending && isFetching`,
   * false in exactly those two cases).
   */
  const welcomePosts = useWelcomePosts();
  // The "Nyt fra Theta" card stands above the slot: its read too, or it lands on top later (OSO-2326).
  const newsCardSettled = useThetaNewsCardSettled();
  const slotSettled =
    welcomeDismissed !== null &&
    !userLoading &&
    !groupsLoading &&
    feedLoadedOnce &&
    welcomePosts.settled &&
    newsCardSettled;
  /**
   * A NEW MEMBER IS WELCOMED BY TWO POSTS INSTEAD (`WelcomePosts`), standing
   * in the feed at their sign-up: the slot stays empty for them, and so does
   * the empty-feed card, since the posts are what the feed has to show.
   */
  const welcomeAt = welcomePosts.at;

  // `?.length === 0` keeps an errored read out: undefined is "we don't know".
  const showWelcome = !!user && welcomeDismissed === false && myGroups?.length === 0;

  // Under the slot's rule too: it stands the nudge down as the welcome card
  // does, or a quiet group + a half-filled profile shows both at once.
  // Empty as last answered. While another sort loads, the loader stands in
  // for the empty-feed card, and the nudge stays out of its place.
  const [feedEmpty, setFeedEmpty] = useState(false);
  if (postsReady && (entries.length === 0) !== feedEmpty) setFeedEmpty(entries.length === 0);
  const emptySlot = slotSettled && feedEmpty && !showWelcome && !welcomeAt;
  const showFeedState = emptySlot && postsReady;

  /**
   * WHERE THE WELCOME POSTS STAND: before the first post older than the
   * sign-up, by the time the feed sorted on (`sortedAt`). All loaded posts
   * newer and more to load: not yet, they come with a later page. None older
   * and none to load: last.
   */
  let welcomeIndex = -1;
  if (welcomeAt && welcomePosts.profile && slotSettled) {
    const signedUp = Date.parse(welcomeAt);
    const older = entries.findIndex((entry) => Date.parse(entry.sortedAt) < signedUp);
    welcomeIndex = older >= 0 ? older : hasNextPage ? -1 : entries.length;
  }
  const welcomeHere = (i: number) =>
    welcomeIndex === i && welcomePosts.profile && welcomeAt ? (
      <WelcomePosts key="welcome-posts" profile={welcomePosts.profile} at={welcomeAt} />
    ) : null;

  function dismissWelcome() {
    rememberWelcomeDismissed();
    setWelcomeDismissed(true);
    // No second PROMPT in the space just cleared — the nudge has its own X and
    // its own ask, so it waits for the next load. The empty-feed copy may take
    // it: that one explains a blank column instead of asking for anything.
    setDismissedThisLoad(true);
  }

  return (
    <div className="min-h-below-header flex flex-col bg-ground">
      {/* 16px ON EVERY SIDE, AT EVERY WIDTH — the same page margin as events,
          notifikationer, profile and admin, so the same element (a back link,
          a card) sits in the same place on every page. OSO-276 had tightened
          phones to 8px/12px for this section alone. */}
      <div className="w-full flex-1 max-w-[1400px] mx-auto flex gap-4 px-4 py-4">
        <div className={MENU_COLUMN}>
          <div className="sticky top-[4.5625rem]">
            <SideMenu />
          </div>
        </div>

        {/* A link to another page beside the menu: its column stands here. */}
        <MenuColumnOutlet>
        {/* Up to `FeedAside`, once it shows: the same 16px either side (OSO-959).
            Alone, a reading column centred beside the menu (OSO-1008). */}
        <div className={`flex-1 min-w-0 ${READING_COLUMN}`}>
          {newsExperiment && <FeedTabs />}
          {/* Grupper: the feed. Hidden, never unmounted, while Nyheder is
              chosen, so coming back finds the posts in the order (OSO-622)
              and pages it was left with. */}
          <div hidden={newsExperiment && tab !== "groups"}>
          {/* The page's title and the feed's order, scrolling away with the posts. */}
          <PageHeader title={t.title} titleClassName={`${SECTION_PAGE_TITLE} native:sr-only`}>
            <FeedSortMenu sort={sort} onChange={chooseSort} />
          </PageHeader>
          {/* "Nye opslag": the frozen order's release valve (OSO-622). Sticky at
              the same offset as the sidebar so it rides above the cards while
              scrolled. The wrapper stays mounted (and empty = zero height,
              outside the space-y stack) so the aria-live region exists BEFORE
              the pill appears — screen readers only announce changes inside an
              already-present live region. */}
          <div aria-live="polite" className="sticky top-[4.5625rem] z-10 flex justify-center">
            {pendingCount > 0 && (
              <button
                type="button"
                onClick={reveal}
                className={`mb-3 rounded-full bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground hover:bg-primary-solid-hover px-4 py-1.5 text-sm font-medium shadow-md transition-colors`}
              >
                {t.newPosts(pendingCount)}
              </button>
            )}
          </div>
          <div className="space-y-4">
          {/* "Nyt fra Theta: <overskrift> →" (OSO-2326): one slim line above
              everything, the welcome posts and the slot's one prompt included,
              until the article is opened or the card closed. Its own read
              (`/theta-news/top`), drawn with the slot once every read the slot
              waits on has answered, so neither moves the other. */}
          {slotSettled && <ThetaNewsFeedCard />}
          {!slotSettled || welcomeAt ? null : showWelcome && user ? (
            <Card className="p-6">
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <h2 className="text-lg font-semibold text-foreground mb-1">
                    {t.noGroupsHeading}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {t.noGroupsIntro}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={dismissWelcome}
                  aria-label={t.hideWelcome}
                  className="shrink-0 px-2 text-muted-foreground"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </Button>
              </div>
              <div className="space-y-3 mt-5">
                <Link
                  href={`/profil/${user.id}?rediger=1`}
                  className="flex items-center gap-3 rounded-lg border border-border p-3 hover:bg-surface-2 transition-colors"
                >
                  <div className="flex items-center justify-center w-9 h-9 rounded-full bg-primary-muted/50 text-primary shrink-0">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                      <circle cx="12" cy="7" r="4" />
                    </svg>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-foreground">{t.editProfile}</p>
                    <p className="text-xs text-muted-foreground">{t.editProfileHint}</p>
                  </div>
                </Link>
                <Link
                  href="/grupper"
                  className="flex items-center gap-3 rounded-lg border border-border p-3 hover:bg-surface-2 transition-colors"
                >
                  <div className="flex items-center justify-center w-9 h-9 rounded-full bg-purple-100 dark:bg-purple-900/50 text-purple-600 dark:text-purple-400 shrink-0">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                      <circle cx="9" cy="7" r="4" />
                      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                    </svg>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-foreground">{t.exploreGroups}</p>
                    <p className="text-xs text-muted-foreground">{t.exploreGroupsHint}</p>
                  </div>
                </Link>
                {/* The half the card never had. The sidebar, the header's
                    mobile drawer and `/grupper` all link `/grupper/opret`
                    already — but each is somewhere you go once you know a
                    group is a thing you can make. Nothing said so. */}
                <Link
                  href="/grupper/opret"
                  className="flex items-center gap-3 rounded-lg border border-border p-3 hover:bg-surface-2 transition-colors"
                >
                  <div className="flex items-center justify-center w-9 h-9 rounded-full bg-primary-muted/50 text-primary shrink-0">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" y1="8" x2="12" y2="16" />
                      <line x1="8" y1="12" x2="16" y2="12" />
                    </svg>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-foreground">{t.createGroup}</p>
                    <p className="text-xs text-muted-foreground">{t.createGroupHint}</p>
                  </div>
                </Link>
              </div>
            </Card>
          ) : dismissedThisLoad || emptySlot ? null : (
            <ProfileCompletionNudge />
          )}

          {!gate.show && <Loader />}

          {gate.show && entries.length > 0 && (
          <div className={`space-y-4${gate.fade ? " animate-arrive" : ""}`}>
          {/* Keyed per post, not per position: an unkeyed pair is matched by index,
              so a post arriving or leaving above would remount every card below it. */}
          {entries.map((entry, i) => (
            <Fragment key={entry.post.id}>
            {welcomeHere(i)}
            {/* `highlightUnread` is the HOME feed's alone (OSO-622 §6):
               GroupFeedClient deliberately does not pass it — group cards get
               the quiet shrink through the card's own `variant`, but never
               highlights and never dwell marks. `freshAfterMount` rides along
               so the unread baseline waits for the first post-mount fetch,
               exactly as the frozen order above does — a warm remount's cached
               `viewerLastSeenAt` predates the marks the last visit wrote. */}
            <PostCard
              post={entry.post}
              showGroup
              highlightUnread
              freshAfterMount={fresh}
            />
            </Fragment>
          ))}
          {welcomeHere(entries.length)}
          </div>
          )}

          {gate.show && entries.length === 0 && welcomeHere(0) && (
            <div className={`space-y-4${gate.fade ? " animate-arrive" : ""}`}>{welcomeHere(0)}</div>
          )}

          {/* Claims nothing about memberships — readers here have none, or several quiet ones. */}
          {showFeedState && (
            <Card className="p-6 text-center">
              {/* A FAILED READ IS NOT AN EMPTY ONE: `retryUnlessRefused`
                  settles a 4xx with no data. The usual one is an expired
                  session's 401, which no reload can fix — `middleware.ts`
                  only checks the cookie EXISTS. */}
              {isError && signedIn === false ? (
                <SignInToSee what={t.signInToSeeWhat} className="py-0" />
              ) : isError ? (
                <>
                  <p className="text-sm font-medium text-foreground">
                    {t.loadFailed}
                  </p>
                  <p className="text-sm text-muted-foreground mt-1">
                    {t.reloadHint}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-foreground">
                    {t.emptyHeading}
                  </p>
                  <p className="text-sm text-muted-foreground mt-1">
                    {t.emptyHint((text) => (
                      <Link href="/grupper" className="text-primary hover:underline">
                        {text}
                      </Link>
                    ))}
                  </p>
                </>
              )}
            </Card>
          )}

          {hasNextPage && <div ref={observerRef} className="h-10" />}

          {isFetchingNextPage && <Loader fill={false} label={t.loadingMore} className="py-4" />}

          </div>
          </div>
          {newsExperiment && <NewsPanel tab={tab} />}
        </div>

        <FeedAside days={recentDays} />
        </MenuColumnOutlet>

      </div>
    </div>
  );
}
