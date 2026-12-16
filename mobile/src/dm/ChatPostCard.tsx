import { Ionicons } from "../ui/icons";
import { Image } from "expo-image";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { showPostTitle } from "../../../next-app/lib/postTitle";
import { isOwnAnonymousPost } from "../../../next-app/lib/ownAnonymousPost";
import { postKey } from "../comments/hooks";
import type { EventDoc } from "../events/api";
import { AuthorAvatar, AuthorLine, authorLabel } from "../post/Author";
import { EventSummary } from "../post/EventFeedCard";
import { markSeen, useLinkPreview, useReaction, useSelfId } from "../post/hooks";
import { CHROME_SCALE, splitMedia, type Tap } from "../post/Media";
import type { OpenPostOptions } from "../post/PostCard";
import { ReactionChips } from "../post/Reactions";
import type { CardPost } from "../post/types";
import { postPath } from "../screens/useCardActions";
import { mediaUrl } from "../ui/Avatar";
import { CommentIcon } from "../ui/icons";
import { GUTTER } from "../ui/layout";
import { Text } from "../ui/Text";
import type { Theme } from "../ui/theme";
import { UnreadDot } from "../ui/UnreadDot";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/dm";
import postMessages from "../i18n/messages/post";
import { separatorLabel, timeAgo } from "./format";
import { useApi } from "./hooks";
import { ReactionSheet } from "./ReactionSheet";

/** A post's reactions with their write: `useReaction`, held by whoever draws the card. */
export type PostReaction = Pick<ReturnType<typeof useReaction>, "summary" | "toggle">;

/**
 * A POST OR AN EVENT IN A CHAT (OSO-1610): the card of a group's new post in
 * the group's chat, and of a post's or event's link in any message. A window
 * onto the post, from the post card's own pieces (src/post): who and when,
 * the start of the text, the first picture, the POST's reactions, and
 * "Kommenter · N" with a dot while there are comments the reader has not
 * seen. An event's card is the feed's: the event, and the answer.
 *
 * A tap opens the post; Kommenter opens it with the comment field up. The
 * hold, the double tap, the swipe and the ⋮ are the row's (MessageBubble).
 *
 * `reaction`: absent on the long-press menu's lifted copy, which takes no taps.
 * `tap`: the row's double tap, which a lone tap waits out (ui/useDoubleTap).
 */
