import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { formatDocumentDate, formatFileSize } from "../../../next-app/lib/documents";
import { THETA_URL } from "../config";
import { mediaUrl } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { ActionSheet } from "../group/ActionSheet";
import { share } from "../group/GroupHeader";
import { groupKey } from "../group/hooks";
import { PageFooter, useDebounced, useOnReturn, useRefresh, type TabProps, TabList } from "../group/ui";
import { Empty } from "../ui/Empty";
import { SearchField } from "../ui/SearchField";
import { useShell } from "../shell/Shell";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, NavRow } from "../ui/List";
import { Text } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { translate, useLocale, useT, type Locale } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/documents";
import type { ThetaDocument } from "./api";
import { ExtensionBadge } from "./DocumentBadge";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Ionicons } from "../ui/icons";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import { usePageColor } from "../shell/sides";

/**
 * The web's `accept=".pdf,.doc,.docx,.odt,.ods,.odp,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.zip"`,
 * as the picker's MIME types. Android matches the provider's own label, so the
 * aliases some label CSV and Windows-made zips with are listed too, or those
 * files show up greyed out; iOS drops what it cannot map.
 */
const DOCUMENT_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/csv",
  "text/comma-separated-values",
  "text/plain",
  "application/zip",
  "application/x-zip-compressed",
];

/** "240 KB · 3. sep. 2026 · Anna Holm" (+ the folder, where the list mixes folders). */
export function documentMeta(doc: Pick<ThetaDocument, "filesize" | "createdAt" | "uploadedBy" | "folder">, withFolder: boolean, locale: Locale): string {
  return [formatFileSize(doc.filesize, locale), formatDocumentDate(doc.createdAt, locale), doc.uploadedBy?.name ?? translate(m, locale).unknown, withFolder && doc.folder?.name]
    .filter(Boolean)
    .join(" · ");
}

/** The file itself: the signed URL in the in-app browser, whose viewer previews a PDF. */
export const openDocument = (url: string) => WebBrowser.openBrowserAsync(mediaUrl(url)!).catch(() => {});

/** The document's own page — a lasting link, unlike the signed file URL. */
export const shareDocumentLink = (slug: string, id: number) => share(`${THETA_URL}/grupper/${encodeURIComponent(slug)}/dokumenter/${id}`);

/**
 * DOKUMENTER (next-app/app/grupper/[slug]/dokumenter/page.tsx): folders first
 * at the root, then the loose files; a search looks in every folder. A row
 * opens the document's own page (DocumentScreen), as the web's does; "…" or a
 * long press offers Åbn filen, Del link and Slet. Upload files
 * into the open folder. Folder management and rename/move/replace stay on the
 * web behind "Administrer på nettet" (divergence 50).
 */
