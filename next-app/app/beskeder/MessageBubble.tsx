"use client";

import { useEffect, useRef, useState } from "react";
import {
  ActionMenu,
  ActionMenuItem,
  COMPACT_ONLY,
  HOVER_ROW_ONLY,
} from "@/components/ui/ActionMenu";
import { popoverBoundsRect, scrollIntoBounds } from "@/lib/anchoredPosition";
import { Avatar } from "@/components/ui/Avatar";
import { BotBadge } from "@/components/BotBadge";
import { BotTranscriptButton } from "@/components/BotTranscriptButton";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmojiReactionPicker, type EmojiPickerHandle } from "@/components/EmojiReactionPicker";
import { AttachedFiles } from "@/components/AttachedFiles";
import { ImageLightbox } from "@/components/ImageLightbox";
import { RichContent } from "@/components/RichContent";
import { markHtml } from "@/lib/messageSearch";
import { useDoubleTap } from "@/lib/hooks/useDoubleTap";
import { useLongPress } from "@/lib/hooks/useLongPress";
import {
  RichTextInput,
  type RichTextInputHandle,
} from "@/components/RichTextInput";
import { SubmitTooltip } from "@/components/SubmitShortcut";
import { TimeAgo, EditedLabel } from "@/components/TimeAgo";
import { mediaAttachments, readyAttachments, videoAttachments, type Ready } from "@/lib/attachments";
import { fitBox } from "@/lib/mediaFit";
import { VideoPlayer } from "@/components/VideoPlayer";
import { MESSAGE_MEDIA_MAX, MessageMedia } from "./MessageMedia";
import { cookedToPlainText, extractAndStripImages } from "@/lib/processCooked";
import type { Attachment, Message, MessageReaction } from "@/lib/api/messages";
import {
  useDeleteMessage,
  useEditMessage,
  useReactToMessage,
} from "@/lib/hooks/useConversation";
import { ReactionChips } from "@/components/ReactionChips";
import { ChatPostCard } from "@/components/ChatPostCard";
import { CallLine } from "@/experiments/calls/CallItem";
import { QuotedMessage } from "./MessageQuote";
import { useReportPerson } from "./ReportDialog";
import { personNameIn } from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import { useHydrated } from "@/lib/hooks/useHydrated";
import { formatCompactDateTime, formatShortDate, formatTime } from "@/lib/dates";
import m from "@/lib/i18n/messages/dmsBubble";
import { useAuthorName } from "@/experiments/messenger-import/authorName";
import { ImportedName } from "@/experiments/messenger-import/ImportedName";
import mc from "@/lib/i18n/messages/common";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { gridItem } from "@/components/ui/Gif";

type BubbleMessages = (typeof m)["da"];

/**
 * THE SYSTEM LINES. `actionCode` picks the sentence; the two arguments are
 * everything a sentence may say.
 *
 * `name` is the line's SUBJECT, not necessarily whoever did it (quirk Q20):
 * "<name> blev tilføjet til samtalen" names the newcomer, and the row's author
 * is the newcomer's.
 *
 * `text` is the line's one variable and it comes OFF THE MESSAGE — OSO-549. It
 * is never read from the conversation the line is sitting in: rename a thread
 * twice and both lines would then claim the newest name, which is the opposite
 * of what a history is for. `null` on `renamed_conversation` is meaningful
 * rather than missing — it is the CLEAR, and gets its own sentence.
 */
const SMALL_ACTION_TEXT: Record<
  string,
  (t: BubbleMessages, name: string, text: string | null) => string
> = {
  user_left: (t, name) => t.systemLeft(name),
  user_rejoined: (t, name) => t.systemRejoined(name),
  removed_user: (t, name) => t.systemRemoved(name),
  // OSO-1713. Its own code, not `removed_user`: here the author is who removed, and the text names who went.
  participant_removed: (t, name, text) => (text ? t.systemRemovedBy(name, text) : t.systemUpdated(name)),
  joined_via_link: (t, name) => t.systemJoinedViaLink(name),
  invited_user: (t, name) => t.systemAdded(name),
  renamed_conversation: (t, name, text) =>
    text ? t.systemRenamed(name, text) : t.systemNameCleared(name),
};

/**
 * THE SAME ACTIONS, AS A ⋮, WHERE THERE IS NO HOVER TO WAIT FOR (OSO-660).
 *
 * The two class strings moved to `ui/ActionMenu` when the document row needed
 * exactly the same split (OSO-688); their header there is the long version.
 *
 * REACTING IS NOT IN THE MENU. It is the most-used of the five and the only one
 * that opens a picker of its own, so behind the ⋮ it would cost two taps and a
 * popover fighting the menu it came out of. It stays a direct affordance on
 * both layouts — one icon plus a ⋮ is still half the row that was reported.
 */

/**
 * The lightbox sidebar for a message. A DM has no post panel — no reactions,
 * no comments — so this is just who sent it, when, and what they wrote. The
 * images are already on screen, so the caption drops them and keeps the words.
 */
export function MessageLightboxSidebar({ message }: { message: Message }) {
  const authorName = useAuthorName()(message);
  const caption = cookedToPlainText(
    extractAndStripImages(message.bodyHtml ?? "").html,
  );

  return (
    <div className="px-4 pt-4 pb-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto">
      <div className="flex items-center gap-2.5">
        <Avatar
          url={message.author?.avatar.small}
          name={authorName}
          size="sm"
        />
        <div>
          {/* The bubble's own name — an imported one's Messenger name included (OSO-1016). */}
          <p className="font-semibold text-sm text-foreground">{authorName}</p>
          <TimeAgo date={message.createdAt} />
        </div>
      </div>

      {caption && (
        <p className="mt-3 text-muted-foreground text-sm leading-relaxed">
          {caption}
        </p>
      )}
    </div>
  );
}

