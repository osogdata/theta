import { Image } from "expo-image";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { domainOf } from "../../../next-app/lib/linkDetect";
import { formatFileSize } from "../../../next-app/lib/documents";
import { profileHref } from "../../../next-app/lib/profileHref";
import { Avatar, mediaUrl } from "../ui/Avatar";
import { timeAgo } from "../dm/format";
import type { Theme } from "../ui/theme";
import { Text } from "../ui/Text";
import { openLink } from "./blocks";
import { useLinkPreview } from "./hooks";
import { CHROME_SCALE } from "./Media";
import type { LinkPreview, UserSummary } from "./types";
import { INTL_TAG, translate, useLocale, type Locale } from "../i18n";
import m from "../i18n/messages/post";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { useFailedUrl } from "../ui/useFailedUrl";

/**
 * Eyebrow, title, subline and where a tap goes — the web's `ThetaShareCard`,
 * per kind. A kind this build does not know draws no card (the web's OSO-616
 * lesson: an old app meets a new kind at runtime).
 */
export function describe(p: LinkPreview, locale: Locale): { eyebrow: string; title: string; sub: string | null; image: string | null; href: string; user?: UserSummary } | undefined {
  const tm = translate(m, locale);
  const tc = translate(common, locale);
  const privacy: Record<string, string> = { public_group: tc.publicGroup, private_group: tc.privateGroup, secret_group: tc.secretGroup };
  switch (p.kind) {
    case "external":
      return { eyebrow: p.siteName ?? domainOf(p.url), title: p.title ?? domainOf(p.url), sub: p.description, image: p.imageUrl, href: p.url };
    case "group":
      return {
        eyebrow: [privacy[p.privacyLevel] ?? tm.group, p.memberCount != null ? tm.membersCount(p.memberCount) : null].filter(Boolean).join(" · "),
        title: p.name,
        sub: p.description,
        image: p.imageUrl,
        href: `/grupper/${p.slug}`,
      };
    case "invite":
      return { eyebrow: tm.invitation, title: tm.invitedTo(p.groupName), sub: null, image: null, href: p.path };
    case "document":
      return {
        eyebrow: [tm.document, p.groupName].join(" · "),
        title: p.title,
        sub: [p.extension?.toUpperCase(), formatFileSize(p.filesize, locale), p.folder].filter(Boolean).join(" · ") || null,
        image: null,
        href: `/grupper/${p.groupSlug}/dokumenter/${p.id}`,
      };
    case "profile":
      return { eyebrow: tm.profile, title: p.user.name ?? "", sub: p.bio, image: null, href: profileHref(p.user.id) ?? "/", user: p.user };
    case "event":
      return {
        eyebrow: [tm.event, new Date(p.startsAt).toLocaleString(INTL_TAG[locale], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })].join(" · "),
        title: p.title,
        sub: p.location,
        image: p.imageUrl,
        href: `/begivenheder/${p.id}`,
      };
    case "post":
      return {
        eyebrow: [tm.post, p.groupName].filter(Boolean).join(" · "),
        title: p.excerpt.trim() || (p.authorName ? tm.postBy(p.authorName) : tm.post),
        sub: p.excerpt.trim() ? p.authorName : null,
        image: p.imageUrl,
        href: p.groupSlug ? `/grupper/${p.groupSlug}/opslag/${p.id}` : `/opslag/${p.id}`,
      };
  }
}

/**
 * Is the card for `url` drawn, or still on its way? Then a bare address that
 * ends the body is hidden (`withoutTrailingLink`, OSO-1675); a link that turns
 * out to have no card puts it back, so a reader never loses a link. The web's
 * `HidingBody` in `RichContent`; the same query as the card's, so one request.
 */
export function useCardShown(url: string | null): boolean {
  const { data, isError, fetchStatus } = useLinkPreview(url);
  const locale = useLocale();
  // Data first: a failed or paused refetch still has the card on screen. With
  // none yet, offline the query waits rather than fails; the address stays.
  if (!url) return false;
  return data !== undefined ? data !== null && !!describe(data, locale) : !isError && fetchStatus !== "paused";
}

