import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { isGroupAvatarUrl, isLetterAvatarUrl } from "../../../next-app/lib/avatar";
import { GroupTile } from "../groups/GroupTile";
import { SMART_INVERT } from "./KeepColours";
import { mediaUrl } from "./mediaUrl";
import { useTheme } from "./theme";
import { useImageRetry } from "./useImageRetry";
import { titleUsers } from "../dm/format";
import type { Avatar as AvatarUrls, Conversation, UserSummary } from "../dm/types";

export { mediaUrl };

/**
 * A photo's URL, or null when the person has none — for the one place that
 * draws something else then (the dock's profile tab shows its icon). Every
 * avatar below shows the server's picture either way, letter avatars included
 * (OSO-949): the server is the one renderer.
 */
export const photoUrl = (u: string | null | undefined) => (isLetterAvatarUrl(u) ? null : mediaUrl(u));

/** Pictures already drawn once: drawn again at once, with no fade (Thea, 2026-10-07: the group card "reloads" on every tab). */
const shown = new Set<string>();

/**
 * One avatar picture from the server: a photo, a letter avatar, or a group
 * conversation's composite — the last shown as drawn, since its two faces
 * reach the corners, the others cropped to a circle. With no URL, or one that
 * fails, an empty circle.
 */
export function AvatarImage({ url, size }: { url: string | null | undefined; size: number }) {
  const t = useTheme();
  // The URL that failed, not a flag: a new picture (or a retry after coming online) gets its chance.
  const [failed, setFailed] = useState<string | null>(null);
  const uri = mediaUrl(url);
  // One more try first: a failure is mostly a passing 429.
  const retry = useImageRetry(uri, () => setFailed(uri));
  const composite = isGroupAvatarUrl(uri);
  const round = { width: size, height: size, borderRadius: size / 2, backgroundColor: t.surface2 };
  if (!uri || failed === uri) return <View style={round} />;
  const frame = composite ? { width: size, height: size } : round;
  const picture = (
    <Image
      key={retry.key}
      accessibilityIgnoresInvertColors
      source={{ uri }}
      style={SMART_INVERT ? StyleSheet.absoluteFill : frame}
      contentFit="cover"
      // In memory once seen: a list or card drawn again shows it at once, no fade.
      cachePolicy="memory-disk"
      // By the picture, not its address: a signed address changes with every
      // answer that carries it, the picture does not.
      transition={shown.has(uri.split("?")[0]) ? 0 : 200}
      onLoad={() => shown.add(uri.split("?")[0])}
      onError={retry.onError}
    />
  );
  // On iPhone the empty circle behind is the theme's, outside the picture Smart Invert keeps (ui/KeepColours).
  return SMART_INVERT ? <View style={composite ? frame : [frame, styles.clip]}>{picture}</View> : picture;
}

const pick = (a: AvatarUrls | undefined, size: number) => (size > 48 ? a?.medium : a?.small);

export function Avatar({ user, size }: { user: UserSummary | null; size: number }) {
  return <AvatarImage url={pick(user?.avatar, size)} size={size} />;
}

/**
 * A conversation's face as the server draws it for this reader (OSO-949):
 * the other person, or two faces for a group. A server older than this build
 * sends no `avatar` (prod can lag the app), and then it is the first person
 * the title names.
 */
export function ConversationAvatar({ c, size }: { c: Conversation; size: number }) {
  const avatar = (c.avatar as AvatarUrls | undefined) ?? titleUsers(c).users[0]?.avatar;
  // A group's own chat (OSO-1016) is the group: its square picture as its rows
  // draw it (OSO-1633), the cover the server sends, or the group's initials.
  if (c.group) {
    const cover = pick(avatar, size);
    return <GroupTile id={c.group.id} name={c.group.name} cover={isLetterAvatarUrl(cover) ? null : cover} size={size} fade />;
  }
  return <AvatarImage url={pick(avatar, size)} size={size} />;
}

/**
 * Two overlapping faces, the first ringed in the background colour. Only where
 * the server has no picture of the group of people — a notification's actors;
 * a conversation has its own (`ConversationAvatar`).
 */
export function GroupAvatar({ users, size }: { users: UserSummary[]; size: number }) {
  const t = useTheme();
  if (users.length < 2) return <Avatar user={users[0] ?? null} size={size} />;
  const inner = size * 0.68;
  return (
    <View style={{ width: size, height: size }}>
      <View style={{ position: "absolute", top: 0, right: 0 }}>
        <Avatar user={users[1]} size={inner} />
      </View>
      <View style={[styles.ring, { left: 0, bottom: 0, borderColor: t.bg, borderRadius: inner / 2 + 2 }]}>
        <Avatar user={users[0]} size={inner} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  ring: { position: "absolute", borderWidth: 2 },
});