/**
 * REWRITING A MESSAGE, IN PLACE — OSO-607.
 *
 * It sits INSIDE the bubble and inherits its colour, so the words stay exactly
 * where they were and the thread does not reflow around a form. That is why it
 * is not `CommentEditor`: that one is a block under a comment and, more to the
 * point, it edits attachments and posts through `updatePost`. A message's
 * attachments are not editable (`PATCH /messages/{id}` takes only the text),
 * so there is no tray, no upload button and no scope to thread through.
 *
 * `RichTextInput` and not a bare `<textarea>` — mentions, the emoji
 * autocomplete and ⌘+Enter are the shared primitive's, and a message being
 * edited must behave like a message being written.
 */
function MessageEditor({
  inputRef,
  value,
  sourceHtml,
  onChange,
  pending,
  failed,
  onSave,
  onCancel,
}: {
  inputRef: React.RefObject<RichTextInputHandle | null>;
  value: string;
  /** The message's own cooked body, parsed for the names behind its `@[id]`
   *  tokens so they open as chips rather than raw tokens (OSO-702). */
  sourceHtml: string | null;
  onChange: (value: string) => void;
  pending: boolean;
  failed: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const t = useT(m);
  const tc = useT(mc);
  return (
    <div className="space-y-1.5">
      <RichTextInput
        ref={inputRef}
        ariaLabel={t.editLabel}
        value={value}
        mentionSourceHtml={sourceHtml}
        onChange={onChange}
        multiline
        autoFocus
        // Not twice: Cmd/Ctrl+Enter saves, and a second press would PATCH again.
        onSubmit={() => {
          if (!pending) onSave();
        }}
        onEscape={onCancel}
        hideFormattingIcon
        placeholder={t.editLabel}
        className="w-full rounded-lg border border-border-strong bg-surface text-foreground px-2 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent resize-vertical"
      />
      {failed && (
        <p className="text-xs text-destructive bg-surface rounded px-1">
          {t.saveFailed}
        </p>
      )}
      <div className="flex items-center gap-2">
        <SubmitTooltip label={t.saveChanges} className="relative">
          <button
            type="button"
            onClick={onSave}
            disabled={pending}
            className={`px-2.5 py-1 text-xs font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
          >
            {pending ? tc.saving : tc.save}
          </button>
        </SubmitTooltip>
        <button
          type="button"
          onClick={onCancel}
          className="px-2.5 py-1 text-xs font-medium text-muted-foreground bg-muted rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
        >
          {tc.cancel}
        </button>
      </div>
    </div>
  );
}

/**
 * ONE SHAPE: THE BUBBLE AND WHAT HANGS UNDER IT (OSO-936). Its children are the
 * text bubble, always first, then the media pieces `RichContent` draws with
 * `part="media"` — a link card, players, the picture grid. Every child gets
 * the bubble's rounding; a child with another under it loses its bottom
 * corners, and one with a NON-EMPTY child above it loses its top, so the
 * pieces read as one shape. They stretch to the widest of them, so the edges
 * line up.
 *
 * In CSS and not in a count of pieces, because neither end is known here: the
 * bubble is empty (and `empty:hidden`) when the message is only a picture,
 * which takes parsing the body to know, and a link card draws nothing when
 * the link cannot be previewed, which takes a fetch.
 */
const JOINED =
  "flex max-w-full flex-col *:rounded-2xl *:not-last:rounded-b-none [&>:not(:empty)~*]:rounded-t-none *:not-first:overflow-hidden";

/**
 * The round buttons beside a message on a computer (Reagér, Svar, Redigér,
 * Slet, Anmeld): one look, and under the pointer a solid primary fill, so a
 * button is told from the time beside it, which only shows (Thea, 2026-11-23).
 */
const ROUND_ACTION =
  "self-center shrink-0 inline-flex h-7 w-7 items-center justify-center rounded-full bg-muted text-subtle-foreground forced-colors:border forced-colors:border-[ButtonText] pointer-fine:lg:opacity-0 pointer-fine:lg:group-hover:opacity-100 pointer-fine:lg:focus-visible:opacity-100 hover:bg-primary hover:text-primary-foreground forced-colors:hover:border-[Highlight] transition-all";

export function MessageBubble({
  message,
  showAuthor,
  showTimestamp = true,
  conversationId,
  canReport = false,
  onReply,
  onReacted,
  onOpenMedia,
  row = false,
  marked,
  selfId,
  preview = false,
}: {
  /** The words a search found in this message (OSO-815): marked where they occur. */
  marked?: string;
  message: Message;
  /** The viewer's user id: a reply's quote says "dig" when they wrote what it quotes. */
  selfId?: number;
  /** Show avatar + name above the bubble (first message of a run, or a group). */
  showAuthor: boolean;
  /** Show the per-message timestamp (first message of a run, or a big enough
   * gap since the previous one — collapsed otherwise so a run of quick
   * messages doesn't repeat the same stamp on every bubble). */
  showTimestamp?: boolean;
  /**
   * Addresses the report dialog, and scopes the emoji picker's custom-emoji
   * library to the groups this conversation's participants share. Reacting
   * itself no longer needs it — a message id is the whole address (D10b).
   */
  conversationId?: number;
  /**
   * `conversation.can.report`, from the document that carries it. NOT
   * recomputed here: whether a report can be filed depends on a shared group,
   * on there being no duplicate, and on the evidence rule — three things only
   * the server knows.
   */
  canReport?: boolean;
  /**
   * Channel mode (OSO-871): a Slack row instead of a bubble — everyone's
   * messages on the left with the avatar in the gutter, no bubble, the name
   * above your own messages too, your own actions on the right like everyone
   * else's. Every behaviour (edit, delete, reply, react, report) is the same.
   */
  row?: boolean;
  /** Start composing a reply that quotes this message. */
  onReply?: (message: Message) => void;
  /** The thread's lightbox, over all the conversation's pictures and videos (OSO-1447); else this message's own. */
  onOpenMedia?: (a: Ready<Attachment>) => void;
  /**
   * The authoritative pill list after a reaction, handed back to whoever owns
   * the message list. The thread splices it: a reacted message can sit in a
   * page older than the polled window, where invalidating a query would not
   * reach it, and the server's summary is not something to recompute.
   */
  onReacted?: (messageId: number, reactions: MessageReaction[]) => void;
  /** A group chat's preview (group chat opt-in): the pills are counts, not who reacted. */
  preview?: boolean;
}) {
  const t = useT(m);
  const tc = useT(mc);
  const locale = useLocale();
  const personName = personNameIn(locale);
  const hydrated = useHydrated();
  const authorNameOf = useAuthorName();
  const report = useReportPerson({ conversationId, defaultBlock: false });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  /** The body the draft was taken from — set together with it, see `startEdit`. */
  const [draftSourceHtml, setDraftSourceHtml] = useState<string | null>(null);
  /**
   * THE SAVED MESSAGE, HELD UNTIL THE POLL CATCHES UP (OSO-607). An edit moves
   * `max(updated_at)`, which is in the thread's conditional token, so the new
   * words reach everybody — including this reader — within a tick. A tick is
   * long enough to see the OLD text sitting under a "Gem" that has already
   * succeeded, which reads as a failure, so the server's own answer is painted
   * immediately and superseded by the poll. Same move `CommentItem` makes with
   * `localBodyHtml`.
   */
  const [saved, setSaved] = useState<Message | null>(null);
  const draftRef = useRef<RichTextInputHandle>(null);
  /** The action cluster, plus the ⋮ menu's open state and which side its panel
   *  opens into — both measured below, which is why the menu is controlled
   *  rather than self-owned. */
  const actionsRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAlign, setMenuAlign] = useState<"left" | "right">("right");
  const react = useReactToMessage();
  const remove = useDeleteMessage();
  const edit = useEditMessage();

  /**
   * WHICH SIDE THE PANEL OPENS INTO — MEASURED, NOT READ OFF `mine`.
   *
   * The first version of this took `align="left"` for an own message and the
   * default `right` for everyone else, reasoning from which side of the thread
   * the bubble is on. That is the wrong variable. An own message is
   * `justify-end`, so on a SHORT one — "Ok", "Ja", "👍" — the cluster sits hard
   * against the right edge and a left-aligned panel hangs off it. Measured in
   * Chromium at 375×600: 19px past the scroller on `mine` + "Ok", while the
   * same alignment on a long own message has 207px to spare.
   *
   * So the panel opens into whichever side has more room, which needs no
   * knowledge of how wide the panel is and can therefore be decided from the
   * trigger alone, BEFORE the panel exists. `popoverBoundsRect` is the shared
   * answer to "what box must a popover stay inside" — the thread's scroller
   * here (`ConversationThread:440`), the dock's list in the dock, the viewport
   * when there is neither. Measured over the four cases, the rule fits every
   * one and picks the empty side of the row rather than the side the bubble is
   * already on:
   *
   *     mineShort    left → 19px over  |  rule: right, 71px to spare
   *     mineLong     left → fits       |  rule: left, unchanged
   *     theirsShort  right → fits      |  rule: left, opens away from the avatar
   *     theirsLong   right → fits      |  rule: right, unchanged
   */
  const chooseMenuAlign = (): "left" | "right" => {
    const trigger = actionsRef.current?.querySelector('[aria-haspopup="menu"]');
    if (!trigger) return "right";
    const t = trigger.getBoundingClientRect();
    const bounds = popoverBoundsRect(trigger);
    // What a left-aligned panel grows into, against what a right-aligned one does.
    return bounds.left + bounds.width - t.left >= t.right - bounds.left ? "left" : "right";
  };

  const handleMenuOpenChange = (open: boolean) => {
    // Measured before the panel is mounted, so both updates land in one render
    // and it never paints on the wrong side and then jumps.
    if (open) setMenuAlign(chooseMenuAlign());
    setMenuOpen(open);
  };

  /**
   * THE ⋮ PANEL IS PULLED ONTO THE SCREEN WHEN IT OPENS (OSO-660).
   *
   * `ActionMenu`'s panel is `absolute top-7` and does not flip — its header
   * says so, and says that folding anchored positioning in would make every ⋮
   * on the platform carry it so one caller could have it. On the NEWEST
   * message that matters in a way it does not for a comment: the thread opens
   * scrolled to the bottom (`ConversationThread:224`), so the last bubble sits
   * at the fold. Measured in Chromium at 375×600 with the thread at the
   * bottom: of a three-row panel's 103px, 86px land below the scroller and a
   * 17px sliver shows.
   *
   * It is NOT clipped. The panel's containing block is inside the scroller, so
   * it extends `scrollHeight` (583 → 669) and a swipe reaches it — and a touch
   * pan cannot dismiss it, because `useDismissable` listens on `mousedown` and
   * a scrolling gesture produces none. But "swipe at a 17px sliver" is not an
   * affordance, and before this change that reader had four working buttons.
   *
   * VERTICAL ONLY, AND BY HAND. `scrollIntoView({ block: "nearest" })` did
   * this correctly and then did one thing more: `inline` defaults to
   * `"nearest"` too, the scroller's `overflow-x` computes to `auto`, and with
   * the mis-aligned panel above hanging 19px off the right edge it scrolled
   * `scrollLeft` 0 → 19 — sliding every message in the thread sideways, with
   * no scrollbar to explain why. The option to decline the inline axis does
   * not exist, so the vertical delta is computed against the bounds box and
   * written to `scrollTop`, which is the only axis that should ever move.
   *
   * `ConversationThread`'s content observer cannot do this job — it watches
   * that div's box, and an out-of-flow panel does not change it (checked: it
   * does not fire).
   *
   * NOT `panelClassName="top-auto bottom-7"` to open upward for everybody: a
   * scroller's scrollable region excludes block-START overflow, so on the
   * oldest message the panel would sit 83px above the top with `scrollHeight`
   * unchanged and `scrollTop` already 0 — unreachable, which is worse than
   * below the fold.
   */
  useEffect(() => {
    if (menuOpen) scrollIntoBounds(actionsRef.current?.querySelector('[role="menu"]'));
  }, [menuOpen]);

  /**
   * Adds the emoji, or takes it back when it is yours: the pills', the bar's
   * and the list's. One at a time: a message has no optimistic pill, so a
   * second press before the first is answered would read a stale `mine` and
   * send the same write again (a "Dig" row or a pill's double click is quick).
   */
  // A ref, not `react.isPending`: two presses in one tick both see it false.
  // One write per EMOJI at a time (its add/remove is read from the server's
  // pill, which a second tap on the same emoji would read stale). Others go
  // at once.
  const reacting = useRef(new Set<string>());
  const reactWith = (emoji: string) => {
    if (reacting.current.has(emoji)) return;
    reacting.current.add(emoji);
    react.mutate(
      {
        messageId: message.id,
        emoji,
        // The pill the server already sent says whether this is mine, so
        // the upsert/delete choice is read, never recomputed.
        mine: message.reactions.some((r) => r.emoji === emoji && r.mine),
      },
      {
        onSuccess: (reactions) => onReacted?.(message.id, reactions),
        onSettled: () => {
          reacting.current.delete(emoji);
        },
      },
    );
  };
  // A double tap opens the reaction button's bar (touch only). Gated as that
  // button (`canReact`), plus: nobody is on the other end of a message still
  // held back for its video.
  const picker = useRef<EmojiPickerHandle>(null);
  const barOpens = message.can.react && conversationId != null && message.publishedAt !== null && !editing;
  // A finger's tap shows (or hides) the message's time, as in the app (Thea, 2026-11-23).
  const [timeShown, setTimeShown] = useState(false);
  const doubleTap = useDoubleTap(barOpens, () => picker.current?.open(), () => setTimeShown((v) => !v));
  // A finger's hold opens the bar too (Thea, 2026-11-23).
  const hold = useLongPress(barOpens, () => picker.current?.open());
  const pressOn = {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      doubleTap.bind.onPointerDown(e);
      hold.onPointerDown(e);
    },
    onPointerMove: hold.onPointerMove,
    onPointerUp: hold.onPointerUp,
    onPointerCancel: hold.onPointerCancel,
    onContextMenu: hold.onContextMenu,
    onClickCapture: hold.onClickCapture,
    onClick: doubleTap.bind.onClick,
  };

  // A post in its group's chat (OSO-1612): the post's own card, full width.
  // The message has no author, words, reactions or actions of its own; who
  // shared it by hand (OSO-1634) is its heading.
  if (message.kind === "post_card") {
    if (!message.post) return null;
    return <ChatPostCard post={message.post} sharedBy={message.sharedBy ? personName(message.sharedBy) : null} />;
  }

  // System line — "Niels forlod samtalen". Never a bubble.
  if (message.kind === "system") {
    const name = personName(message.author);
    const build = message.actionCode
      ? SMALL_ACTION_TEXT[message.actionCode]
      : undefined;
    const text = build
      ? build(t, name, message.actionText)
      : t.systemUpdated(name);
    const line = <p className="text-xs text-subtle-foreground py-2 text-center">{text}</p>;
    // A call's line (OSO-1656): drawn as a call item while the experiment is on, else as above.
    return message.call ? <CallLine message={message} conversationId={conversationId} fallback={line} /> : line;
  }

  const mine = message.isMine;
  // Where the layout puts it: yours on the right, as a bubble — except in a row.
  const side = mine && !row;
  // An imported message from somebody not (yet) on Theta wears its Messenger name (OSO-1016).
  const authorName = authorNameOf(message);
  const bodyHtml = saved?.bodyHtml ?? message.bodyHtml;
  const editedAt = saved?.editedAt ?? message.editedAt;

  /**
   * ONE `attachments` ARRAY, WITH RENDITIONS (C16/U11) — no second `image_urls`
   * list that could disagree with it about how many images a message has, and
   * no markdown token to parse back out of the body (§1.12).
   *
   * These URLs are SIGNED AND TIME-LIMITED, because every DM attachment is
   * protected tier. They are read straight off the message the query holds and
   * must never be copied anywhere that outlives it.
   *
   * `readyAttachments` is the other half of that sentence (OSO-490): a clip
   * still encoding has no signed url yet, and only its SENDER is ever handed
   * one. Images stay narrowed to the ready ones for that reason (so do audio
   * and files, inside `AttachedFiles`); videos do not, because a non-ready
   * video is exactly what `VideoPlayer` draws the placeholder and the error
   * chip for.
   */
  const ready = readyAttachments(message.attachments);
  const images = ready.filter((a) => a.kind === "image");
  const imageUrls = images.map((a) => a.url);
  const gridUrls = images.map((a) => gridItem(a, a.renditions?.grid ?? a.url));
  // A video is played in the bubble now — with controls, and never on its own
  // (OSO-437). It used to be offered as a file chip because there was no
  // player; there is one, and it falls back to exactly that chip when the
  // browser cannot decode the file.
  //
  // Drawn from ALL the attachments, not the ready ones: a clip the worker is
  // still encoding is what the placeholder is for (OSO-490), and only the
  // sender is ever handed one.
  const videos = videoAttachments(message.attachments);
  /**
   * OVER THE BUBBLE, ON THEIR OWN (OSO-1447): the ready pictures and videos,
   * one whole or several as a stack (`MessageMedia`), in the lightbox's order.
   * A video that is the only one keeps its player there, and so does one the
   * worker has not finished: `players`.
   */
  const media = mediaAttachments(ready);
  const loneVideo = media.length === 1 && media[0].kind === "video";
  const stacked = loneVideo ? [] : media;
  const players = videos.filter((a) => loneVideo || a.status !== "ready" || a.url === null);
  // A row's gallery counts its pictures alone (`RichContent`); the stack counts both.
  const lightboxItems = row ? images : media;

  /**
   * NOT DELIVERED (OSO-490 §5). `publishedAt === null` means the message is
   * held back for a video: it is not in the recipient's thread, not their last
   * inbox line and not in their unread count. The SENDER keeps their own
   * bubble, with the reaction and reply affordances withheld — there is nobody
   * on the other end of them.
   *
   * THE FAILED STATE NOW HAS A WAY OUT, AND IT IS DELETE (OSO-564). A message
   * still cannot be EDITED, so the recovery edit §2 gives a post — drop the
   * clip, publish the rest — has no equivalent here: what the post keeps is
   * its body, and a message that loses its body is nothing. So the offer is
   * the whole message, from two places that mean the same thing: the error
   * chip's own button and the ⋮-less hover action beside the bubble.
   *
   * It is still not dimmed, and the sentence still does not promise "Sendes,
   * når videoen er klar": dimming and that wording are how the ENCODING case
   * says "come back later", and this state never resolves on its own.
   */
  const pending = message.publishedAt === null;
  const blockedByFailure =
    pending && message.attachments.some((a) => a.status === "failed");
  const awaitingVideo = pending && !blockedByFailure;

  const showReport = canReport && conversationId != null && !mine;
  /**
   * `can.delete` is the server's own answer — the author of a live, non-system
   * message — and is deliberately not recomputed from `isMine` here. It is
   * true for a message still held back by a transcode, which is the case the
   * route exists for.
   */
  const canDelete = message.can.delete;
  /**
   * `can.edit` is NARROWER than `can.delete` and is likewise the server's own
   * answer (OSO-607): the author of a live message that has been DELIVERED. A
   * message a transcode is still holding back says false, because rewriting
   * its text would not release it — deleting it is still the way out of that.
   *
   * `bodyMarkdown` rides on the message for exactly this, so opening the
   * editor costs no request. It is null whenever `can.edit` is false.
   */
  const canEdit = message.can.edit;
  // The picker needs the conversation for its custom-emoji library; `can.react`
  // is the server's own answer for whether this message can be reacted to at all.
  const canReact = message.can.react && conversationId != null;

  /** Seeds the editor from the message's own source — see `can.edit`. */
  const startEdit = () => {
    /**
     * ONE DOCUMENT, BOTH FIELDS. `bodyMarkdown` and `bodyHtml` are separately
     * nullable on `Message`, so falling back per field could seed the draft
     * from the just-saved edit and its mention names from the message BEFORE
     * it — and a person named in that edit would then open as a raw `@[id]`
     * next time. The source is the newer document or the original, never a
     * mix of the two.
     */
    const src = saved ?? message;
    setDraft(src.bodyMarkdown ?? "");
    setDraftSourceHtml(src.bodyHtml);
    setEditing(true);
  };

  const replyButton = message.can.quote && onReply && (
    <button
      type="button"
      onClick={() => onReply(message)}
      aria-label={t.replyTo(authorName)}
      title={t.reply}
      className={ROUND_ACTION}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="9 17 4 12 9 7" />
        <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
      </svg>
    </button>
  );

  const editButton = canEdit && !editing && (
    <button
      type="button"
      onClick={startEdit}
      aria-label={t.editYours}
      title={t.edit}
      className={ROUND_ACTION}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
      </svg>
    </button>
  );

  const deleteButton = canDelete && (
    <button
      type="button"
      onClick={() => setConfirmDelete(true)}
      aria-label={t.deleteYours}
      title={tc.delete}
      className={ROUND_ACTION}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="3 6 5 6 21 6" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </svg>
    </button>
  );

  const reportButton = showReport && (
    <button
      type="button"
      onClick={() => report.start(message.author?.id)}
      aria-label={t.reportFrom(authorName)}
      title={t.reportThis}
      className={ROUND_ACTION}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
        <line x1="4" y1="22" x2="4" y2="15" />
      </svg>
    </button>
  );

  const reactionButton = canReact && (
    <EmojiReactionPicker
      handleRef={picker}
      conversationId={conversationId}
      selected={message.reactions.filter((r) => r.mine)}
      onSelect={reactWith}
    >
      <button
        type="button"
        aria-label={t.react}
        title={t.reactShort}
        className={`${ROUND_ACTION} hidden pointer-fine:lg:inline-flex`}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <path d="M8 14s1.5 2 4 2 4-2 4-2" />
          <line x1="9" y1="9" x2="9.01" y2="9" />
          <line x1="15" y1="9" x2="15.01" y2="9" />
        </svg>
      </button>
    </EmojiReactionPicker>
  );

  // On a phone the reaction button is not beside every message: "Reagér" is
  // the first row of its ⋮ menu, and opens the bar once the menu has gone
  // (Thea, 2026-11-23).
  const reactRow = canReact && !pending && message.publishedAt !== null && (
    <ActionMenuItem onSelect={() => setTimeout(() => picker.current?.open(), 0)}>{t.reactShort}</ActionMenuItem>
  );

  const replyRow = !pending && message.can.quote && onReply && (
    <ActionMenuItem onSelect={() => onReply(message)}>{t.reply}</ActionMenuItem>
  );

  // One hover look for every button in the row (Thea, 2026-11-23): Reagér,
  // Svar, Redigér, Slet and Anmeld were each their own colour. Slet still asks first.
  // WHEN IT WAS SENT, ON A COMPUTER (Thea, 2026-11-23): the time shows with the
  // hover row, as plain words at its outer end. Nothing happens on a click, so
  // it does not look like the buttons: they are round and filled, it is text.
  // A screen reader has it from the bubble instead (`sentFor`), so it is not
  // said twice. Drawn once hydrated: the server's clock zone is not the reader's.
  const sentToday = hydrated && new Date(message.createdAt).toDateString() === new Date().toDateString();
  const sentAt = hydrated ? (sentToday ? formatTime(message.createdAt, locale) : formatCompactDateTime(message.createdAt, locale)) : "";
  // Beside the bubble an older message's day and time stack in two short lines,
  // so they fit the room the column leaves (Thea's narrow-pane screenshot, 2026-11-23).
  const sentLines = hydrated ? (sentToday ? [sentAt] : [formatShortDate(message.createdAt, locale), formatTime(message.createdAt, locale)]) : [];
  const hoverTime = sentAt && (
    <span className={HOVER_ROW_ONLY}>
      <span
        aria-hidden="true"
        className="self-center whitespace-nowrap px-1.5 text-xs leading-tight tabular-nums text-subtle-foreground cursor-default pointer-fine:lg:opacity-0 pointer-fine:lg:group-hover:opacity-100 pointer-fine:lg:group-focus-within:opacity-100 transition-opacity"
      >
        {sentLines.map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </span>
    </span>
  );

  // Your own message's actions: left of the bubble, or at the row's right end.
  const mineActions = (
        <div ref={actionsRef} className="self-center flex items-center gap-0.5">
          {hoverTime}
          {/* Nobody is on the other end of a reply or a reaction to a message
              that has not been delivered — but its author may still withdraw
              it, and on a failed transcode that is the only thing left to do. */}
          <span className={HOVER_ROW_ONLY}>
            {!pending && reactionButton}
            {!pending && replyButton}
            {/* `canEdit` is already false for an undelivered message, so this
                needs no `!pending` of its own — see the capability. */}
            {editButton}
            {deleteButton}
          </span>
          {(reactRow || replyRow || (canEdit && !editing) || canDelete) && (
            <ActionMenu
              label={t.yourActions}
              size="sm"
              align={menuAlign}
              className={COMPACT_ONLY}
              open={menuOpen}
              onOpenChange={handleMenuOpenChange}
            >
              {reactRow}
              {replyRow}
              {canEdit && !editing && (
                <ActionMenuItem onSelect={startEdit}>{t.edit}</ActionMenuItem>
              )}
              {canDelete && (
                <ActionMenuItem onSelect={() => setConfirmDelete(true)} destructive>
                  {tc.delete}
                </ActionMenuItem>
              )}
            </ActionMenu>
          )}
        </div>
  );

  // Someone else's message's actions: at the bubble's right, or the row's end.
  const theirActions = (
        <div ref={actionsRef} className="self-center flex items-center gap-0.5">
          {/* Reaction first, as on my own messages: it is the one icon both
              layouts keep, so it sits in the same place in both. */}
          {/* The picker itself is always in the page — the ⋮ menu's Reagér, a
              double tap and a hold open it on every screen, and a popover
              inside a hidden span never shows (an iPad, a narrow window).
              Only its round button is the hover row's. */}
          {reactionButton}
          <span className={HOVER_ROW_ONLY}>
            {replyButton}
            {/* Reports THIS message's author, rather than whoever the
                conversation happens to list first. */}
            {reportButton}
          </span>
          {(reactRow || replyRow || showReport) && (
            <ActionMenu
              label={t.actionsFor(authorName)}
              size="sm"
              align={menuAlign}
              className={COMPACT_ONLY}
              open={menuOpen}
              onOpenChange={handleMenuOpenChange}
            >
              {reactRow}
              {replyRow}
              {showReport && (
                <ActionMenuItem onSelect={() => report.start(message.author?.id)}>{t.report}</ActionMenuItem>
              )}
            </ActionMenu>
          )}
          {hoverTime}
        </div>
  );

  // Beside a bubble the actions are centred on the bubble itself — not on the
  // bubble with its time and pills under it, so they do not move when a tap
  // shows the time (Thea, 2026-11-23). Out of the flow, in the room the
  // column's 80% leaves; a row keeps them in its own line.
  const besideBubble = !row && (mine ? (canDelete || !pending) && mineActions : !pending && theirActions);

  /** A video's player, in a row's `RichContent` or over the bubble. */
  const playerOf = (a: (typeof videos)[number]) => ({
    altText: a.altText,
    url: a.url,
    hlsUrl: a.hlsUrl,
    filename: a.filename,
    posterUrl: a.posterUrl,
    width: a.width,
    height: a.height,
    status: a.status,
    /* "Fjern video" on a post is an EDIT that publishes the rest.
       `PATCH /messages/{id}` cannot do that (OSO-607 does not touch
       attachments, and a held-back message is a 409 there anyway),
       so the only thing this chip can offer is the whole message,
       and it says so. */
    onRemove: canDelete ? () => setConfirmDelete(true) : undefined,
    removeLabel: t.deleteMessage,
    removeBusy: remove.isPending,
  });

  /** Everything `RichContent` draws for this message — both halves, see `part`. */
  const rich = {
    density: "message" as const,
    html: bodyHtml,
    images: imageUrls,
    gridImages: gridUrls,
    gridAlts: images.map((a) => a.altText),
    videos: videos.map(playerOf),
    onImageClick:
      imageUrls.length > 0
        ? doubleTap.later((i: number) => (onOpenMedia && images[i] ? onOpenMedia(images[i]) : setLightboxIndex(i)))
        : undefined,
  };

  return (
    <div
      className={`group flex gap-2 ${side ? "justify-end" : "justify-start"}${
        row ? " -mx-2 rounded-md px-2 py-0.5 hover:bg-muted" : ""
      }${awaitingVideo ? " opacity-60" : ""}`}
      data-pending={pending || undefined}
      data-message-id={message.id}
      data-pending-reason={pending ? (blockedByFailure ? "failed" : "processing") : undefined}
    >
      {!side && (
        <div className="w-8 shrink-0">
          {showAuthor && (
            <Avatar
              url={message.author?.avatar.small}
              name={authorName}
              size="sm"
            />
          )}
        </div>
      )}


      {/* Beside a bubble its actions are out of the flow (centred on it), so the
          column leaves their room itself: the ⋮ on a phone, the hover row and the
          time on a computer — or a narrow pane cuts them off (Thea, 2026-11-23). */}
      <div className={`${row ? "flex-1" : "max-w-[min(80%,calc(100%-2.5rem))] pointer-fine:lg:max-w-[min(80%,calc(100%-11rem))]"} min-w-0 ${side ? "items-end" : "items-start"} flex flex-col`}>
        {!side && showAuthor && (
          <p className="text-xs font-medium text-muted-foreground mb-0.5 px-1 flex items-center gap-1">
            {message.author == null && message.importedAuthorName ? (
              <ImportedName name={message.importedAuthorName} />
            ) : (
              authorName
            )}
            {message.author?.isBot && (
              <>
                <BotBadge />
                <BotTranscriptButton messageId={message.id} />
              </>
            )}
          </p>
        )}

        {/* max-w-full: THE SHAPE IS SHRINK-TO-FIT, and shrink-to-fit is
            floored at its MIN-CONTENT width — the widest chunk inside it with
            no break opportunity. Nothing about that floor is capped by the
            column's `max-w-[80%]`, so a bubble whose content has one wide
            unbreakable chunk grows past the column and, being right-aligned,
            hangs off the LEFT edge of the thread. Ordinary messages did it: a
            quoted reply (its quote was a `truncate`, `white-space: nowrap`
            line inside the bubble then), a long URL, and text pasted with
            non-breaking spaces.

            `min-w-0` used to stand here for the same reason and never worked:
            the automatic minimum size applies on a flex container's MAIN axis,
            and this is a flex-COLUMN item, so its `min-width` was already 0.
            That is how OSO-367 came back as OSO-487. Capping the width is what
            holds — `break-words` below then breaks the long chunk. */}
        {/* The bubble and the pills under it. The pills are not inside the
            joined shape: that one rounds every child it has. */}
        <div className={`flex max-w-full flex-col ${side ? "items-end" : "items-start"}`}>
        {/* What a reply quotes, above the bubble and tucked under it. */}
        {message.replyToMessageId != null && (
          <QuotedMessage message={message} selfId={selfId} side={side} row={row} />
        )}
        {/* The double-tap listens on the pictures and the joined shape under
            them alike (OSO-928 × OSO-936). */}
        {/* On the viewer's own (right-aligned) messages the actions sit to the
            LEFT of the bubble, mirroring everyone else's, away from the screen edge. */}
        <div className="relative max-w-full">
        {/* When it was sent, for a screen reader, where no stamp under the bubble says it. */}
        {sentAt && !showTimestamp && <span className="sr-only">{t.sentAt(sentAt)}</span>}
        {/* z-10: its translate makes it a stacking context, so the reaction
            picker's z-50 counts only inside it; without one, a picture after
            it (`relative`) drew over the picker's quick bar (OSO-2359). */}
        {besideBubble && (
          <div className={`absolute top-1/2 z-10 -translate-y-1/2 ${side ? "right-full mr-1" : "left-full ml-1"}`}>{besideBubble}</div>
        )}
        <div
          {...pressOn}
          className={`touch-manipulation max-w-full pointer-coarse:select-none [-webkit-touch-callout:none] ${row ? "" : `flex flex-col gap-1 ${side ? "items-end" : "items-start"}`}`}
        >
        {!row && stacked.length > 0 && (
          <MessageMedia
            items={stacked}
            label={t.showMedia(stacked.length, stacked.some((a) => a.kind === "video"))}
            onOpen={doubleTap.later(() => (onOpenMedia ? onOpenMedia(stacked[0]) : setLightboxIndex(0)))}
          />
        )}
        {!row &&
          players.map((a, i) => {
            const v = playerOf(a);
            return (
              // Keyed by position: a clip still encoding has no url (OSO-490).
              // isolate: the player's own z-10 (its description button) stays
              // inside it, under the hover row's reaction bar (OSO-2359).
              <div
                key={`video-${i}`}
                className="isolate max-w-full"
                style={{ width: fitBox(a.width, a.height, MESSAGE_MEDIA_MAX, MESSAGE_MEDIA_MAX, 16 / 9).width }}
              >
                <VideoPlayer
                  src={v.url}
                  hlsUrl={v.hlsUrl ?? undefined}
                  filename={v.filename}
                  poster={v.posterUrl ?? undefined}
                  width={v.width}
                  height={v.height}
                  maxHeight={MESSAGE_MEDIA_MAX}
                  status={v.status}
                  onRemove={v.onRemove}
                  removeLabel={v.removeLabel}
                  removeBusy={v.removeBusy}
                  description={v.altText}
                  className="rounded-2xl"
                />
              </div>
            );
          })}
        <div className={row ? "contents" : JOINED}>
        <div
          className={`max-w-full ${
            row
              ? "text-foreground"
              : `rounded-2xl px-3.5 py-2 empty:hidden ${
                  mine ? "theta-message-mine bg-primary-strong text-primary-strong-foreground" : "bg-muted text-foreground"
                }`
          }`}
        >
          {editing ? (
            <MessageEditor
              inputRef={draftRef}
              value={draft}
              sourceHtml={draftSourceHtml}
              onChange={setDraft}
              pending={edit.isPending}
              failed={edit.isError}
              onCancel={() => setEditing(false)}
              onSave={() => {
                const bodyMarkdown = draftRef.current?.getRaw() ?? draft;
                // A message with no words is still a message if it carries a
                // file — the same rule the composer and the route apply.
                if (
                  bodyMarkdown.trim() === "" &&
                  message.attachments.length === 0
                ) {
                  return;
                }
                edit.mutate(
                  { messageId: message.id, bodyMarkdown },
                  {
                    onSuccess: (updated) => {
                      setSaved(updated);
                      setEditing(false);
                    },
                  },
                );
              }}
            />
          ) : (
          <RichContent
            {...rich}
            html={marked ? markHtml(bodyHtml ?? "", marked) : rich.html}
            part={row ? undefined : "body"}
            // A long code line scrolls inside its block (OSO-858): the bubble is
            // capped at the column (`max-w-full` above), and the block with it.
            className={`text-sm break-words [&_pre]:overflow-x-auto [&_p]:my-0 [&_p+p]:mt-2 [&_:is(ul,ol)]:my-1 [&_:is(ul,ol)]:ps-5 [&_ul]:list-disc [&_ol]:list-decimal [&_a]:underline ${
              side ? "[&_a]:text-primary-strong-foreground" : "[&_a]:text-primary"
            }`}
          />
          )}

          {/* Audio and files come from `attachments`: there is no token in the
              body for RichContent's strip pass to find (§1.12), so a voice
              note or a PDF would otherwise be sent and never rendered. These
              two `.map`s were here and nowhere else, which is how the same
              MP3 played in a DM and vanished from a group post; they are a
              shared component now so a fourth surface cannot be written
              without them. */}
          <AttachedFiles attachments={message.attachments} onBubble={row ? undefined : side ? "mine" : "theirs"} />
        </div>

        {/* Under the bubble, not in it (OSO-936): a card on "mine"'s purple
            fill lost its own colours. Only the link card is left here: the
            pictures and players are over the bubble (OSO-1447). A row has no
            bubble, so it keeps all of them in the one `RichContent` above.
            A migrated body still carries its uploads in the html: with the
            stack drawn, they are taken out here, or they would come back as a
            gallery of their own. A body whose pictures are ONLY in the html
            keeps that gallery. */}
        {!row && (
          <RichContent
            {...rich}
            html={stacked.length > 0 ? extractAndStripImages(bodyHtml ?? "").html : bodyHtml}
            images={[]}
            videos={[]}
            onImageClick={undefined}
            part="media"
          />
        )}
        </div>
        </div>
        </div>
        {/* A pasted post or event link's LIVE card (OSO-1612): a block of its
            own, not a piece of the joined shape. That shape clips its pieces,
            and the card's menu and an event's answer list open past its edge. */}
        {!row && <RichContent {...rich} images={[]} videos={[]} onImageClick={undefined} part="card" />}
        {/* The pills under the bubble, one per emoji, as a post's and a
            comment's (Thea, 2026-11-22). A row has no bubble: there they are a
            line under the text. */}
        <ReactionChips
          className={`mt-1 flex flex-wrap items-center gap-1 ${row ? "px-1" : side ? "justify-end" : "justify-start"}`}
          source={{ kind: "message", id: message.id }}
          // One line of pills, then "Vis flere" (Thea, 2026-11-23).
          rows={1}
          conversationId={conversationId}
          counts={message.reactions}
          onReact={reactWith}
          canReact={canReact && message.publishedAt !== null}
          readOnly={preview}
        />
        </div>

        {pending ? (
          <span
            className={`px-1 mt-0.5 text-xs ${
              blockedByFailure ? "text-destructive" : "text-subtle-foreground"
            }`}
          >
            {blockedByFailure
              ? t.videoFailed
              : t.awaitingVideo(videos.length)}
          </span>
        ) : (
          (showTimestamp || timeShown || editedAt) && (
            <span className="px-1 mt-0.5 flex items-center gap-1.5">
              {(showTimestamp || timeShown) && <TimeAgo date={message.createdAt} />}
              {/* OSO-592 wrote this label and deliberately kept it OFF DMs,
                  because a message could not be edited and `editedAt` was
                  structurally always null here. OSO-607 makes it editable, so
                  the label follows — and it shows even where the run has
                  collapsed the timestamp, because "this is not what was sent"
                  is not something to hide behind a stamp. */}
              <EditedLabel at={editedAt} />
            </span>
          )
        )}

        {remove.isError && (
          <span className="px-1 mt-0.5 text-xs text-destructive">
            {t.deleteFailed}
          </span>
        )}
      </div>

      {row && mine && (canDelete || !pending) && mineActions}

      {row && !mine && !pending && theirActions}

      {lightboxIndex !== null && lightboxItems.length > 0 && (
        <ImageLightbox
          items={lightboxItems}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          sidebar={<MessageLightboxSidebar message={message} />}
        />
      )}

      <ConfirmDialog
        open={confirmDelete}
        title={t.deleteConfirmTitle}
        description={t.deleteConfirmBody}
        confirmLabel={tc.delete}
        pending={remove.isPending}
        pendingLabel={t.deleting}
        onConfirm={() =>
          remove.mutate(message.id, { onSuccess: () => setConfirmDelete(false) })
        }
        onCancel={() => setConfirmDelete(false)}
      />

      {report.dialog}
    </div>
  );
}
