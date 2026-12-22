import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Avatar } from "../ui/Avatar";
import { useApi, useConversations } from "./hooks";
import { ApiError } from "./transport";
import { serverMessage } from "../comments/hooks";
import { useTheme } from "../ui/theme";
import type { UserSearchResult, UserSummary } from "./types";
import { useDebounced } from "../group/ui";
import { Text, TextInput } from "../ui/Text";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/dm";
import rowMessages from "../../../next-app/lib/i18n/messages/cSearch";
import verifiedName from "../i18n/messages/verifiedName";
import contactMessages from "../i18n/messages/contacts";
import { recentPeople } from "../../../next-app/lib/recentPeople";
import { contactsFirst, matchPeople } from "../../../next-app/lib/peopleMatch";
import { narrowTo, useContactRows } from "../contacts/book";
import { BadgeCheckIcon, Ionicons } from "../ui/icons";

/*
 * The participant picker's two halves (the web's app/beskeder/ParticipantPicker):
 * the search over everyone the reader may write to (`GET /users?messageableBy=me`
 * — the shared-group scope itself), the chip field and a person's row. "Ny
 * besked", "Tilføj deltagere" and a group's Invitationer pick people with them.
 */

/** The server's cap on one conversation, the sender included (`MAX_PARTICIPANTS`, backend/src/data/dms.ts). */
export const MAX_PARTICIPANTS = 100;

/** Why a people search failed, as the person can act on it (OSO-1172) — the web's `SearchFailure`. */
export type SearchFailure = "offline" | "signedOut" | "noAccess" | "theta" | { said: string };

/**
 * No answer at all is the connection (`apiFetch` says status 0 when the
 * request never got one); 401 signed out; 403/404 for a group, no longer in
 * it; anything else — a 5xx, or our own code throwing — Theta's.
 */
function failureOf(error: unknown, inGroup: string | undefined): SearchFailure {
  if (!(error instanceof ApiError)) return "theta";
  if (error.status === 0) return "offline";
  // Its own sentence: the day's allowance of people, or too many requests.
  const said = error.status === 429 && serverMessage(error, "");
  if (said) return { said };
  if (error.status === 401) return "signedOut";
  if (inGroup && (error.status === 403 || error.status === 404)) return "noAccess";
  return "theta";
}

/** As the web's search: a refusal says the same again, and the person is waiting. */
const retrySearch = (n: number, e: unknown) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2;

/**
 * `query` as typed; the search runs on it debounced. `inGroup` (a slug) narrows it to that group's members.
 * A typed name finds anybody the reader may write to, shared groups first (OSO-1576); `sharedGroupsOnly`
 * keeps it to shared groups — a group invitation by name, which refuses anybody else. `notInGroup` (a slug)
 * leaves that group's members out: its own invitation offers nobody already in it (OSO-2343).
 * `invitableToEvent` (an event's id) keeps it to whom that event's "Inviter personer" would add (OSO-2342).
 *
 * YOUR CONTACTS AT ONCE (OSO-2363, Kontakter R15). At every keystroke the
 * contact book (src/contacts/book.ts) is matched on the phone, by the matcher
 * the server uses too (next-app/lib/peopleMatch.ts), and the contacts found
 * are `results` straight away; the server's answer fills in below them,
 * nobody twice (`contactsFirst`). Until it answers, the last answer stays
 * under them, narrowed to what is typed now: the server and the phone match
 * alike, so those rows still match, and the list does not empty and refill
 * at each letter. A scope with rules of its own (a group's members, a group's
 * or an event's invitation) shows only contacts its answers have offered
 * (`offeredIn`), and any list drops a contact a certain answer to what is
 * typed now leaves out (`contactsFirst`).
 *
 * `typed`: something is typed, so `results` is the list to draw. `answered`:
 * the server has answered what is typed now, and only then may "nobody" be
 * said (OSO-1172).
 */
