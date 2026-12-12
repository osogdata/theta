import { Alert, Pressable, StyleSheet, View } from "react-native";

import { Avatar } from "../ui/Avatar";
import type { Theme } from "../ui/theme";
import { Text } from "../ui/Text";
import { CHROME_SCALE } from "./Media";
import type { CardPost, GroupSummary, UserSummary } from "./types";
import { translate, useT, type Locale } from "../i18n";
import m from "../i18n/messages/post";
import common from "../i18n/messages/common";
import apps from "../i18n/messages/connectedApps";
import hidden from "../../../next-app/lib/i18n/messages/cHidden";
import { Ionicons } from "../ui/icons";
import { AppLogo, ViaAppChip } from "./ViaAppChip";
import { Chip } from "../ui/Chip";
import anonymousAuthor from "../../../next-app/lib/i18n/messages/cAnonymousAuthor";
import { NameBadge } from "../profile/MitidBadge";

type ViaApp = NonNullable<CardPost["viaApp"]>;

/**
 * THREE ANONYMOUS CASES, read off `author` being null (the web's O-21):
 * null → "Anonym" to everyone it is anonymous to; me → "Dig (anonymt)";
 * somebody else → the server de-anonymised it for this reader (a moderator),
 * so "Anonym" with the name beside it — never the plain name, which would
 * make it look posted openly.
 *
 * A CONNECTED APP WRITING AS ITSELF (`viaApp.postedAsApp`, OSO-1192) is the
 * app, as on the web's PostCard: `app` set, its name, and the avatar and the
 * line draw its logo, with no profile and no AI badge (its bot account is the
 * app speaking, not an AI).
 */
export function authorLabel(
  x: { isAnonymous: boolean; author: UserSummary | null; viaApp?: CardPost["viaApp"] },
  selfId: number | null,
  locale: Locale,
): { name: string; revealed: string | null; anon: boolean; app?: ViaApp } {
  const t = translate(m, locale);
  const unknown = translate(common, locale).unknown;
  if (x.viaApp?.postedAsApp) return { name: x.viaApp.name, revealed: null, anon: false, app: x.viaApp };
  if (!x.isAnonymous) return { name: x.author?.name ?? unknown, revealed: null, anon: false };
  if (!x.author) return { name: t.anonymous, revealed: null, anon: true };
  if (x.author.id === selfId) return { name: t.youAnonymous, revealed: null, anon: true };
  return { name: t.anonymous, revealed: x.author.name ?? unknown, anon: true };
}

