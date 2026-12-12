import * as Haptics from "../ui/haptics";
import { memo, useRef, useState, type ReactElement } from "react";
import { Keyboard, Platform, Pressable, StyleSheet, View, type ViewStyle } from "react-native";
import { Gesture, GestureDetector, type ComposedGesture, type GestureType } from "react-native-gesture-handler";
import Animated, { Easing, interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from "react-native-reanimated";

import { Avatar, mediaUrl } from "../ui/Avatar";
import { markWords } from "../../../next-app/lib/messageSearch";
import { searchMarkStyle } from "./searchMark";
import { authorLabel, botGreeting, isJumboEmoji, messageText, separatorLabel, shortTime, type ClusterPos } from "./format";
import type { Theme } from "../ui/theme";
import type { Attachment, Message } from "./types";
import { MediaStack } from "./MediaStack";
import { MEDIA_RADIUS, VideoAttachment } from "./VideoAttachment";
import { bodyLinks, openLink, previewLink } from "../post/blocks";
import { shortLinkText, stripTrackers } from "../../../next-app/lib/linkText";
import { useLinkPreview, useSelfId } from "../post/hooks";
import { authorLabel as postAuthorLabel } from "../post/Author";
import { NameBadge } from "../profile/MitidBadge";
import { faceAt, ReactionChips, type BarFrame } from "../post/Reactions";
import { Lightbox } from "../post/Lightbox";
import { LinkPreviewCard, describe } from "../post/LinkPreviewCard";
import { ChatPostCard, LinkedCardView, useLinkedCard, type PostReaction } from "./ChatPostCard";
import { splitMedia, type MediaSplit, type Tap } from "../post/Media";
import { Described } from "../post/VideoDescription";
import { AudioClip, veilFor } from "../post/AudioClip";
import { AttachmentKindText } from "./AttachmentKind";
import { Text } from "../ui/Text";
import { DOUBLE_TAP_MS } from "../../../next-app/lib/doubleTap";
import { useDoubleTap } from "../ui/useDoubleTap";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/dm";
import bubbleMessages from "../../../next-app/lib/i18n/messages/dmsBubble";
import postMessages from "../i18n/messages/post";
import common from "../i18n/messages/common";
import { useTouchGuard } from "../ui/Floating";
import { Ionicons } from "../ui/icons";
import { MoreButton } from "../ui/MoreButton";

/** A quote or a file inside your own bubble: a darker tint under white text,
 *  7:1 or more on either scheme's bubble. A white tint with 85% white was 3:1 in dark. */
const MINE_TINT = "rgba(0,0,0,0.18)";

/** A held bubble's way back to its size: eased, without a bounce, on both platforms. */
const SETTLE = { duration: 180, easing: Easing.out(Easing.cubic) };

export type BubbleRect = { x: number; y: number; width: number; height: number };

/** The ⋮'s room beside a bubble and the button in it, shared with a message still sending (ThreadScreen). */
export const MORE_SLOT = { width: 28, alignSelf: "stretch", justifyContent: "center" } as const;
export const MORE_BUTTON = { width: 28, height: 36 } as const;

const R = 18; // outer corner
const r = 5; // corner facing a clustered neighbour
const REPLY_AT = 64;

type Corners = Pick<ViewStyle, "borderTopLeftRadius" | "borderTopRightRadius" | "borderBottomLeftRadius" | "borderBottomRightRadius">;

/** Corners: a cluster merges on the author's side, like Messenger. */
export function bubbleCorners(mine: boolean, pos: ClusterPos): Corners {
  const top = pos === "middle" || pos === "last";
  const bottom = pos === "middle" || pos === "first";
  return mine
    ? { borderTopLeftRadius: R, borderBottomLeftRadius: R, borderTopRightRadius: top ? r : R, borderBottomRightRadius: bottom ? r : R }
    : { borderTopRightRadius: R, borderBottomRightRadius: R, borderTopLeftRadius: top ? r : R, borderBottomLeftRadius: bottom ? r : R };
}

const SQUARE_TOP: Corners = { borderTopLeftRadius: 0, borderTopRightRadius: 0 };
const SQUARE_BOTTOM: Corners = { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 };

/**
 * Piece `i` of `n` in a message's joined shape (OSO-936): the text bubble,
 * then the card, stacked with no gap. The shape has
 * the bubble's corners (`bubbleCorners`); a piece loses its top corners under
 * another piece and its bottom ones over another.
 */
function pieceCorners(shape: Corners, i: number, n: number): Corners {
  return { ...shape, ...(i > 0 && SQUARE_TOP), ...(i < n - 1 && SQUARE_BOTTOM) };
}

/**
 * The card under a message — the web's DM bubble (RichContent): for the first
 * link that is not YouTube; a DM has no dismissed-preview field, so nothing
 * suppresses it. Null until it has something to draw (the same query
 * `LinkPreviewCard` reads), because the shape's corners and width depend on
 * whether it is there.
 */
function useCardLink(message: Message): string | null {
  const locale = useLocale();
  const url = previewLink(bodyLinks({ bodyBlocks: message.bodyBlocks, bodyHtml: message.bodyHtml ?? "" }), null);
  const { data } = useLinkPreview(url);
  return url && data && describe(data, locale) ? url : null;
}

const URL_RE = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g;

/**
 * A Theta link opens its screen in the app, any other the browser — the post
 * body's `openLink`. `lead` is drawn first, outside the link search: a group
 * DM's "Kære <navn>" (`botGreeting`).
 */
function Linked({ text, lead, style, linkColor, onOpenPath, marked, t }: { text: string; lead?: ReactElement | false; style: object; linkColor: string; onOpenPath: (path: string) => void; marked?: string; t: Theme }) {
  const parts = text.split(URL_RE);
  // The words a search found here (OSO-815), marked in the text and in a
  // link's text alike; a marked run inside a link stays part of the link.
  const mark = (p: string, i: number) =>
    marked
      ? markWords(p, marked).map((r, j) =>
          r.marked ? (
            <Text key={`${i}.${j}`} style={searchMarkStyle(t)}>
              {r.text}
            </Text>
          ) : (
            r.text
          ),
        )
      : p;
  return (
    <Text style={style}>
      {lead}
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          // Short, and without its trackers (OSO-1675, the web's `tidyBodyLinks`).
          <Text key={i} style={{ color: linkColor, textDecorationLine: "underline" }} onPress={() => openLink(stripTrackers(p), onOpenPath)}>
            {mark(shortLinkText(p), i)}
          </Text>
        ) : (
          mark(p, i)
        ),
      )}
    </Text>
  );
}

