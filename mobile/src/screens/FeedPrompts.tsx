import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Application from "expo-application";
import { Image } from "expo-image";
import * as Updates from "expo-updates";
import { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, View } from "react-native";

import { isLetterAvatarUrl } from "../../../next-app/lib/avatar";
import { APK_URL, APP_STORE_URL, PLAY_STORE_URL } from "../../../next-app/lib/getTheApp";
import { welcomedByPosts } from "../../../next-app/lib/welcomePosts";
import ThetaNotify from "../../modules/theta-notify";
import { updateDue, updateStores, type UpdateDismissal, type UpdateStore } from "../appUpdate";
import { readStored, writeStored } from "../cache";
import { FEED_PROMPTS_KEY as KEY } from "../cachePolicy";
import { useApi } from "../dm/hooks";
import type { Theme } from "../ui/theme";
import { Button } from "../ui/Button";
import { TextButton } from "../ui/TextButton";
import type { UserProfile } from "../dm/types";
import { useShell } from "../shell/Shell";
import { isVerified, MitidAsk, ProfileCard, staleOnReturn } from "./ProfileCards";
import { Text } from "../ui/Text";
import { useT } from "../i18n";
import m from "../i18n/messages/feedPrompts";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Ionicons } from "../ui/icons";

const mitidLogo = require("../../assets/mitid-logo.png");

/**
 * WHAT THE WEB'S FEED ASKS OF A MEMBER, ASKED HERE TOO (OSO-827): "Gør din
 * profil færdig" (`ProfileCompletionNudge`, which also asks for MitID) and
 * the card for a member of no groups (`FeedClient`'s welcome card). Same
 * rules as there:
 *
 *  - ONE slot (OSO-764): the welcome card where the feed is empty
 *    because the member is in no group, the empty-feed text where it is empty
 *    for another reason, the profile card over a feed with posts in it. A
 *    non-empty feed means at least one group (`/feed` is my-groups-only), so
 *    the groups are only asked about when the feed is empty;
 *  - nothing is drawn until the read it depends on is in, so nothing flashes;
 *  - each closes for good. Remembered on the phone, per member (src/cache.ts),
 *    like the web's `localStorage`.
 *
 * Read again when the feed comes back in front, but only an answer that is
 * stale: the profile after a minute, or at once when one of these cards'
 * own links was followed (`staleOnReturn`) — a profile is filled in on the
 * Profil tab, a group joined on Grupper. Verifying invalidates the profile
 * read itself when it succeeds (src/settings/mitid.ts). The groups answer is
 * cheap and asked about only on an empty feed, so it keeps the client's short
 * default.
 */

export type ProfileGap = "name" | "avatar" | "bio";

/** `profileGaps` in next-app/components/ProfileCompletionNudge.tsx; the letter avatar is `isLetterAvatarUrl`. */
function profileGaps(p: UserProfile): ProfileGap[] {
  const gaps: ProfileGap[] = [];
  if (!p.firstName?.trim() || !p.lastName?.trim()) gaps.push("name");
  if (isLetterAvatarUrl(p.avatar?.large)) gaps.push("avatar");
  if (!p.bioText?.trim()) gaps.push("bio");
  return gaps;
}

/** The bio alone is not worth interrupting for (the web's `shouldNudge`). */
const nudges = (gaps: ProfileGap[]) => gaps.includes("name") || gaps.includes("avatar");

// `profileCard`: the merged card (profile + MitID, 2026-11-30) has its own
// answer; the old profile-only card's `profile` was no answer to MitID.
type Dismissed = { profile?: true; profileCard?: true; welcome?: true };

export type FeedPrompts = {
  /**
   * "Gør din profil færdig", over a feed with posts: the member's profile when
   * a name or picture is missing or they are not verified yet. It holds the
   * profile card and the MitID ask (ProfileCards.tsx); there is no MitID banner.
   */
  nudge: UserProfile | null;
  /** Whether the member is verified: the nudge's MitID box goes. */
  verified: boolean;
  /** Empty feed: the welcome card is due. */
  welcome: boolean;
  /** Empty feed: still asking whether the member has any group. */
  asking: boolean;
  /**
   * A member who signed up since the welcome posts came (`welcomedByPosts`):
   * their sign-up, where the feed stands their two posts (WelcomePosts.tsx).
   * They take the place of the profile card and the welcome card. `null` for everybody else.
   */
  welcomeAt: string | null;
  /** The member's profile, for the welcome posts' profile card. */
  profile: UserProfile | undefined;
  /** Whether the profile has been read: until then the feed cannot tell which prompts are due. */
  profileSettled: boolean;
  dismiss: (which: keyof Dismissed) => void;
};

