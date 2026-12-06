import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useNavigation } from "expo-router";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { errorCode } from "../auth/http";
import { serverMessage } from "../comments/hooks";
import { Avatar } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useTheme } from "../ui/theme";
import { TextField } from "../ui/TextField";
import { Button } from "../ui/Button";
import { QueueState } from "../admin/ui";
import { useRefresh } from "../group/ui";
import { Segmented } from "../ui/Segmented";
import { applyRsvpToCards } from "../post/hooks";
import { useShell } from "../shell/Shell";
import { stackHref } from "../shell/routes";
import { StackTabContext } from "../shell/WebScreen";
import { ButtonRow, ListScreen, Section } from "../ui/List";
import { Text } from "../ui/Text";
import { Ionicons, MessagesIcon } from "../ui/icons";
import { useLocale, useT } from "../i18n";
import common from "../i18n/messages/common";
import { formatMonthYear, formatShortDateTime } from "../../../next-app/lib/dates";
import admin from "../../../next-app/lib/i18n/messages/eventAttendanceAdmin";
import profileMessages from "../../../next-app/lib/i18n/messages/cProfile";
import dmMessages from "../i18n/messages/dm";
import { useMessagePerson } from "../profile/useMessagePerson";
import { VerifiedBadge } from "../profile/MitidBadge";
import type { AttendanceRequest, AttendanceRequestStatus, EventDoc } from "./api";
import { NOTE_MAX, applyDecision, decisionBatches, noteToSend, tickedOnScreen } from "./attendance";
import { eventsKey } from "./EventList";
import { LiveText, sayOnIos } from "../ui/LiveText";
import { useSettingsPush } from "../settings/hooks";

type UserId = AttendanceRequest["user"]["id"];

/**
 * WHAT THE AFVIS PAGE IS ABOUT, handed from the screen that opens it: who
 * (one person, or the ticked ones, possibly hundreds, so not in the address)
 * and what it is (`remove`: "Fjern" on an attendee). `done` is told the
 * counts once the decline has gone through. One page at a time, so one ask.
 */
type DeclineAsk = { eventId: number; userIds: UserId[]; remove?: { name: string }; done: (declined: number) => void };
let asked: DeclineAsk | null = null;

/** Opens the Afvis page over the event (OSO-1311: a message to write gets a page, not a drawer). */
export function useOpenDecline() {
  const push = useSettingsPush();
  const navigation = useNavigation();
  return (ask: DeclineAsk) => {
    // One page: a second tap while the first is on its way (an ask not yet taken) or under it opens none.
    if (asked || !navigation.isFocused()) return;
    asked = ask;
    push(`/begivenheder/${ask.eventId}/afvis`);
  };
}
type Decision = { userIds: UserId[]; decision: "approve" | "decline"; message?: string };

/**
 * ANMODNINGER, NATIVE (OSO-1269): the web's "Anmodninger" tab of an
 * invite-only event (next-app/components/EventAttendanceRequests.tsx), for its
 * editors (`can.manageAttendance`). Pushed from the Deltagere card's
 * "Anmodninger (N)" row, and over the event page when that is opened on the
 * tab (`?fane=anmodninger`, where a "… anmoder om at deltage" notification
 * leads), so back is the event, as the web lands there.
 *
 * Ventende, oldest first, each approved or declined on its own row or ticked
 * and decided together; Afviste, where a decline can be undone ("Godkend
 * alligevel"). A decline may carry one message, sent as from "arrangørerne".
 * Approving past the seats is refused whole (409 eventAtCapacity).
 */
