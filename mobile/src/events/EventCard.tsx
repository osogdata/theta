import { Image } from "expo-image";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Avatar, mediaUrl } from "../ui/Avatar";
import { useTheme } from "../ui/theme";
import { useImageRetry } from "../ui/useImageRetry";
import { BRAND_COVER } from "../ui/GradientButton";
import { Text } from "../ui/Text";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/events";
import filterMessages from "../i18n/messages/eventFilters";
import attendance from "../../../next-app/lib/i18n/messages/eventAttendance";
import type { EventDoc } from "./api";
import { countsLine, eventWhen, monthBadge } from "./format";
import seriesMessages from "../../../next-app/lib/i18n/messages/cEvents";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Ionicons } from "../ui/icons";

/** The web's MAX_GOING_AVATARS: five fit the narrowest card; the number is written out beside them. */
const MAX_AVATARS = 5;

/** Violet Light where there is no cover (the web's `bg-violet-400`). */
export function EventCover({ uri, height }: { uri: string | null; height: number }) {
  const src = mediaUrl(uri);
  // A cover that fails twice (useImageRetry) is the brand colour, as one with none.
  const [failed, setFailed] = useState<string | null>(null);
  const retry = useImageRetry(src, () => setFailed(src));
  return src && failed !== src ? (
    <Image key={retry.key} source={{ uri: src }} style={{ width: "100%", height }} contentFit="cover" transition={120} onError={retry.onError} accessibilityIgnoresInvertColors />
  ) : (
    <View style={{ width: "100%", height, backgroundColor: BRAND_COVER }} />
  );
}

/**
 * THE EVENT CARD (the web's components/EventCard.tsx): cover, the calendar
 * leaf, "Offentlig" and "Efter invitation" (spec 2026-10-30), when, title, where, who is going, the group chips. The whole card is one button to the event page.
 */
/**
 * `moreDates`: a list that shows a series by its next date says how many follow (OSO-1283);
 * `"listed"` (Begivenheder, OSO-2357): as many as the server says this list collapsed (`laterOnList`).
 * `distance`: Begivenheder around a place (OSO-2357), "3,2 km" at the end of the place's line.
 * An event with no words for its place says where the distance is to: its
 * address, or the group whose pin stands in for its own (named only when it
 * is the one group: with co-hosts the card cannot tell whose pin it is).
 */
