"use client";

import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import type { Conversation } from "@/lib/api/messages";
import { conversationTitle } from "@/app/beskeder/participants";
import { conversationKey, knownConversation } from "@/lib/hooks/useConversation";
import { knownGroup } from "@/lib/hooks/useGroupPage";
import { useLocale, useT } from "@/lib/i18n/client";
import dms from "@/lib/i18n/messages/dms";
import feed from "@/lib/i18n/messages/feed";
import inviter from "@/lib/i18n/messages/inviter";
import notifications from "@/lib/i18n/messages/notifications";
import linkPreview from "@/lib/i18n/messages/cLinkPreview";
import search from "@/lib/i18n/messages/search";
import backPlace from "@/lib/i18n/messages/cBackPlace";
import auth from "@/lib/i18n/messages/auth";
import { knownPerson } from "@/lib/hooks/knownPerson";
import { routeBefore, titleOf } from "@/lib/routeHistory";

/** A path segment as written, decoded where it can be: a hand-typed `%` is not a crash. */
function decodedSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** A place a back link leads to, by its address and its name. */
export interface Place {
  href: string;
  label: string;
}

/**
 * THE PLACE BEHIND THIS PAGE, NAMED — or `fallback` when there is none. A
 * back link names where it goes ("‹ Albumklubben", never "‹ Tilbage";
 * CONVENTIONS.md, "One back arrow"), and a task page is opened from many places:
 * a post in the feed or in a group, a conversation, a profile, Inviter til
 * Theta.
 *
 * WHEN THERE IS A PAGE BEHIND, THE LINK IS ALWAYS THAT PAGE, so `BackLink`
 * steps back to it with its "‹" and the task's own "done" (`router.back()`)
 * lands where the chip said. Only its NAME is looked for: the place's own
 * name where it is already in memory (the group's, the conversation's, the
 * person's, the event's — nothing is asked for), else the kind of page it is
 * ("Opslag", "Profil"), else "Forrige side", which is still true.
 *
 * With nothing behind (a reload, a shared link) it is the fallback: a plain
 * link up to that place, as every back chip is.
 */
export function useBackPlace(fallback: Place): Place {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const locale = useLocale();
  const tDms = useT(dms);
  const tFeed = useT(feed);
  const tInviter = useT(inviter);
  const tNotifications = useT(notifications);
  const tKind = useT(linkPreview);
  const tSearch = useT(search);
  const tBack = useT(backPlace);
  const tAuth = useT(auth);
  const here = pathname ?? (typeof window === "undefined" ? null : window.location.pathname);
  const behind = here == null ? null : routeBefore(here);
  if (behind == null) return fallback;
  const label = (() => {
    if (behind === "/soeg") return tSearch.title;
    if (behind === "/feed") return tFeed.title;
    if (behind === "/beskeder") return tDms.heading;
    if (behind === "/inviter") return tInviter.title;
    if (behind === "/login/opret-konto") return tAuth.createAccount;
    if (behind === "/login" || behind === "/login/log-ind") return tAuth.signInTitle;
    if (behind === "/notifikationer") return tNotifications.title;
    const conversation = behind.match(/^\/beskeder\/(\d+)$/);
    if (conversation) {
      const id = Number(conversation[1]);
      const known = queryClient.getQueryData<Conversation>(conversationKey(id)) ?? knownConversation(queryClient, id);
      return known ? conversationTitle(known, { locale }) : tBack.previousPage;
    }
    if (/^\/opslag\/\d+$/.test(behind) || /^\/grupper\/[^/]+\/opslag\/\d+$/.test(behind)) return tKind.post;
    const profile = behind.match(/^\/profil\/(\d+)$/);
    if (profile) return knownPerson(queryClient, Number(profile[1]))?.name ?? tKind.profile;
    const event = behind.match(/^\/begivenheder\/(\d+)/);
    if (event) {
      const known = queryClient.getQueryData<{ title?: string }>(["v1", "event", Number(event[1])]);
      return known?.title ?? tKind.event;
    }
    // A group's page, or one of its tabs or posts: the group is where it goes.
    const group = behind.match(/^\/grupper\/([^/]+)/);
    if (group) return knownGroup(queryClient, decodedSegment(group[1]))?.name ?? tKind.group;
    // Any other page: the name its tab had when it was left (OSO-1923).
    return titleOf(behind) ?? tBack.previousPage;
  })();
  return { href: behind, label };
}
