import * as Haptics from "../ui/haptics";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { DrawerPressable } from "../ui/SheetRow";

import { useApi } from "../dm/hooks";
import { Sheet } from "../ui/Sheet";
import type { Theme } from "../ui/theme";
import { Button } from "../ui/Button";
import { Ionicons, MessagesIcon } from "../ui/icons";
import { Text } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { Loader } from "../ui/Loading";
import { useGroup } from "../group/hooks";
import { useMyGroups } from "../groups/hooks";
import { useGroupRules } from "./hooks";
import { grouplessEventOf } from "../events/discussion";
import type { CardPost, Group } from "./types";
import { useT } from "../i18n";
import m from "../i18n/messages/post";
import bookmarkMessages from "../i18n/messages/bookmarks";
import common from "../i18n/messages/common";
import events from "../i18n/messages/events";
import groupsMessages from "../i18n/messages/groups";

export type MenuKey = "participants" | "mute" | "unmute" | "bookmark" | "unbookmark" | "edit" | "addToDocuments" | "hide" | "unhide" | "pin" | "unpin" | "shareInChat" | "makePublic" | "makePrivate" | "flag" | "delete";

type Item = { key: MenuKey; icon: keyof typeof Ionicons.glyphMap; destructive?: boolean };

/**
 * The "…" actions this reader may take, gated by `post.can` (D11) — the web's ⋮ menu.
 * `filable`: the post has a file the group's documents do not hold yet (OSO-1255).
 */
export function menuItems(post: CardPost, canReport: boolean, selfId: number | null, filable = false): Item[] {
  const can = post.can;
  // OSO-1047, as the web's: `can.react` is its route's predicate, on a group
  // post, when the card shows somebody else is there. Exactly who is the server's.
  const participants =
    can.react &&
    !post.permalink?.startsWith("/begivenheder/") &&
    ((!post.isAnonymous && !!post.author && post.author.id !== selfId) || post.replyCount > 0);
  // Kopiér link and Del moved to the card's Del button (OSO-927).
  return [
    ...(participants ? [{ key: "participants", icon: "chatbubbles-outline" } as const] : []),
    // OSO-1640, as an event's "…": the reader's own notifications about it. A server from before it sends nothing.
    ...(selfId !== null && post.notificationsMuted !== undefined
      ? [post.notificationsMuted ? ({ key: "unmute", icon: "notifications-outline" } as const) : ({ key: "mute", icon: "notifications-off-outline" } as const)]
      : []),
    // Gemte opslag, private to the reader. A saved post can always be taken off (the server's
    // DELETE is 204 whatever the post is now). A save only where the server's PUT takes it: a
    // group's post, not held, not in an event's discussion, and one made public (`isPublic`) only
    // by a member, as reacting (`can.react`). The rest are its 404s.
    ...(selfId !== null && post.isBookmarked === true ? [{ key: "unbookmark", icon: "bookmark" } as const] : []),
    ...(selfId !== null && post.isBookmarked === false && !post.isHidden && !post.discussionEvent && (can.react || !post.isPublic)
      ? [{ key: "bookmark", icon: "bookmark-outline" } as const]
      : []),
    ...(can.edit ? [{ key: "edit", icon: "create-outline" } as const] : []),
    ...(filable ? [{ key: "addToDocuments", icon: "folder-outline" } as const] : []),
    ...(can.hide ? [{ key: "hide", icon: "eye-off-outline" } as const] : []),
    ...(can.unhide ? [{ key: "unhide", icon: "eye-outline" } as const] : []),
    // OSO-876: a group admin's pin, and its mirror — the server says which.
    ...(can.pin ? [{ key: "pin", icon: "pin-outline" } as const] : []),
    ...(can.unpin ? [{ key: "unpin", icon: "pin" } as const] : []),
    // OSO-1634: "Del i gruppechatten", for a seat in the chat. `=== true`: a server from before the field.
    ...(can.shareInChat === true ? [{ key: "shareInChat", icon: "chatbubble-outline" } as const] : []),
    // OSO-931: the author's own post, where the group allows it.
    ...(can.makePublic ? [{ key: "makePublic", icon: "globe-outline" } as const] : []),
    ...(can.makePrivate ? [{ key: "makePrivate", icon: "lock-closed-outline" } as const] : []),
    // `canReport`: a route is still open to the reader (src/report/routes.ts), the group's or Theta's.
    ...(canReport ? [{ key: "flag", icon: "flag-outline" } as const] : []),
    ...(can.delete ? [{ key: "delete", icon: "trash-outline", destructive: true } as const] : []),
  ];
}