type Who = Pick<Message, "author" | "importedAuthorName">;

/** The same person wrote both: the same account, or the same unclaimed Messenger name. */
function sameAuthor(a: Who, b: Who): boolean {
  if (a.author || b.author) return a.author?.id != null && a.author.id === b.author?.id;
  return !!a.importedAuthorName && a.importedAuthorName === b.importedAuthorName;
}

/**
 * What a reply quotes, as the web's QuotedMessage: ABOVE the bubble, not in
 * it — a muted line saying who answered whom ("Thea svarede dig"), then the
 * quoted words in a grey bubble on the reply's side, at most two lines, its
 * foot tucked 8 under the reply's bubble. A tap goes to the original. Screen
 * readers hear "Svar til <name>: <text>".
 */
function ReplyQuote({ message, t, onPress }: { message: Message; t: Theme; onPress?: (id: number) => void }) {
  const locale = useLocale();
  const tm = useT(m);
  const selfId = useSelfId();
  const quote = message.replyTo;
  const fromYou = message.isMine;
  const from = authorLabel(message, locale);
  let line: string;
  let label: string;
  if (!quote) {
    line = fromYou ? tm.repliedGoneYou : tm.repliedGone(from);
    label = tm.quoteGone;
  } else {
    const self = sameAuthor(message, quote);
    const toYou = (fromYou && self) || (selfId != null && quote.author?.id === selfId);
    const to = authorLabel(quote, locale);
    line = fromYou ? (self ? tm.repliedYouSelf : tm.repliedYouTo(to)) : self ? tm.repliedSelf(from) : toYou ? tm.repliedToYou(from) : tm.repliedTo(from, to);
    // A message with no words reads as what it carries ("Billede"), or a neutral word, as on the web.
    const text = quote.excerpt || (quote.attachmentKind ? tm.attachmentKind(quote.attachmentKind) : tm.quoteNoWords);
    label = toYou ? tm.quoteLabelYou(text) : tm.quoteLabel(to, text);
  }
  const press = quote && onPress ? () => onPress(quote.id) : undefined;
  return (
    <View style={[styles.quoteWrap, { alignItems: fromYou ? "flex-end" : "flex-start" }]}>
      <View style={styles.quoteLine} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Ionicons name="arrow-undo" size={12} color={t.muted} />
        <Text style={[styles.quoteLineText, { color: t.muted }]} numberOfLines={1}>
          {line}
        </Text>
      </View>
      <Pressable
        onPress={press}
        disabled={!press}
        accessibilityRole={press ? "button" : "text"}
        accessibilityLabel={label}
        style={[styles.quote, { backgroundColor: t.quote }, t.contrast && { borderWidth: 1, borderColor: t.border }]}
      >
        <Text style={[styles.quoteText, { color: t.quoteText }, !quote && styles.italic]} numberOfLines={2}>
          {quote
            ? quote.excerpt || <AttachmentKindText kind={quote.attachmentKind} name={quote.attachmentKind ? tm.attachmentKind(quote.attachmentKind) : tm.quoteNoWords} />
            : tm.quoteGone}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * The message's whole shape — its pictures and videos on their own over the
 * words (OSO-1447), then the text bubble with the card joined under it — and
 * what the long-press menu lifts, so the lifted copy is the shape that was
 * pressed.
 *
 * `taps` (the bubble's single and double tap) goes on the text bubble and the
 * card only (OSO-998). Media are never under it: a picture's tap opens the
 * lightbox and a video's its player, both through `tap`, the double-tap's
 * `press`, as on a post — so a double tap on them hearts the message too. The
 * tapped part sits under the media, so where it lies in this view is written
 * to `tapOrigin`, and a tap's coordinates there are moved by it.
 */
export function BubbleBody({
  message,
  pos,
  t,
  onQuotePress,
  onOpenPath = () => {},
  media = splitMedia(message.attachments),
  taps,
  tap,
  tapOrigin,
  clipTouch,
  onOpenMedia,
  reaction,
  marked,
}: {
  /** The words a search found in this message (OSO-815): marked where they occur. */
  marked?: string;
  /** A post's card (OSO-1610): the post's reactions with their write; absent on the lifted copy. */
  reaction?: PostReaction;
  message: Message;
  pos: ClusterPos;
  t: Theme;
  onQuotePress?: (id: number) => void;
  /** Absent on the long-press menu's lifted copy, which takes no taps. */
  onOpenPath?: (path: string) => void;
  /** `splitMedia(message.attachments)`, when the caller has it already. */
  media?: MediaSplit;
  taps?: ComposedGesture | GestureType;
  /** The double-tap's `press`, which a picture's or video's tap goes through (Media's `Tap`). */
  tap?: Tap;
  /** Where the tapped part lies in this view (under the media), for the heart a double tap draws. */
  tapOrigin?: { current: { x: number; y: number } };
  /**
   * When a touch last began on a sound clip in the bubble: its buttons are the
   * clip's, so the bubble's own taps (the time, the double-tap heart) stand
   * down for that touch (Thea, 2026-11-30).
   */
  clipTouch?: { current: number };
  /** The thread's lightbox, over all the conversation's pictures and videos (OSO-1445); else this message's own. */
  onOpenMedia?: (a: Attachment) => void;
}) {
  const tc = useT(common);
  // Frozen at the tap, as Attachments': a poll that re-signs a URL must not move the open lightbox.
  const [box, setBox] = useState<{ items: Attachment[]; index: number } | null>(null);
  const mine = message.isMine;
  const text = messageText(message);
  const jumbo = message.replyToMessageId == null && message.attachments.length === 0 && isJumboEmoji(text);
  const fg = mine ? t.mineText : t.theirText;
  const greeting = botGreeting(message.bodyHtml);
  const lead = greeting && text.startsWith(greeting) ? greeting : null;
  const tapped = (el: ReactElement) => (taps ? <GestureDetector gesture={taps}>{el}</GestureDetector> : el);

  const card = useCardLink(message);
  // A post's or an event's link, live (OSO-1610), where the reader may see it.
  const linked = useLinkedCard(card);
  // A post in its group's chat (OSO-1610): its card, not a bubble, headed by who shared it by hand (OSO-1634).
  if (message.post)
    return (
      <ChatPostCard
        post={message.post}
        t={t}
        reaction={reaction}
        tap={tap}
        onOpenPath={onOpenPath}
        heading
        sharedBy={message.sharedBy ? message.sharedBy.name?.trim() || tc.unknown : null}
      />
    );
  if (jumbo)
    return tapped(
      <View>
        <Text style={styles.jumbo}>{text}</Text>
      </View>,
    );

  // The card under the bubble, not in it (OSO-936): its own colours vanished
  // on "mine"'s fill. Files stay in the bubble — a chip, not a picture.
  // Pictures and videos stand over both, on their own (OSO-1447).
  const { grid, videos } = media;
  const files = message.attachments.filter((a) => !grid.includes(a) && !videos.includes(a));
  const hasBubble = files.length > 0 || !!text;
  const shape = bubbleCorners(mine, pos);
  const n = (hasBubble ? 1 : 0) + (card ? 1 : 0);
  const bubbleShape = hasBubble ? pieceCorners(shape, 0, n) : null;
  const cardCorners = card ? pieceCorners(shape, n - 1, n) : null;

  return (
    <View style={[styles.body, { alignItems: mine ? "flex-end" : "flex-start" }]}>
      {message.replyToMessageId != null && <ReplyQuote message={message} t={t} onPress={onQuotePress} />}
      {/* One picture whole, several as a stack (OSO-1447); the lightbox opens on the first. */}
      {grid.length > 0 && (
        <MediaStack items={grid} t={t} onOpen={() => (onOpenMedia ? onOpenMedia(grid[0]) : setBox({ items: grid, index: 0 }))} tap={tap} />
      )}
      {videos.map((a) => (
        // Its description, if any, folds out under it (OSO-1339), as on a post.
        <Described key={a.id} words={a.altText} tap={tap} radius={MEDIA_RADIUS} always={a.status !== "ready"}>
          {(started) => <VideoAttachment a={a} tap={tap} onOpen={onOpenMedia && (() => onOpenMedia(a))} onStart={started} />}
        </Described>
      ))}
      {(bubbleShape || card) && (
        // A card needs the wrap's definite width; a bubble alone is as wide as its words.
        <View
          style={card ? styles.stretch : undefined}
          onLayout={(e) => {
            if (tapOrigin) tapOrigin.current = { x: e.nativeEvent.layout.x, y: e.nativeEvent.layout.y };
          }}
        >
          {(bubbleShape || (card && !linked)) &&
            tapped(
          <View>
            {bubbleShape && (
              <View style={[styles.bubble, bubbleShape, { backgroundColor: mine ? t.mineBubble : t.theirBubble }, mine && t.solidEdge ? { borderWidth: 1, borderColor: t.solidEdge } : null]}>
                {files.map((a) =>
                  // A sound clip plays as in a post (and as on the web).
                  a.kind === "audio" && a.url ? (
                    <View key={a.id} style={styles.clip} onTouchStart={() => clipTouch && (clipTouch.current = Date.now())}>
                      <AudioClip
                        url={mediaUrl(a.url)!}
                        filename={a.filename}
                        durationSeconds={a.durationSeconds}
                        waveform={a.waveform}
                        unplayable={a.unplayable}
                        active
                        t={t}
                        // On the bubble itself, in its own text colour, mine or theirs: never a box in a box.
                        bare={{ fg, bg: mine ? t.mineBubble : t.theirBubble, field: mine ? veilFor(fg) : veilFor(t.primary), accent: mine ? undefined : t.primary }}
                      />
                    </View>
                  ) : (
                    <View key={a.id} style={[styles.file, { backgroundColor: mine ? MINE_TINT : "rgba(0,0,0,0.05)" }]}>
                      <Ionicons name="document-outline" size={20} color={fg} />
                      <Text style={{ color: fg, flexShrink: 1 }} numberOfLines={1}>
                        {a.filename}
                      </Text>
                    </View>
                  ),
                )}
                {!!text && (
                  <Linked
                    text={lead ? text.slice(lead.length) : text}
                    lead={!!lead && <Text style={{ color: mine ? t.mineBotAddress : t.botAddress, fontWeight: "600" }}>{lead}</Text>}
                    style={[styles.text, { color: fg }]}
                    linkColor={fg}
                    onOpenPath={onOpenPath}
                    marked={marked}
                    t={t}
                  />
                )}
              </View>
            )}
            {/* The thread's own ground under the see-through card, or the long-press
                menu's lifted copy shows the blurred thread through it. */}
            {card && !linked && (
              <View style={[cardCorners, { backgroundColor: t.bg }]}>
                <LinkPreviewCard url={card} t={t} onOpenPath={onOpenPath} style={cardCorners} />
              </View>
            )}
          </View>,
            )}
          {/* The live card (OSO-1610) is outside the bubble's taps, as the pictures are (OSO-998): it has
              controls of its own, and a tap on one is not also a tap on the message. */}
          {card && linked && (
            <View style={[cardCorners, { backgroundColor: t.bg }]}>
              <LinkedCardView linked={linked} t={t} tap={tap} onOpenPath={onOpenPath} style={cardCorners} />
            </View>
          )}
        </View>
      )}
      {box && <Lightbox images={box.items} index={box.index} onClose={() => setBox(null)} />}
    </View>
  );
}

type Props = {
  message: Message;
  pos: ClusterPos;
  showName: boolean;
  showAvatar: boolean;
  highlighted: boolean;
  /** The words a search found in this message (OSO-815). */
  marked?: string;
  t: Theme;
  onReply: (m: Message) => void;
  /**
   * The menu: the reaction bar and the actions, as a hold or a double tap opens
   * it; `noBar` from the ⋮, the actions alone (Thea, 2026-11-22).
   */
  onLongPress: (m: Message, rect: BubbleRect, pos: ClusterPos, noBar: boolean) => void;
  /** The held message's bar, once placed (ThreadScreen): a finger still down picks from it. */
  barFrame: SharedValue<BarFrame | null>;
  onBarHover: (i: number | null) => void;
  /** The finger lifted: on a face (`i`), or anywhere else (null), which leaves the bar up. */
  onBarRelease: (i: number | null) => void;
  /** A pill's tap: who reacted, on that emoji's tab. */
  onReactionsPress: (m: Message, emoji: string) => void;
  /** A pill's double tap: yours on or off. */
  onToggleReaction: (m: Message, emoji: string, url: string | null) => void;
  onQuotePress: (id: number) => void;
  onOpenPath: (path: string) => void;
  /** A picture or video opens the thread's lightbox (OSO-1445). */
  onOpenMedia?: (a: Attachment) => void;
  /** A post's card (OSO-1610): the post's reactions, which the card's pills show and write. */
  reaction?: PostReaction;
  /** A group chat's preview (group chat opt-in): the pills are counts, not who reacted. */
  preview?: boolean;
};

export const MessageBubble = memo(function MessageBubble(p: Props) {
  const { message, pos, t } = p;
  const locale = useLocale();
  const tm = useT(m);
  const tb = useT(bubbleMessages);
  const tp = useT(postMessages);
  const selfId = useSelfId();
  const mine = message.isMine;
  /**
   * A POST'S CARD (OSO-1610) takes the row's gestures for the POST: the hold
   * and the double tap open its reactions, the swipe its comment field, and
   * what the reader may do is the post's to say (the message's own `can` is
   * all false). The card fills the row: no avatar beside it, no name over it.
   */
  const post = message.post;
  const canReact = post ? post.can.react : message.can.react;
  const canReply = post ? post.can.comment : message.can.quote;
  // Held back until every video is ready (OSO-490, OSO-564): only its author
  // sees it, dimmed and saying so, as on the web. A failed video never
  // resolves on its own, so that one is not a wait (the placeholder says it).
  const pending = message.publishedAt === null;
  const blockedByFailure = pending && message.attachments.some((a) => a.status === "failed");
  const awaitingVideo = pending && !blockedByFailure;
  const [showTime, setShowTime] = useState(false);
  // The pills overlap the bubble only when they fit under it: wider, they would
  // reach over the ⋮ beside it and take its taps (OSO-1632). 0: not measured yet,
  // and until both are the pills are laid out unseen and untouchable, so a short
  // bubble's are never seen over it and then dropping. A row that goes keeps its
  // last width: one that comes back is shown at once, and settles if it changed.
  const [bubbleWidth, setBubbleWidth] = useState(0);
  const [pillsWidth, setPillsWidth] = useState(0);
  const measured = bubbleWidth > 0 && pillsWidth > 0;
  const overlap = !measured || pillsWidth + PILLS_INSET <= bubbleWidth;
  const x = useSharedValue(0);
  const crossed = useSharedValue(false);
  const scale = useSharedValue(1);
  // A double tap opens what a hold opens (Thea, 2026-11-22; it gave ❤️, OSO-928) — for a reader
  // who may react; for anyone else a picture's tap does not wait for a second. On a picture or
  // video through `press`; the text bubble's own is the `double` gesture below.
  const doubleTap = useDoubleTap(canReact, ({ pageY }) => {
    // As the hold starts it: no bar frame or hovered face left from before. The finger is on a
    // picture, whose place in the wrap is not known here: measured where it is (`off` 0).
    frame.value = null;
    hoverSV.value = null;
    wrap.current?.measureInWindow((_x, by) => openMenu(pageY, (pageY - by) / drawnScale()));
  });
  const ref = useRef<View>(null);
  /** The wrap the gestures are on: a finger's place in it is what `openMenu` corrects the measure by. */
  const wrap = useRef<View>(null);

  const tick = () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  // A touch that closes a menu or a bar does nothing else (ui/Floating).
  const guard = useTouchGuard();
  /**
   * The swipe's and the hold's moving parts (below) are tied to the bubble
   * only from the first touch on it. Tied to every bubble from the start, a
   * long thread had some 180 of them, each updated by the animation library
   * as the thread was built and again as it closed, the screen standing still
   * meanwhile. A touch ties them before the finger has moved far enough to swipe.
   */
  const [live, setLive] = useState(false);
  // What is drawn: until the moving parts are tied, the bubble is not shrunk, whatever `scale` holds.
  const liveRef = useRef(live);
  liveRef.current = live;
  const drawnScale = () => (liveRef.current ? scale.value || 1 : 1);
  const begin = () => {
    guard.begin();
    setLive(true);
  };
  const acts = guard.acts;
  /**
   * `fingerY`, `boxY`: the finger in the window and in the wrap (`wrap`,
   * the gesture's view). With the keyboard up the list is scrolled by
   * keyboard-controller, and a measure here still answers where the bubble was
   * before that (Android): the finger says how far off it is. `null` from the
   * ⋮, which has no finger on the bubble: the measure is taken as it is.
   */
  const openMenu = (fingerY: number | null, boxY: number, noBar = false) => {
    if (!acts()) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    // iOS puts the keyboard away first (Signal, OSO-1434) and opens the menu
    // where the thread, come down after it, left the bubble.
    // From the ⋮ there is no finger to correct Android's stale measure by, so
    // there too the keyboard goes first and the bubble is measured where it lands.
    if ((Platform.OS === "ios" || fingerY === null) && Keyboard.isVisible()) {
      let done = false;
      const go = () => {
        if (done) return;
        done = true;
        sub.remove();
        clearTimeout(late);
        measure(0, noBar);
      };
      const sub = Keyboard.addListener("keyboardDidHide", go);
      const late = setTimeout(go, 600);
      Keyboard.dismiss();
      return;
    }
    if (fingerY === null) return measure(0, noBar);
    wrap.current?.measureInWindow((_bx, by) => measure(fingerY - (by + boxY * drawnScale()), noBar));
  };
  /** `off`: how far the measure is from where the bubble really is (above). */
  const measure = (off: number, noBar: boolean) => {
    // Measured mid-press, while the bubble is shrunk: undo the scale (it is
    // around the centre) so the bar lands by the bubble's real edge.
    const s = drawnScale();
    ref.current?.measureInWindow((mx, my, w, h) => {
      const width = w / s;
      const height = h / s;
      // No bar over a card whose post takes no reactions (an event's): the actions alone.
      p.onLongPress(message, { x: mx - (width - w) / 2, y: my + off - (height - h) / 2, width, height }, pos, noBar || (!!post && !canReact));
    });
  };

  const reply = () => acts() && p.onReply(message);

  // Swipe toward the middle to reply (Messenger: theirs right, mine left).
  // Follows the finger, resists past the threshold, ticks once on crossing it.
  const dir = mine ? -1 : 1;
  const pan = Gesture.Pan()
    .enabled(canReply)
    .activeOffsetX(mine ? -14 : 14)
    .failOffsetY([-12, 12])
    .onUpdate((e) => {
      const dx = Math.max(0, e.translationX * dir);
      x.value = dir * (dx < REPLY_AT ? dx : REPLY_AT + (dx - REPLY_AT) * 0.25);
      if (!crossed.value && dx >= REPLY_AT) {
        crossed.value = true;
        runOnJS(tick)();
      } else if (crossed.value && dx < REPLY_AT) {
        crossed.value = false;
      }
    })
    .onBegin(() => runOnJS(begin)())
    .onEnd(() => {
      if (crossed.value) runOnJS(reply)();
      crossed.value = false;
      // `mass: 1` said out loud: Reanimated 4's own is 4, and with it this swung back and
      // forth like a pendulum (Niels, 2026-11-25). Near critical damping: back in one move.
      x.value = withSpring(0, { mass: 1, damping: 30, stiffness: 300 });
    });

  // Hold, then slide to a face and let go (a post's Reagér does the same).
  const frame = p.barFrame;
  const hoverSV = useSharedValue<number | null>(null);
  const hover = (i: number | null) => {
    if (!acts()) return;
    p.onBarHover(i);
    if (i !== null) Haptics.selectionAsync().catch(() => {});
  };
  const release = (i: number | null) => acts() && p.onBarRelease(i);
  const long = Gesture.Pan()
    .activateAfterLongPress(300)
    .onBegin(() => {
      runOnJS(begin)();
      scale.value = withTiming(0.96, { duration: 260 });
    })
    .onStart((e) => {
      frame.value = null;
      hoverSV.value = null;
      runOnJS(openMenu)(e.absoluteY, e.y);
    })
    .onUpdate((e) => {
      const i = faceAt(frame.value, e);
      if (i !== hoverSV.value) {
        hoverSV.value = i;
        runOnJS(hover)(i);
      }
    })
    // A cancelled drag (the list took the touch) picks nothing.
    .onEnd((_e, success) => {
      runOnJS(release)(success ? hoverSV.value : null);
    })
    .onFinalize(() => {
      scale.value = withTiming(1, SETTLE);
    });

  // A worklet copies what it captures to the UI thread: capture a plain
  // function, not a mounted ref, which cannot be copied (THETA-MOBILE-8).
  // Its own guard: the second tap's touch begins the swipe and the hold again,
  // and would overwrite the first tap's verdict in the shared one.
  const doubleGuard = useTouchGuard();
  const beginDouble = doubleGuard.begin;
  // The tapped part's coordinates, moved to the wrap's by where it lies under the media (BubbleBody).
  const tapOrigin = useRef({ x: 0, y: 0 });
  // A double tap opens what a hold opens (Thea, 2026-11-22), at the finger as a hold does.
  const openAt = (absoluteY: number, y: number) => {
    if (onClip() || !doubleGuard.acts()) return;
    frame.value = null;
    hoverSV.value = null;
    openMenu(absoluteY, y + tapOrigin.current.y);
  };
  const double = Gesture.Tap()
    .enabled(canReact)
    .numberOfTaps(2)
    .maxDelay(DOUBLE_TAP_MS)
    .onBegin(() => runOnJS(beginDouble)())
    .onEnd((e) => {
      runOnJS(openAt)(e.absoluteY, e.y);
    });
  // A touch that began on a sound clip's buttons is the clip's (BubbleBody's `clipTouch`).
  const clipTouch = useRef(0);
  const onClip = () => Date.now() - clipTouch.current < CLIP_TOUCH_MS;
  const toggleTime = () => !onClip() && acts() && setShowTime(!showTime);
  const single = Gesture.Tap()
    .onBegin(() => runOnJS(begin)())
    .onEnd(() => {
      runOnJS(toggleTime)();
    });

  // Swipe and long-press on the whole wrap; the taps on the text bubble and
  // card only — media take their own (OSO-998, see BubbleBody). Gestures in two
  // detectors race as they did in one: the first to activate cancels the rest.
  const gesture = Gesture.Race(pan, long);
  const taps = Gesture.Exclusive(double, single);

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { scale: scale.value }] }));
  const pillsStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  // The ⋮ steps aside while the bubble is swiped (mine slides over it).
  const moreStyle = useAnimatedStyle(() => ({ opacity: interpolate(Math.abs(x.value), [0, 12], [1, 0], "clamp") }));
  const arrowStyle = useAnimatedStyle(() => ({
    opacity: interpolate(Math.abs(x.value), [10, REPLY_AT], [0, 1], "clamp"),
    transform: [{ scale: interpolate(Math.abs(x.value), [10, REPLY_AT], [0.5, 1], "clamp") }],
  }));

  const card = useCardLink(message);
  const media = splitMedia(message.attachments);
  // A card needs a definite width (OSO-936); pictures size themselves (OSO-1447).
  const wide = !!card;
  const gap = pos === "single" || pos === "first" ? 8 : 2;
  /**
   * THE ⋮ (OSO-1339, WCAG 2.5.1): one tap opens the actions — Reagér first,
   * which brings up the bar a hold opens with them (Thea, 2026-11-22), then
   * Svar, Kopiér, Ret, Slet, Anmeld. Beside the bubble, on
   * the side towards the middle; its room is kept by every message, so one
   * with it is placed as one without.
   */
  const more = (
    <Animated.View style={[styles.moreSlot, live && moreStyle]}>
      <MoreButton
        label={post ? tp.postActions(postAuthorLabel(post, selfId, locale).name) : tm.messageActionsFrom(authorLabel(message, locale), separatorLabel(message.createdAt, locale))}
        onPressIn={begin}
        onPress={() => {
          // As a hold starts it: no bar frame or hovered face left from an earlier hold.
          frame.value = null;
          hoverSV.value = null;
          openMenu(null, 0, true);
        }}
        style={styles.more}
      />
    </Animated.View>
  );

  return (
    <View style={{ paddingTop: gap }}>
      {p.showName && (
        <View style={styles.nameRow}>
          <Text style={[styles.name, { color: t.muted }]}>
            {!message.author && message.importedAuthorName ? (
              // The Messenger name, and "· importeret" quieter after it (OSO-1016), as on the web.
              <>
                {message.importedAuthorName}
                <Text style={{ color: t.subtle }}> · {tm.imported}</Text>
              </>
            ) : (
              authorLabel(message, locale)
            )}
          </Text>
          {message.author?.nameVerified && <NameBadge size={12} />}
        </View>
      )}
      <View style={[styles.line, mine ? styles.lineMine : styles.lineTheirs]}>
        {!mine && !post && <View style={styles.avatarSlot}>{p.showAvatar && <Avatar user={message.author} size={28} />}</View>}
        {/* In the space the bubble leaves: its start edge (after the avatar), or the right margin for mine. */}
        <Animated.View style={[styles.replyArrow, mine ? { right: 18 } : { left: post ? 18 : 54 }, live ? arrowStyle : styles.unswiped]}>
          <Ionicons name="arrow-undo" size={18} color={t.muted} />
        </Animated.View>
        {mine && more}
        <GestureDetector gesture={gesture}>
          {/* `wrap`: measured to place the menu by the finger. */}
          <Animated.View
            ref={wrap}
            collapsable={false}
            onLayout={(e) => setBubbleWidth(e.nativeEvent.layout.width)}
            style={[post ? styles.cardWrap : styles.bubbleWrap, wide && styles.wide, live && rowStyle, p.highlighted && styles.highlight]}
          >
            <View ref={ref} collapsable={false} style={[styles.measured, awaitingVideo && styles.awaiting]}>
              <BubbleBody message={message} pos={pos} t={t} onQuotePress={p.onQuotePress} onOpenPath={p.onOpenPath} media={media} taps={taps} tap={doubleTap.press} tapOrigin={tapOrigin} clipTouch={clipTouch} onOpenMedia={p.onOpenMedia} reaction={p.reaction} marked={p.marked} />
            </View>
          </Animated.View>
        </GestureDetector>
        {!mine && more}
      </View>
      {/* A pill per emoji under the message, on its side (Thea, 2026-11-22): a tap shows who, a double tap is yours on or off.
          Over the bubble's bottom edge when they fit under it, ringed in the thread's colour, so they are plainly this
          message's (OSO-1632), and moved with it by a swipe; under them, the edited line. */}
      <Animated.View style={[styles.pillsSlot, !measured && styles.unmeasured, live && pillsStyle]}>
        <ReactionChips
          counts={message.reactions}
          t={t}
          ring={t.bg}
          onRowWidth={setPillsWidth}
          readOnly={p.preview}
          onWho={(emoji) => p.onReactionsPress(message, emoji)}
          onToggle={(emoji, url) => (message.can.react ? p.onToggleReaction(message, emoji, url) : p.onReactionsPress(message, emoji))}
          style={[styles.pills, !overlap && styles.pillsUnder, mine ? styles.pillsMine : styles.pillsTheirs]}
        />
      </Animated.View>
      {(awaitingVideo || showTime || (message.editedAt && (pos === "single" || pos === "last"))) && (
        <Text style={[styles.meta, { color: t.subtle, textAlign: mine ? "right" : "left" }, !mine && { marginLeft: 36 }]}>
          {awaitingVideo ? (
            tb.awaitingVideo(message.attachments.filter((a) => a.kind === "video").length)
          ) : (
            <>
              {showTime ? shortTime(message.createdAt, locale) : ""}
              {showTime && message.editedAt ? " · " : ""}
              {message.editedAt ? tm.edited : ""}
            </>
          )}
        </Text>
      )}
    </View>
  );
});