export function EventRequestsScreen({ id }: { id: number }) {
  const t = useTheme();
  const api = useApi();
  const ta = useT(admin);
  const { dockSpace } = useShell();
  const navigation = useNavigation();
  const [status, setStatus] = useState<AttendanceRequestStatus>("pending");
  const [selected, setSelected] = useState<Set<UserId>>(new Set());
  /** Which button is working: a row's (`approve:5`), or the ticked rows' (`approve:ticked`). */
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = useDecideAttendance(id);
  const openDecline = useOpenDecline();
  const decline = (userIds: UserId[]) => {
    setNotice(null);
    setError(null);
    openDecline({
      eventId: id,
      userIds,
      done: (declined) => {
        setSelected(new Set());
        say(ta.declinedN(declined));
      },
    });
  };

  // The event page's own document (EventScreen's key): the count in the title, as on the row.
  const event = useQuery({
    queryKey: ["event", id],
    queryFn: async () => (await api.event(id)).data as EventDoc,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const count = event.data?.pendingRequestCount ?? 0;
  useLayoutEffect(() => {
    navigation.setOptions({ title: ta.requestsToJoinTab(count) });
  }, [navigation, ta, count]);

  // Under the event's key: a decision, a pull or the event page's re-read take it along.
  const query = useInfiniteQuery({
    queryKey: ["event", id, "requests", status],
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.attendanceRequests(id, status, pageParam || undefined);
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    // Not theirs (any more): a refusal is the answer, not a hiccup to retry.
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const refreshControl = useRefresh(query.refetch, event.refetch);
  const rows = query.data?.pages.flatMap((p) => p.rows) ?? [];
  const ticked = tickedOnScreen(rows, selected);
  const allTicked = rows.length > 0 && ticked.length === rows.length;
  const pending = status === "pending";

  const say = (text: string) => {
    setNotice(text);
    // Where it lands: the row it was about is gone by now.
    sayOnIos(text);
  };
  const run = async (d: Decision, key: string) => {
    setNotice(null);
    setError(null);
    setBusy(key);
    try {
      const result = await decide(d);
      setSelected(new Set());
      say(d.decision === "approve" ? ta.approvedN(result.approved) : ta.declinedN(result.declined));
    } catch (e) {
      const text = decisionErrorText(e, ta);
      setError(text);
      sayOnIos(text);
    } finally {
      setBusy(null);
    }
  };
  const toggle = (userId: UserId) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });

  return (
    <ListScreen dockSpace={dockSpace} refreshControl={refreshControl}>
      <Segmented
        fill
        accessibilityLabel={ta.requestsView}
        options={[
          { key: "pending", label: ta.pending },
          { key: "declined", label: ta.declined },
        ]}
        value={status}
        onChange={(next) => {
          setStatus(next);
          setSelected(new Set());
          setNotice(null);
          setError(null);
        }}
        style={styles.segmented}
      />

      <View accessibilityLiveRegion="polite" style={styles.messages}>
        {notice ? (
          <View style={styles.notice}>
            <Ionicons name="checkmark-circle" size={18} color={t.primary} />
            <Text style={{ color: t.text, fontSize: 15, flexShrink: 1 }}>{notice}</Text>
          </View>
        ) : null}
        {error ? <Text style={{ color: t.danger, fontSize: 15 }}>{error}</Text> : null}
      </View>

      {/* Tick several and decide them together, as on the web. */}
      {pending && rows.length > 0 && (
        <View style={styles.bulk}>
          <Tick
            checked={allTicked}
            label={ta.selectAll}
            onPress={() => setSelected(allTicked ? new Set() : new Set(rows.map((r) => r.user.id)))}
            showLabel
          />
          <View style={styles.bulkButtons}>
            <Button
              label={ta.approveSelected(ticked.length)}
              busy={busy === "approve:ticked"}
              disabled={ticked.length === 0 || !!busy}
              onPress={() => void run({ userIds: ticked, decision: "approve" }, "approve:ticked")}
            />
            <Button variant="secondary"
              label={ta.declineSelected(ticked.length)}
              disabled={ticked.length === 0 || !!busy}
              onPress={() => decline(ticked)}
            />
          </View>
        </View>
      )}

      {rows.length === 0 ? (
        <QueueState
          loading={query.isPending}
          failed={query.isError}
          failedText={ta.requestsUnreadable}
          empty={pending ? ta.noPending : ta.noDeclined}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <Section>
          {rows.map((r) => (
            <RequestRow
              key={r.user.id}
              request={r}
              selected={selected.has(r.user.id)}
              onToggle={() => toggle(r.user.id)}
              busy={busy}
              onApprove={() => void run({ userIds: [r.user.id], decision: "approve" }, `approve:${r.user.id}`)}
              onDecline={() => decline([r.user.id])}
            />
          ))}
        </Section>
      )}
      {query.hasNextPage && (
        <Section>
          <ButtonRow label={ta.showMore} onPress={() => void (query.isFetchingNextPage || query.fetchNextPage())} busy={query.isFetchingNextPage} />
        </Section>
      )}
    </ListScreen>
  );
}

function RequestRow({
  request: r,
  selected,
  onToggle,
  busy,
  onApprove,
  onDecline,
}: {
  request: AttendanceRequest;
  selected: boolean;
  onToggle: () => void;
  busy: string | null;
  onApprove: () => void;
  onDecline: () => void;
}) {
  const t = useTheme();
  const ta = useT(admin);
  const tc = useT(common);
  const locale = useLocale();
  const { openPath } = useShell();
  const name = r.user.name ?? tc.unknown;
  const pending = r.status === "pending";
  const when =
    pending || !r.decidedAt ? ta.requestedAt(formatShortDateTime(r.createdAt, locale)) : ta.declinedAt(formatShortDateTime(r.decidedAt, locale));
  return (
    <View style={styles.item}>
      <View style={styles.head}>
        {pending && <Tick checked={selected} label={ta.select(name)} onPress={onToggle} />}
        <Pressable onPress={() => openPath(`/profil/${r.user.id}`)} accessibilityRole="link" accessibilityLabel={`${name}, ${when}`} style={styles.who}>
          <Avatar user={r.user} size={44} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 16, fontWeight: "600" }}>{name}</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>{when}</Text>
          </View>
        </Pressable>
      </View>
      <RequesterContext request={r} />
      {r.note ? (
        <View style={[styles.quote, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.muted, fontSize: 13, fontWeight: "500" }}>{ta.theirNote}</Text>
          <Text selectable style={{ color: t.text, fontSize: 15 }}>
            {r.note}
          </Text>
        </View>
      ) : null}
      {!pending && r.responseMessage ? (
        <Text selectable style={{ color: t.muted, fontSize: 14 }}>
          {ta.yourAnswer} {r.responseMessage}
        </Text>
      ) : null}
      <View style={styles.buttons}>
        {/* `?.`: absent from a backend before OSO-1340. */}
        {r.can?.message === true ? <WriteButton userId={r.user.id} name={name} /> : null}
        {pending ? (
          <>
            <Button
              label={ta.approve}
              accessibilityLabel={ta.approveOne(name)}
              busy={busy === `approve:${r.user.id}`}
              disabled={!!busy}
              onPress={onApprove}
            />
            <Button variant="secondary" label={ta.decline} accessibilityLabel={ta.declineOne(name)} disabled={!!busy} onPress={onDecline} />
          </>
        ) : (
          <Button variant="secondary"
            label={ta.approveAnyway}
            accessibilityLabel={ta.approveAnywayOne(name)}
            busy={busy === `approve:${r.user.id}`}
            disabled={!!busy}
            onPress={onApprove}
          />
        )}
      </View>
    </View>
  );
}