/** The card for a body's first link (`GET /link-previews`); nothing while loading or when there is none. */
/** `compact`: the post has pictures of its own, so the card's picture is a thumbnail beside the text (OSO-1675). */
export function LinkPreviewCard({ url, t, onOpenPath, style, compact = false }: { url: string; t: Theme; onOpenPath: (path: string) => void; style?: StyleProp<ViewStyle>; compact?: boolean }) {
  const { data } = useLinkPreview(url);
  const locale = useLocale();
  // A picture that does not load leaves no grey frame behind (OSO-1178, the web's `Image` onError).
  const [live, fail] = useFailedUrl();
  if (!data) return null;
  const d = describe(data, locale);
  if (!d) return null;
  const image = live(mediaUrl(d.image));
  const post = data.kind === "post" ? data : null;
  // An embedded post keeps its own shape (OSO-760).
  const thumb = compact && !post;
  // The theme's fill behind it outside the picture Smart Invert keeps (ui/KeepColours).
  const picture = image && (
    <View style={[thumb ? styles.thumb : styles.image, { backgroundColor: t.fill }]}>
      <Image accessibilityIgnoresInvertColors source={{ uri: image }} style={StyleSheet.absoluteFill} contentFit="cover" onError={() => fail(image)} />
    </View>
  );
  const tm = translate(m, locale);
  // An anonymous post says so, like the feed; a deleted author's is just "Opslag" (OSO-929).
  const who = post?.author?.name ?? (post?.isAnonymous ? tm.anonymous : null);
  return (
    <Pressable
      onPress={() => openLink(d.href, onOpenPath)}
      style={({ pressed }) => [styles.card, { borderColor: t.border, backgroundColor: pressed ? t.fill : "transparent" }, style]}
      accessibilityRole="link"
      accessibilityLabel={[d.title, who, d.eyebrow].filter(Boolean).join(". ")}
    >
      {post ? (
        // A post inside a post (OSO-760), laid out as the feed card is: the
        // group on its own line, then face, name and "1u", then the text and
        // the first picture.
        <>
          <View style={styles.embed}>
            {post.groupName && (
              <View style={styles.group}>
                <Ionicons name="people-outline" size={14} color={t.muted} style={{ marginTop: 1 }} />
                <Text style={[styles.groupText, { color: t.muted }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
                  {post.groupName}
                </Text>
              </View>
            )}
            <View style={styles.byline}>
              {post.author && <Avatar user={post.author} size={32} />}
              <View style={{ flex: 1 }}>
                <Text style={[styles.title, { color: t.text }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
                  {who ?? tm.post}
                </Text>
                <View style={styles.subRow}>
                  <Text style={[styles.sub, { color: t.muted }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
                    {timeAgo(post.createdAt, locale)}
                  </Text>
                  {/* OSO-931: the feed card's "Offentligt", on a post its author made public. */}
                  {post.isPublic && (
                    <View style={styles.subRow} accessible accessibilityLabel={`${tm.publicBadge}: ${tm.publicBadgeHint}`}>
                      <Ionicons name="globe-outline" size={12} color={t.muted} />
                      <Text style={[styles.sub, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
                        {tm.publicBadge}
                      </Text>
                    </View>
                  )}
                </View>
              </View>
            </View>
            {!!post.excerpt.trim() && (
              <Text style={[styles.body, { color: t.text }]} numberOfLines={4}>
                {post.excerpt.trim()}
              </Text>
            )}
          </View>
          {picture}
        </>
      ) : (
        <>
          {!thumb && picture}
          <View style={styles.row}>
            {d.user && (
              <View style={styles.face}>
                <Avatar user={d.user} size={48} />
              </View>
            )}
            <View style={styles.strip}>
              <Text style={[styles.eyebrow, { color: t.muted }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_SCALE}>
                {d.eyebrow}
              </Text>
              <Text style={[styles.title, { color: t.text }]} numberOfLines={2} maxFontSizeMultiplier={CHROME_SCALE}>
                {d.title}
              </Text>
              {!!d.sub && (
                <Text style={[styles.sub, { color: t.muted }]} numberOfLines={2} maxFontSizeMultiplier={CHROME_SCALE}>
                  {d.sub}
                </Text>
              )}
            </View>
            {thumb && picture}
          </View>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: "hidden" },
  image: { width: "100%", aspectRatio: 1.91 },
  // The web's compact card: 120 px wide, as tall as the strip beside it.
  thumb: { width: 120, alignSelf: "stretch", minHeight: 72 },
  // A profile's face sits left of the strip (OSO-769); every other kind is the strip alone.
  row: { flexDirection: "row", alignItems: "center" },
  face: { marginLeft: 12 },
  strip: { flex: 1, padding: 12, gap: 2 },
  eyebrow: { fontSize: 12, textTransform: "uppercase", letterSpacing: 0.3 },
  title: { fontSize: 15, fontWeight: "600" },
  sub: { fontSize: 13 },
  // The strip without `flex: 1`: the embedded post stacks in a column of no fixed height.
  embed: { padding: 12, gap: 2 },
  byline: { flexDirection: "row", alignItems: "center", gap: 10 },
  group: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginBottom: 8 },
  groupText: { fontSize: 13, fontWeight: "500", flexShrink: 1 },
  subRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  body: { fontSize: 15, marginTop: 6 },
});
