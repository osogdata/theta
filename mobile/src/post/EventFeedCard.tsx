import type { Ref } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import type { components } from "@theta/api-client";
import { attendeeCountLabel, interestedCountLabel } from "../../../next-app/lib/counts";
import { softHyphenate } from "../../../next-app/lib/softHyphenate";
import { timeAgo } from "../dm/format";
import { useTheme } from "../ui/theme";
import { useReturnFocus } from "../ui/useReturnFocus";
import { EventCover, InviteOnlyBadge } from "../events/EventCard";
import { EventRsvpButton } from "../events/EventRsvpButton";
import { eventWhen, isPast } from "../events/format";
import { Text } from "../ui/Text";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/events";
import seriesMessages from "../../../next-app/lib/i18n/messages/cEvents";
import { formatDate } from "../../../next-app/lib/dates";
import attendance from "../../../next-app/lib/i18n/messages/eventAttendance";
import { AuthorAvatar, AuthorLine, authorLabel } from "./Author";
import { GroupTab } from "./GroupTab";
import { CHROME_SCALE } from "./Media";
import type { CardPost, GroupSummary } from "./types";

type FeedEvent = components["schemas"]["FeedEvent"];

/**
 * A NEW EVENT'S CARD IN THE FEEDS (OSO-1209), the web's
 * components/EventFeedCard.tsx: who created it, the event (cover, when, title,
 * where, counts) as one button to the event page, and the answer. It has no
 * comments or reactions of its own — the event's discussion is on the event
 * page (`post.can` is all false).
 *
 * The answer is the event page's own button and sheet (`EventRsvpButton`,
 * OSO-1236). On success it writes the answer into every cached card of the
 * event (`applyRsvpToCards`), so the card draws `event` as given and keeps no
 * copy of its own. No button once the event has started, or for a reader who
 * may not answer (`can.rsvp`).
 */
export function EventFeedCard({
  post,
  event,
  showGroup,
  onOpenPath,
  onOpenProfile,
  onOpenGroup,
}: {
  post: CardPost;
  event: FeedEvent;
  showGroup?: boolean;
  onOpenPath: (path: string) => void;
  onOpenProfile: (userId: number) => void;
  onOpenGroup: (group: GroupSummary) => void;
}) {
  const t = useTheme();
  // Not one screen-reader element, as a post's card is: whatever it opened,
  // the reader comes back to the event itself (useReturnFocus).
  const back = useReturnFocus(`post:${post.id}`);
  const openProfile = (userId: number) => (back.leave(), onOpenProfile(userId));
  return (
    <View style={[styles.card, styles.inset, { backgroundColor: t.card, borderColor: showGroup ? t.feedEdge : t.cardBorder }]}>
      {showGroup && <GroupTab group={post.group} onPress={() => (back.leave(), onOpenGroup(post.group))} style={styles.tab} />}
      <EventByline post={post} series={!!event.series} onOpenProfile={openProfile} />
      <EventSummary ref={back.ref} event={event} onOpenPath={(path) => (back.leave(), onOpenPath(path))} />
    </View>
  );
}

