"use client";

import type { ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useClaimPending, usePendingNavigation } from "@/components/NavigationPending";
import { MessengerLayout } from "../MessengerLayout";
import { foundWordsFor } from "@/lib/messageSearch";

/** The inbox, its conversations and Ny besked: `/beskeder`, `/beskeder/{id}`, `/beskeder/ny`. */
const conversationPath = /^\/beskeder(?:\/(\d+|ny))?\/?$/;
const isConversationPath = (path: string) => conversationPath.test(path.split("?")[0]);

/**
 * BESKEDER STAYS AS IT IS BETWEEN CONVERSATIONS (2026-10-23). The inbox and
 * every conversation are one layout, so a click on another conversation keeps
 * the list where it was — scrolled, every row there — and that row marked at
 * once; only the conversation waits, in the middle (`ConversationThread`).
 * The pages themselves only name the tab.
 *
 * Ny besked is one of them (OSO-1310, OSO-1563): drawn in the middle like any
 * conversation (`NewConversation`), beside this list.
 */
export default function ConversationsLayout({ children }: { children: ReactNode }) {
  useClaimPending(isConversationPath);
  const pathname = usePathname();
  const search = useSearchParams();
  const pending = usePendingNavigation();
  // The conversation tapped, before its address arrives; else the one at it.
  const shown = pending && isConversationPath(pending) ? pending : `${pathname}?${search?.toString() ?? ""}`;
  const [shownPath, shownSearch = ""] = shown.split("?");
  const id = shownPath.match(conversationPath)?.[1];
  // A search result (OSO-815): `?besked=<id>`; its words are kept in memory, never in the address.
  const query = new URLSearchParams(shownSearch);
  const found = Number(query.get("besked"));
  return (
    <>
      {children}
      <MessengerLayout
        selectedId={id && id !== "ny" ? Number(id) : undefined}
        compose={id === "ny" ? shownSearch : undefined}
        find={id && id !== "ny" && Number.isInteger(found) && found > 0 ? { messageId: found, words: foundWordsFor(found) } : undefined}
      />
    </>
  );
}
