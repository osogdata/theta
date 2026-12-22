import type { ReactNode } from "react";
import FeedClient from "./FeedClient";
import { loadHomeFeed } from "@/lib/api/server-reads";
import { ChannelModeRedirect } from "@/experiments/channels/ChannelModeRedirect";
import { PendingTabProvider } from "@/components/PendingTab";
import { recentDayCounts, RECENT_DAYS } from "@/lib/changelog";

/**
 * Seed the first page in the HTML. The client owns subsequent reads, polling
 * and pagination. The changelog also starts here because it needs `fs`.
 *
 * A LAYOUT, NOT A PAGE (OSO-1119): `/feed` and `/feed/nyheder` (the news
 * experiment's tab) are the same `FeedClient`, which reads the tab from the
 * address. As the layout it stays mounted between the two, so going back to
 * Grupper finds the feed in the order and pages it was left with (OSO-622).
 * The pages themselves draw nothing (`/feed/nyheder` only redirects a reader
 * without the experiment). `PendingTabProvider` marks a tapped tab at once.
 *
 * NO LONGER SENT ON TO `/velkommen` (2026-11-30): a new member is welcomed in
 * the feed itself, by two posts at their sign-up (`WelcomePosts`).
 */
export default async function FeedLayout({ children }: { children: ReactNode }) {
  return (
    <ChannelModeRedirect to="/gruppe-kanal">
      <PendingTabProvider>
        <FeedClient seed={await loadHomeFeed()} recentDays={recentDayCounts(RECENT_DAYS)} />
        {children}
      </PendingTabProvider>
    </ChannelModeRedirect>
  );
}
