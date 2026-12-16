import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { memberCountLabel } from "../../../next-app/lib/counts";
import { Avatar } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { useShell } from "../shell/Shell";
import { Text } from "../ui/Text";
import type { Membership } from "./api";
import { groupKey } from "./hooks";
import { PageFooter, useDebounced, useRefresh, type TabProps, TabList } from "./ui";
import { Chip, type ChipTone } from "../ui/Chip";
import { Empty } from "../ui/Empty";
import { SearchField } from "../ui/SearchField";
import { useLocale, useT } from "../i18n";
import messages from "../i18n/messages/group";
import adminMembers from "../i18n/messages/adminMembers";
import suspension from "../../../next-app/lib/i18n/messages/suspension";
import { formatDate } from "../../../next-app/lib/dates";
import postMessages from "../i18n/messages/post";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import { PendingRequests, pendingRequestsKey } from "../admin/RequestsScreen";
import { usePageColor } from "../shell/sides";
import { NameBadge } from "../profile/MitidBadge";
import verifiedName from "../i18n/messages/verifiedName";

function roleTone(role: Membership["role"]): ChipTone {
  if (role === "admin") return "primary";
  if (role === "moderator") return "warn";
  return "plain";
}

/**
 * MEDLEMMER (next-app/components/MemberGrid.tsx): search (250 ms), every
 * member with their role, "AI" on the group's bot, and — on a row that is a
 * parent group's admin reaching this sub-group through it — the parent as an
 * affiliation chip. The count is the group document's, as on the web.
 * Admin actions live in admin (spec 2026-09-25 §2.7), not here, apart from
 * answering who asked to join: those wait on top for whoever may answer
 * (OSO-1252), as on the web.
 */
