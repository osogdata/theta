import { Image } from "expo-image";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import Svg, { Circle, G, Path } from "react-native-svg";

import { MARK_HOLE, MARK_OUTER } from "../../../next-app/lib/qr/mark";
import { memberCountLabel } from "../../../next-app/lib/counts";
import welcome from "../../../next-app/lib/i18n/messages/welcomePosts";
import { timeAgo } from "../dm/format";
import type { UserProfile } from "../dm/types";
import { useApi } from "../dm/hooks";
import { useDirectory, useMyGroups } from "../groups/hooks";
import { GroupCoverFallback } from "../groups/GroupTile";
import type { Group } from "../groups/api";
import { useLocale, useT } from "../i18n";
import groups from "../i18n/messages/groups";
import welcomeScreen from "../i18n/messages/welcome";
import { CHROME_SCALE } from "../post/Media";
import { plainLine } from "../post/plainText";
import { useShell } from "../shell/Shell";
import { MitidAsk, ProfileCard } from "./ProfileCards";
import { Ionicons } from "../ui/icons";
import { AvatarImage } from "../ui/Avatar";
import { isReadOnly } from "../verification/gate";
import { useMyVerification } from "../verification/useMyVerification";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { mediaUrl } from "../ui/mediaUrl";
import { Text } from "../ui/Text";
import type { Theme } from "../ui/theme";

/**
 * A NEW MEMBER'S TWO WELCOME POSTS — the web's components/WelcomePosts.tsx
 * (Figma "Post card" 235:7870 and "Recommended groups" 235:7609): "Kom godt i
 * gang" from Theta Teamet with the member's profile card and the MitID ask,
 * and three groups from Udforsk grupper's "Anbefalet" order.
 *
 * Shaped like the feed's posts (PostCard's `inset` card, its author row and
 * title) so the first thing a newcomer reads teaches them what a post is; not
 * posts, so nothing to react to or comment on. FeedScreen stands them at the
 * member's sign-up, among the posts (`useFeedPrompts().welcomeAt`).
 *
 * THEY ARE THE WELCOME now, `/velkommen`'s too: somebody who came through a
 * personal invitation sees the inviter's groups first, and shown is stamped
 * (`me.welcome`), as the web does, so an older build does not open the
 * welcome screen after them.
 */
export function WelcomePosts({ t, profile, at }: { t: Theme; profile: UserProfile; at: string }) {
  const api = useApi();
  const { me } = useShell();
  // Once; failing is harmless, the posts stay what they are.
  const stamped = useRef(false);
  useEffect(() => {
    if (stamped.current || !me?.welcome) return;
    stamped.current = true;
    api.welcomeSeen().catch(() => {});
  }, [api, me?.welcome]);
  return (
    <>
      <WelcomePost t={t} profile={profile} at={at} />
      <RecommendedGroupsPost t={t} />
    </>
  );
}

/**
 * Theta Teamet's face, at a post author's 40: one drawing, the θ in white on a
 * disc of the brand colour (the frame's avatar). A logo, not a button.
 */
function TeamAvatar({ t }: { t: Theme }) {
  return (
    <View style={styles.teamAvatar} accessibilityElementsHidden importantForAccessibility="no">
      <Svg width={40} height={40} viewBox="0 0 40 40">
        <Circle cx={20} cy={20} r={20} fill={t.primary} />
        <G transform="translate(12 8) scale(0.05) translate(-96 -20)">
          <Path d={`${MARK_OUTER} ${MARK_HOLE}`} fill={t.primaryText} fillRule="evenodd" />
        </G>
      </Svg>
    </View>
  );
}

function WelcomePost({ t, profile, at }: { t: Theme; profile: UserProfile; at: string }) {
  const tw = useT(welcome);
  const locale = useLocale();
  const { me } = useShell();
  const verified = !!profile.mitIdVerifiedAt || !!profile.thetaVerifiedAt || !!me?.verification?.isVerified;
  return (
    // The feed's posts' edge (PostCard under a group tab), as "Anbefalede grupper" has.
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.feedEdge }]}>
      <View style={styles.authorRow}>
        <TeamAvatar t={t} />
        <View style={styles.authorText}>
          <Text style={[styles.author, { color: t.text }]}>{tw.team}</Text>
          <Text style={[styles.meta, { color: t.subtle }]}>{timeAgo(at, locale)}</Text>
        </View>
      </View>
      <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>{tw.welcomeTitle}</Text>
      <Text style={[styles.body, { color: t.text }]}>{tw.welcomeHello(profile.firstName?.trim() || null)}</Text>
      {/* A post's words stay as they were written: only the boxes under them follow the member. */}
      <Text style={[styles.body, { color: t.text }]}>{tw.welcomeMitid}</Text>
      <View style={styles.boxes}>
        <ProfileCard t={t} profile={profile} />
        {!verified && <MitidAsk t={t} />}
      </View>
    </View>
  );
}