export function useRecipientSearch(query: string, inGroup?: string, includeSelf = false, sharedGroupsOnly = false, notInGroup?: string, invitableToEvent?: number) {
  const api = useApi();
  const typed = query.trim();
  const debounced = useDebounced(typed, 220);
  const scope = [inGroup ?? "", includeSelf, sharedGroupsOnly, notInGroup ?? "", invitableToEvent ?? 0] as const;
  const scopeKey = scope.join("|");
  const { data: answer, error, isFetching, isError, isPaused } = useQuery({
    queryKey: ["dm", "recipients", debounced, ...scope],
    queryFn: async () => {
      const r = await api.searchRecipients(debounced, inGroup, includeSelf, sharedGroupsOnly, notInGroup, invitableToEvent);
      return { term: debounced, scope: scopeKey, items: r.data, hasMore: !!r.page?.hasMore };
    },
    enabled: debounced.length > 0,
    retry: retrySearch,
    // The last answer, while the next is on its way: narrowed below, not dropped.
    placeholderData: (prev) => prev,
  });
  // Never another scope's answer: a group's members are not an invitation's.
  const data = answer?.scope === scopeKey ? answer : undefined;
  const qc = useQueryClient();
  const contacts = useContactRows(typed.length > 0);
  const answered = !!typed && data?.term === typed;
  const restricted = !!(inGroup || sharedGroupsOnly || notInGroup || invitableToEvent);
  const remote = !typed || !data ? undefined : answered ? data.items : narrowTo(data.items, typed);
  // A scope with rules of its own shows only the contacts its answers have offered (read at each render).
  const confirmed = restricted ? offeredIn(qc, { inGroup: inGroup ?? "", includeSelf, sharedGroupsOnly, notInGroup: notInGroup ?? "", invitableToEvent: invitableToEvent ?? 0 }) : undefined;
  const results = !typed
    ? []
    : contactsFirst(matchPeople(contacts, typed), remote, {
        // Only an answer to what is typed now can say a contact is not offered.
        current: answered,
        hasMore: data?.hasMore,
        confirmed,
        isContact: (u) => u.isContact,
      });
  /** Why the search failed, or cannot go out (offline) — never "nobody" (OSO-1172). */
  const failed: SearchFailure | null =
    typed === debounced && !!typed && !answered && ((isError && !isFetching) || isPaused)
      ? isPaused
        ? "offline"
        : failureOf(error, inGroup ?? notInGroup)
      : null;
  // `hasMore`: the server stops at 20 people, so the list says to type more (`TypeMore`).
  return { typed, debounced, results, answered, hasMore: answered && !!data?.hasMore, isFetching, failed };
}

/**
 * KONTAKTER FOR AN EMPTY FIELD (OSO-2341, D9): the reader's contacts, from
 * the search with no term (`GET /users?messageableBy=me` lists them first,
 * `isContact` on each), the rest of that answer (shared-group people) left
 * out. `sharedGroupsOnly` and `notInGroup`: a group invitation's scope, `invitableToEvent` an
 * event's, as `useRecipientSearch`.
 * Read again by a contact write, which invalidates `["dm", "recipients"]`,
 * and by a sent invitation; otherwise kept a minute.
 *
 * At once from the contact book (OSO-2363), A-Å, until that answer comes:
 * then as the answer has them, in the book's order, without those it left
 * out (it lists every contact it would offer, so one missing from it is not
 * offered: deactivated, suspended, outside the scope). A scope with rules of
 * its own never shows a contact none of its answers offered (`offeredIn`).
 */
