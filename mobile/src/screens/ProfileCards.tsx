import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { Pressable, StyleSheet, View } from "react-native";

import { isLetterAvatarUrl } from "../../../next-app/lib/avatar";
import { joinList } from "../../../next-app/lib/joinList";
import welcome from "../../../next-app/lib/i18n/messages/welcomePosts";
import gate from "../../../next-app/lib/i18n/messages/verificationGate";
import { FEED_PROMPTS_KEY as KEY } from "../cachePolicy";
import type { UserProfile } from "../dm/types";
import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import { isReadOnly, verificationKey } from "../verification/gate";
import { VerifiedBadge } from "../profile/MitidBadge";
import { useShell } from "../shell/Shell";
import { AvatarImage } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { mediaUrl } from "../ui/mediaUrl";
import { Text } from "../ui/Text";
import type { Theme } from "../ui/theme";

const mitidLogo = require("../../assets/mitid-logo.png");

/**
 * THE MEMBER'S PROFILE CARD AND THE MITID ASK — the two boxes of a new
 * member's "Kom godt i gang" post (WelcomePosts.tsx), and of everybody else's
 * "Gør din profil færdig" (FeedPrompts.tsx), so the two say it the same way.
 * The web's are in components/WelcomePosts.tsx.
 */

/** Following a link that may change the answer: read it again when the feed is back in front. */
export function staleOnReturn(qc: QueryClient, which: "profile" | "hasGroups") {
  const filters = { queryKey: [KEY, which] };
  // A read already on its way was asked before the change: dropped first, or it
  // would land as fresh. After it, because a cancel restores the state from
  // before that read — which would take the mark with it.
  void qc.cancelQueries(filters).then(() => qc.invalidateQueries({ ...filters, refetchType: "none" }));
}

/** Whether the member is verified: MitID, or by Theta (the profile's fields, or /me's rule). */
export function isVerified(profile: UserProfile, meVerified: boolean | undefined): boolean {
  return !!profile.mitIdVerifiedAt || !!profile.thetaVerifiedAt || !!meVerified;
}

/** The member as others meet them (the web's hover card): cover, face, name, bio or the ask, and the way to fill it in. */
export function ProfileCard({ t, profile }: { t: Theme; profile: UserProfile }) {
  const tw = useT(welcome);
  const { openPath } = useShell();
  const qc = useQueryClient();
  const cover = mediaUrl(profile.coverUrl);
  const bio = profile.bioText?.trim();
  // The ask names what is still missing, and goes once both are there.
  const photo = !isLetterAvatarUrl(profile.avatar?.large);
  const ask = !photo && !bio ? tw.profileAddBoth : !photo ? tw.profileAddPhoto : !bio ? tw.profileAddBio : null;
  return (
    // The grey fill (gray-800 in dark), so the card stands off the post's in both schemes: the web's surface-2.
    <View style={[styles.profile, { backgroundColor: t.fill }]}>
      {cover ? (
        <Image source={{ uri: cover }} style={styles.profileCover} contentFit="cover" accessibilityIgnoresInvertColors />
      ) : (
        // The web's from-indigo-400 via-purple-400 to-pink-400: no token carries it.
        <LinearGradient colors={["#818cf8", "#c084fc", "#f472b6"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.profileCover} />
      )}
      <View style={styles.profileBody}>
        <View style={[styles.profileFace, { borderColor: t.cardBorder, backgroundColor: t.card }]}>
          <AvatarImage url={profile.avatar?.large} size={58} />
        </View>
        <Text style={[styles.profileName, { color: t.text }]}>{profile.name}</Text>
        {/* The profile's own badges (ProfileScreen): "Verificeret person", and "Navn bekræftet" with the full name. */}
        <View style={styles.badge}>
          <VerifiedBadge mitIdVerifiedAt={profile.mitIdVerifiedAt} thetaVerifiedAt={profile.thetaVerifiedAt} verifiedName={profile.verifiedName} />
        </View>
        {bio ? <Text numberOfLines={3} style={[styles.small, { color: t.text }]}>{bio}</Text> : null}
        {ask ? <Text style={[styles.small, styles.italic, { color: t.subtle }]}>{ask}</Text> : null}
        <Button
          label={tw.editProfile}
          // The profile screen's ✎ button (IconButton): the card's own fill inside the field's edge, and its pencil in a box.
          variant="secondary"
          icon="create-outline"
          onPress={() => {
            // Filled in on the Profil tab: read again when the feed is back in front.
            staleOnReturn(qc, "profile");
            openPath(`/profil/${profile.id}?rediger=1`);
          }}
          style={[styles.edit, { backgroundColor: t.card }]}
        />
      </View>
    </View>
  );
}

/**
 * "Bekræft, at du er dig, med MitID": the whole box is the way to
 * Indstillinger → Verificering, which says why and offers MitID and the
 * meeting without it — the web's box (components/WelcomePosts.tsx), on the
 * feed's card and on your own profile alike.
 */
export function MitidAsk({ t }: { t: Theme }) {
  const tw = useT(welcome);
  const tg = useT(gate);
  const api = useApi();
  const { me, openPath } = useShell();
  // A group an invitation led to is kept until the member is verified (the web's MitidAsk): the box names it.
  // Joins are only kept while verification is enforced; the same query as the verification sheet's.
  const readOnly = isReadOnly(me?.verification);
  const mine = useQuery({ queryKey: verificationKey(me?.id), queryFn: async () => (await api.myVerification()).data, enabled: !!me && readOnly, retry: false });
  const kept = readOnly ? (mine.data?.heldJoins ?? []).map((h) => h.group.name) : [];
  const body = kept.length > 0 ? tg.signupKept(joinList(kept, tw.and)) : tw.mitidBody;
  return (
    <Pressable
      onPress={() => openPath("/indstillinger/verificering")}
      accessibilityRole="link"
      accessibilityLabel={`${tw.mitidTitle}. ${body}`}
      style={({ pressed }) => [styles.mitid, { backgroundColor: t.highlight, opacity: pressed ? 0.85 : 1 }]}
    >
      <View style={styles.grow}>
        <Text style={[styles.small, styles.strong, { color: t.text }]}>{tw.mitidTitle}</Text>
        <Text style={[styles.small, { color: t.text }]}>{body}</Text>
      </View>
      {/* MitID's own blue on white, in dark too: the brand's button, not a token. */}
      <View style={styles.mitidChip}>
        <Image source={mitidLogo} style={styles.mitidLogo} contentFit="contain" tintColor="#0060e6" />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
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
});
