import { useSingleTap } from "../ui/useDoubleTap";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import * as Clipboard from "expo-clipboard";

import { messageText, separatorLabel, timeAgo } from "../dm/format";
import { ReactionSheet } from "../dm/ReactionSheet";
import type { Theme } from "../ui/theme";
import { Text } from "../ui/Text";
import { UnreadDot } from "../ui/UnreadDot";
import { ReplyIcon, SmilePlusIcon } from "../ui/icons";
import { AuthorAvatar, AuthorLine, authorLabel, HiddenChip } from "./Author";
import { BlockBody, bodyLinks, plainText, previewLink, youtubeId, type BodyLinks } from "./blocks";
import { useReaction } from "./hooks";
import { REPLY_AVATAR } from "../comments/ThreadLine";
import { rowCan } from "../comments/menu";
import { Fold } from "./Fold";
import { LinkPreviewCard, useCardShown } from "./LinkPreviewCard";
import { Attachments, CHROME_SCALE, YouTubeList } from "./Media";
import { LikeButton, ReactionChips } from "./Reactions";
import { useColourless } from "../ui/useColourless";
import type { CardComment, GroupSummary } from "./types";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/post";
import anonymousAuthor from "../../../next-app/lib/i18n/messages/cAnonymousAuthor";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { MoreButton } from "../ui/MoreButton";
import * as Haptics from "../ui/haptics";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";

/** A comment's text: its blocks, or — before OSO-777's backfill — its html as text. */
export const commentText = (c: Pick<CardComment, "bodyBlocks" | "bodyHtml">) => (Array.isArray(c.bodyBlocks) ? plainText(c.bodyBlocks) : messageText({ bodyHtml: c.bodyHtml, bodyMarkdown: null }));

/**
 * OSO-955: a long comment folds at 7 lines, in the feed's preview and on the
 * post screen alike — the web's comment density (RichContent: line-clamp-7).
 * Everywhere, unlike a post: a comment has no page of its own to be read in full on.
 *
 * The floor is lower than the web's 450. There it only spares a short body
 * the clamp and a measurement decides; here it IS the decision (see Fold),
 * and 450 characters is ~15 lines in a 375pt phone's feed card (~31 a line).
 * 300 is about 7 lines in the widest comment column there is (a 440pt
 * phone's post screen, ~41 a line): there "Vis mere" may hide only a line,
 * and on a smaller phone no comment runs past ~10 lines unfolded.
 */
const FOLD_LINES = 7;
const FOLD_CHARS = 300;

export type CommentRowProps = BodyLinks & {
  comment: CardComment;
  /** The post's group: its custom emoji are in the reaction picker; none for a groupless event's post (OSO-1643). */
  group: GroupSummary | null;
  selfId: number | null;
  t: Theme;
  /** Lit: new since the reader's last visit, or what a notification points at. Both get the tint and the dot. */
  unread?: boolean;
  /** Lit because it is new, not only because a notification points at it: a screen reader hears "Ny". Defaults to `unread`. */
  isNew?: boolean;
  /** The post screen: selectable text. The feed preview: a tap opens the post. */
  selectable?: boolean;
  onPress?: () => void;
  /** "Svar" — shown when set and `can.reply`. */
  onReply?: () => void;
  /** The ⋮: the comment's menu (src/comments/CommentMenu.tsx) — Redigér, Kopiér, Anmeld, Slet as `can` allows. */
  onMore?: () => void;
  onOpenGroup?: (group: GroupSummary) => void;
  /** List visibility, for the comment's own video. */
  active?: boolean;
  /**
   * The post screen's threading (spec §1): past the one indent level, a reply
   * names whom it answers with an @-chip — the parent's author.
   */
  replyToName?: string | null;
  /** Drawn as a reply: a smaller avatar, so the reply's text keeps more of the width (OSO-954, ThreadLine.tsx). */
  reply?: boolean;
  /** OSO-1663: the post, when the reader wrote it anonymously: a reaction here asks first (`useReaction`). */
  ownAnonymousPostId?: number | null;
};