export function ChatPostCard({
  post,
  t,
  reaction,
  tap,
  onOpenPath,
  style,
  heading = false,
  sharedBy = null,
}: {
  post: CardPost;
  t: Theme;
  reaction?: PostReaction;
  tap?: Tap;
  onOpenPath: (path: string) => void;
  style?: StyleProp<ViewStyle>;
  /** In a thread the card says what it is ("Nyt opslag i gruppen"); under a pasted link it does not. */
  heading?: boolean;
  /** Who put the post in the chat by hand (OSO-1634): the heading says so, as the post may be old. */
  sharedBy?: string | null;
}) {
  const locale = useLocale();
  const tm = useT(m);
  const tp = useT(postMessages);
  const selfId = useSelfId();
  const api = useApi();
  const qc = useQueryClient();
  /** Who reacted, open on a tapped pill's emoji. */
  const [who, setWho] = useState<string | null>(null);
  const frame = [styles.card, { backgroundColor: t.card, borderColor: t.cardBorder }, style];

  if (post.event) {
    return (
      <View style={[frame, styles.event]}>
        <Text style={[styles.meta, { color: t.subtle }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {tm.cardNewEvent} · {timeAgo(post.createdAt, locale)}
        </Text>
        <EventSummary
          flat
          event={post.event}
          onOpenPath={(path) => {
            // Opening the event from its card reads the card (the server's read rule follows the POST's seen
            // mark, and the event's page marks no post): this card's post, at once.
            markSeen(api, qc, post.id, post.createdAt, true);
            onOpenPath(path);
          }}
        />
      </View>
    );
  }

  const open = (o?: OpenPostOptions) => onOpenPath(postPath(post, o));
  const label = authorLabel(post, selfId, locale);
  const text = post.excerpt.trim();
  const title = showPostTitle(post) ? post.title : null;
  const picture = splitMedia(post.attachments).grid.find((a) => a.kind === "image");
  const pictureUrl = picture && mediaUrl(picture.renditions?.display ?? picture.url);
  const counts = reaction?.summary.counts ?? post.reactions.counts;
  const unread = post.unreadCommentCount;
  const poll = post.polls[0];
  const headline = sharedBy ? tm.cardSharedBy(sharedBy) : tm.cardNewPost;

  return (
    <View style={frame}>
      <Pressable
        onPress={tap ? tap(() => open()) : () => open()}
        accessibilityRole="button"
        accessibilityLabel={[heading ? headline : null, `${label.name}, ${separatorLabel(post.createdAt, locale)}`, title, text, poll ? tp.poll : null, pictureUrl ? tp.images(1) : null].filter(Boolean).join(". ")}
        accessibilityHint={tp.opensPost}
      >
        <View style={styles.head}>
          {heading && (
            <Text style={[styles.meta, { color: t.subtle }]} maxFontSizeMultiplier={CHROME_SCALE}>
              {headline}
            </Text>
          )}
          <View style={styles.authorRow}>
            <AuthorAvatar anon={label.anon} user={post.author} size={32} t={t} app={label.app} />
            <View style={styles.authorText}>
              <AuthorLine label={label} author={post.author} affiliation={null} t={t} size={15} viaApp={post.viaApp} />
              <Text style={[styles.meta, { color: t.subtle }]} maxFontSizeMultiplier={CHROME_SCALE}>
                {timeAgo(post.createdAt, locale)}
              </Text>
            </View>
          </View>
          {!!title && (
            <Text style={[styles.title, { color: t.text }]} numberOfLines={2}>
              {title}
            </Text>
          )}
          {!!text && (
            <Text style={[styles.text, { color: t.text }]} numberOfLines={3}>
              {text}
            </Text>
          )}
          {/* The card does not hold the poll, it says there is one: voting is on the post, a tap away. */}
          {poll && (
            <View style={styles.poll}>
              <Ionicons name="stats-chart" size={14} color={t.muted} />
              <Text style={[styles.pollLabel, { color: t.text }]}>{tp.poll}</Text>
              {poll.voterCount != null && <Text style={[styles.meta, { color: t.muted }]}>· {tp.votes(poll.voterCount)}</Text>}
            </View>
          )}
        </View>
        {!!pictureUrl && (
          <View style={[styles.picture, { backgroundColor: t.surface }]}>
            <Image accessibilityIgnoresInvertColors source={{ uri: pictureUrl }} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} />
          </View>
        )}
      </Pressable>

      {/* Always mounted, empty without reactions: the pills animate in and out (as on a post). */}
      <ReactionChips
        counts={counts}
        t={t}
        rows={2}
        onToggle={reaction && post.can.react ? reaction.toggle : (emoji) => setWho(emoji)}
        onWho={(emoji) => setWho(emoji)}
        style={styles.chips}
      />
      <Pressable
        onPress={() => open({ focusComposer: post.can.comment })}
        accessibilityRole="button"
        // The count and the dot, in words: a dot alone says nothing to a screen reader.
        accessibilityLabel={[tp.comment, post.replyCount > 0 ? tp.comments(post.replyCount) : null, unread > 0 ? tm.cardUnreadComments(unread) : null].filter(Boolean).join(", ")}
        style={({ pressed }) => [styles.comment, { borderTopColor: t.border }, pressed && { opacity: 0.6 }]}
      >
        <CommentIcon color={t.muted} />
        <Text style={[styles.commentLabel, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {tp.comment}
          {post.replyCount > 0 ? ` · ${post.replyCount}` : ""}
        </Text>
        <UnreadDot unread={unread > 0} color={t.unreadDot} />
      </Pressable>

      {reaction && who !== null && (
        <ReactionSheet
          subject={{ kind: "post", id: post.id, reactions: counts }}
          startOn={who}
          selfId={selfId}
          t={t}
          canReact={post.can.react}
          onClose={() => setWho(null)}
          onToggleMine={reaction.toggle}
        />
      )}
    </View>
  );
}

/** What a message's link is drawn from, live: the post, or the event's own document. */
export type LinkedCard = { post: CardPost } | { event: EventDoc };

/**
 * A MESSAGE THAT LINKS A POST OR AN EVENT (OSO-1610) draws the same card,
 * live, when the reader may see what is linked: the post is read (under the
 * post screen's own key), an event its page's document. Null until it has
 * come, when the server refuses it, and for every other kind of link: then
 * the link's static card stays. Read once and kept a minute: a bubble
 * scrolled away and back does not ask again.
 */
export function useLinkedCard(url: string | null): LinkedCard | null {
  const api = useApi();
  const { data } = useLinkPreview(url);
  const postId = data?.kind === "post" ? data.id : null;
  const eventId = data?.kind === "event" ? data.id : null;
  const post = useQuery({ queryKey: postKey(postId ?? 0), queryFn: async () => (await api.post(postId!)).data as CardPost, enabled: postId !== null, staleTime: 60_000, retry: false });
  // The event page's own key (EventScreen's `eventKey`): an answer given here or there is in both.
  const event = useQuery({ queryKey: ["event", eventId], queryFn: async () => (await api.event(eventId!)).data, enabled: eventId !== null, staleTime: 60_000, retry: false });
  if (postId !== null && post.data && !post.isError) return { post: post.data };
  if (eventId !== null && event.data && !event.isError) return { event: event.data };
  return null;
}

/** The live card under a message (`useLinkedCard`). `tap`: the message's double tap, as on its pictures. */
export function LinkedCardView({ linked, t, tap, onOpenPath, style }: { linked: LinkedCard; t: Theme; tap?: Tap; onOpenPath: (path: string) => void; style?: StyleProp<ViewStyle> }) {
  if ("post" in linked) return <LinkedPostCard post={linked.post} t={t} tap={tap} onOpenPath={onOpenPath} style={style} />;
  return (
    <View style={[styles.card, styles.event, { backgroundColor: t.card, borderColor: t.cardBorder }, style]}>
      <EventSummary flat event={linked.event} onOpenPath={onOpenPath} />
    </View>
  );
}

function LinkedPostCard({ post, ...card }: { post: CardPost; t: Theme; tap?: Tap; onOpenPath: (path: string) => void; style?: StyleProp<ViewStyle> }) {
  // OSO-1663: asked before a reaction names the anonymous author, as on the post.
  const reaction = useReaction(post.id, post.reactions, isOwnAnonymousPost(post) ? post.id : null);
  return <ChatPostCard post={post} reaction={reaction} {...card} />;
}

const styles = StyleSheet.create({
  // The post card's (PostCard's `card` + `inset`), at the row's width.
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  // EventFeedCard's own padding and gap.
  event: { paddingHorizontal: GUTTER, paddingVertical: 12, gap: 10 },
  head: { paddingHorizontal: GUTTER, paddingTop: 12, paddingBottom: 10, gap: 8 },
  authorRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  authorText: { flex: 1, minWidth: 0, gap: 1 },
  meta: { fontSize: 12 },
  poll: { flexDirection: "row", alignItems: "center", gap: 6 },
  pollLabel: { fontSize: 14, fontWeight: "500" },
  title: { fontSize: 16, fontWeight: "600" },
  text: { fontSize: 15, lineHeight: 21 },
  picture: { width: "100%", aspectRatio: 1.91 },
  chips: { paddingHorizontal: GUTTER, paddingTop: 10 },
  comment: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, marginHorizontal: GUTTER, marginTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  commentLabel: { fontSize: 14, fontWeight: "500" },
});