/**
 * WHO IS ASKING (OSO-1340, the web's `RequesterContext`): the MitID badge,
 * how long they have been on Theta and the groups the viewer shares with them.
 * Each one optional: a backend from before OSO-1340 sends none of them.
 */
function RequesterContext({ request: r }: { request: AttendanceRequest }) {
  const t = useTheme();
  const tp = useT(profileMessages);
  const td = useT(dmMessages);
  const ta = useT(admin);
  const locale = useLocale();
  const shared = r.sharedGroups ?? null;
  const more = shared ? shared.total - shared.groups.length : 0;
  if (!r.mitIdVerifiedAt && !r.thetaVerifiedAt && !r.memberSince && !shared) return null;
  return (
    <View style={styles.context}>
      <VerifiedBadge mitIdVerifiedAt={r.mitIdVerifiedAt} thetaVerifiedAt={r.thetaVerifiedAt} />
      {r.memberSince ? <Text style={{ color: t.muted, fontSize: 13 }}>{tp.memberSince(formatMonthYear(r.memberSince, locale))}</Text> : null}
      {shared ? (
        <Text
          // "+2" read out as "og 2 flere", as the web's.
          accessibilityLabel={`${td.sharedGroupsLine(shared.groups.map((g) => g.name))}${more > 0 ? ` ${ta.moreSharedGroups(more)}` : ""}`}
          style={{ color: t.muted, fontSize: 13 }}
        >
          {td.sharedGroupsLine(shared.groups.map((g) => g.name))}
          {more > 0 ? ` +${more}` : ""}
        </Text>
      ) : null}
    </View>
  );
}

