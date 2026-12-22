import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, findNodeHandle, Pressable, StyleSheet, View } from "react-native";

import admin from "../../../next-app/lib/i18n/messages/eventAttendanceAdmin";
import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { PersonRow, RecipientField, TypeMore, useContactSuggestions, useRecipientSearch } from "../dm/PeoplePicker";
import { ApiError } from "../dm/transport";
import type { UserSummary } from "../dm/types";
import { useRefresh } from "../group/ui";
import { useT } from "../i18n";
import adminMessages from "../i18n/messages/admin";
import common from "../i18n/messages/common";
import m from "../i18n/messages/eventInvite";
import peopleSearch from "../i18n/messages/peopleSearch";
import { useShell } from "../shell/Shell";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { ListScreen, Section } from "../ui/List";
import { LiveText } from "../ui/LiveText";
import { Text, type TextInput } from "../ui/Text";
import { TextButton } from "../ui/TextButton";
import { useTheme } from "../ui/theme";
import type { EventDoc, NamedInvitee } from "./api";
import { eventsKey } from "./EventList";

/** The server's cap on one send (`POST /events/{id}/people-invites`). */
export const MAX_PEOPLE_INVITES = 50;

/** Under the event's key: the event page's re-read and a pull take it along. */
const listKey = (id: number) => ["event", id, "people-invites"] as const;

type Notice = { ok: boolean; text: string };

/**
 * INVITER PERSONER, NATIVE (OSO-2342, Kontakter D10, R14): an organizer
 * (`can.edit`) invites people on Theta by name, on any event. Pushed from the
 * Deltagere card's "Inviter personer" row (EventScreen). The picker is the
 * group invitation's (src/group/invite.tsx): your contacts as the field
 * opens, then the people search, contacts first. Here a pick is a chip, and
 * "Inviter" sends them all, at most 50. Nobody already on the list is offered.
 *
 * The picker offers only whom an invite would add (`invitableToEvent`: a
 * closed group's fellow members, nobody already invited). The send can still
 * leave somebody out WITHOUT A WORD (a cap, a race), so the answer only
 * counts: "3 er inviteret. 2 kunne ikke inviteres.", never who or why. A
 * daily cap's 429 or 422 says its own Danish. Below, who is invited by name,
 * each taken back by "Fjern" (not told, and a re-invite tells them nothing
 * new).
 */
