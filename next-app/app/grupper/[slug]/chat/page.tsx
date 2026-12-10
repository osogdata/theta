"use client";

import { use, useCallback, useEffect } from "react";
import Link from "next/link";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useGroupChat } from "@/lib/hooks/useGroupChat";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";
import dms from "@/lib/i18n/messages/dms";
import { useConversation } from "@/lib/hooks/useConversation";
import { markGroupChatSeen } from "@/lib/groupChatSeen";
import { GroupTabHeading } from "@/components/GroupTabHeading";
import { Card } from "@/components/ui/Card";
import { ConversationThreadLoading } from "@/components/PageLoading";
import { GROUP_TABS_ID } from "@/components/GroupHeader";
import { ConversationThread } from "@/app/beskeder/ConversationThread";
import { ConversationMenu } from "@/app/beskeder/ConversationMenu";
import { LeaveGroupChatButton } from "@/app/beskeder/LeaveGroupChatButton";

/**
 * THE GROUP'S CHAT TAB (group chat opt-in): the group's own chat, drawn inside
 * the group page, right after Opslag. Being in the group never seats you in
 * it: a member who has not joined reads along, with "Deltag i chatten" where
 * the composer would be (`ConversationThread`, `JoinGroupChatBar`); a member
 * who has joined writes, and "Forlad chatten" in the bar turns the thread back
 * into the preview where it stands. Joined, it is in Beskeder and the dock
 * too, as every conversation is.
 *
 * `{slug}` is either form of the group's address, so the opt-in notice's
 * `/grupper/{id}/chat` lands here as well.
 */
export default function GroupChatPage({ params }: { params: Promise<{ slug: string }> }) {
  const t = useT(m);
  const { slug } = use(params);
  const { data: group } = useV1Group(slug);
  useTitle(group ? t.groupChatTitle(group.name) : undefined);
  // Members only — a public group's outsiders read its posts, never its chat.
  const member = group?.viewerMembership?.status === "active";
  const chat = useGroupChat(slug, member);
  const chatId = chat.data?.conversationId ?? 0;
  /**
   * SEEN, WHILE IT IS ON SCREEN: the newest message as it comes, so the tab's
   * dot for a member reading along (`useGroupChatLink`) is gone when they
   * leave the tab and back only when somebody writes again. A joined member's
   * seat keeps their read marker on the server; this is for the dot only.
   */
  const { data: conversation } = useConversation(chatId);
  const newest = conversation?.lastMessage?.createdAt;
  useEffect(() => {
    if (chatId && newest) markGroupChatSeen(chatId, newest);
  }, [chatId, newest]);
  /**
   * THE WAY IN, IN VIEW ON ARRIVAL. The chat sits under the group's cover,
   * card and tabs, and a tab keeps the scroll (`scroll={false}`), so its
   * bottom, where "Deltag i chatten" or the composer stands, opened below the
   * fold. So the page brings the TAB ROW up under the site header as soon as
   * the chat's frame is drawn, its loading state included, and the frame fills
   * the rest of the screen (tab row 2.5rem, the gaps above and below the frame
   * 1rem each, the site header 3.5rem and its border): the same place every
   * time, the tab just pressed still in view, whether the messages came at
   * once or later. It glides there, unless the reader asked for less motion.
   * Scrolled once, when the frame mounts: never again under a reader.
   */
  const intoView = useCallback((frame: HTMLDivElement | null) => {
    if (!frame) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(GROUP_TABS_ID)?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  }, []);

  if (!group) return null;

  const conversationId = chat.data?.conversationId ?? null;

  return (
    <div className="max-w-3xl mx-auto">
      <GroupTabHeading tab="tabGroupChat" />
      {!member ? (
        <Empty>{t.groupChatMembersOnly}</Empty>
      ) : chat.isError && !chat.data ? (
        // A failed read is not "no chat": said as a failure, with the way to ask again.
        <Empty>
          <span role="alert">{t.groupChatFailed}</span>
          <button
            type="button"
            onClick={() => void chat.refetch()}
            className="mt-2 block mx-auto font-medium text-primary underline-offset-2 hover:underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t.tryAgain}
          </button>
        </Empty>
      ) : !chat.isLoading && conversationId == null ? (
        <Empty>
          {t.groupChatNone}
          {chat.data?.can.create && (
            <Link
              href={`/grupper/${group.slug}/admin/gruppechat`}
              className="mt-2 block font-medium text-primary underline-offset-2 hover:underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t.groupChatTurnOn}
            </Link>
          )}
        </Empty>
      ) : (
        // The thread is shell-less: it needs a bounded flex column to scroll
        // in, as the dock's window gives it. One frame from the first paint,
        // loading or not, so nothing under the tab row moves as the chat
        // comes; never less than a usable strip and never taller than reads
        // well. `overflow-anchor: none`: the composer growing inside it must
        // not scroll the page.
        <Card
          ref={intoView}
          className="flex flex-col h-[calc(100dvh-8rem-1px)] min-h-96 max-h-[48rem] [overflow-anchor:none]"
        >
          <ChatBar conversationId={conversationId} />
          {conversationId == null ? (
            <ConversationThreadLoading header={false} />
          ) : (
            <ConversationThread
              conversationId={conversationId}
              // A page of the group: the caret stays where the reader put it.
              autoFocus={false}
            />
          )}
        </Card>
      )}
    </div>
  );
}

/**
 * The chat's one bar, the same in both states so the thread under it never
 * moves: how many are in it, and — once you are — "Forlad chatten" and the
 * ⋯ that has it too. A preview has nothing for either to offer
 * (`ConversationMenu`, `LeaveGroupChatButton`).
 */
function ChatBar({ conversationId }: { conversationId: number | null }) {
  const t = useT(dms);
  const { data: conversation } = useConversation(conversationId ?? 0);
  return (
    <div className="flex items-center justify-between gap-2 min-h-11 pl-4 pr-1 border-b border-border shrink-0">
      <p className="text-xs text-subtle-foreground">
        {conversation && t.participantCount(conversation.participantCount)}
      </p>
      {conversation && !conversation.preview && (
        <div className="flex items-center gap-1">
          <LeaveGroupChatButton conversation={conversation} />
          <ConversationMenu conversation={conversation} />
        </div>
      )}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Card className="p-6 text-center text-sm text-muted-foreground">{children}</Card>
  );
}