/** How far a message's pills reach up over its bubble, and how far in from its corner they start. */
const PILLS_OVERLAP = 8;
const PILLS_INSET = 10;

/** How long after a touch began on a sound clip the bubble's taps still count it as the clip's (a double tap's span). */
const CLIP_TOUCH_MS = 600;

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "flex-end", paddingHorizontal: 12 },
  lineMine: { justifyContent: "flex-end" },
  lineTheirs: { justifyContent: "flex-start" },
  avatarSlot: { width: 28, marginRight: 8 },
  // `flexShrink`: the ⋮'s room comes off the bubble on a narrow phone, not off the screen.
  bubbleWrap: { maxWidth: "78%", flexShrink: 1 },
  // A post's card (OSO-1610): the row's width, up to the ⋮.
  cardWrap: { flex: 1 },
  moreSlot: MORE_SLOT,
  more: MORE_BUTTON,
  // A card needs a definite width to lay out its image and strip, and the
  // bubble over it stretches to the same width (OSO-936).
  wide: { width: "78%" },
  // An unbroken URL in a wrap without a card must not push the bubble off screen.
  measured: { maxWidth: "100%" },
  bubble: { paddingHorizontal: 13, paddingVertical: 8, overflow: "hidden" },
  text: { fontSize: 16, lineHeight: 21 },
  jumbo: { fontSize: 44, lineHeight: 52, paddingHorizontal: 2 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 60, marginBottom: 2 },
  name: { fontSize: 12, flexShrink: 1 },
  // The reply's bubble overlaps the quote's foot by 8 (the body's gap is 4); its
  // padding leaves the words clear of it.
  quoteWrap: { maxWidth: "100%", marginBottom: -12 },
  quoteLine: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4, marginBottom: 2 },
  quoteLineText: { fontSize: 12, flexShrink: 1 },
  quote: { maxWidth: "100%", borderRadius: 16, paddingHorizontal: 12, paddingTop: 6, paddingBottom: 14 },
  quoteText: { fontSize: 13, lineHeight: 18 },
  italic: { fontStyle: "italic" },
  // The pictures over the bubble, a little apart from it (OSO-1447).
  body: { gap: 4 },
  stretch: { alignSelf: "stretch" },
  clip: { width: 260, maxWidth: "100%", marginBottom: 4 },
  file: { flexDirection: "row", alignItems: "center", gap: 6, padding: 8, borderRadius: 10, marginBottom: 4 },
  replyArrow: { position: "absolute", bottom: 8 },
  // The arrow before any swipe: unseen, as its animated style starts it.
  unswiped: { opacity: 0 },
  highlight: { opacity: 0.55 },
  // The web's opacity-60 on a message waiting for its video.
  awaiting: { opacity: 0.6 },
  meta: { fontSize: 11, marginTop: 3, paddingHorizontal: 16 },
  pillsSlot: { pointerEvents: "box-none" },
  unmeasured: { opacity: 0, pointerEvents: "none" },
  // Over the bubble's bottom edge (OSO-1632), a little in from its outer corner:
  // its side's, past the avatar's room on theirs. Clear of the next message below.
  pills: { marginTop: -PILLS_OVERLAP, marginBottom: 6 },
  // Wider than the bubble: just under it instead, the pills' targets clear of the ⋮'s row.
  pillsUnder: { marginTop: 8 },
  pillsMine: { alignSelf: "flex-end", paddingRight: 12 + PILLS_INSET, justifyContent: "flex-end" },
  pillsTheirs: { marginLeft: 48 + PILLS_INSET, paddingRight: 12 },
});
