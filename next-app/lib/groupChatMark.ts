/**
 * WHAT A GROUP'S CHAT TAB SHOWS (web GroupHeader, app GroupScreen): the
 * count of unread messages for a member who joined it and listens, as the
 * header's badge counts them; for anybody else who reads it, `fresh`, a quiet
 * dot, when something came since they last looked:
 *
 * - reading along (no seat, `preview`): the newest message is somebody
 *   else's and newer than `seen`, the one this browser or phone last saw on
 *   the tab (`null` never: every message is new; `undefined` not known yet:
 *   no dot);
 * - joined but muted: unread messages, as the inbox marks a muted row.
 *
 * `muted` is the caller's `isMuted(conversation)`, which knows a timed mute
 * that has run out.
 */
export function groupChatMark(
  conversation: {
    preview: boolean;
    unreadCount: number;
    lastMessage: { createdAt: string; isMine: boolean } | null;
  },
  muted: boolean,
  seen: string | null | undefined,
): { unread: number; fresh: boolean } {
  if (conversation.preview) {
    const last = conversation.lastMessage;
    const fresh =
      !!last && !last.isMine && seen !== undefined && (seen === null || Date.parse(last.createdAt) > Date.parse(seen));
    return { unread: 0, fresh };
  }
  return muted
    ? { unread: 0, fresh: conversation.unreadCount > 0 }
    : { unread: conversation.unreadCount, fresh: false };
}