/** "Skriv": the profile's "Send besked" (`useMessagePerson`), shown where `can.message` says so. */
function WriteButton({ userId, name }: { userId: number; name: string }) {
  const t = useTheme();
  const ta = useT(admin);
  // Not asked ahead for every row; the press asks.
  const { go, busy } = useMessagePerson(userId, name, false);
  // The speech bubble, as the web's: Skriv is not a verdict, so it should not read as a third one.
  return (
    <Button
      variant="secondary"
      label={ta.write}
      accessibilityLabel={ta.writeTo(name)}
      icon={<MessagesIcon size={17} color={t.text} />}
      busy={busy}
      disabled={busy}
      onPress={() => void go()}
    />
  );
}

/** A tick: the row's, named for its person; "Vælg alle" with its words beside it. */
function Tick({ checked, label, onPress, showLabel }: { checked: boolean; label: string; onPress: () => void; showLabel?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      hitSlop={4}
      style={styles.tick}
    >
      <Ionicons name={checked ? "checkmark-circle" : "ellipse-outline"} size={26} color={checked ? t.primary : t.subtle} />
      {showLabel ? <Text style={{ color: t.text, fontSize: 15 }}>{label}</Text> : null}
    </Pressable>
  );
}

/**
 * ONE DECISION, FOR ONE PERSON OR MANY (the web's `useAttendanceDecision`):
 * in batches of 200, the counts spliced into the event and its feed cards
 * after each, and the event re-read at the end, also after a refusal: an
 * earlier batch may have gone through, and a 409 means the seats moved.
 * The event's key covers its attendee lists and these requests.
 */
export function useDecideAttendance(eventId: number) {
  const api = useApi();
  const qc = useQueryClient();
  return async ({ userIds, decision, message }: Decision) => {
    const total = { approved: 0, declined: 0 };
    try {
      for (const batch of decisionBatches(userIds)) {
        const result = (await api.decideAttendance(eventId, { userIds: batch, decision, ...(decision === "decline" ? { message: noteToSend(message ?? "") } : {}) })).data;
        total.approved += result.approved;
        total.declined += result.declined;
        const next = qc.setQueryData<EventDoc>(["event", eventId], (old) => applyDecision(old, result));
        if (next) applyRsvpToCards(qc, eventId, { rsvpSummary: result.rsvpSummary, myRsvp: next.myRsvp });
      }
      return total;
    } finally {
      void qc.invalidateQueries({ queryKey: ["event", eventId] });
      void qc.invalidateQueries({ queryKey: eventsKey });
    }
  };
}

/** An attendee as "Fjern" names them. */
export type Removable = { id: UserId; name: string | null };

/**
 * "FJERN" ON AN ATTENDEE'S ROW (the web's `RemoveAttendeeButton`): an editor
 * of an invite-only event taking somebody off the list of who is going. A
 * bare ×, as the web's: on every row, a framed button would outweigh the
 * names. The row only asks; the event page opens the Afvis page
 * (`useOpenRemoveAttendee`).
 */
export function RemoveAttendeeButton({ user, label, onPress }: { user: Removable; /** Its name, when it is not declining (a groupless event's removal, OSO-1643). */ label?: string; onPress: () => void }) {
  const t = useTheme();
  const ta = useT(admin);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label ?? ta.removeAttendee(user.name ?? "")}
      style={({ pressed }) => [styles.remove, pressed && { backgroundColor: t.surface }]}
    >
      <Ionicons name="close" size={18} color={t.muted} />
    </Pressable>
  );
}

/**
 * "Fjern" on an attendee: removing is declining, so it is the same decision
 * and the same message, on the Afvis page with Fjern's own words.
 */
export function useOpenRemoveAttendee(eventId: number) {
  const ta = useT(admin);
  const openDecline = useOpenDecline();
  return (user: Removable) =>
    openDecline({ eventId, userIds: [user.id], remove: { name: user.name ?? "" }, done: (declined) => sayOnIos(ta.declinedN(declined)) });
}

/**
 * The web's `decisionError`: approving past the seats has its own sentence,
 * anything else is the server's words (a 403, a 422), else "Det lykkedes ikke".
 */
export function decisionErrorText(e: unknown, ta: { atCapacity: string; decisionFailed: string }): string {
  return e instanceof ApiError && errorCode(e.body) === "eventAtCapacity" ? ta.atCapacity : serverMessage(e, ta.decisionFailed);
}

