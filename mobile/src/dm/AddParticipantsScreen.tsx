import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "../ui/haptics";
import { useNavigation, useRouter } from "expo-router";
import type { NativeStackNavigationOptions } from "expo-router/native-stack";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { ConversationInviteLink } from "./ConversationInviteLink";
import { firstName, otherUsers, startGroupWith } from "./format";
import { conversationsKey, useApi, useConversation, usePatchConversation } from "./hooks";
import { MAX_PARTICIPANTS, PersonRow, RecipientField, TypeMore, useContactSuggestions, useReadGroupRecipients, useRecipientSearch, useRequestedOf } from "./PeoplePicker";
import { useGroup } from "../group/hooks";
import { useTheme } from "../ui/theme";
import type { Conversation, GroupSummary, UserSummary } from "./types";
import { Text, TextInput } from "../ui/Text";
import { ButtonRow, Section } from "../ui/List";
import { Button } from "../ui/Button";
import { serverMessage } from "../comments/hooks";
import { ApiError } from "./transport";
import { useLocale } from "../i18n";
import { Loader, LoadingScreen } from "../ui/Loading";
import { useT } from "../i18n";
import m from "../i18n/messages/dm";
import contactMessages from "../i18n/messages/contacts";
import peopleSearch from "../i18n/messages/peopleSearch";
import common from "../i18n/messages/common";
import { HeaderEnd } from "../ui/HeaderButtons";
import { useConfirm } from "../ui/confirm";
import { usePageColor } from "../shell/sides";

/**
 * "Tilføj deltagere" (the web's ⋮ → Tilføj deltagere, ConversationMenu.tsx):
 * the chip field and search of "Ny besked", minus everyone already in the
 * room, and "Vælg alle fra <gruppe>" for each group the whole room shares
 * (OSO-910; since OSO-1576 a choice of groups to offer, not the add's rule —
 * the route decides each newcomer as a recipient of the adder). Anyone whose
 * seat is accepted gets here (`can.addParticipants`, OSO-1630), and the
 * request question below is theirs: `useRequestedOf` asks about the reader.
 *
 * ONE PAGE FOR BOTH WAYS IN (OSO-1713). A group conversation's invite link
 * ("Del et link", `can.inviteLink`) is on top, the search under it (not when
 * it opens over a conversation just started: then the link alone). Either
 * right is enough to get here: a conversation that is full has the link part
 * only if the server still allows it. `createLink`: see ConversationInviteLink.
 *
 * A 1:1 HAS NO LINK OF ITS OWN (D14): a forwarded link must never open a
 * private chat's history. Its "Del et link" starts a NEW group conversation
 * with the two of you and shares that one's link (`DirectLink`).
 *
 * A 1:1 NEVER GROWS (`can.startGroup`): the page is "Start en gruppe", the
 * same search, and "Næste" goes on to Ny besked with the other person and
 * whoever was picked. Nothing is added to the 1:1.
 */
export function AddParticipantsScreen({ id, createLink = false }: { id: number; createLink?: boolean }) {
  const router = useRouter();
  const { data: c, isError } = useConversation(id);
  // Reached without the right (a link, a stale sheet) or a conversation that
  // will not load: out of the picker — to whatever is under it, the thread
  // from the sheet, the inbox from a link — rather than a picker whose every
  // submit the server refuses, or a spinner with no end.
  // A failed read backs out too: `c` may be the inbox's row (useConversation), not the server's answer.
  const refused = isError || (!!c && !c.can.addParticipants && !c.can.inviteLink && !startGroupWith(c));
  useEffect(() => {
    if (refused) router.canGoBack() ? router.back() : router.replace(`/beskeder/${id}`);
  }, [refused, router, id]);
  if (!c || refused) return <LoadingScreen />;
  const other = startGroupWith(c);
  const link = c.can.inviteLink ? <ConversationInviteLink id={id} name={c.name} create={createLink} /> : other ? <DirectLink other={other} /> : null;
  // Opened over a conversation just started to be filled by its link (`createLink`): the link is
  // the page, and the way on is into the conversation under it. Searching for people is Om samtalen's.
  return (c.can.addParticipants || !!other) && !createLink ? (
    <AddForm c={c} link={link} />
  ) : (
    <LinkOnly into={createLink}>{link}</LinkOnly>
  );
}