export function useContactSuggestions(enabled: boolean, sharedGroupsOnly = false, notInGroup?: string, invitableToEvent?: number): UserSearchResult[] {
  const api = useApi();
  const { data } = useQuery({
    queryKey: ["dm", "recipients", null, sharedGroupsOnly, notInGroup ?? "", invitableToEvent ?? 0],
    queryFn: async () => {
      const r = await api.searchRecipients("", undefined, false, sharedGroupsOnly, notInGroup, invitableToEvent);
      return { items: r.data, hasMore: !!r.page?.hasMore };
    },
    enabled,
    staleTime: 60_000,
    retry: retrySearch,
  });
  const book = useContactRows(enabled);
  const qc = useQueryClient();
  const restricted = !!(sharedGroupsOnly || notInGroup || invitableToEvent);
  // The answer with no term lists every contact it would offer: complete, so it drops the rest.
  return contactsFirst(book, data?.items.filter((u) => u.isContact), {
    current: data !== undefined,
    // Cut off among the contacts, it cannot say who is missing; past them (a non-contact in it), it can.
    hasMore: !!data?.hasMore && data.items.every((u) => u.isContact),
    confirmed: restricted
      ? offeredIn(qc, { inGroup: "", includeSelf: false, sharedGroupsOnly, notInGroup: notInGroup ?? "", invitableToEvent: invitableToEvent ?? 0 })
      : undefined,
    isContact: (u) => u.isContact,
  });
}

/**
 * WHOM THIS SCOPE'S ANSWERS HAVE OFFERED, of any term (OSO-2363): the only
 * contacts a list with rules of its own (a group's members, a group's or an
 * event's invitation) may show before, or without, its answer to what is
 * typed. A tap there sends at once, and an event's invitation drops somebody
 * it would refuse without a word. Both keys of `["dm", "recipients"]`: a
 * search's (`useRecipientSearch`) and the list with nothing typed
 * (`useContactSuggestions`, which has no group and never the reader).
 */
function offeredIn(
  qc: ReturnType<typeof useQueryClient>,
  scope: { inGroup: string; includeSelf: boolean; sharedGroupsOnly: boolean; notInGroup: string; invitableToEvent: number },
): Set<number> {
  const parts = [scope.inGroup, scope.includeSelf, scope.sharedGroupsOnly, scope.notInGroup, scope.invitableToEvent];
  const ids = new Set<number>();
  for (const [key, data] of qc.getQueriesData<unknown>({ queryKey: ["dm", "recipients"] })) {
    const rows =
      key.length === 3 + parts.length && typeof key[2] === "string" && parts.every((p, i) => key[3 + i] === p)
        ? (data as { items?: UserSummary[] } | undefined)?.items
        : key.length === 6 && key[2] === null && scope.inGroup === "" && !scope.includeSelf && parts.slice(2).every((p, i) => key[3 + i] === p)
          ? (data as { items?: UserSummary[] } | undefined)?.items
          : undefined;
    for (const u of rows ?? []) ids.add(u.id);
  }
  return ids;
}

/**
 * Of `users`, those a first message reaches as a request (OSO-1576): no prior
 * contact with the reader. Also who an add by the reader seats as a request,
 * since the adder's contact decides that (OSO-1630). One `GET /users/{id}/messaging` each, under the 1:1 lookup's own
 * key (`["dm", "messaging", id]`, NewConversationScreen), so the two warm each
 * other; named only once each has answered. The web's `useUsersMessaging`.
 */
export function useRequestedOf(users: readonly UserSummary[]): UserSummary[] {
  const api = useApi();
  const answers = useQueries({
    queries: users.map((u) => ({
      queryKey: ["dm", "messaging", u.id],
      queryFn: async () => (await api.messaging(u.id)).data,
    })),
  });
  return users.filter((_, i) => answers[i]?.data?.firstMessageIsRequest === true);
}

/**
 * Every member of a group the reader may write to, in one page of ≤ 100
 * (`hasMore` past that) — what "Vælg alle" picks from (OSO-890, OSO-917).
 * Leaves out the reader and every deleted, deactivated or staged account.
 * Kept ten minutes: they count against the day's allowance of people.
 */
export function useGroupRecipientsQuery(slug: string | undefined) {
  const api = useApi();
  return useQuery({ ...groupRecipients(api, slug), enabled: !!slug, staleTime: 10 * 60_000, retry: retrySearch });
}