/** Who created it, and when: the card's first line. Also on the card in a group's chat (OSO-1610). */
export function EventByline({ post, series, onOpenProfile }: { post: Pick<CardPost, "author" | "isAnonymous" | "createdAt">; series: boolean; onOpenProfile?: (userId: number) => void }) {
  const t = useTheme();
  const tm = useT(m);
  const tse = useT(seriesMessages);
  const locale = useLocale();
  const label = authorLabel(post, null, locale);
  return (
    <View style={styles.authorRow}>
      <AuthorAvatar anon={false} user={post.author} size={40} t={t} onPress={post.author && onOpenProfile ? () => onOpenProfile(post.author!.id) : undefined} />
      <View style={styles.authorText}>
        <AuthorLine label={label} author={post.author} affiliation={null} t={t} size={15} onOpenProfile={onOpenProfile} />
        <Text style={[styles.meta, { color: t.subtle }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {series ? tse.createdSeries : tm.createdEvent} · {timeAgo(post.createdAt, locale)}
        </Text>
      </View>
    </View>
  );
}

/**
 * The event itself, as one button to its page, and the answer under it. Also
 * the card in a group's chat, and an event's link in a message (OSO-1610):
 * the event page's own document has every field read here.
 */
/** `flat` (a chat card, OSO-1610): the card around it is the only frame, so the event is a row with a thumb. */
export function EventSummary({ ref, event, onOpenPath, flat = false }: { /** The button to the event. */ ref?: Ref<View>; event: Omit<FeedEvent, "can"> & { can: Pick<FeedEvent["can"], "rsvp" | "rsvpGoing"> }; onOpenPath: (path: string) => void; flat?: boolean }) {
  const t = useTheme();
  const ta = useT(attendance);
  const tse = useT(seriesMessages);
  const locale = useLocale();
  const summary = event.rsvpSummary;
  const when = eventWhen(event.startsAt, event.endsAt, locale);
  const counts = [
    summary.goingCount > 0 ? attendeeCountLabel(summary.goingCount, locale) : null,
    summary.interestedCount > 0 ? interestedCountLabel(summary.interestedCount, locale) : null,
  ].filter(Boolean).join(" · ");
  return (
    <>
      <Pressable
        ref={ref}
        onPress={() => onOpenPath(`/begivenheder/${event.id}`)}
        accessibilityRole="button"
        accessibilityLabel={[event.title, when, event.location, event.inviteOnly === true && ta.inviteOnly, counts].filter(Boolean).join(", ")}
        style={({ pressed }) => [flat ? styles.eventFlat : [styles.event, { borderColor: t.cardBorder }], pressed && { opacity: 0.85 }]}
      >
        <View style={flat ? styles.thumb : styles.cover}>
          <EventCover uri={event.coverUrl} height={flat ? 64 : 96} />
        </View>
        <View style={[styles.eventText, flat && styles.eventTextFlat]}>
          <Text style={[styles.when, { color: t.primary }]}>{when}</Text>
          <Text style={[styles.title, { color: t.text }]} numberOfLines={3}>
            {softHyphenate(event.title)}
          </Text>
          {!!event.location && (
            <Text style={[styles.meta, { color: t.muted }]} numberOfLines={1}>
              {event.location}
            </Text>
          )}
          {/* OSO-1283: a series has this one card, its first date's. */}
          {event.series && (
            <Text style={[styles.meta, { color: t.muted }]}>{tse.seriesRepeats(event.series.repeat, formatDate(event.series.lastStartsAt, locale))}</Text>
          )}
          {/* Spec 2026-10-30; `=== true`: a card cached before the field existed has none. */}
          {event.inviteOnly === true && <InviteOnlyBadge inline />}
          {!!counts && <Text style={[styles.meta, { color: t.muted }]}>{counts}</Text>}
        </View>
      </Pressable>

      {/* Not on a chat card: the answer is given on the event's page. */}
      {!flat && event.can.rsvp && !isPast(event.startsAt) && (
        <View style={styles.answer}>
          <EventRsvpButton eventId={event.id} myRsvp={event.myRsvp} canRsvpGoing={event.can.rsvpGoing} />
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  // PostCard's `card` + `inset`: one thing on the grey ground.
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: GUTTER, paddingVertical: 12, gap: 10 },
  inset: { marginHorizontal: CARD_INSET },
  // The group tab spans the card, flush with its top edge (`card`'s padding undone).
  tab: { marginHorizontal: -GUTTER, marginTop: -12, marginBottom: 2 },
  authorRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  authorText: { flex: 1, minWidth: 0, gap: 1 },
  meta: { fontSize: 12 },
  event: { flexDirection: "row", borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  cover: { width: 96 },
  eventFlat: { flexDirection: "row", alignItems: "center", gap: 12 },
  thumb: { width: 64, height: 64, borderRadius: 8, overflow: "hidden" },
  eventTextFlat: { padding: 0 },
  eventText: { flex: 1, minWidth: 0, padding: 10, gap: 3 },
  when: { fontSize: 12, fontWeight: "600", textTransform: "uppercase" },
  title: { fontSize: 16, fontWeight: "700" },
  // A row, so the button is as wide as its label, as on the event page.
  answer: { flexDirection: "row" },
});