/**
 * A 1:1's "Del et link": a new group conversation with the other person, no name and nothing
 * said, then that conversation's own "Tilføj deltagere" with its link made, as after "Ny
 * gruppesamtale". The new thread takes this page's place.
 */
function DirectLink({ other }: { other: UserSummary }) {
  const router = useRouter();
  const t = useTheme();
  const api = useApi();
  const qc = useQueryClient();
  const tm = useT(m);
  const locale = useLocale();
  const [starting, setStarting] = useState(false);
  // `starting` lands a render late: two taps in one frame would start two conversations.
  const startingNow = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const start = async () => {
    if (startingNow.current) return;
    startingNow.current = true;
    setStarting(true);
    setFailed(null);
    try {
      const made = (await api.createGroupConversation(null, [other.id])).data.id;
      qc.invalidateQueries({ queryKey: conversationsKey });
      // One step: the new thread in this page's place, which opens its own "Tilføj deltagere" (`?tilfoej=1`).
      router.replace(`/beskeder/${made}?tilfoej=1`);
    } catch (e) {
      // The server said no (the other person takes no messages from you, say): its words, since
      // trying again would not help. Anything else is "try again".
      setFailed(e instanceof ApiError && e.status >= 400 && e.status < 500 ? serverMessage(e, tm.createFailed) : tm.createFailed);
      startingNow.current = false;
      setStarting(false);
    }
  };
  return (
    <Section title={tm.shareALink} footer={tm.directLinkHelp(firstName(other, locale))}>
      <ButtonRow icon="link-outline" label={tm.shareALink} busy={starting} onPress={() => void start()} />
      {failed && <Text accessibilityRole="alert" style={[styles.failed, { color: t.danger }]}>{failed}</Text>}
    </Section>
  );
}

/** The link is the page: no right to add by hand, or (`into`) a conversation just started, with "Gå til samtalen". */
function LinkOnly({ children, into }: { children: React.ReactNode; into: boolean }) {
  const t = useTheme();
  const tm = useT(m);
  const router = useRouter();
  usePageColor(t.bg);
  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ backgroundColor: t.bg }} contentContainerStyle={styles.linkOnly}>
      {children}
      {into && <Button label={tm.goToConversation} variant="secondary" onPress={() => router.back()} style={styles.into} />}
    </ScrollView>
  );
}