/** `feedEmpty`: undefined until the feed's first page is in. */
export function useFeedPrompts(focused: boolean, feedEmpty: boolean | undefined): FeedPrompts {
  const api = useApi();
  const qc = useQueryClient();
  const { me } = useShell();
  // Per member: the next one to sign in on this phone is asked afresh.
  const stored = `${KEY}-${me?.id}`;
  const [dismissed, setDismissed] = useState<Dismissed>(() => readStored<Dismissed>(stored) ?? {});
  const dismiss = (which: keyof Dismissed) =>
    setDismissed((d) => {
      const next = { ...d, [which]: true as const };
      writeStored(stored, next);
      return next;
    });

  const v = me?.verification;
  const profile = useQuery({
    queryKey: [KEY, "profile", me?.id],
    queryFn: async () => (await api.user(me!.id)).data,
    // Always: the sign-up time decides whether the welcome posts stand in for every prompt here.
    enabled: !!me,
    // Also the longest a card stays up after a change made some other way (the Profil tab through the dock).
    staleTime: 60_000,
  });
  const p = profile.data;
  const welcomeAt = p && welcomedByPosts(p.createdAt) ? p.createdAt : null;
  const gaps = p && !welcomeAt ? profileGaps(p) : null;
  const verified = !!p && isVerified(p, v?.isVerified);
  // Verified by Theta is verified (`/me`, or the profile's own field from a server that has it).
  const nudge = !!gaps && (nudges(gaps) || !verified) && !dismissed.profileCard;

  // Once the profile has answered (or failed to): a new member's empty feed holds their welcome posts instead.
  const askGroups = !!me && feedEmpty === true && !dismissed.welcome && (!!p || profile.isError) && !welcomeAt;
  const groups = useQuery({
    queryKey: [KEY, "hasGroups", me?.id],
    queryFn: async () => ((await api.anyOfMyGroups()).data?.length ?? 0) > 0,
    enabled: askGroups,
    // Unanswered, the empty feed shows nothing: a failed ask gives way to the empty-feed text at once.
    retry: false,
  });

  // Stale and enabled only. Not cancelling: on mount the first read may already be on its way.
  useEffect(() => {
    if (focused) qc.refetchQueries({ queryKey: [KEY], type: "active", stale: true }, { cancelRefetch: false });
  }, [focused, qc]);

  return {
    nudge: nudge && feedEmpty === false && p ? p : null,
    verified,
    welcome: askGroups && groups.data === false,
    asking: (askGroups && groups.isLoading) || (!!me && profile.isLoading),
    welcomeAt,
    profile: p,
    profileSettled: !profile.isLoading,
    dismiss,
  };
}

/**
 * MitID's own button (next-app/components/MitidButton.tsx): #0060e6, white, 4px corners, 48 high.
 * It runs MitID in the system's auth session (src/settings/mitid.ts, OSO-846). `onStart`: just
 * before it does (the verification sheet gets out of the way). `withName`, `label` and
 * `accessibilityLabel`: one of VerifyChoice's two ("Verificér med navn" / "uden navn");
 * `busy`, when given, is this button's own (the other of the two is then only disabled).
 */
