"use client";

import { ConversationAvatar } from "@/components/ConversationAvatar";
import Link from "next/link";
import { ConversationMark } from "@/components/DmSignal";
import { UNREAD_ROW_BG, UnreadSlot } from "@/components/UnreadMarker";
import { isMuted } from "@/lib/conversationMute";
import { TimeAgo } from "@/components/TimeAgo";
import type { Conversation } from "@/lib/api/messages";
import { conversationTitle } from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dms";
import { SharedGroupChips } from "./SharedGroupChip";
import { LastMessagePreview } from "./LastMessagePreview";
import { ConversationRowMenu } from "./ConversationRowMenu";
import { MutedMark } from "./MutedMark";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";

export function ConversationRow({
  conversation,
  selected = false,
}: {
  conversation: Conversation;
  /** Highlighted as the open thread in the messenger layout. */
  selected?: boolean;
}) {
  const {
    id,
    participantCount,
    isGroup,
    isRequest,
    sharedGroups,
    lastMessage,
    lastMessageAt,
    unreadCount,
    /**
     * Somebody renamed the thread, or reacted to a message you sent — OSO-549/
     * 550. Not part of `unreadCount`, which counts only messages, but the row
     * reads as unread all the same (OSO-847).
     */
    hasUnseenActivity,
  } = conversation;

  const t = useT(m);
  const locale = useLocale();
  const unread = unreadCount > 0 || hasUnseenActivity;
  const title = conversationTitle(conversation, { locale });
  // A timed mute that has ended is over, whatever the last poll said (OSO-1640).
  const muted = isMuted(conversation);

  // Until the viewer accepts, the row says who wrote — never what they wrote.
  const excerpt = isRequest
    ? t.requestExcerpt
    : lastMessage
      ? <LastMessagePreview last={lastMessage} isGroup={isGroup} reaction={conversation.lastReaction} />
      : t.noMessages;

  /* A LINK WITH THE ⋯ BESIDE IT, as on /notifikationer: the ⋯ (OSO-1640)
     must not open the thread, so it cannot sit inside the link. The row's
     background moves to this wrapper; high contrast's selection fill stays on
     the link, as it reaches everything inside it and the ⋯'s menu opens
     inside this wrapper. */
  return (
    <div
      className={`flex items-center gap-2 rounded-xl pr-2 transition-colors ${
        selected
          ? "bg-primary-muted"
          : unread
            ? `${UNREAD_ROW_BG} hover:bg-muted`
            : "hover:bg-surface-2"
      }`}
    >
    <Link
      href={`/beskeder/${id}`}
      aria-current={selected ? "page" : undefined}
      className={`flex flex-1 min-w-0 items-center gap-3 py-3 pl-3 ${
        selected ? `${CHOSEN_FILL} forced-colors:rounded-xl forced-colors:pr-2` : ""
      }`}
    >
      {/* The conversation's own face, as the server draws it for this
          viewer: the other person, or two faces for a group (OSO-949). The
          title beside it names them, hence the empty alt. */}
      <ConversationAvatar conversation={conversation} name={title} />

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <p
            className={`text-sm truncate text-foreground ${
              unread ? "font-semibold" : "font-medium"
            }`}
          >
            {title}
          </p>
          {isGroup && (
            <span className="text-xs text-subtle-foreground shrink-0">
              · {participantCount}
            </span>
          )}
          {muted && <MutedMark />}
        </div>
        <p
          className={`text-xs line-clamp-1 mt-0.5 ${
            isRequest
              ? "text-primary font-medium"
              : unread
                ? "text-gray-700 dark:text-gray-200 font-semibold"
                : "text-subtle-foreground"
          }`}
        >
          {excerpt}
        </p>
        {isRequest && sharedGroups.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1.5">
            <SharedGroupChips groups={sharedGroups.slice(0, 3)} />
            {sharedGroups.length > 3 && (
              <span className="text-[0.6875rem] text-subtle-foreground self-center">
                +{sharedGroups.length - 3}
              </span>
            )}
          </div>
        )}
      </div>

      <TimeAgo date={lastMessageAt} />
    </Link>
      <UnreadSlot>
        <ConversationMark unread={unread} />
      </UnreadSlot>
      <ConversationRowMenu conversation={conversation} title={title} />
    </div>
  );
}