/**
 * One comment: avatar, a bubble with the name and the body,
 * its reaction pills on a line of their own under it, then "time · Reagér · Svar". Reacting is handled here (optimistic, like the card);
 * everything that leaves the row is a callback. Reused by the post screen.
 */
export function CommentRow({ comment: c, group, selfId, t, unread, isNew = unread, selectable, onPress, onReply, onMore, onOpenGroup, onOpenPath, onOpenProfile, active = true, replyToName, reply, ownAnonymousPostId = null }: CommentRowProps) {
  const locale = useLocale();
  const tm = useT(m);
  const tc = useT(common);
  const { summary, toggle } = useReaction(c.id, c.reactions, ownAnonymousPostId);
  const [who, setWho] = useState<{ emoji: string | null } | null>(null);
  // The ⋮ is centred on the name's line, as a post's is on its author's; measured, as a large text size makes it taller.
  const [nameH, setNameH] = useState(20);
  const [expanded, setExpanded] = useState(false);
  const edge = useColourless();
  const toast = useToast();
  const removed = c.state === "removed";
  const label = authorLabel(c, selfId, locale);
  const ta = useT(anonymousAuthor);
  // "Forfatter til opslaget" (OSO-1663): said with the name, as it is drawn beside it.
  const name = c.byAnonymousPostAuthor ? `${label.name}, ${ta.postAuthor}` : label.name;
  const pending = c.publishedAt === null;
  // Waiting for its video, said in words (the web's line, OSO-1698): the row is drawn at full strength.
  const failed = pending && c.attachments.some((a) => a.status === "failed");
  const hasReactions = summary.counts.some((r) => r.count > 0);
  const { react: canReact, reply: canReply } = rowCan(c, !!onReply);
  // The post's rule (OSO-898), as the web draws it under every comment, in the feed's preview and the thread
  // alike: the YouTube links become a player (and rows, OSO-1520), the card is for the first other link.
  const links = removed ? [] : bodyLinks(c);
  const youtubeIds = [...new Set(links.map(youtubeId).filter((id): id is string => !!id))];
  const preview = previewLink(links, c.dismissedLinkPreviewUrl);
  const hideLink = useCardShown(preview) ? preview : null;
  // A HOLD COPIES THE TEXT (Thea, 2026-11-24), as a post's does: a tap opens it.
  const copyText = () => {
    const text = commentText(c).trim();
    if (!text) return;
    Clipboard.setStringAsync(text).catch(() => {});
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (!SYSTEM_SAYS_COPIED) toast(tm.textCopied);
  };

  const tap = useSingleTap();
  return (
    <View style={styles.row}>
      {!removed && <AuthorAvatar anon={label.anon} user={c.author} size={reply ? REPLY_AVATAR : 32} t={t} app={label.app} onPress={c.author && !label.anon ? () => onOpenProfile(c.author!.id) : undefined} />}
      <View style={styles.main}>
        <View style={styles.bubbleBox}>
          <Pressable
            // A tap opens the comment; a double tap does nothing (Thea, 2026-11-24).
            onPress={onPress ? tap(onPress) : undefined}
            onLongPress={removed ? undefined : copyText}
            delayLongPress={400}
            disabled={!onPress && (removed || !!selectable)}
            // One element in the feed preview (it opens the post); on the post
            // screen VoiceOver walks into the body, so its links are reachable.
            accessible={!!onPress}
            accessibilityRole={onPress ? "button" : undefined}
            accessibilityHint={onPress ? tm.opensPost : undefined}
            // New to the reader: the web's highlight, the tint alone; with no
            // colour or more contrast it gets an edge in the text's colour.
            style={[styles.bubble, { backgroundColor: unread ? t.highlight : t.fill }, unread && edge && [styles.edge, { borderColor: t.text }]]}
            accessibilityLabel={removed ? tm.commentDeleted : `${isNew ? `${tm.newComment}. ` : ""}${name}, ${separatorLabel(c.createdAt, locale)}. ${commentText(c)}`}
          >
            {removed ? (
              <Text style={[styles.removed, { color: t.subtle }]}>{tm.commentDeleted}</Text>
            ) : (
              <>
                <View style={styles.nameRow} onLayout={(e) => setNameH(Math.ceil(e.nativeEvent.layout.height))}>
                  <View style={styles.name}>
                    <AuthorLine label={label} author={c.author} affiliation={c.authorAffiliation} t={t} size={13} onOpenProfile={onOpenProfile} onOpenGroup={onOpenGroup} viaApp={c.viaApp} kind="comment" postAuthor={c.byAnonymousPostAuthor === true} />
                  </View>
                </View>
                {!!replyToName && (
                  <Text style={[styles.replyTo, { color: t.primary, backgroundColor: t.primaryMuted }]} maxFontSizeMultiplier={CHROME_SCALE}>
                    @{replyToName}
                  </Text>
                )}
                <Fold long={commentText(c).length > FOLD_CHARS} lines={FOLD_LINES} expanded={expanded} onToggle={() => setExpanded(!expanded)} fadeTo={unread ? t.highlight : t.fill} tinted={unread} t={t}>
                  <BlockBody blocks={c.bodyBlocks} fallback={messageText({ bodyHtml: c.bodyHtml, bodyMarkdown: null })} t={t} links={{ onOpenPath, onOpenProfile }} selectable={selectable} hideLink={hideLink} />
                </Fold>
              </>
            )}
          </Pressable>
          {/* The comment's menu (OSO-1339, OSO-1521). Beside the bubble's press,
              not in it; its room is kept on every comment (`styles.nameRow`), so
              one with a menu is no bigger than one without. */}
          {!removed && onMore && (
            <MoreButton label={tm.commentActions(label.name)} onPress={onMore} style={[styles.more, { height: nameH }]} hitSlop={MORE_SLOP} />
          )}
        </View>
        {preview && <LinkPreviewCard url={preview} t={t} onOpenPath={onOpenPath} style={styles.embed} />}
        {youtubeIds.length > 0 && (
          <View style={styles.embed}>
            <YouTubeList ids={youtubeIds} active={active} t={t} frame={styles.video} />
          </View>
        )}
        {!removed && c.attachments.length > 0 && (
          // Stretched like a card (OSO-1006): the grid's cells are flex:1 with
          // no width of their own, so a box sized to its content drew them 0 wide.
          <View style={styles.embed}>
            <Attachments attachments={c.attachments} active={active} t={t} />
          </View>
        )}
        {!removed && (
          <View style={[styles.actions, !(canReact || canReply || hasReactions) && styles.actionsBare]}>
            {/* Wherever the tint is, a dot by the time, so it is not colour alone (WCAG 1.4.1). */}
            <View style={styles.when}>
              {unread && <UnreadDot unread color={t.newDot} size={8} />}
              <Text style={[styles.meta, { color: t.subtle }]} maxFontSizeMultiplier={CHROME_SCALE}>
                {timeAgo(c.createdAt, locale)}
                {c.editedAt ? tm.editedSuffix : ""}
              </Text>
            </View>
            {c.isHidden && <HiddenChip t={t} />}
            {pending && (
              <Text style={[styles.meta, styles.pending, { color: failed ? t.danger : t.subtle }]} maxFontSizeMultiplier={CHROME_SCALE}>
                {!failed
                  ? tm.publishedWhenVideoReady
                  : !commentText(c).trim() && c.attachments.every((a) => a.kind === "video" && a.status === "failed")
                    ? tm.commentVideoFailedOnly
                    : tm.commentVideoFailedRemove}
              </Text>
            )}
            {canReact && (
              <LikeButton summary={summary} group={group} t={t} onPick={toggle} style={styles.tight}>
                <View style={styles.action}>
                  <SmilePlusIcon size={14} color={t.muted} />
                  <Text style={[styles.actionText, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
                    {tm.react}
                  </Text>
                </View>
              </LikeButton>
            )}
            {canReply && (
              <Pressable onPress={onReply} style={[styles.action, styles.tight]} accessibilityRole="button">
                <ReplyIcon size={14} color={t.muted} />
                <Text style={[styles.actionText, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
                  {tc.reply}
                </Text>
              </Pressable>
            )}
          </View>
        )}
        {/* Under the time and Reagér · Svar, on a line of their own (Thea,
            2026-11-24: they swapped places, so the buttons sit right under the
            words they answer). Always mounted (it draws nothing without
            reactions), so the pills animate in and out. */}
        {!removed && (
          <ReactionChips counts={summary.counts} t={t} rows={2} onToggle={canReact ? toggle : (emoji) => setWho({ emoji })} onWho={(emoji) => setWho({ emoji })} style={hasReactions && styles.pills} />
        )}
      </View>
      {who && (
        <ReactionSheet subject={{ kind: "post", id: c.id, reactions: summary.counts }} startOn={who.emoji} selfId={selfId} t={t} canReact={canReact} onClose={() => setWho(null)} onToggleMine={toggle} />
      )}
    </View>
  );
}

/** The bubble's top padding, above its name row (`styles.bubble`). */
const NAME_TOP = 8;
/** Its padding beside the name (`styles.bubble`): the ⋮'s dots keep as much from the bubble's right edge. */
const NAME_SIDE = 10;
/**
 * How far the ⋮'s dots keep from the bubble's right edge: a little more than the name's NAME_SIDE,
 * which the rounded corner made look tighter than the same space on the left (Thea, 2026-11-18).
 */
const MORE_SIDE = NAME_SIDE + 3;
/** The ⋮'s box (`styles.more`): the glyph's dots are 3.5 wide in its middle, so this puts their edge MORE_SIDE in. */
const MORE_W = 2 * MORE_SIDE + 4;
/** A target of 46 × 36 around it, out to the bubble's edges, short of the name (`styles.nameRow`). */
const MORE_SLOP = { top: NAME_TOP, bottom: 8, left: 6, right: NAME_SIDE };

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  main: { flex: 1, minWidth: 0, alignItems: "flex-start" },
  bubbleBox: { maxWidth: "100%", position: "relative" },
  // OSO-954 trimmed the sides from 12: every pixel of a phone's width is the text's.
  bubble: { borderRadius: 15, paddingHorizontal: NAME_SIDE, paddingVertical: NAME_TOP, gap: 2 },
  // The edge's 1px comes out of the padding, so the text stays put.
  edge: { borderWidth: 1, paddingHorizontal: 9, paddingVertical: 7 },
  // `paddingRight`: the ⋮'s room on every comment (`more`): with the bubble's 10 it keeps the name 4 clear of its target.
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 30 },
  // On the name's line (`nameH`), level with it as a post's ⋮ is with its author, so it never lies over the text below it.
  more: { position: "absolute", top: NAME_TOP, right: 0, width: MORE_W },
  name: { flexShrink: 1 },
  // `main` sizes its children to their content; a card, player or the media take the column's width, up to the web's frame.
  embed: { marginTop: 6, alignSelf: "stretch", maxWidth: 400 },
  video: { maxWidth: 360, borderRadius: 8, overflow: "hidden" },
  removed: { fontStyle: "italic", fontSize: 15 },
  replyTo: { alignSelf: "flex-start", fontSize: 13, fontWeight: "500", borderRadius: 6, paddingHorizontal: 4, overflow: "hidden" },
  // The pills' line under the time and Reagér · Svar (their 32pt row has its own air), in line with the time.
  pills: { marginTop: 2, paddingLeft: 4 },
  // Every target is 44pt but takes 30 of the row (`tight`), so the row sits
  // close under the pills (OSO-1299). One row stays 32pt, as before.
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 4, paddingLeft: 10, marginVertical: 1 },
  // A row with no target and no pills over it (pending, or no way to react or reply): just the time, pulled up as before.
  actionsBare: { marginVertical: -6 },
  meta: { fontSize: 12 },
  // The pending line wraps under the time when it does not fit beside it.
  pending: { flexShrink: 1 },
  // The time and its new-dot, closer than the row's 14 gap between buttons.
  when: { flexDirection: "row", alignItems: "center", gap: 6 },
  action: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44 },
  tight: { marginVertical: -7 },
  actionText: { fontSize: 13, fontWeight: "600" },
});