/** The native action sheet behind "…". */
export function ActionsSheet({
  open,
  items,
  flagged,
  t,
  onClose,
  onPick,
}: {
  open: boolean;
  items: Item[];
  flagged: boolean;
  t: Theme;
  onClose: () => void;
  onPick: (key: MenuKey) => void;
}) {
  const tm = useT(m);
  const tb = useT(bookmarkMessages);
  const label = (key: MenuKey) => (key === "bookmark" ? tb.save : key === "unbookmark" ? tb.unsave : tm.menu(key));
  return (
    <Sheet open={open} onClose={onClose}>
      <View style={styles.actions}>
        {items.map((a) => (
          <DrawerPressable
            key={a.key}
            onPress={() => onPick(a.key)}
            style={({ pressed }) => [styles.action, pressed && { backgroundColor: t.surface }]}
            accessibilityRole="button"
          >
            <Ionicons name={a.icon} size={22} color={a.destructive ? t.danger : t.text} />
            <Text style={[styles.actionLabel, { color: a.destructive ? t.danger : t.text }]}>{label(a.key)}</Text>
          </DrawerPressable>
        ))}
        {flagged && (
          <View style={styles.action}>
            <Ionicons name="checkmark" size={22} color={t.muted} />
            <Text style={[styles.actionLabel, { color: t.muted }]}>{tm.reported}</Text>
          </View>
        )}
      </View>
    </Sheet>
  );
}

/**
 * WHETHER EVERYONE CAN SEE THE POST — the one place that decides it (the
 * web's `postIsPublic`), and the gate on every Del row that hands the post to
 * somebody new (OSO-929): you can only share to someone who can already see
 * it: a public group's post, or one its author made public (OSO-931).
 */
export function postIsPublic(group: Pick<Group, "privacyLevel">, isPublic: boolean): boolean {
  return isPublic || group.privacyLevel === "public_group";
}

/**
 * The sheet behind the card's Del (OSO-927): a plain list, one row per way of
 * sending the post on. The link's members-only caveat sits last, under all of
 * them — it is about the link, whichever way it leaves — and only once the
 * group is known not to be public (a public group's link opens for anyone).
 */