/**
 * AFVIS, a task page over the event (OSO-1311): a decline with an optional
 * message, one message for one person or many (the web's `DeclineDialog`),
 * or "Fjern" on an attendee (`remove`). Sent, the page goes back and the
 * screen under it says how it went; a failure stays here with what was
 * typed, so it can be tried again. Back is the way out without declining.
 */
export function DeclineScreen({ id: eventId }: { id: number }) {
  const t = useTheme();
  const ta = useT(admin);
  const navigation = useNavigation();
  // What it is about, taken once: a later opening hands its own.
  const [ask] = useState(() => (asked?.eventId === eventId ? asked : null));
  // Taken, or not this page's: a later page (a restored stack) finds none and goes back.
  useEffect(() => {
    asked = null;
  }, []);
  const tab = useContext(StackTabContext);
  const decide = useDecideAttendance(eventId);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Left while the decline was on its way: it still lands and is told, but there is no page to close.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  // Opened without an ask (the app restored this page alone): nothing to decline, so back, or to the event.
  useEffect(() => {
    if (ask) return;
    if (navigation.canGoBack()) navigation.goBack();
    else router.replace(stackHref(tab, `/begivenheder/${eventId}`) as never);
  }, [ask, navigation, eventId, tab]);

  const title = ask?.remove ? ta.removeTitle(ask.remove.name) : ta.declineTitle(ask?.userIds.length ?? 0);
  useLayoutEffect(() => {
    navigation.setOptions({ title });
  }, [navigation, title]);

  const send = async () => {
    if (!ask || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await decide({ userIds: ask.userIds, decision: "decline", message });
      ask.done(result.declined);
      if (alive.current) navigation.goBack();
    } catch (e) {
      const text = decisionErrorText(e, ta);
      if (alive.current) setError(text);
      sayOnIos(text);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  if (!ask) return null;
  return (
    <ListScreen contentContainerStyle={styles.page}>
      {ask.remove ? <Text style={{ color: t.muted, fontSize: 15 }}>{ta.removeBody}</Text> : null}
      <Text style={[styles.label, { color: t.muted }]}>{ta.declineMessage}</Text>
      <TextField
        value={message}
        onChangeText={setMessage}
        multiline
        maxLength={NOTE_MAX}
        accessibilityLabel={ta.declineMessage}
        accessibilityHint={`${ta.declineMessageHelp} ${ta.charCount(message.length, NOTE_MAX)}`}
        editable={!busy}
        style={styles.note}
      />
      <View style={styles.help}>
        <Text style={{ color: t.muted, fontSize: 13, flex: 1 }}>{ta.declineMessageHelp}</Text>
        <Text importantForAccessibility="no" accessibilityElementsHidden style={{ color: t.subtle, fontSize: 12 }}>
          {ta.charCount(message.length, NOTE_MAX)}
        </Text>
      </View>
      {error ? <LiveText style={{ color: t.danger, fontSize: 14 }}>{error}</LiveText> : null}
      <Button
        label={busy ? ta.declining : ask.remove ? ta.remove : ta.decline}
        variant="destructive"
        onPress={() => void send()}
        busy={busy}
        style={styles.commit}
      />
    </ListScreen>
  );
}

const styles = StyleSheet.create({
  segmented: { marginHorizontal: 10, marginTop: 0, marginBottom: 12 },
  messages: { marginHorizontal: 16, marginBottom: 8, gap: 4 },
  notice: { flexDirection: "row", alignItems: "center", gap: 6 },
  bulk: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginHorizontal: 16, marginBottom: 12 },
  bulkButtons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  item: { padding: 16, gap: 12 },
  head: { flexDirection: "row", alignItems: "center", gap: 4 },
  who: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  tick: { flexDirection: "row", alignItems: "center", gap: 8, minWidth: 44, minHeight: 44 },
  quote: { borderRadius: 10, padding: 12, gap: 2 },
  context: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 4 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  page: { paddingHorizontal: 20, gap: 8 },
  label: { fontSize: 13, fontWeight: "600", marginTop: 8 },
  note: { minHeight: 100 },
  help: { flexDirection: "row", gap: 8 },
  commit: { marginTop: 8 },
  remove: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
});