/** The same, read when it is asked for (a press), and at most a minute old. Rejects as the query does. */
export function useReadGroupRecipients() {
  const api = useApi();
  const qc = useQueryClient();
  return (slug: string) => qc.fetchQuery({ ...groupRecipients(api, slug), staleTime: 60_000 });
}

const groupRecipients = (api: ReturnType<typeof useApi>, slug: string | undefined) => ({
  queryKey: ["dm", "recipients", "", slug],
  queryFn: async () => {
    const r = await api.searchRecipients("", slug);
    return { items: r.data, hasMore: !!r.page?.hasMore };
  },
});

/** Under a full list of matches: the person may be further down than the server shows. */
export function TypeMore() {
  const t = useTheme();
  return <Text style={{ textAlign: "center", padding: 16, fontSize: 14, lineHeight: 20, color: t.muted }}>{useT(rowMessages).peopleTypeMore}</Text>;
}

/**
 * People you have 1:1 threads with, most recent first: the likely next message
 * (Ny besked's "Seneste"). Your notes to yourself count as one, in their own
 * place, when `offerSelf`.
 */
export function useRecentPeople(offerSelf: boolean): UserSummary[] {
  // Subscribed, not read once: the sheet mounts with the inbox, before a cold
  // start's list has arrived. Not focused, so it adds no poll of its own.
  const { data: convs } = useConversations(false);
  return useMemo(() => (convs ? recentPeople(convs, offerSelf) : []), [convs, offerSelf]);
}

/**
 * The "Til:" field: picks as chips (tap one to drop it), then the search
 * input; Backspace in an empty input drops the last chip. `onAdd` puts a "+"
 * after the chips (Ny besked, once it has settled on one person). `search`
 * makes it a plain search field for a picker that is not a message's, with
 * no "Til:" (an event's "Inviter personer").
 */
export function RecipientField({
  picked,
  onUnpick,
  query,
  onQuery,
  inputRef,
  autoFocus,
  onAdd,
  selfId,
  search,
}: {
  picked: UserSummary[];
  onUnpick: (u: UserSummary) => void;
  query: string;
  onQuery: (q: string) => void;
  inputRef: React.RefObject<TextInput | null>;
  autoFocus?: boolean;
  onAdd?: () => void;
  /** The reader: their chip reads "<name> (dig)". */
  selfId?: number;
  /** No "Til:": the field is named `label`, with `placeholder` in it. */
  search?: { label: string; placeholder: string };
}) {
  const t = useTheme();
  const tc = useT(common);
  const tm = useT(m);
  return (
    <View style={[styles.to, { borderBottomColor: t.border }]}>
      {!search && <Text style={[styles.toLabel, { color: t.muted }]}>{tm.to}</Text>}
      <View style={styles.chips}>
        {picked.map((u) => (
          <Pressable key={u.id} onPress={() => onUnpick(u)} accessibilityRole="button" style={[styles.chip, { backgroundColor: t.primaryMuted }]} accessibilityLabel={tc.remove(personLabel(u, selfId, tm, tc))}>
            <Text style={{ color: t.primary, fontWeight: "600" }}>{personLabel(u, selfId, tm, tc)}</Text>
            {/* A mark, not a button: the chip itself is the button that takes them out. */}
            {u.nameVerified && <BadgeCheckIcon size={13} color={t.blue} />}
            <Ionicons name="close" size={14} color={t.primary} />
          </Pressable>
        ))}
        {onAdd && picked.length > 0 && (
          <Pressable onPress={onAdd} accessibilityRole="button" accessibilityLabel={tm.addParticipants} hitSlop={7} style={[styles.chip, styles.addChip, { backgroundColor: t.primaryMuted }]}>
            <Ionicons name="add" size={18} color={t.primary} />
          </Pressable>
        )}
        <TextInput
          ref={inputRef}
          value={query}
          onChangeText={onQuery}
          onKeyPress={(e) => {
            if (e.nativeEvent.key === "Backspace" && !query && picked.length) onUnpick(picked[picked.length - 1]);
          }}
          placeholder={picked.length ? "" : (search?.placeholder ?? tm.typeName)}
          autoFocus={autoFocus}
          autoCorrect={false}
          style={[styles.toInput, { color: t.text }]}
          accessibilityLabel={search?.label ?? tm.typeName}
        />
      </View>
    </View>
  );
}