export function ShareSheet({
  open,
  groupSlug,
  isPublic,
  t,
  onClose,
  onCopy,
  onShare,
  onShareToGroup,
  onSendAsMessage,
}: {
  open: boolean;
  /** Not given for a groupless event's post (OSO-1643): its group is hidden, so not asked for. */
  groupSlug: string | undefined;
  /** The post's own `isPublic` (OSO-931). */
  isPublic: boolean;
  t: Theme;
  onClose: () => void;
  onCopy: () => void;
  /** The OS share sheet, opened as the drawer goes. */
  onShare: () => void;
  /**
   * "Del i en gruppe", for a post everyone can see. The caller leaves it out
   * for an event discussion post: that is seen through its event, which can
   * be private inside a public group.
   */
  onShareToGroup?: () => void;
  /** "Send som besked"; left out with `onShareToGroup`, for the same reason. */
  /** `membersOnly`: only the group's members may read it — they alone are offered (unknown until the group loads: assumed). */
  onSendAsMessage?: (membersOnly: boolean) => void;
}) {
  const tm = useT(m);
  const te = useT(events);
  // The group page has it cached; elsewhere it is one read when Del opens.
  const group = useGroup(open ? groupSlug : undefined);
  // Who may read it decides who is offered: asked of the group, which a tap before it loaded waits for.
  // One answer per tap: a second while the group is asked for is not a second Ny besked.
  const asking = useRef(false);
  // Swiped away while the group was asked for: nothing opens unasked afterwards.
  const stillOpen = useRef(open);
  stillOpen.current = open;
  const sendAsMessage = async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      const g = group.data ?? (await group.refetch()).data;
      if (stillOpen.current) onSendAsMessage?.(!(g ? postIsPublic(g, isPublic) : isPublic));
    } finally {
      asking.current = false;
    }
  };
  const rows: { key: string; icon: keyof typeof Ionicons.glyphMap | "messages"; label: string; onPress: () => void }[] = [
    { key: "copyLink", icon: "link-outline", label: tm.copyLink, onPress: onCopy },
    ...(onShareToGroup && group.data && postIsPublic(group.data, isPublic)
      ? [{ key: "group", icon: "people-outline" as const, label: tm.shareToGroup, onPress: onShareToGroup }]
      : []),
    // Ny besked, with the post's link in the message.
    ...(onSendAsMessage ? [{ key: "message", icon: "messages" as const, label: tm.sendAsMessage, onPress: () => void sendAsMessage() }] : []),
    // The OS share sheet last (Niels, 2026-10-07): the ways that stay in Theta come first.
    { key: "share", icon: "share-outline", label: tm.moreShareOptions, onPress: onShare },
  ];
  return (
    <Sheet open={open} onClose={onClose}>
      <View style={styles.actions}>
        {rows.map((r) => (
          <DrawerPressable
            key={r.key}
            onPress={r.onPress}
            style={({ pressed }) => [styles.action, pressed && { backgroundColor: t.surface }]}
            accessibilityRole="button"
          >
            {r.icon === "messages" ? <MessagesIcon size={22} color={t.text} /> : <Ionicons name={r.icon} size={22} color={t.text} />}
            <Text style={[styles.actionLabel, { color: t.text }]}>{r.label}</Text>
          </DrawerPressable>
        ))}
        {group.data && !postIsPublic(group.data, isPublic) && (
          <Text style={[styles.caveat, { color: t.muted }]}>{te.membersOnlyLink}</Text>
        )}
      </View>
    </Sheet>
  );
}

/**
 * "Del i en gruppe" (OSO-929): the groups the reader can post in, but the
 * post's own — the web's ShareToGroupDialog. Picking one opens its composer.
 */
export function GroupPickSheet({
  open,
  ownSlug,
  t,
  onClose,
  onPick,
}: {
  open: boolean;
  ownSlug: string;
  t: Theme;
  onClose: () => void;
  onPick: (slug: string) => void;
}) {
  const tm = useT(m);
  const tg = useT(groupsMessages);
  const mine = useMyGroups();
  const groups = mine.data?.filter((g) => g.can.createPost && g.slug !== ownSlug);
  return (
    <Sheet open={open} onClose={onClose}>
      <Text style={[styles.title, styles.body, { color: t.text }]} accessibilityRole="header">
        {tm.shareToGroup}
      </Text>
      {groups?.length ? (
        <ScrollView keyboardShouldPersistTaps="handled" style={styles.actions}>
          {groups.map((g) => (
            <DrawerPressable
              key={g.id}
              onPress={() => onPick(g.slug)}
              style={({ pressed }) => [styles.action, pressed && { backgroundColor: t.surface }]}
              accessibilityRole="button"
            >
              <Text style={[styles.actionLabel, { color: t.text }]} numberOfLines={1}>
                {g.name}
              </Text>
            </DrawerPressable>
          ))}
        </ScrollView>
      ) : (
        <LiveText changesOnly style={[styles.caveat, { color: t.muted, paddingBottom: 16 }]}>
          {groups ? tm.noGroupToShareIn : mine.isLoadingError ? tg.loadFailed : tg.loadingMine}
        </LiveText>
      )}
    </Sheet>
  );
}

/** The three that ask before they write: delete and hide here, a report on its own page (src/report). */
export type Moderation = "delete" | "hide" | "flag";

/**
 * Confirm a delete or hide — the web's RemoveContentDialog. A moderator
 * removing somebody else's post may cite a rule (the author is told which, OSO-663).
 */