export function MitidStartButton({
  onStart,
  withName,
  label,
  accessibilityLabel,
  busy: ownBusy,
}: {
  onStart?: () => void;
  withName?: boolean;
  label?: string;
  accessibilityLabel?: string;
  busy?: boolean;
}) {
  const tm = useT(m);
  const { mitid } = useShell();
  const busy = ownBusy ?? mitid.busy;
  return (
    <Pressable
      onPress={() => {
        onStart?.();
        void mitid.start(undefined, "verify", withName);
      }}
      disabled={mitid.busy}
      style={({ pressed }) => [styles.mitid, { opacity: pressed || mitid.busy ? 0.85 : 1 }]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? tm.mitidA11y}
      accessibilityState={{ busy, disabled: mitid.busy }}
    >
      {/* Busy: the logo and words stay, unseen, under the spinner, so a wrapped label keeps the button's height. */}
      <Image source={mitidLogo} style={[styles.mitidLogo, busy && styles.mitidHidden]} contentFit="contain" tintColor="#ffffff" />
      <Text style={[styles.mitidLabel, busy && styles.mitidHidden]}>{label ?? tm.mitidButton}</Text>
      {busy && (
        <View style={styles.mitidSpinner}>
          <ActivityIndicator color="#ffffff" />
        </View>
      )}
    </Pressable>
  );
}

export function ProfileNudge({ t, profile, verified, onDismiss }: { t: Theme; profile: UserProfile; verified: boolean; onDismiss: () => void }) {
  const tm = useT(m);
  return (
    // The feed's posts' edge (PostCard under a group tab), so the card reads as one of them.
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.feedEdge }]}>
      <View style={styles.row}>
        <View style={styles.grow}>
          <Text accessibilityRole="header" style={[styles.cardTitle, { color: t.text }]}>{tm.nudgeTitle}</Text>
          <Text style={[styles.body, { color: t.muted }]}>{tm.nudgeBody}</Text>
        </View>
        <Close color={t.muted} label={tm.hideNudge} onPress={onDismiss} />
      </View>
      {/* The welcome post's two boxes (ProfileCards.tsx): the profile as others meet it, and MitID until verified. */}
      <View style={styles.boxes}>
        <ProfileCard t={t} profile={profile} />
        {!verified && <MitidAsk t={t} />}
      </View>
    </View>
  );
}

export function WelcomeCard({ t, onDismiss }: { t: Theme; onDismiss: () => void }) {
  const tm = useT(m);
  const { me, openPath } = useShell();
  const qc = useQueryClient();
  const steps: { label: string; hint: string; icon: keyof typeof Ionicons.glyphMap; path: string; changes: "profile" | "hasGroups" }[] = [
    { label: tm.stepProfileLabel, hint: tm.stepProfileHint, icon: "person-outline", path: `/profil/${me?.id}?rediger=1`, changes: "profile" },
    { label: tm.stepExploreLabel, hint: tm.stepExploreHint, icon: "people-outline", path: "/grupper", changes: "hasGroups" },
    { label: tm.stepCreateLabel, hint: tm.stepCreateHint, icon: "add-circle-outline", path: "/grupper/opret", changes: "hasGroups" },
  ];
  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
      <View style={styles.row}>
        <View style={styles.grow}>
          <Text accessibilityRole="header" style={[styles.cardTitle, { color: t.text }]}>{tm.welcomeTitle}</Text>
          <Text style={[styles.body, { color: t.muted }]}>{tm.welcomeBody}</Text>
        </View>
        <Close color={t.muted} label={tm.hideWelcome} onPress={onDismiss} />
      </View>
      <View style={styles.list}>
        {steps.map((s) => (
          <Pressable
            key={s.path}
            onPress={() => {
              staleOnReturn(qc, s.changes);
              openPath(s.path);
            }}
            style={({ pressed }) => [styles.row, styles.center, styles.step, { borderColor: t.border, backgroundColor: pressed ? t.surface : "transparent" }]}
            accessibilityRole="link"
          >
            <View style={[styles.icon, styles.iconLarge, { backgroundColor: t.primaryMuted }]}>
              <Ionicons name={s.icon} size={18} color={t.primary} />
            </View>
            <View style={styles.grow}>
              <Text style={[styles.label, { color: t.text }]}>{s.label}</Text>
              <Text style={[styles.small, { color: t.muted }]}>{s.hint}</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** The × on the update card, for every member on this phone (src/appUpdate.ts). */
const UPDATE_DISMISSED = "app-update-dismissed";
const STORE_URL: Record<UpdateStore, string> = { appStore: APP_STORE_URL, googlePlay: PLAY_STORE_URL, apk: APK_URL };
/** Who installed the app: a PackageManager call, so asked once per process, not on every render of the feed. */
let installer: { name: string | null | undefined } | null = null;
const installerPackage = () => (installer ??= { name: ThetaNotify?.installerPackage?.() }).name;

/**
 * "Der er en ny version af Theta" (OSO-1682): the newest version in this
 * platform's store is `/meta`'s `latestApp`, and this phone runs an older one.
 * Only in the store builds (the production channel, the APK's too), not in a
 * dev or preview build. Null when the card is not due.
 */
export function useAppUpdate(): { stores: UpdateStore[]; dismiss: () => void } | null {
  const api = useApi();
  const os = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : null;
  const asks = !!os && Updates.channel === "production";
  // Under the prompts' key, so the cold-start snapshot keeps it and the card does not push the cached feed down,
  // and read again when the feed comes back in front once it is ten minutes old (`useFeedPrompts`), so a
  // warm process sees a version set after it started. A server from before `latestApp` has none: no card.
  const latestApp = useQuery({ queryKey: [KEY, "latestApp"], queryFn: () => api.latestApp(), enabled: asks, staleTime: 10 * 60_000 });
  const [dismissed, setDismissed] = useState(() => readStored<UpdateDismissal>(UPDATE_DISMISSED));
  const latest = os ? latestApp.data?.[os] : null;
  if (!os || !asks || !latest || !updateDue(Application.nativeApplicationVersion, latest, dismissed, Date.now())) return null;
  return {
    stores: updateStores(os, installerPackage()),
    dismiss: () => {
      const next = { version: latest, at: Date.now() };
      writeStored(UPDATE_DISMISSED, next);
      setDismissed(next);
    },
  };
}

export function UpdateCard({ t, stores, onDismiss }: { t: Theme; stores: UpdateStore[]; onDismiss: () => void }) {
  const tm = useT(m);
  const label: Record<UpdateStore, string> = { appStore: tm.updateAppStore, googlePlay: tm.updateGooglePlay, apk: tm.updateApk };
  const open = (store: UpdateStore) => void Linking.openURL(STORE_URL[store]).catch(() => {});
  const [main, other] = stores;
  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.feedEdge }]}>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={[styles.grow, styles.cardTitle, { color: t.text }]}>{tm.updateTitle}</Text>
        <Close color={t.muted} label={tm.hideUpdate} onPress={onDismiss} />
      </View>
      <Button label={label[main]} onPress={() => open(main)} variant="outline" size="small" style={styles.button} />
      {other === "apk" && <TextButton label={tm.updateApkLink} onPress={() => open(other)} style={styles.button} hitSlop={12} role="link" />}
    </View>
  );
}

