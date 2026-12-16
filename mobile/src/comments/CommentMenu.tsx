import * as Clipboard from "expo-clipboard";
import * as Haptics from "../ui/haptics";
import { useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { DrawerPressable } from "../ui/SheetRow";

import { Sheet } from "../ui/Sheet";
import { useTheme } from "../ui/theme";
import { commentText } from "../post/CommentRow";
import { filableFiles, useAddToDocuments } from "../post/AddToDocuments";
import type { CardComment, GroupSummary } from "../post/types";
import { useOpenReport } from "../report/openReport";
import { Ionicons } from "../ui/icons";
import { Text } from "../ui/Text";
import { useT } from "../i18n";
import m from "../i18n/messages/post";
import common from "../i18n/messages/common";
import bookmarkMessages from "../i18n/messages/bookmarks";
import { useSetBookmarked } from "../post/hooks";
import { useThreadWrites } from "./hooks";
import { commentMenu, type MenuKey } from "./menu";
import { reportable } from "../report/routes";

/**
 * A comment's ⋮ menu, on the post screen, in a card's comment
 * preview (OSO-1134) and on Gemte (OSO-2354): Gem kommentar, Kopiér and Slet happen where it was opened, Anmeld on
 * its own page (`openReport`); Redigér is the caller's (`onEdit`), as it needs the post screen's comment box.
 * `open` is for the row's ⋮ (`onMore`); `sheets` goes in the caller's tree.
 */
export function useCommentMenu<C extends CardComment>({ postId, group, onEdit }: { postId: number; group: GroupSummary | undefined; onEdit: (c: C) => void }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const writes = useThreadWrites(postId, null);
  const openReport = useOpenReport();
  const [menuFor, setMenuFor] = useState<C | null | undefined>(undefined);
  const tb = useT(bookmarkMessages);
  const setBookmarked = useSetBookmarked();
  const label: Record<MenuKey, string> = { bookmark: tb.saveComment, unbookmark: tb.unsave, edit: tc.edit, addToDocuments: tm.menu("addToDocuments"), delete: tc.delete, copy: tc.copy, flag: tc.report };
  // OSO-1255: a comment's files go to the documents from here, as a post's do from its "…".
  const [filed, setFiled] = useState<number[]>([]);
  const filing = useAddToDocuments(group?.slug ?? "", (id) => setFiled((ids) => [...ids, id]));
  const filable = (c: CardComment) =>
    group && c.can.addToDocuments ? filableFiles(c.attachments, [...filed, ...filing.pending]) : [];

  // One pick per opening: a fast double tap lands twice before the sheet shuts (two Slet confirmations).
  const picked = useRef(false);
  const pick = (key: MenuKey) => {
    if (picked.current || !menuFor) return;
    picked.current = true;
    const c = menuFor;
    setMenuFor(null);
    if (key === "bookmark" || key === "unbookmark") setBookmarked(c.id, key === "bookmark", "comment");
    else if (key === "edit") onEdit(c);
    else if (key === "addToDocuments") filing.start(filable(c));
    else if (key === "copy") {
      Clipboard.setStringAsync(commentText(c)).catch(() => {});
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else if (key === "flag") {
      // The group only for its rules (the group's route): not a groupless event's hidden one (OSO-1643).
      openReport({ kind: "comment", id: c.id, groupId: c.can.flag ? group?.id : undefined });
    } else
      Alert.alert(tm.deleteCommentTitle, tm.deleteCommentBody, [
        { text: tc.cancel, style: "cancel" },
        { text: tc.delete, style: "destructive", onPress: () => writes.remove(c).catch(() => Alert.alert(tm.deleteCommentFailed)) },
      ]);
  };

  const sheets = (
    <>
      {/* Mounted at the first tap on a ⋮, as PostCard's sheets: a card in a list carries no idle one. */}
      {menuFor !== undefined && (
        <Sheet open={!!menuFor} onClose={() => setMenuFor(null)}>
          <View style={{ paddingBottom: 8 }}>
            {(menuFor ? commentMenu(menuFor, filable(menuFor).length > 0, reportable(menuFor.id, menuFor.can)) : []).map((a) => (
              <DrawerPressable key={a.key} onPress={() => pick(a.key)} style={({ pressed }) => [styles.action, pressed && { backgroundColor: t.surface }]} accessibilityRole="button">
                <Ionicons name={a.icon} size={22} color={a.destructive ? t.danger : t.text} />
                <Text style={{ fontSize: 17, color: a.destructive ? t.danger : t.text }}>{label[a.key]}</Text>
              </DrawerPressable>
            ))}
          </View>
        </Sheet>
      )}
      {filing.sheet}
    </>
  );

  // A placeholder (negative id) or a deleted comment has nothing to act on.
  const open = (c: C) =>
    c.id > 0 && c.state !== "removed"
      ? () => {
          picked.current = false;
          setMenuFor(c);
        }
      : undefined;
  return { open, sheets };
}

const styles = StyleSheet.create({
  action: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 20, minHeight: 52 },
});