export function ModerationSheet({
  mode,
  post,
  t,
  onClose,
  onDone,
}: {
  mode: Exclude<Moderation, "flag">;
  post: CardPost;
  t: Theme;
  onClose: () => void;
  /** After the write landed: the card goes away. */
  onDone: (mode: Exclude<Moderation, "flag">) => void;
}) {
  const api = useApi();
  const tm = useT(m);
  const tc = useT(common);
  // The server says whether this removal reaches the author (OSO-672; web: `moderatingRemoval`): a post
  // whose author's account is gone arrives with `author: null`, as an anonymous one does, whose author IS told.
  const moderating = post.can.removalNotifiesAuthor;
  // A groupless event's post (OSO-1643): its hidden group has no rules to give and is never asked.
  const rules = useGroupRules(post.group.id, moderating && grouplessEventOf(post) === null);
  const [ruleId, setRuleId] = useState<number | null>(null);
  const [state, setState] = useState<"form" | "sending" | "error">("form");
  const qc = useQueryClient();

  const confirm = async () => {
    setState("sending");
    try {
      if (mode === "delete") await api.deletePost(post.id, ruleId);
      else await api.hidePost(post.id, ruleId);
      // The moderation lists (`adminKey`), the Skjult tab among them, gain or lose this row. Every
      // group's: a post in an event is listed in the queue of each group the event is shared in.
      qc.invalidateQueries({ queryKey: ["admin"] });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      onClose();
      onDone(mode);
    } catch {
      setState("error");
    }
  };

  const copy = tm.moderation(mode);
  const list = rules.data ?? [];
  return (
    <Sheet open onClose={onClose} maxHeightRatio={0.85}>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={[styles.title, { color: t.text }]} accessibilityRole="header">
          {copy.title}
        </Text>
        <Text style={{ color: t.muted, marginBottom: 8 }}>{copy.description}</Text>
        {moderating && (
          <Text style={{ color: t.muted, marginBottom: 8 }}>
            {tm.authorIsTold}{list.length > 0 || rules.isLoading ? tm.citeRule : ""}
          </Text>
        )}
        {moderating && rules.isLoading && <Loader fill={false} />}
        {moderating && list.length > 0 && (
          <>
            <Text style={[styles.label, { color: t.muted }]}>{tm.breaksRule}</Text>
            {list.map((r) => {
              const on = ruleId === r.id;
              return (
                <Pressable
                  key={r.id}
                  onPress={() => setRuleId(on ? null : r.id)}
                  style={[styles.choice, { borderColor: on ? t.primary : t.border, backgroundColor: on ? t.primaryMuted : "transparent" }]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                >
                  <Text style={[styles.choiceText, { color: t.text }]}>
                    {r.position}. {r.title}
                  </Text>
                  <Ionicons name={on ? "radio-button-on" : "radio-button-off"} size={20} color={on ? t.primary : t.subtle} />
                </Pressable>
              );
            })}
          </>
        )}
        {state === "error" && <LiveText style={{ color: t.danger, marginTop: 8 }}>{copy.error}</LiveText>}
        <Button
          label={state === "sending" ? copy.pending : copy.confirm}
          variant={mode === "hide" ? "primary" : "destructive"}
          onPress={confirm}
          busy={state === "sending"}
          style={styles.primary}
        />
        <Pressable onPress={onClose} style={styles.secondary} accessibilityRole="button">
          <Text style={{ color: t.muted, fontWeight: "500" }}>{tc.cancel}</Text>
        </Pressable>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  actions: { paddingBottom: 8 },
  action: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 20, minHeight: 52 },
  actionLabel: { fontSize: 17 },
  caveat: { fontSize: 13, paddingHorizontal: 20, paddingTop: 8 },
  body: { paddingHorizontal: 20, paddingBottom: 12 },
  title: { fontSize: 20, fontWeight: "700", marginBottom: 6 },
  label: { fontSize: 13, fontWeight: "600", marginTop: 8, marginBottom: 6 },
  choice: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, minHeight: 44, marginBottom: 6 },
  choiceText: { flex: 1, fontSize: 15 },
  primary: { marginTop: 16 },
  secondary: { height: 44, alignItems: "center", justifyContent: "center", marginTop: 4 },
});