function Close({ color, label, onPress }: { color: string; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={10} style={styles.close} accessibilityRole="button" accessibilityLabel={label}>
      <Ionicons name="close" size={20} color={color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 12 },
  center: { alignItems: "center" },
  grow: { flex: 1, minWidth: 0 },
  small: { fontSize: 12, marginTop: 2 },
  body: { fontSize: 14, marginTop: 2 },
  close: { width: 32, height: 32, alignItems: "center", justifyContent: "center", marginTop: -6, marginRight: -6 },
  // At least 48 high, not exactly; when the word and the logo do not fit side by side, the word goes under the logo (OSO-1339).
  mitid: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignContent: "center", justifyContent: "center", columnGap: 10, rowGap: 4, minHeight: 48, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 4, backgroundColor: "#0060e6" },
  // The logo's own proportions (606×159).
  mitidLogo: { height: 24, width: (24 * 606) / 159 },
  mitidLabel: { flexShrink: 1, color: "#ffffff", fontSize: 15, fontWeight: "500", textAlign: "center" },
  mitidHidden: { opacity: 0 },
  mitidSpinner: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
  // The post cards' shape (PostCard's `inset`), so the feed's one-card slot sits in line with them.
  boxes: { gap: 4 },
  card: { paddingVertical: 16, paddingHorizontal: GUTTER, marginHorizontal: CARD_INSET, marginTop: 8, gap: 16, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  cardTitle: { fontSize: 17, fontWeight: "600" },
  list: { gap: 10 },
  step: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 12 },
  icon: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  iconLarge: { width: 36, height: 36, borderRadius: 18 },
  label: { fontSize: 14, fontWeight: "500" },
  button: { alignSelf: "flex-start" },
});