function AddForm({ c, link }: { c: Conversation; link: React.ReactNode }) {
  const id = c.id;
  const router = useRouter();
  const navigation = useNavigation<{ setOptions: (o: Partial<NativeStackNavigationOptions>) => void; isFocused: () => boolean }>();
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const tm = useT(m);
  const tk = useT(contactMessages);
  const tc = useT(common);
  const api = useApi();
  const qc = useQueryClient();
  const patchConversation = usePatchConversation();
  const confirm = useConfirm();
  const input = useRef<TextInput>(null);
  const [query, setQuery] = useState("");
  const { typed, results, answered, hasMore, failed } = useRecipientSearch(query);
  const tp = useT(peopleSearch);
  const [picked, setPicked] = useState<UserSummary[]>([]);
  /** Asked as they are picked, so the question below has its answer (OSO-1576). */
  const requested = useRequestedOf(picked);
  const requestedKey = requested.map((u) => u.id).join(",");
  const [adding, setAdding] = useState(false);
  // A double tap lands before the re-render that hides the button.
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const others = otherUsers(c);
  const startGroup = !!startGroupWith(c);
  /** Ny besked with everyone here but the bots and the people picked: a new conversation, the history stays here. */
  const toNewConversation = () =>
    router.replace(`/beskeder/ny?toUserIds=${[...others.filter((u) => !u.isBot), ...picked].map((u) => u.id).join(",")}`);
  const excluded = new Set([...c.participants.map((p) => p.user.id), ...picked.map((u) => u.id)]);
  const room = MAX_PARTICIPANTS - c.participantCount - picked.length;
  // Nothing typed: your contacts not here yet (OSO-2341, D9), under "Kontakter".
  const contacts = useContactSuggestions(true);
  const list = (typed ? results : contacts).filter((u) => !excluded.has(u.id));

  const pick = (u: UserSummary) => {
    if (room <= 0) return setError(tm.tooMany);
    Haptics.selectionAsync().catch(() => {});
    setPicked((p) => [...p, u]);
    setQuery("");
    input.current?.focus();
  };
  /**
   * "Vælg alle fra <gruppe>": its members not in the room or picked yet, bots
   * left out — the web's `pickGroup`, same rule. Read when PRESSED, as
   * everybody read counts against the day's allowance; nobody new, or too
   * many, is said then. One at a time, and "Tilføj" waits.
   */
  const readGroup = useReadGroupRecipients();
  const [reading, setReading] = useState(false);
  const pickGroup = async (group: GroupSummary) => {
    Haptics.selectionAsync().catch(() => {});
    setError(null);
    setReading(true);
    try {
      const { items, hasMore: tooBig } = await readGroup(group.slug);
      const most = MAX_PARTICIPANTS - c.participantCount;
      const here = new Set(c.participants.map((p) => p.user.id));
      const members = items.filter((u) => !u.isBot && !here.has(u.id));
      /** On top of the people picked NOW: the search is open while the group is read. */
      const withMembers = (now: UserSummary[]) => [...now, ...members.filter((u) => !now.some((p) => p.id === u.id))];
      if (tooBig || withMembers(picked).length > most) setError(tm.tooMany);
      else if (withMembers(picked).length === picked.length) setError(tm.nobodyNewIn(group.name));
      else setPicked((now) => (withMembers(now).length > most ? now : withMembers(now)));
    } catch (e) {
      setError(serverMessage(e, tm.addFailed));
    }
    setReading(false);
  };
  const unpick = (u: UserSummary) => {
    setError(null);
    setPicked((p) => p.filter((x) => x.id !== u.id));
  };

  const add = async () => {
    if (!picked.length || inFlight.current) return;
    inFlight.current = true;
    setAdding(true);
    setError(null);
    try {
      patchConversation(id, (await api.addParticipants(id, picked.map((u) => u.id))).data);
      qc.invalidateQueries({ queryKey: conversationsKey });
      // A 1:1 that just became a group is no longer "your thread with" anyone (Besked, Ny besked).
      qc.invalidateQueries({ queryKey: ["dm", "messaging"] });
      // Cancelled while the add was on its way: the modal is gone already, and a second back would leave the thread.
      if (navigation.isFocused()) router.back();
    } catch {
      setError(tm.addFailed);
      inFlight.current = false;
      setAdding(false);
    }
  };

  /**
   * "Tilføj" asks first (OSO-1563): whoever is added sees every earlier
   * message, so the alert names them and offers a new group chat instead —
   * Ny besked with everyone here and them (`toUserIds`), where a conversation
   * that has exactly them already is shown in place.
   */
  const confirmAdd = () => {
    if (!picked.length || inFlight.current) return;
    const names = (users: UserSummary[]) => users.map((u) => u.name ?? tc.unknown);
    // Newcomers with no prior contact get it as a request (OSO-1576), said after the history.
    const message = [tm.addSeesHistory(names(picked)), requested.length > 0 ? tm.addAsRequest(names(requested)) : null]
      .filter(Boolean)
      .join(" ");
    confirm.choose(tm.addParticipants, message, [
      { text: tm.addAnyway, onPress: () => void add() },
      { text: tm.newGroupChatInstead, onPress: toNewConversation },
    ]);
  };

  useLayoutEffect(() => {
    navigation.setOptions({
      ...(startGroup ? { title: tm.startGroup } : {}),
      headerRight: () => (
        <HeaderEnd>
          {adding ? (
            <ActivityIndicator color={t.primary} accessibilityLabel={tm.adding} />
          ) : (
            <Pressable
              // A 1:1 asks nothing: the new group has no history to show anybody.
              onPress={startGroup ? () => picked.length && toNewConversation() : confirmAdd}
              disabled={!picked.length || reading}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityState={{ disabled: !picked.length || reading }}
            >
              <Text style={{ color: picked.length && !reading ? t.primary : t.subtle, fontSize: 17, fontWeight: "600" }}>
                {startGroup ? tm.startGroupNext : tc.add}
              </Text>
            </Pressable>
          )}
        </HeaderEnd>
      ),
    });
    // `confirmAdd` reads `picked`, the room (`c`, whose roster a poll can
    // change: `others` for "Opret ny gruppechat i stedet") and who of them get
    // it as a request (by id: the array is new each render); nothing else it
    // closes over changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, adding, reading, picked, c, requestedKey, startGroup, t, tm, tc]);

  // The link is on top until somebody is searched for or picked: then the page is the search's,
  // and its answers are not under the keyboard.
  const searching = !!query.trim() || picked.length > 0;
  return (
    <View style={[styles.root, { backgroundColor: t.bg }]}>
      <FlatList
        data={list}
        keyExtractor={(u) => String(u.id)}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          // One list, so the link, the field and the answers scroll together. The keyboard waits
          // for a tap on the field when the link is there: the page opens on both.
          <>
            <View style={searching ? styles.away : styles.link}>{link}</View>
            {startGroup && others[0] && (
              <Text style={[styles.intro, { color: t.muted }]}>{tm.startGroupIntro(others[0].name ?? tc.unknown)}</Text>
            )}
            <RecipientField picked={picked} onUnpick={unpick} query={query} onQuery={setQuery} inputRef={input} autoFocus={!link} />
            {error && <Text style={[styles.error, { color: t.danger }]} accessibilityRole="alert">{error}</Text>}
            {typed ? (
              <Text accessibilityRole="header" style={[styles.section, { color: t.muted }]}>{tm.peopleHeader}</Text>
            ) : (
              <>
                <View style={styles.groups}>
                  {c.sharedGroups
                    .filter((g) => g.members.length === others.length)
                    .map(({ group }) => (
                      <PickGroup key={group.id} group={group} busy={reading} onPress={() => void pickGroup(group)} />
                    ))}
                </View>
                {list.length > 0 && <Text accessibilityRole="header" style={[styles.section, { color: t.muted }]}>{tk.title}</Text>}
              </>
            )}
          </>
        }
        ListEmptyComponent={
          // "Nobody" only for an answer to what is typed now; your contacts are drawn before it.
          typed && (answered || failed) ? (
            <Text style={[styles.empty, { color: t.muted }]}>{failed ? (typeof failed === "object" ? failed.said : tp.failed(failed)) : tm.noRecipients(typed)}</Text>
          ) : typed ? (
            <Loader />
          ) : null
        }
        ListFooterComponent={
          // Under your contacts too (OSO-2363): the rest of the list is missing, and says why.
          typed && failed && results.length > 0 ? (
            <Text style={[styles.empty, { color: t.muted }]}>{typeof failed === "object" ? failed.said : tp.failed(failed)}</Text>
          ) : typed && hasMore ? (
            <TypeMore />
          ) : null
        }
        renderItem={({ item }) => <PersonRow user={item} onPress={() => pick(item)} />}
      />
    </View>
  );
}

/** "Vælg alle fra <gruppe>", only for a group one conversation can hold. Its size names nobody, so nobody is counted. */
function PickGroup({ group, busy, onPress }: { group: GroupSummary; busy: boolean; onPress: () => void }) {
  const t = useTheme();
  const tm = useT(m);
  const { data } = useGroup(group.slug);
  if (!data || data.memberCount > MAX_PARTICIPANTS) return null;
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, busy }}
      style={[styles.pickGroup, { backgroundColor: t.primaryMuted }]}
    >
      <Text style={{ color: t.primary, fontWeight: "600" }}>{tm.selectAllFrom(group.name)}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  linkOnly: { paddingTop: 12, paddingBottom: 32 },
  into: { marginHorizontal: 16, marginTop: 16 },
  failed: { paddingHorizontal: 16, paddingVertical: 10 },
  link: { paddingTop: 12, paddingBottom: 8 },
  // Kept mounted while searching (its QR drawer and what it has read stay), out of sight and of a screen reader's way.
  away: { display: "none" },
  groups: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 16, paddingTop: 14 },
  pickGroup: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18 },
  section: { fontSize: 13, fontWeight: "600", paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  empty: { textAlign: "center", padding: 24, lineHeight: 20 },
  error: { textAlign: "center", paddingTop: 10 },
  intro: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8, fontSize: 15 },
});