export function EventInvitePeopleScreen({ id }: { id: number }) {
  const t = useTheme();
  const api = useApi();
  const qc = useQueryClient();
  const navigation = useNavigation();
  const { dockSpace } = useShell();
  const tm = useT(m);
  const ta = useT(adminMessages);
  const tp = useT(peopleSearch);
  const tad = useT(admin);
  useLayoutEffect(() => {
    navigation.setOptions({ title: tm.title });
  }, [navigation, tm]);

  // The event page's own document (EventScreen's key), for whether it is invite-only.
  const event = useQuery({
    queryKey: ["event", id],
    queryFn: async () => (await api.event(id)).data as EventDoc,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const list = useQuery({
    queryKey: listKey(id),
    queryFn: async () => (await api.peopleInvites(id)).data,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const refreshControl = useRefresh(list.refetch, event.refetch);

  const [picked, setPicked] = useState<UserSummary[]>([]);
  const [query, setQuery] = useState("");
  const input = useRef<TextInput>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [listNotice, setListNotice] = useState<Notice | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  // "Fjern" goes with its row: the screen reader's focus to the next row's, else the one before, else the heading (the web's).
  const removeButtons = useRef(new Map<number, View>());
  const listHeading = useRef<ComponentRef<typeof Text>>(null);
  const focusNext = useRef<number | "heading" | null>(null);
  const rows = list.data?.people ?? [];
  // Once the list is drawn without the row; a moment after, as useRevealFocus (TalkBack drops a focus set in the same frame).
  useEffect(() => {
    if (focusNext.current == null) return;
    const timer = setTimeout(() => {
      const target = focusNext.current;
      focusNext.current = null;
      const node = findNodeHandle(target === "heading" ? listHeading.current : target == null ? null : (removeButtons.current.get(target) ?? null));
      if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 150);
    return () => clearTimeout(timer);
  }, [list.data]);

  // Only whom an invite would add (D10): inside a closed group its fellow members, nobody already invited.
  const { typed, results, answered, hasMore, failed } = useRecipientSearch(query, undefined, false, false, undefined, id);
  // Nothing typed: your contacts (D9), each marked "Kontakt", as invitable.
  const contacts = useContactSuggestions(true, false, undefined, id);
  // The server leaves the invited out too; this keeps them out of an answer cached before the invite.
  const invited = new Set((list.data?.people ?? []).map((p) => p.user.id));
  const chosen = new Set(picked.map((u) => u.id));
  // Typed: your contacts matching it at once, the search's answer under them (OSO-2363).
  const people = (typed ? results : contacts).filter((u) => !invited.has(u.id) && !chosen.has(u.id));
  const full = picked.length >= MAX_PEOPLE_INVITES;
  // Answered for what is typed now: only then may "nobody" be said.
  const searched = !!typed && (answered || !!failed);

  const pick = (u: UserSummary) => {
    if (full) return;
    setPicked((now) => [...now, u]);
    setQuery("");
    setNotice(null);
  };

  const send = async () => {
    if (picked.length === 0 || sending) return;
    const sent = picked;
    setSending(true);
    setNotice(null);
    try {
      const r = (await api.invitePeople(id, sent.map((u) => u.id))).data;
      qc.setQueryData(listKey(id), { people: r.people });
      setPicked([]);
      const said = [tm.invited(r.added)];
      // A count, never who: a block must not show.
      if (r.added < sent.length) said.push(tm.notInvited(sent.length - r.added));
      if (r.autoApproved > 0) said.push(tm.autoApproved(r.autoApproved));
      setNotice({ ok: true, text: said.join(" ") });
      // An invite can approve a pending request: the counts, the attendees and the requests may move.
      void qc.invalidateQueries({ queryKey: ["event", id] });
      void qc.invalidateQueries({ queryKey: eventsKey });
      void qc.invalidateQueries({ queryKey: ["dm", "recipients"] });
    } catch (e) {
      // A daily cap's 429 or 422 says why in Danish; shown as it is.
      setNotice({ ok: false, text: serverMessage(e, tm.inviteFailed) });
    }
    setSending(false);
  };

  const remove = async (p: NamedInvitee, name: string) => {
    setRemoving(p.user.id);
    setListNotice(null);
    const ids = rows.map((r) => r.user.id);
    const at = ids.indexOf(p.user.id);
    try {
      const after = (await api.withdrawPeopleInvite(id, p.user.id)).data;
      // The neighbour from the server's answer: another organizer may have taken it back already.
      const left = new Set(after.people.map((x) => x.user.id));
      const next = ids.slice(at + 1).find((x) => left.has(x)) ?? ids.slice(0, at).reverse().find((x) => left.has(x));
      focusNext.current = next ?? "heading";
      qc.setQueryData(listKey(id), after);
      // The search left them out while invited: offered again.
      void qc.invalidateQueries({ queryKey: ["dm", "recipients"] });
      setListNotice({ ok: true, text: tm.removed(name) });
    } catch (e) {
      setListNotice({ ok: false, text: serverMessage(e, tm.removeFailed) });
    }
    setRemoving(null);
  };

  return (
    <ListScreen dockSpace={dockSpace} refreshControl={refreshControl}>
      <Section footer={full ? tm.maxPicked(MAX_PEOPLE_INVITES) : tm.help(event.data?.inviteOnly === true)}>
        <RecipientField
          picked={picked}
          onUnpick={(u) => setPicked((now) => now.filter((x) => x.id !== u.id))}
          query={query}
          onQuery={setQuery}
          inputRef={input}
          // Not a message: no "Til:", the web's words.
          search={{ label: tad.invitePeopleLabel, placeholder: tad.invitePeoplePlaceholder }}
        />
      </Section>

      <View style={styles.send}>
        <Button
          label={tm.invite}
          accessibilityLabel={picked.length > 0 ? tm.inviteCount(picked.length) : tm.invite}
          onPress={() => void send()}
          busy={sending}
          disabled={picked.length === 0}
          style={styles.target}
        />
        {notice && (
          <LiveText accessibilityRole={notice.ok ? undefined : "alert"} style={[styles.notice, { color: notice.ok ? t.text : t.danger }]}>
            {notice.text}
          </LiveText>
        )}
      </View>

      {!full && (
        <Section>
          {people.map((u) => (
            <PersonRow key={u.id} user={u} onPress={() => pick(u)} />
          ))}
        </Section>
      )}
      {!full && searched && hasMore && people.length > 0 && !failed && <TypeMore />}
      {/* Under the contacts it already offered (OSO-2363): the rest is missing, and says why. */}
      {!full && searched && !!failed && people.length > 0 && (
        <Text style={[styles.none, { color: t.muted }]}>{typeof failed === "object" ? failed.said : tp.failed(failed)}</Text>
      )}
      {!full && searched && people.length === 0 && (
        <Text style={[styles.none, { color: t.muted }]}>{failed ? (typeof failed === "object" ? failed.said : tp.failed(failed)) : ta.noPeopleFound}</Text>
      )}

      <Section
        title={tm.listHeading}
        titleRef={listHeading}
        footer={
          list.isPending ? tm.loadingList : list.isError && !list.data ? tm.listFailed : rows.length === 0 ? tm.noneYet : undefined
        }
      >
        {rows.map((p) => (
          <InviteeRow
            key={p.user.id}
            invitee={p}
            busy={removing === p.user.id}
            disabled={removing !== null}
            onRemove={(name) => void remove(p, name)}
            removeRef={(el) => {
              if (el) removeButtons.current.set(p.user.id, el);
              else removeButtons.current.delete(p.user.id);
            }}
          />
        ))}
      </Section>
      {listNotice && (
        <LiveText accessibilityRole={listNotice.ok ? undefined : "alert"} style={[styles.notice, styles.listNotice, { color: listNotice.ok ? t.text : t.danger }]}>
          {listNotice.text}
        </LiveText>
      )}
    </ListScreen>
  );
}

/** One person invited by name: face, name and status in the e-mail list's words, and "Fjern". */
function InviteeRow({
  invitee: p,
  busy,
  disabled,
  onRemove,
  removeRef,
}: {
  invitee: NamedInvitee;
  busy: boolean;
  disabled: boolean;
  onRemove: (name: string) => void;
  removeRef: (el: View | null) => void;
}) {
  const t = useTheme();
  const tm = useT(m);
  const tad = useT(admin);
  const tc = useT(common);
  const { openPath } = useShell();
  const name = p.user.name?.trim() || tc.unknown;
  const status = {
    attending: { text: tad.statusAttending, color: t.primary },
    declined: { text: tad.statusDeclined, color: t.danger },
    not_responded: { text: tad.statusNotResponded, color: t.muted },
  }[p.status];
  return (
    <View style={styles.row}>
      <Pressable
        onPress={() => openPath(`/profil/${p.user.id}`)}
        accessibilityRole="link"
        accessibilityLabel={`${name}, ${status.text}`}
        style={({ pressed }) => [styles.who, pressed && { backgroundColor: t.surface }]}
      >
        <Avatar user={p.user} size={40} />
        <View style={styles.lines}>
          <Text numberOfLines={1} style={{ color: t.text, fontSize: 16 }}>{name}</Text>
          <Text style={{ color: status.color, fontSize: 13, fontWeight: "500" }}>{status.text}</Text>
        </View>
      </Pressable>
      <TextButton ref={removeRef} label={tm.remove} accessibilityLabel={tm.removeFor(name)} onPress={() => onRemove(name)} disabled={busy || disabled} style={styles.remove} />
    </View>
  );
}

const styles = StyleSheet.create({
  send: { paddingHorizontal: 16, paddingBottom: 16, gap: 8 },
  // 48dp, a finger's whole target (as ContactsScreen's close button).
  target: { minHeight: 48 },
  notice: { fontSize: 15, lineHeight: 20 },
  listNotice: { paddingHorizontal: 16, marginTop: -8, marginBottom: 16 },
  none: { paddingHorizontal: 16, paddingBottom: 16, fontSize: 15 },
  row: { flexDirection: "row", alignItems: "center", paddingRight: 8 },
  who: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 6 },
  lines: { flex: 1, minWidth: 0 },
  remove: { minHeight: 48, minWidth: 48, paddingHorizontal: 8, alignItems: "center" },
});