export function DocumentsTab({ group, header, refreshGroup }: TabProps) {
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const api = useApi();
  const qc = useQueryClient();
  const { openWeb, openPath } = useShell();
  const tm = useT(m);
  const tc = useT(common);
  const locale = useLocale();
  const { confirm, sayFailed } = useConfirm();
  const slug = group.slug;
  const [pickedFolder, setPickedFolder] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState<ThetaDocument | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const term = useDebounced(search.trim(), 300);

  const folders = useQuery({ queryKey: [...groupKey(slug), "documentFolders"], queryFn: async () => (await api.documentFolders(slug)).data ?? [] });
  const allFolders = folders.data ?? [];
  // The open folder, looked up rather than held: one deleted on the web (via
  // "Administrer på nettet") drops you back to the root instead of leaving
  // you — and your uploads — in a folder that is gone.
  // Kept simple: a folder past the list's first page reads as deleted (back to the root); rare, and the root is a safe place.
  const openFolder = allFolders.find((f) => f.id === pickedFolder);
  const folderId = folders.data && !openFolder ? null : pickedFolder;
  // A search looks everywhere; `undefined` is "no folder filter", `null` the loose files.
  const folderFilter = term ? undefined : folderId;
  const docs = useInfiniteQuery({
    queryKey: [...groupKey(slug), "documents", term, folderFilter === undefined ? "all" : folderFilter],
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.documents(slug, { q: term || undefined, folderId: folderFilter, cursor: pageParam || undefined });
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    placeholderData: (previous) => previous,
  });
  const rows = docs.data?.pages.flatMap((p) => p.rows) ?? [];
  // Nothing for a second, then the loader; the rows fade in when they come.
  const gate = useLoadGate(!docs.isLoading);
  const showFolders = !term && folderId === null && allFolders.length > 0;

  const changed = () => {
    void qc.invalidateQueries({ queryKey: [...groupKey(slug), "documents"] });
    void qc.invalidateQueries({ queryKey: [...groupKey(slug), "documentFolders"] });
    void refreshGroup(); // documentCount decides whether the tab shows
  };
  // Back from "Administrer på nettet": folders and files may have moved.
  useOnReturn(changed);
  const refreshControl = useRefresh(docs.refetch, folders.refetch, refreshGroup);

  const upload = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: DOCUMENT_TYPES, multiple: true, copyToCacheDirectory: true }).catch(() => null);
    if (!res || res.canceled) return;
    setUploading(true);
    setUploadFailed(false);
    try {
      for (const a of res.assets) {
        const up = await api.uploadFile({ uri: a.uri, name: a.name, type: a.mimeType ?? "application/octet-stream" }, { type: "document", groupId: group.id });
        // Uploading while standing in a folder files it there (the web's rule).
        await api.createDocument(slug, { uploadId: up.id, title: a.name, folderId });
      }
    } catch {
      setUploadFailed(true);
    } finally {
      setUploading(false);
      changed();
    }
  };

  const remove = (doc: ThetaDocument) =>
    confirm(tm.deleteTitle, tm.deleteBody(doc.title), tc.delete, async () => {
      try {
        await api.deleteDocument(doc.id);
        changed();
      } catch {
        sayFailed(tm.deleteFailed);
      }
    });

  const top = (
    <>
      {header}
      {openFolder && !term && (
        <Pressable onPress={() => setPickedFolder(null)} accessibilityRole="button" accessibilityLabel={tm.inFolderA11y(openFolder.name)} style={styles.crumb}>
          <Ionicons name="chevron-back" size={16} color={t.primary} />
          <Text style={{ color: t.primary, fontSize: 15, fontWeight: "500" }}>{tm.allDocuments}</Text>
          <Text style={{ color: t.subtle, fontSize: 15 }}>/</Text>
          <Ionicons name="folder-outline" size={16} color={t.text} />
          <Text numberOfLines={1} style={{ color: t.text, fontSize: 15, fontWeight: "600", flexShrink: 1 }}>
            {openFolder.name}
          </Text>
        </Pressable>
      )}
      <SearchField value={search} onChangeText={setSearch} placeholder={tm.searchPlaceholder} />
      {group.can.uploadDocument && (
        <ButtonRow icon="cloud-upload-outline" label={uploading ? tm.uploading : openFolder ? tm.uploadTo(openFolder.name) : tm.uploadDocument} busy={uploading} onPress={upload} />
      )}
      {uploadFailed && (
        <LiveText style={[styles.error, { color: t.danger }]}>
          {tm.uploadFailed}
        </LiveText>
      )}
      {group.can.moderate && (
        <NavRow
          icon="folder-open-outline"
          label={tm.manageOnWeb}
          hint={tm.manageOnWebHint}
          external
          onPress={() => openWeb(`/grupper/${encodeURIComponent(slug)}/dokumenter`)}
        />
      )}
      {showFolders &&
        allFolders.map((f) => (
          <Pressable
            key={f.id}
            onPress={() => setPickedFolder(f.id)}
            accessibilityRole="button"
            accessibilityLabel={tm.folderA11y(f.name, tm.fileCount(f.documentCount))}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}
          >
            <View style={[styles.folder, { backgroundColor: t.surface }]}>
              <Ionicons name="folder" size={22} color={t.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, fontWeight: "500" }}>
                {f.name}
              </Text>
              <Text style={{ color: t.muted, fontSize: 13, fontWeight: "400" }}>
                {tm.fileCount(f.documentCount)}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={t.subtle} />
          </Pressable>
        ))}
      {showFolders && <View style={[styles.rule, { backgroundColor: t.surface }]} />}
    </>
  );

  return (
    <>
      <TabList
        style={{ backgroundColor: t.bg }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        data={gate.show ? rows : []}
        keyExtractor={(d) => String(d.id)}
        ListHeaderComponent={top}
        renderItem={({ item: d }) => (
          <Arrive fade={gate.fade}>
          <Pressable
            onPress={() => openPath(`/grupper/${encodeURIComponent(slug)}/dokumenter/${d.id}`)}
            onLongPress={() => setMenu(d)}
            accessibilityRole="button"
            accessibilityLabel={`${d.title}, ${documentMeta(d, !!term, locale)}`}
            accessibilityHint={tm.opensDocumentPage}
            accessibilityActions={[{ name: "menu", label: tm.moreOptions }]}
            onAccessibilityAction={() => setMenu(d)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}
          >
            <ExtensionBadge extension={d.extension} />
            <View style={{ flex: 1 }}>
              <Text numberOfLines={2} style={{ color: t.text, fontSize: 16, fontWeight: "500" }}>
                {d.title}
              </Text>
              <Text numberOfLines={1} style={{ color: t.muted, fontSize: 13, fontWeight: "400" }}>
                {documentMeta(d, !!term, locale)}
              </Text>
            </View>
            <Pressable onPress={() => setMenu(d)} hitSlop={4} style={styles.more} accessibilityRole="button" accessibilityLabel={tm.moreOptionsFor(d.title)}>
              <Ionicons name="ellipsis-horizontal" size={20} color={t.muted} />
            </Pressable>
          </Pressable>
          </Arrive>
        )}
        ListEmptyComponent={
          !gate.show ? (
            <Loader />
          ) : docs.isError ? null : (
            <Empty
              icon="document-outline"
              title={term ? tm.noSearchMatch : folderId !== null ? tm.emptyFolder : showFolders ? tm.noLooseFiles : tm.noDocumentsYet}
              text={!term && folderId === null && !showFolders && group.can.uploadDocument ? tm.uploadFirst : undefined}
            />
          )
        }
        ListFooterComponent={<PageFooter loading={docs.isFetchingNextPage} failed={docs.isError} onRetry={() => docs.refetch()} />}
        onEndReached={() => docs.hasNextPage && !docs.isFetchingNextPage && docs.fetchNextPage()}
        onEndReachedThreshold={1}
        refreshControl={refreshControl}
      />
      <ActionSheet
        open={!!menu}
        onClose={() => setMenu(null)}
        title={menu?.title}
        actions={
          menu
            ? [
                { label: tm.openFile, icon: "open-outline", onPress: () => void openDocument(menu.url) },
                { label: tm.shareLink, icon: "share-outline", onPress: () => void shareDocumentLink(slug, menu.id) },
                ...(menu.can.delete ? [{ label: tc.delete, icon: "trash-outline" as const, destructive: true, onPress: () => remove(menu) }] : []),
              ]
            : []
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  crumb: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: CARD_INSET + GUTTER, minHeight: 44 },
  error: { fontSize: 14, fontWeight: "400", paddingHorizontal: CARD_INSET + GUTTER, paddingBottom: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: CARD_INSET + GUTTER, paddingRight: 8, paddingVertical: 8, minHeight: 60 },
  folder: { width: 40, height: 40, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  more: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  rule: { height: 8, marginVertical: 4 },
});