export function EventCard({ event: e, onPress, moreDates = false, distance }: { event: EventDoc; onPress: () => void; moreDates?: boolean | "listed"; distance?: string }) {
  const t = useTheme();
  const tm = useT(m);
  const tse = useT(seriesMessages);
  const later = moreDates === "listed" ? (e.series?.laterOnList ?? 0) : moreDates ? (e.series?.laterCount ?? 0) : 0;
  const locale = useLocale();
  const { month, day } = monthBadge(e.startsAt, locale);
  const when = eventWhen(e.startsAt, e.endsAt, locale);
  const counts = countsLine(e, locale);
  const ta = useT(attendance);
  const tf = useT(filterMessages);
  // A card cached before the field existed has none.
  const inviteOnly = e.inviteOnly === true;
  const where = e.location || (distance ? (e.address ?? (e.mapPoint?.source === "group" && e.groups.length === 1 ? e.groups[0].name : null) ?? null) : null);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[e.title, when, where, distance && tf.away(distance), e.isPubliclyVisible && tm.public, inviteOnly && ta.inviteOnly, counts].filter(Boolean).join(", ")}
      style={({ pressed }) => [styles.card, { backgroundColor: t.bg, borderColor: t.border, opacity: pressed ? 0.85 : 1 }]}
    >
      <View>
        <EventCover uri={e.coverUrl} height={150} />
        <View style={[styles.leaf, { backgroundColor: t.bg }]}>
          <Text maxFontSizeMultiplier={1.2} style={[styles.leafMonth, { color: t.danger }]}>
            {month}
          </Text>
          <Text maxFontSizeMultiplier={1.2} style={[styles.leafDay, { color: t.text }]}>
            {day}
          </Text>
        </View>
        {/* Offentlig, and Efter invitation under it when both apply (the web's corner). */}
        {(e.isPubliclyVisible || inviteOnly) && (
          <View style={styles.corner}>
            {e.isPubliclyVisible && <PublicBadge stacked />}
            {inviteOnly && <InviteOnlyBadge />}
          </View>
        )}
      </View>
      <View style={styles.body}>
        <Text style={{ color: t.primary, fontSize: 12, fontWeight: "600", textTransform: "uppercase" }}>{when}</Text>
        {later > 0 && <Text style={{ color: t.muted, fontSize: 12, fontWeight: "400" }}>{tse.moreDates(later)}</Text>}
        <Text style={{ color: t.text, fontSize: 18, fontWeight: "700" }}>{e.title}</Text>
        {where || distance ? (
          <View style={styles.line}>
            <Ionicons name="location-outline" size={14} color={t.muted} />
            <Text numberOfLines={1} style={{ color: t.muted, fontSize: 14, fontWeight: "400", flexShrink: 1 }}>
              {where}
            </Text>
            {/* Its own words, not joined to the place's: the place may be cut short, the distance never is. */}
            {distance ? <Text style={{ color: t.text, fontSize: 14, fontWeight: "500", marginLeft: where ? "auto" : 0 }}>{distance}</Text> : null}
          </View>
        ) : null}
        <View style={[styles.line, { marginTop: 6 }]}>
          {e.goingAvatars.length > 0 && (
            <View style={styles.faces}>
              {e.goingAvatars.slice(0, MAX_AVATARS).map((u, i) => (
                <View key={u.id} style={[styles.face, { marginLeft: i ? -6 : 0, borderColor: t.bg }]}>
                  <Avatar user={u} size={24} />
                </View>
              ))}
            </View>
          )}
          <Text style={{ color: t.muted, fontSize: 13, fontWeight: "400", flexShrink: 1 }}>{counts}</Text>
        </View>
        {e.groups.length > 0 && (
          <View style={styles.chips}>
            {e.groups.map((g) => (
              <View key={g.id} style={[styles.chip, { backgroundColor: t.surface }]}>
                <Text numberOfLines={1} style={{ color: t.muted, fontSize: 12, fontWeight: "500" }}>
                  {g.name}
                </Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </Pressable>
  );
}

/** `inline` in a row of text, `stacked` in a column that places it, else in the card's corner. */
export function PublicBadge({ inline, stacked }: { inline?: boolean; stacked?: boolean }) {
  const tm = useT(m);
  const t = useTheme();
  // Høj kontrast: the theme's green ink on its green ground, 7:1 or more, edged in that ink.
  const hc = t.contrast;
  return (
    <View style={[styles.public, hc && { backgroundColor: t.greenBg, borderWidth: 1, borderColor: t.green }, inline ? { alignSelf: "flex-start" } : stacked ? null : styles.corner]}>
      <Text maxFontSizeMultiplier={2} style={[styles.publicText, hc && { color: t.green }]}>
        {tm.publicBadge}
      </Text>
    </View>
  );
}

/**
 * "EFTER INVITATION" (the web's EventInviteOnlyBadge): the words carry it,
 * the envelope is decoration. Beside "Offentlig" on the event page, in the
 * card's corner, and on the feed's event card.
 */
export function InviteOnlyBadge({ inline }: { inline?: boolean }) {
  const t = useTheme();
  const ta = useT(attendance);
  return (
    <View style={[styles.invite, { backgroundColor: t.primary }, inline && { alignSelf: "flex-start" }]}>
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Ionicons name="mail-outline" size={11} color={t.primaryText} />
      </View>
      <Text maxFontSizeMultiplier={2} style={[styles.publicText, { color: t.primaryText, textTransform: "uppercase" }]}>
        {ta.inviteOnly}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: CARD_INSET, marginBottom: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  leaf: { position: "absolute", top: 10, left: 10, borderRadius: 8, paddingHorizontal: 9, paddingVertical: 4, alignItems: "center", minWidth: 46 },
  leafMonth: { fontSize: 10, fontWeight: "700" },
  leafDay: { fontSize: 18, fontWeight: "700" },
  // havgroen-400 under gray-950, 7.7:1 (OSO-1698); havgroen-500 was 5.7:1. Edged
  // in its ink, so a photo under it cannot swallow it: fill or edge is 3:1 on any colour.
  public: { backgroundColor: "#4ab194", borderWidth: 1, borderColor: "#030712", borderRadius: 10, paddingHorizontal: 7, paddingVertical: 1 },
  corner: { position: "absolute", top: 10, right: 10, alignItems: "flex-end", gap: 4 },
  invite: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  // Dark on the green, as the web's: white on it was 3.3:1.
  publicText: { color: "#030712", fontSize: 10, fontWeight: "700" },
  body: { paddingVertical: 14, paddingHorizontal: GUTTER, gap: 3 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  faces: { flexDirection: "row" },
  face: { borderWidth: 2, borderRadius: 14 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  chip: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, maxWidth: 220 },
});