export function AuthorAvatar({ anon, user, size, t, onPress, app }: { anon: boolean; user: UserSummary | null; size: number; t: Theme; onPress?: () => void; app?: ViaApp }) {
  const tc = useT(common);
  // The app's logo, not its bot account's face, and nothing to open.
  if (app) return <AppLogo name={app.name} logoUrl={app.logoUrl} size={size} t={t} />;
  if (anon) {
    return (
      <View style={[styles.anon, { width: size, height: size, borderRadius: size / 2, backgroundColor: t.anonBg }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Ionicons name="person-remove-outline" size={size * 0.5} color={t.anon} />
      </View>
    );
  }
  if (!onPress) return <Avatar user={user} size={size} />;
  return (
    // 44pt to tap, at any size (a reply's avatar is 24).
    <Pressable onPress={onPress} hitSlop={Math.max(6, (44 - size) / 2)} accessibilityRole="link" accessibilityLabel={user?.name ?? tc.profile}>
      <Avatar user={user} size={size} />
    </Pressable>
  );
}

/**
 * The author's name, and the badges that sit on its line: "Navn bekræftet",
 * AI (+ transcript), affiliation, "via <app>". For an app writing as itself (`label.app`): its
 * name, not a link, read as "<kind> er skrevet af <app>", and no AI badge.
 */
export function AuthorLine({
  label,
  author,
  affiliation,
  t,
  size,
  onOpenProfile,
  onOpenGroup,
  onOpenTranscript,
  viaApp,
  kind = "post",
  postAuthor = false,
  badge,
}: {
  label: ReturnType<typeof authorLabel>;
  author: UserSummary | null;
  affiliation: GroupSummary | null;
  t: Theme;
  size: number;
  onOpenProfile?: (userId: number) => void;
  onOpenGroup?: (group: GroupSummary) => void;
  onOpenTranscript?: () => void;
  /** OSO-1192: "via <app>" when a person wrote it through a connected app. */
  viaApp?: CardPost["viaApp"];
  /** What the line heads, for the app's own byline's spoken label. */
  kind?: "post" | "comment";
  /** OSO-1663: "Forfatter til opslaget", on an anonymous comment by the anonymous post's author. */
  postAuthor?: boolean;
  /** OSO-2326 (D4): "Theta" beside a "Nyheder fra Theta" post's author, who writes as the team. */
  badge?: string;
}) {
  const tm = useT(m);
  const tan = useT(anonymousAuthor);
  const ta = useT(apps);
  const tappable = !label.app && !label.anon && author && onOpenProfile;
  const appLabel = label.app ? (kind === "comment" ? ta.commentedByApp : ta.postedByApp)(label.app.name) : undefined;
  return (
    <View style={styles.line}>
      <Text
        style={[styles.name, { fontSize: size, color: label.anon ? t.anon : t.text }]}
        numberOfLines={1}
        onPress={tappable ? () => onOpenProfile(author.id) : undefined}
        maxFontSizeMultiplier={CHROME_SCALE}
        accessibilityRole={tappable ? "link" : undefined}
        accessibilityLabel={appLabel}
      >
        {label.name}
        {label.revealed && <Text style={{ color: t.subtle, fontWeight: "400" }}> ({label.revealed})</Text>}
      </Text>
      {/* "Navn bekræftet": a person writing under their own name, not anonymously and not an app as itself. */}
      {author?.nameVerified && !label.app && !label.anon && <NameBadge size={Math.round(size * 0.95)} />}
      {author?.isBot && !label.app && (
        <>
          <View style={[styles.badge, { backgroundColor: t.primaryMuted }]} accessibilityLabel={tm.writtenByBot}>
            <Text style={[styles.badgeText, { color: t.primary }]} maxFontSizeMultiplier={CHROME_SCALE}>
              AI
            </Text>
          </View>
          {onOpenTranscript && (
            <Pressable onPress={onOpenTranscript} hitSlop={12} accessibilityRole="button" accessibilityLabel={tm.howBotAnswered}>
              <Ionicons name="help-circle-outline" size={16} color={t.subtle} />
            </Pressable>
          )}
        </>
      )}
      {affiliation && (
        <Pressable
          onPress={onOpenGroup ? () => onOpenGroup(affiliation) : undefined}
          hitSlop={8}
          style={[styles.affiliation, { backgroundColor: t.greenBg }]}
          accessibilityRole="link"
          accessibilityLabel={tm.parentGroupAdmin(affiliation.name)}
        >
          <Ionicons name="checkmark" size={10} color={t.green} />
          <Text style={[styles.affiliationText, { color: t.green }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
            {affiliation.name}
          </Text>
        </Pressable>
      )}
      {postAuthor && <Chip label={tan.postAuthor} tone="primary" />}
      {badge && <Chip label={badge} tone="primary" />}
      <ViaAppChip viaApp={viaApp} t={t} />
    </View>
  );
}

/** Pressed, it says why and who can see it (OSO-1389): the web's `HiddenChip`, in its words. */
export function HiddenChip({ t }: { t: Theme }) {
  const tm = useT(m);
  const th = useT(hidden);
  return (
    <Pressable
      onPress={() => Alert.alert(th.whyTitle, `${th.whoSees}\n\n${th.why}`)}
      accessibilityRole="button"
      accessibilityHint={th.whyTitle}
      hitSlop={8}
      style={[styles.hidden, { backgroundColor: t.warnBg }]}
    >
      <Text style={[styles.hiddenText, { color: t.warn }]} maxFontSizeMultiplier={CHROME_SCALE}>
        {tm.hidden}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  anon: { alignItems: "center", justifyContent: "center" },
  line: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  name: { fontWeight: "600", flexShrink: 1 },
  badge: { borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1 },
  badgeText: { fontSize: 10, fontWeight: "600" },
  affiliation: { flexDirection: "row", alignItems: "center", gap: 3, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 2, maxWidth: 160, flexShrink: 1 },
  affiliationText: { fontSize: 10, fontWeight: "500", flexShrink: 1 },
  hidden: { borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1 },
  hiddenText: { fontSize: 12 },
});
