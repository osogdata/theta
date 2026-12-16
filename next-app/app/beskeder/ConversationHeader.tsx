"use client";

import { isMuted } from "@/lib/conversationMute";
import { ConversationAvatar } from "@/components/ConversationAvatar";
import { BackLink } from "@/components/BackLink";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Conversation } from "@/lib/api/messages";
import { HeaderCallButtons } from "@/experiments/calls/HeaderCallButtons";
import { ConversationMenu } from "./ConversationMenu";
import { LeaveGroupChatButton } from "./LeaveGroupChatButton";
import { arrivedForLink, arrivingForLink } from "./AddParticipantsDialog";
import {
  conversationTitle,
  otherParticipants,
  participantNames,
  titleParticipants,
} from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dms";

export function ConversationHeader({
  conversation,
  onShowDetails,
  detailsUnfolded = false,
}: {
  conversation: Conversation;
  /** Opens the mobile details dialog — omitted where there is nowhere to put
   * it (the dock window has its own compact header, see ChatDock.tsx). Below
   * `xl` this is the only way to see who you share a group with (OSO-368):
   * the desktop sidebar it mirrors is `hidden` at that width. */
  onShowDetails?: () => void;
  /**
   * The wide screen's details are unfolded over the right of the thread
   * (MessengerLayout's DetailsPane): the "⋯" moves out from under them, with
   * the panel's slide in. Back at once on folding, as the panel goes at once. The panel is `w-80`/`w-96` from the frame's edge, over
   * the 64px rail, so it covers 256px/320px of the thread.
   */
  detailsUnfolded?: boolean;
}) {
  const router = useRouter();
  // Arriving from "Del et link" in a 1:1 (OSO-1713): the new chat opens on its
  // link, this once. Read as the header mounts and forgotten at once after.
  const [addAtStart] = useState(() => arrivingForLink(conversation.id));
  useEffect(() => {
    if (addAtStart) arrivedForLink();
  }, [addAtStart]);
  const t = useT(m);
  const locale = useLocale();
  const others = otherParticipants(conversation.participants);
  // Whoever left, once nobody else is here — the title names them.
  const { allLeft } = titleParticipants(conversation);
  // Only under the leavers' own names — under a group's name it would read as
  // if the group, or the viewer, had left.
  const showAllLeft = allLeft && !conversation.name?.trim();

  return (
    <div data-conversation-header className="shrink-0 bg-surface border-b border-border">
      {/* ON A PHONE: a bare "<" on the left, the person centred in the room
          between it and the (i), and the actions on the right. The "<" is
          `BackLink`'s own, so it sits exactly where "< Begivenheder" does on
          every other page: 20px in from the edge, and — with the row at
          least 40px tall inside the bar's 12px padding — its centre 32px
          below the header, like a back link under a page's 16px top padding.
          On a desktop the list is right beside the thread, so there is no
          "<" and the person sits on the left. */}
      <div
        className={`flex items-center gap-3 px-4 py-3 max-lg:min-h-16 ${
          detailsUnfolded
            ? "xl:pr-[272px] 2xl:pr-[336px] motion-safe:transition-[padding] motion-safe:duration-250 motion-safe:ease-[cubic-bezier(0.32,0.72,0,1)]"
            : ""
        }`}
      >
        <div className="lg:hidden shrink-0">
          <BackLink href="/beskeder" iconOnly>
            <span className="sr-only">{t.backToInbox}</span>
          </BackLink>
        </div>

        <div className="flex flex-1 items-center justify-center gap-3 min-w-0 lg:justify-start">
        {/* The faces follow the title (OSO-949: the server's per-viewer
            picture, two faces for a group). */}
        <ConversationAvatar conversation={conversation} name={conversationTitle(conversation, { locale })} />

        <div className="min-w-0 lg:flex-1">
          {/* The thread's heading, under the inbox's h1 "Beskeder" (WCAG 1.3.1) — as a new message's sr-only h2. */}
          <h2 className="text-sm font-semibold text-foreground truncate">
            {conversationTitle(conversation, { locale })}
          </h2>
          {conversation.isGroup && (
            <p className="text-xs text-subtle-foreground">
              {t.participantCount(conversation.participantCount)}
            </p>
          )}
          {showAllLeft && (
            <p className="text-xs text-subtle-foreground">{t.allLeft}</p>
          )}
          {isMuted(conversation) && !conversation.isGroup && !showAllLeft && (
            <p className="text-xs text-subtle-foreground">
              {t.muted}
            </p>
          )}
        </div>
        </div>

        <div className="flex items-center shrink-0">
        {onShowDetails && (
          <button
            type="button"
            onClick={onShowDetails}
            aria-label={t.aboutConversation}
            title={t.aboutConversation}
            className="xl:hidden p-2 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="16" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
          </button>
        )}

        <HeaderCallButtons conversation={conversation} />

        {/* A group's own chat, once joined: leaving in view, not only in the
            ⋯. The icon alone on a phone, so the chat's name keeps its room. */}
        <LeaveGroupChatButton conversation={conversation} iconOnly="phone" className="mx-1" />

        {/* Leaving/blocking/deleting from the full page has nowhere else to
            go but back to the inbox — there is no dock window under it. */}
        <ConversationMenu
          conversation={conversation}
          onGone={() => router.push("/beskeder")}
          addAtStart={addAtStart}
        />
        </div>
      </div>

      {/* A group's own chat is "the group" — its roster is the member list. */}
      {conversation.isGroup && !conversation.group && others.length > 0 && (
        <p className="px-4 pb-2 -mt-1 text-xs text-subtle-foreground truncate">
          {t.participantsAndYou(participantNames(others, { locale }))}
        </p>
      )}
    </div>
  );
}

