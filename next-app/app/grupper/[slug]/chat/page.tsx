"use client";

import { use, useCallback } from "react";
import Link from "next/link";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useGroupChat } from "@/lib/hooks/useGroupChat";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";
import { GroupTabHeading } from "@/components/GroupTabHeading";
import { Card } from "@/components/ui/Card";
import { Loader } from "@/components/ui/Loading";
import { ConversationThread } from "@/app/beskeder/ConversationThread";
import { ConversationMenu } from "@/app/beskeder/ConversationMenu";

/**
 * THE GROUP'S CHAT TAB (group chat opt-in): the group's own chat, drawn inside
 * the group page, right after Opslag. Being in the group never seats you in
 * it: a member who has not joined reads along, with "Deltag i chatten" where
 * the composer would be (`ConversationThread`, `JoinGroupChatBar`); a member
 * who has joined writes, and "Forlad chatten" in the ⋯ turns the thread back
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
  /**
   * THE WAY IN, IN VIEW ON ARRIVAL. The card sits under the group's cover,
   * card and tabs, and a tab keeps the scroll (`scroll={false}`), so its
   * bottom, where "Deltag i chatten" or the composer stands, opened below
   * the fold. Sizing the card from where it starts left a strip on a
   * computer (cover, card and tabs fill most of the screen); so the page is scrolled
   * once, as the chat arrives, until the card's bottom meets the screen's;
   * at its `100dvh - 14rem` its top, with the ⋯, is in view as well.
   */
  const intoView = useCallback((card: HTMLDivElement | null) => {
    card?.scrollIntoView({ block: "end" });
  }, []);

  if (!group) return null;

  const conversationId = chat.data?.conversationId ?? null;

  return (
    <div className="max-w-3xl mx-auto">
      <GroupTabHeading tab="tabGroupChat" />
      {!member ? (
        <Empty>{t.groupChatMembersOnly}</Empty>
      ) : chat.isLoading ? (
        <Loader />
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
      ) : conversationId == null ? (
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
        // in, as the dock's window gives it — here the room under the group's
        // tabs, never less than a usable strip and never taller than reads well.
        <Card ref={intoView} className="flex flex-col h-[calc(100dvh-14rem)] min-h-96 max-h-[48rem]">
          <ConversationThread
            conversationId={conversationId}
            // A page of the group: the caret stays where the reader put it.
            autoFocus={false}
            renderHeader={(conversation) =>
              conversation.preview ? null : (
                <div className="flex items-center justify-end px-2 py-1 border-b border-border shrink-0">
                  <ConversationMenu conversation={conversation} />
                </div>
              )
            }
          />
        </Card>
      )}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Card className="p-6 text-center text-sm text-muted-foreground">{children}</Card>
  );
}