/** How many the card shows, and how many it asks for so that many are left once the member's own groups are out. */
const SHOWN = 3;

/** "Anbefalede grupper": the top of Anbefalet, less the member's own groups; the header opens Udforsk grupper. */
/** A card's facts: a directory row has them all, an inviter's recommendation no count or description. */
type CardGroup = Pick<Group, "id" | "slug" | "name" | "privacyLevel" | "coverImageUrl"> &
  Partial<Pick<Group, "memberCount" | "descriptionBlocks">>;

/**
 * Udforsk grupper's "Anbefalet" top three, less the member's own groups. Came
 * through a personal invitation (`GET /me/welcome`, the welcome screen's own
 * query): "Anna anbefaler disse grupper", her link's groups first, all of
 * them, then the directory's up to three (the web's RecommendedGroupsPost).
 * A group the member is already in, or whose join is kept until they are
 * verified, is left out by their own list, not the directory's first page;
 * and nothing is drawn until the invitation has answered, so it never swaps.
 */
function RecommendedGroupsPost({ t }: { t: Theme }) {
  const tw = useT(welcome);
  const tm = useT(welcomeScreen);
  const api = useApi();
  const { me, openPath } = useShell();
  // The directory's own query (same key), so Udforsk grupper opens with it already read.
  const q = useDirectory("", "recommended");
  // No retries: the card waits for this answer, and a failed one should give way to the directory's groups at once.
  const welcomeQ = useQuery({ queryKey: ["me", "welcome"], queryFn: async () => (await api.welcome()).data, staleTime: Infinity, retry: false });
  const inviter = welcomeQ.data?.groups.length ? welcomeQ.data.inviter : null;
  const mine = useMyGroups({ enabled: !!inviter });
  const readOnly = isReadOnly(me?.verification);
  const verification = useMyVerification(readOnly);
  const directory = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const joined = new Set<number>([
    ...directory.filter((g) => g.viewerMembership?.status === "active" && !g.viewerMembership.isInherited).map((g) => g.id),
    ...(mine.data ?? []).map((g) => g.id),
    ...(readOnly ? (verification.data?.heldJoins ?? []).map((h) => h.group.id as number) : []),
  ]);
  // A held join is the invitation's own group, so it is waited for too, or it shows and then goes.
  if (welcomeQ.isPending || (inviter && (mine.isPending || (readOnly && verification.isPending)))) return null;
  const invited: CardGroup[] = inviter ? (welcomeQ.data?.groups ?? []).filter((g) => !joined.has(g.id)) : [];
  const rest = directory.filter((g) => !joined.has(g.id) && !invited.some((i) => i.id === g.id));
  const rows: CardGroup[] = [...invited, ...rest.slice(0, Math.max(0, SHOWN - invited.length))];
  if (rows.length === 0) return null;
  const heading = invited.length > 0 && inviter ? tm.recommends(inviter.name) : tw.recommendedGroups;
  return (
    // A post's card under a group tab (PostCard): the tab's edge colour round it too.
    <View style={[styles.card, styles.groupsCard, { backgroundColor: t.card, borderColor: t.feedEdge }]}>
      <Pressable
        onPress={() => openPath("/grupper")}
        accessibilityRole="link"
        // The heading first, as it is seen, then where the link goes: the label is all a screen reader says here.
        accessibilityLabel={heading === tw.recommendedGroups ? tw.allRecommended : `${heading}. ${tw.allRecommended}`}
        // The posts' group tab (post/GroupTab.tsx), with the card's words in it.
        style={({ pressed }) => [styles.groupsHead, { backgroundColor: pressed ? t.fill : t.card, borderBottomColor: t.feedEdge }]}
      >
        {inviter && invited.length > 0 ? <AvatarImage url={inviter.avatar.small} size={24} /> : null}
        <Text accessibilityRole="header" style={[styles.groupsTitle, { color: t.text }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {heading}
        </Text>
        <Ionicons name="chevron-forward" size={18} color={t.muted} />
      </Pressable>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.groupsRow} snapToInterval={GROUP_W + 8} decelerationRate="fast">
        {rows.map((g) => (
          <GroupCard key={g.id} t={t} group={g} onPress={() => openPath(`/grupper/${g.slug}`)} />
        ))}
      </ScrollView>
    </View>
  );
}

const GROUP_W = 200;

function GroupCard({ t, group, onPress }: { t: Theme; group: CardGroup; onPress: () => void }) {
  const tg = useT(groups);
  const locale = useLocale();
  // The full cover, as Udforsk grupper's cards: the thumbnails (96 and 240 px wide) blur at a 200-wide card.
  const cover = mediaUrl(group.coverImageUrl);
  const line = group.memberCount != null ? `${tg.privacy(group.privacyLevel)} · ${memberCountLabel(group.memberCount, locale)}` : tg.privacy(group.privacyLevel);
  const description = (group.descriptionBlocks && plainLine(group.descriptionBlocks)) || null;
  // The description has the lines the name leaves: three under one line, two under two (the web's).
  const [nameLines, setNameLines] = useState(1);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={[group.name, line, description].filter(Boolean).join(", ")}
      // The profile card's grey fill (gray-800 in dark), no edge: the two boxes in the welcome posts are one kind.
      // No pressed look: the row is swiped sideways, and a card that dims under the finger at every swipe flickers.
      style={[styles.group, { backgroundColor: t.fill }]}
    >
      {cover ? (
        <Image source={{ uri: cover }} style={styles.groupCover} contentFit="cover" accessibilityIgnoresInvertColors />
      ) : (
        <GroupCoverFallback id={group.id} name={group.name} style={styles.groupCover} />
      )}
      <View style={styles.groupBody}>
        <Text numberOfLines={2} onTextLayout={(e) => setNameLines(Math.max(1, e.nativeEvent.lines.length))} style={[styles.groupName, { color: t.text }]}>
          {group.name}
        </Text>
        <Text style={[styles.groupLine, { color: t.muted }]}>{line}</Text>
        {description ? (
          <Text numberOfLines={nameLines > 1 ? 2 : 3} style={[styles.groupLine, styles.groupDescription, { color: t.text }]}>
            {description}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // PostCard's `inset` card in a list, and its padding.
  card: { marginHorizontal: CARD_INSET, marginTop: 8, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingTop: 12, paddingBottom: 16, paddingHorizontal: GUTTER, gap: 8 },
  authorRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  authorText: { flex: 1, minWidth: 0, gap: 1 },
  teamAvatar: { width: 40, height: 40 },
  author: { fontSize: 15, fontWeight: "600" },
  meta: { fontSize: 12 },
  title: { fontSize: 16, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 24 },
  boxes: { marginTop: 8, gap: 4 },
  profile: { borderRadius: 12, overflow: "hidden", paddingBottom: 24 },
  profileCover: { height: 100, width: "100%" },
  profileBody: { paddingHorizontal: 20 },
  profileFace: { marginTop: -34, marginBottom: 8, width: 64, height: 64, borderRadius: 32, borderWidth: 3, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  profileName: { fontSize: 16, fontWeight: "600" },
  badge: { flexDirection: "row" },
  small: { fontSize: 14, lineHeight: 20, marginTop: 4 },
  italic: { fontStyle: "italic" },
  strong: { fontWeight: "600", marginTop: 0 },
  edit: { marginTop: 16 },
  mitid: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 12, padding: 20 },
  grow: { flex: 1, minWidth: 0 },
  mitidChip: { backgroundColor: "#ffffff", borderRadius: 8, height: 32, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  mitidLogo: { height: 12, width: (12 * 606) / 159 },
  groupsCard: { paddingTop: 0, paddingHorizontal: 0, overflow: "hidden" },
  // GroupTab's `tab` and `name`.
  groupsHead: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: GUTTER, paddingVertical: 6, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: 12 - StyleSheet.hairlineWidth, borderTopRightRadius: 12 - StyleSheet.hairlineWidth },
  groupsTitle: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 19 },
  groupsRow: { gap: 8, paddingHorizontal: GUTTER, paddingTop: 8 },
  group: { width: GROUP_W, height: 229, borderRadius: 12, overflow: "hidden" },
  groupCover: { flex: 1, width: "100%" },
  groupBody: { height: 140, paddingHorizontal: 12, paddingVertical: 16, gap: 4 },
  groupName: { fontSize: 14, fontWeight: "600", lineHeight: 20 },
  groupLine: { fontSize: 12, lineHeight: 16 },
  groupDescription: { marginTop: 4 },
});