export function MembersTab({ group, header, refreshGroup }: TabProps) {
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const locale = useLocale();
  const tm = useT(messages);
  const ts = useT(suspension);
  // The role pill says "Admin", as the admin screens do (not the header's "Administrator").
  const tr = useT(adminMembers);
  const tp = useT(postMessages);
  const tn = useT(verifiedName);
  const api = useApi();
  const { openPath } = useShell();
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 250);
  const query = useInfiniteQuery({
    queryKey: [...groupKey(group.slug), "members", q],
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.members(group.slug, { q: q || undefined, cursor: pageParam || undefined });
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    placeholderData: (previous) => previous,
  });
  const rows = query.data?.pages.flatMap((p) => p.rows) ?? [];
  /**
   * THE GROUP'S BOT, IN A SPOT OF ITS OWN (drizzle/0104), as on the web. Not
   * one of the members the list and the count count, but it posts and answers
   * here. Not while searching: the search asks about people.
   */
  const botQuery = useQuery({
    queryKey: [...groupKey(group.slug), "members", "bot"],
    queryFn: async () => (await api.groupBotMember(group.slug)).data?.[0] ?? null,
  });
  const bot = q ? null : (botQuery.data ?? null);
  const qc = useQueryClient();
  const refreshControl = useRefresh(query.refetch, refreshGroup, () =>
    qc.invalidateQueries({ queryKey: pendingRequestsKey(group.slug) }),
  );
  // Nothing for a second, then the loader; the rows fade in when they come.
  const gate = useLoadGate(!query.isLoading);
  // `pendingCounts` is null for anyone who may not answer requests: the server's say.
  const requests = group.can.moderate ? (group.pendingCounts?.requests ?? 0) : 0;

  return (
    <TabList
      style={{ backgroundColor: t.bg }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      data={gate.show ? rows : []}
      keyExtractor={(m) => String(m.user.id)}
      ListHeaderComponent={
        <>
          {header}
          {requests > 0 && <PendingRequests slug={group.slug} count={requests} />}
          <SearchField value={search} onChangeText={setSearch} placeholder={tm.searchMembers} />
          {bot && (
            <View style={[styles.botSpot, { backgroundColor: t.surface }]}>
              <Text accessibilityRole="header" style={[styles.botHeading, { color: t.subtle }]}>
                {tm.theGroupsBot}
              </Text>
              <Pressable
                onPress={() => openPath(`/profil/${bot.user.id}`)}
                accessibilityRole="link"
                accessibilityLabel={[bot.user.name, tm.aiBot].filter(Boolean).join(", ")}
                style={({ pressed }) => [styles.botRow, pressed && { opacity: 0.6 }]}
              >
                <Avatar user={bot.user} size={44} />
                <View style={styles.nameLine}>
                  <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, fontWeight: "500", flexShrink: 1 }}>
                    {bot.user.name}
                  </Text>
                  <Chip label="AI" tone="primary" /* i18n-ignore: same in both */ />
                </View>
              </Pressable>
            </View>
          )}
          {/* With a bot, the members get a heading of their own: else the list sat under
              the bot's (WCAG 1.3.1). With none, the list needs none (Thea, 2026-11-27). */}
          {bot && (
            <Text accessibilityRole="header" style={[styles.botHeading, styles.membersHeading, { color: t.subtle }]}>
              {tm.membersHeading}
            </Text>
          )}
        </>
      }
      renderItem={({ item: m }) => {
        // OSO-1105: sent to moderators and the member themselves only, as on the web.
        const suspended = m.suspendedUntil ? ts.suspendedUntilShort(formatDate(m.suspendedUntil, locale)) : null;
        return (
          <Arrive fade={gate.fade}>
          <Pressable
            onPress={() => openPath(`/profil/${m.user.id}`)}
            accessibilityRole="link"
            accessibilityLabel={[m.user.name, m.user.nameVerified && tn.badge, tr.role(m.role), m.user.isBot && tm.aiBot, m.isInherited && m.inheritedFrom && tp.parentGroupAdmin(m.inheritedFrom.name), suspended].filter(Boolean).join(", ")}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}
          >
            <Avatar user={m.user} size={44} />
            <View style={styles.who}>
              <View style={styles.nameLine}>
                <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, fontWeight: "500", flexShrink: 1 }}>
                  {m.user.name}
                </Text>
                {m.user.nameVerified && <NameBadge size={16} />}
                {m.user.isBot && <Chip label="AI" tone="primary" /> /* i18n-ignore: same in both */}
              </View>
              {suspended && <Chip label={suspended} tone="warn" />}
              {/* D6: the nearest ancestor this admin runs, as the server names it (null: one the reader may not see). */}
              {m.isInherited && m.inheritedFrom && <Chip label={m.inheritedFrom.name} icon="checkmark" tone="green" />}
            </View>
            <Chip label={tr.role(m.role)} tone={roleTone(m.role)} />
          </Pressable>
          </Arrive>
        );
      }}
      ItemSeparatorComponent={RowSeparator}
      ListEmptyComponent={
        !gate.show ? <Loader /> : query.isError ? null : <Empty title={q ? tm.noMembersNamed(q) : tm.noMembers} />
      }
      ListFooterComponent={
        <PageFooter loading={query.isFetchingNextPage} failed={query.isError} onRetry={() => query.refetch()}>
          {query.isLoading ? null : <Text style={[styles.total, { color: t.subtle }]}>{tm.membersTotal(memberCountLabel(group.memberCount, locale), group.memberCount)}</Text>}
        </PageFooter>
      }
      onEndReached={() => query.hasNextPage && !query.isFetchingNextPage && query.fetchNextPage()}
      onEndReachedThreshold={1}
      refreshControl={refreshControl}
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: CARD_INSET + GUTTER, paddingVertical: 10, minHeight: 60 },
  who: { flex: 1, gap: 4 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: CARD_INSET + GUTTER + 56 },
  pad: { paddingVertical: 32 },
  // Its words and picture in line with the members' below: the tint reaches out past them.
  botSpot: { marginHorizontal: CARD_INSET + GUTTER - 12, marginBottom: 8, borderRadius: 12, paddingHorizontal: 12, paddingTop: 10 },
  membersHeading: { paddingHorizontal: CARD_INSET + GUTTER, paddingTop: 8 },
  botHeading: { fontSize: 13, fontWeight: "500" },
  botRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
  total: { fontSize: 13, fontWeight: "400", textAlign: "center", paddingVertical: 20 },
});

// A component of its own, not an arrow in the list's props: a new arrow each
// render is a new component, and the list rebuilt every gap on every render
// (seen switching group tabs, 2026-10-07).
function RowSeparator() {
  const t = useTheme();
  return <View style={[styles.sep, { backgroundColor: t.border }]} />;
}