/** A person's name, or yours as "<name> (dig)" — a note to yourself. */
function personLabel(u: UserSummary, selfId: number | undefined, tm: { yourselfTitle: (name: string) => string }, tc: { unknown: string }): string {
  const name = u.name ?? tc.unknown;
  return u.id === selfId ? tm.yourselfTitle(name) : name;
}

/**
 * A search result: the face, the name and — from the search, not from a
 * chip — the groups the reader shares with them (OSO-1232), as a muted second
 * line that is part of the row's name: "2 fælles grupper · Dagens Fugl,
 * Hestebønner", the search's own words (OSO-1427, OSO-1310).
 */
export function PersonRow({ user, onPress, selfId }: { user: UserSummary & Partial<Pick<UserSearchResult, "sharedGroups" | "isContact">>; onPress: () => void; selfId?: number }) {
  const t = useTheme();
  const tc = useT(common);
  const tm = useT(m);
  const tr = useT(rowMessages);
  const tn = useT(verifiedName);
  const tk = useT(contactMessages);
  const name = personLabel(user, selfId, tm, tc);
  // The row is one button: a screen reader hears "Navn bekræftet" in its name.
  const said = user.nameVerified ? `${name}, ${tn.badge}` : name;
  // One of the reader's contacts (OSO-2341), first on the second line.
  const contact = user.isContact ? tk.contactTag : "";
  // Before the names, not in them: the names give way on a narrow screen, the count stays.
  const count = `${contact}${contact && user.sharedGroups ? " · " : ""}${user.sharedGroups ? `${tr.sharedGroups(user.sharedGroups.total)} · ` : ""}`;
  const shared = user.sharedGroups ? user.sharedGroups.groups.map((g) => g.name).join(", ") : null;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={shared || contact ? `${said}, ${count}${shared ?? ""}` : said}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}
    >
      <Avatar user={user} size={44} />
      <View style={styles.lines}>
        <View style={styles.nameLine}>
          <Text style={[styles.name, { color: t.text }]}>{name}</Text>
          {/* A mark, not a button: a tappable badge inside the row would open its sheet instead of picking the person. */}
          {user.nameVerified && <BadgeCheckIcon size={15} color={t.blue} />}
        </View>
        {!!(shared || contact) && (
          <View style={styles.sharedLine}>
            <Text style={[styles.shared, { color: t.muted }]}>{count}</Text>
            {!!shared && <Text style={[styles.shared, styles.sharedNames, { color: t.muted }]} numberOfLines={1}>{shared}</Text>}
          </View>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  to: { flexDirection: "row", alignItems: "flex-start", paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  // "Til:" in the same 34px line as the field beside it, centred the same way,
  // so the label and the placeholder share their line (Thea, 2026-10-07).
  toLabel: { fontSize: 16, height: 34, lineHeight: 34, includeFontPadding: false, textAlignVertical: "center", marginRight: 8 },
  chips: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, height: 30, borderRadius: 15 },
  addChip: { width: 30, paddingHorizontal: 0, justifyContent: "center" },
  toInput: { flexGrow: 1, minWidth: 100, fontSize: 16, height: 34, lineHeight: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  lines: { flex: 1, minWidth: 0 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  name: { fontSize: 16, flexShrink: 1 },
  sharedLine: { flexDirection: "row", marginTop: 1 },
  sharedNames: { flexShrink: 1 },
  shared: { fontSize: 13 },
});
