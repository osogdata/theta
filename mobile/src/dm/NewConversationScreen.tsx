import { useQuery, useQueryClient } from "@tanstack/react-query";
import { shareMessage } from "../../../next-app/lib/shareMessage";
import * as Haptics from "../ui/haptics";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Composer, type ComposerHandle } from "./Composer";
import { firstName } from "./format";
import { conversationsKey, useApi } from "./hooks";
import { StickyComposer } from "./keyboard";
import { MAX_PARTICIPANTS, PersonRow, RecipientField, TypeMore, useContactSuggestions, useGroupRecipientsQuery, useRecentPeople, useRecipientSearch, useRequestedOf } from "./PeoplePicker";
import { useTheme } from "../ui/theme";
import { Button } from "../ui/Button";
import { ButtonRow } from "../ui/List";
import { TextField } from "../ui/TextField";
import { useAuthMaybe } from "../auth/AuthProvider";
import { useGroup } from "../group/hooks";
import { useShell } from "../shell/Shell";
import { StackTabContext } from "../shell/WebScreen";
import type { UserSummary } from "./types";
import { LinkPreviewCard } from "../post/LinkPreviewCard";
import { addToDraft, getDraft, setDraft } from "../comments/drafts";
import { THETA_URL } from "../config";
import { serverMessage } from "../comments/hooks";
import { HeaderBack, isOneStepBack } from "../ui/HeaderBack";
import { MessagesIcon } from "../ui/icons";
import { Text, TextInput } from "../ui/Text";
import { Loader } from "../ui/Loading";
import { useToast } from "../ui/Toast";
import { ThreadScreen } from "./ThreadScreen";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/dm";
import contactMessages from "../i18n/messages/contacts";
import peopleSearch from "../i18n/messages/peopleSearch";
import common from "../i18n/messages/common";
import verificationMessages from "../i18n/messages/verification";
import { usePageColor } from "../shell/sides";

const MAX_OTHERS = MAX_PARTICIPANTS - 1;

/** A row of the people list: a person, or a heading over the suggestions' two parts. */
type PickerItem = UserSummary | { heading: string };
const withHeading = (heading: string, people: UserSummary[]): PickerItem[] => (people.length ? [{ heading }, ...people] : []);

/**
 * "Ny besked" (Messenger's compose): a "Til:" field that turns picks into
 * chips, people you have written with as suggestions, search over everyone you
 * may write to (`GET /users?messageableBy=me`), and the composer. One person
 * you already have a thread with → the message lands in that thread; anything
 * else starts a new conversation.
 *
 * The inbox's own "Ny besked" comes here bare (OSO-1563; it was a sheet,
 * OSO-1310): picking never leaves this screen. `toUserId` (a profile's "Send
 * besked") is that person picked, and a conversation you have with them opens
 * at once; without one this is that conversation before its first message,
 * which says it is a request.
 *
 * Once one person is picked the screen assumes it is to them (OSO-1113): the
 * suggestions go, and a thread you already have with them is shown in place,
 * live, so you see where the message lands and write it there. The "+" by the
 * chip brings the list back for picking several in a row (a group chat).
 *
 * `toUserIds` (the web's `?til-ids=`: "Opret ny gruppechat i stedet" from
 * "Tilføj deltagere", OSO-1563) picks several to start with and opens nothing
 * by itself: a conversation with exactly them is shown in place, as one
 * person's is; otherwise the first message starts it.
 *
 * `group` (a slug, from a group's "Opret gruppechat", OSO-890) limits it to
 * that group's members: they replace the suggestions, "Vælg alle" picks every
 * one of them when the whole group fits in one conversation, and a thread with
 * every one of them is named after the group (a few picked members keep their
 * names: a side conversation is not the group's chat). The same scoped
 * search leaves out you and every deleted, deactivated or staged account, so
 * "all" never names somebody the create would refuse.
 *
 * `postId` (a post's "Skriv til deltagerne", OSO-1047) picks the post's author
 * and commenters the SERVER names, under a line saying who they are, with the
 * post's link as the draft. A conversation with exactly them already is opened
 * instead, the link in ITS draft — either way only into a draft that is empty.
 *
 * `link` (a post's "Send som besked": "Send opslag som besked", app/(tabs)/…/send-link)
 * picks nobody, and nothing has the keyboard: the composer is up from the
 * start with the link in it, to be edited, over the people to pick. Picking
 * somebody keeps this page and its composer — no thread opens in place, not
 * even one you already have — and once it is sent the page goes back to what
 * was shared, saying who it went to. The link goes in this composer's draft,
 * or in that of the conversation "Deltag igen" goes back to. With
 * `within` (a post only a group's members may read) only those members are
 * offered — a limit on who, not the group chat `group` makes.
 *
 * "Ny gruppesamtale" (OSO-1713), offered over the list while nobody is picked
 * and the screen came bare: a group conversation, named or not, with nobody in
 * it and nothing said. It opens with "Tilføj deltagere" over it, its invite link made
 * and ready to share. The way to move a chat here from somewhere else, for
 * friends who are not on Theta yet.
 */
/**
 * Ny besked's way out, top left: the app's "‹" (as every back button), which
 * replaced Annullér. From a group's card it goes straight back to that group in
 * its own tab; otherwise back to Beskeder. The draft is kept either way.
 */
export function NewMessageBack() {
  const tm = useT(m);
  const router = useRouter();
  const { returnToOpener } = useShell();
  const { group } = useLocalSearchParams<{ group?: string }>();
  const { data: groupDoc } = useGroup(group);
  return (
    <HeaderBack
      onPress={() => {
        router.back();
        if (group) returnToOpener();
      }}
      label={tm.backToNamed(group ? (groupDoc?.name ?? tm.messages) : tm.messages)}
    />
  );
}

export function NewConversationScreen({ toUserId, toUserIds, group, within, postId, link }: { toUserId?: number; toUserIds?: number[]; group?: string; within?: string; postId?: number; link?: string }) {
  const router = useRouter();
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const tm = useT(m);
  const tk = useT(contactMessages);
  const tc = useT(common);
  const tv = useT(verificationMessages);
  const locale = useLocale();
  const api = useApi();
  const qc = useQueryClient();
  const { openPath } = useShell();
  // A shared link is pushed on the stack it was shared from; the thread is on Beskeder's.
  const stack = useContext(StackTabContext);
  const insets = useSafeAreaInsets();
  const input = useRef<TextInput>(null);
  const composer = useRef<ComposerHandle>(null);
  const [query, setQuery] = useState("");
  // Scoped only for an active member of a group that loaded (the header button's own condition);
  // a stale link or an ex-member gets the plain screen rather than a search that 404s.
  const groupQuery = useGroup(group ?? within);
  const groupDoc = groupQuery.data;
  const active = groupDoc?.viewerMembership?.status === "active" ? groupDoc : undefined;
  // The group chat (`group`) — or only the people offered (`within`).
  const scope = group ? active : undefined;
  const inGroup = scope?.slug;
  const among = active?.slug;
  /**
   * YOU, for a note to yourself (the web's "<name> (dig)"): the search ranks
   * you where your name sorts, and the suggestions put you where your own
   * thread falls — never pinned first. Not from a group's card: that screen
   * is the group's.
   */
  const auth = useAuthMaybe();
  const me = auth?.state.status === "signedIn" ? auth.state.me : null;
  const self: UserSummary | null =
    me && !group && !within ? { id: me.id as UserSummary["id"], name: me.name, avatar: me.avatar as UserSummary["avatar"], isBot: false, nameVerified: !!me.verifiedName } : null;
  const { typed, results, answered, hasMore, failed } = useRecipientSearch(query, among, !!self);
  const tp = useT(peopleSearch);
  const { data: everyone, error: membersFailed } = useGroupRecipientsQuery(among);
  const members = everyone?.items;
  const [picked, setPicked] = useState<UserSummary[]>([]);
  // A draft per post or group, otherwise per the people PICKED (the web's keys) —
  // a shared link's per link AND people: one shared draft, or one per `toUserId`
  // the chips can change, would put what was written to A in front of B, a tap
  // away from sending.
  const pickedKey = picked.map((u) => u.id).sort((a, b) => a - b).join(",");
  const draftKey = `message:new:${postId ? `opslag:${postId}` : link ? `del:${link}:${pickedKey}` : group ? `gruppe:${group}` : pickedKey}`;
  /**
   * The text follows the address (the web's `moveDraft`): adding or removing a
   * person while the composer is up moves its stored draft to the new key, so a
   * send clears it and the old person's composer does not get it back. Not
   * across an empty picker: the composer goes with the last chip and reads its
   * draft once, on mount.
   */
  const composerKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    const from = composerKey.current;
    // A shared link's composer is up with nobody picked too, so its text follows the first chip.
    const up = picked.length > 0 || !!link;
    composerKey.current = up ? draftKey : null;
    if (from == null || !up || from === draftKey) return;
    const moving = getDraft(from);
    if (!moving?.text || getDraft(draftKey)?.text) return;
    setDraft(draftKey, moving.text, moving.mentions);
    setDraft(from, "", []);
  }, [draftKey, picked.length, link]);
  /** The "+" was tapped: keep the list up and pick several in a row, until every chip is gone. */
  const [adding, setAdding] = useState(false);
  const [sending, setSending] = useState(false);
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  /** From a post: how many of its participants did not fit (null until it answers). */
  const [leftOut, setLeftOut] = useState<number | null>(null);
  const postLink = postId ? `${THETA_URL}/opslag/${postId}` : null;

  // Preselected from the web's "Send besked".
  useEffect(() => {
    if (!toUserId) return;
    api.user(toUserId).then((r) => setPicked((p) => (p.some((u) => u.id === r.data.id) ? p : [...p, { ...r.data, nameVerified: !!r.data.verifiedName }]))).catch(() => {});
  }, [toUserId, api]);

  // Preselected from "Opret ny gruppechat i stedet": all at once, in their order,
  // ahead of anyone picked meanwhile; one that cannot be found is left out.
  const toUserIdsKey = toUserIds?.join(",") ?? "";
  useEffect(() => {
    if (!toUserIdsKey) return;
    let live = true;
    // No more than one conversation holds — `pick`'s own cap — however long the link.
    const ids = toUserIdsKey.split(",").slice(0, MAX_OTHERS);
    Promise.all(ids.map((uid) => api.user(Number(uid)).then((r) => ({ ...r.data, nameVerified: !!r.data.verifiedName }), () => null))).then((users) => {
      if (!live) return;
      const found = users.filter((u): u is NonNullable<typeof u> => u != null);
      setPicked((p) => [...found, ...p.filter((x) => !found.some((u) => u.id === x.id))].slice(0, MAX_OTHERS));
    });
    return () => {
      live = false;
    };
  }, [toUserIdsKey, api]);

  // Preselected from a post's "Skriv til deltagerne" — or straight to the thread that has exactly them.
  useEffect(() => {
    if (!postId) return;
    api
      .postParticipants(postId)
      .then(({ data }) => {
        // The thread they have: the link in its draft, before its composer mounts
        // (it reads its draft once, on mount). A new one shows the post as a
        // card over the composer instead, and sends the link with the text.
        if (data.conversationId) {
          const key = `message:${data.conversationId}`;
          if (!getDraft(key)?.text) setDraft(key, postLink!, []);
          return goTo(data.conversationId);
        }
        setPicked(data.users);
        setLeftOut(data.total - data.users.length);
      })
      .catch((e: unknown) => setError(serverMessage(e, tc.tryAgainDot)));
  }, [postId, postLink, api, router, tc]);

  // People you have 1:1 threads with, most recent first — the likely next message.
  // Your notes to yourself count as one, in their own place, when there is a you to offer.
  const suggestions = useRecentPeople(!!self);
  // KONTAKTER FIRST with nothing typed (OSO-2341, D9), then those you wrote to last, nobody twice.
  const contacts = useContactSuggestions(!among);
  const contactIds = new Set(contacts.map((u) => u.id));
  const recent = suggestions.filter((u) => !contactIds.has(u.id));

  const pickedIds = new Set(picked.map((u) => u.id));
  // You stay in the list until somebody else is picked: a note to yourself is with nobody else.
  const offered = (u: UserSummary) => !pickedIds.has(u.id) && (u.id !== self?.id || picked.length === 0);
  const list = (typed ? results : among ? (members ?? []) : [...contacts, ...recent]).filter(offered);
  /** The list as drawn: the suggestions under their two headings, Kontakter and Senest skrevet til. */
  const rows: PickerItem[] =
    typed || among
      ? list
      : [
          ...withHeading(tk.title, contacts.filter(offered)),
          ...withHeading(tm.recent, recent.filter(offered)),
        ];
  // "Vælg alle" never seats the group's AI bots — nobody tapping it means them.
  const allOthers = scope && scope.memberCount <= MAX_PARTICIPANTS ? list.filter((u) => !u.isBot) : [];
  const allPicked =
    !!scope && scope.memberCount <= MAX_PARTICIPANTS && !!members && picked.length > 1 && members.every((u) => u.isBot || pickedIds.has(u.id));
  const pickAll = () => {
    Haptics.selectionAsync().catch(() => {});
    setPicked((p) => [...p, ...allOthers].slice(0, MAX_OTHERS));
  };

  // One recipient: is there a thread already?
  const single = picked.length === 1 ? picked[0] : null;
  const { data: existing, isError: existingFailed } = useQuery({
    queryKey: ["dm", "messaging", single?.id],
    queryFn: async () => (await api.messaging(single!.id)).data,
    enabled: !!single,
  });
  // Several people: the conversation with exactly them — the one you are in,
  // which the message goes to as a 1:1's does, or else the one you left.
  const { data: withThem, isError: withThemFailed } = useQuery({
    queryKey: ["dm", "messaging", "with", pickedKey],
    queryFn: async () => (await api.conversationsWith(picked.map((u) => u.id))).data,
    enabled: picked.length > 1,
  });
  const several = picked.length > 1 ? withThem : undefined;
  /** The conversation the message goes to — with one person or several. */
  const current = (single ? existing?.conversationId : several?.conversationId) ?? null;
  const rejoinId = current != null ? null : ((single ? existing : several)?.leftConversationId ?? null);
  // No send until we know whether these people have a conversation: a message
  // sent meanwhile would start a second one beside it. The composer stays where
  // it is, so nothing jumps; a lookup that failed does not hold it back.
  const lookingUp = single
    ? existing === undefined && !existingFailed
    : picked.length > 1 && withThem === undefined && !withThemFailed;
  const toSelf = !!single && single.id === self?.id;
  // The note-to-self conversation you already have is opened, not offered;
  // so is the one with the person this screen was opened for (OSO-1310).
  const opensAtOnce = !link && (toSelf || (!!toUserId && single?.id === toUserId)) ? (existing?.conversationId ?? null) : null;
  useEffect(() => {
    if (opensAtOnce) goTo(opensAtOnce);
  }, [opensAtOnce, router]);
  /**
   * Before the first message to somebody with no accepted seat beside you in
   * any conversation: it is a request (OSO-1310). The server's own answer
   * (`firstMessageIsRequest`): a group chat you share means it is not.
   */
  const firstContact =
    !!single && !toSelf && !!existing && existing.canMessage && existing.conversationId == null && existing.leftConversationId == null && existing.firstMessageIsRequest;
  /** The same for several (OSO-1576): those a new group conversation reaches as a request. Not into one they already have. */
  const requested = useRequestedOf(picked.length > 1 && current == null ? picked.filter((u) => u.id !== self?.id) : []);

  // A group's "Opret gruppechat" means several people, so its list stays. The
  // live query, not the debounced one: that lags the cleared field after a
  // pick and would flash the old matches.
  const showList = !!inGroup || picked.length === 0 || adding || !!query.trim();
  // Not the one about to be opened instead: it would flash in place first. One
  // person's thread, or the one several people have (OSO-1563: `toUserIds`;
  // picked with "+", the list stays up and the banner below says where it goes).
  // A shared link stays on its page: the message is written here, whoever it is to.
  const threadId = !link && !showList && picked.length > 0 && !toSelf && !opensAtOnce ? (current ?? undefined) : undefined;
  // Where a thread may be shown in place (one person, or several with the list
  // down): none until the lookup answers, so it does not flash before it.
  // Several while picking: shown, held by `lookingUp`. A shared link's composer
  // stays up through a pick: nothing is shown in place of it (sending waits
  // for the lookup).
  const composerUp = (picked.length > 0 || !!link) && !threadId && !(!link && lookingUp && (single || !showList)) && rejoinId == null;

  /**
   * `link`: into the draft of the composer about to mount — here in the
   * render, as a composer reads its draft once, on mount. Once per draft (a
   * link taken out stays out); while this screen's composer stays up, its
   * draft follows the chips by itself (above).
   */
  const linked = useRef(new Set<string>());
  // A thread's draft as it was before the link went in, and with it: put back
  // if the reader picks someone else instead, unless they wrote in it meanwhile.
  const lent = useRef(new Map<string, { before: string; after: string }>());
  // The thread the reader goes on into: its draft keeps the link.
  const into = useRef<string | null>(null);
  const goTo = (id: number, query = "") => {
    into.current = `message:${id}`;
    if (stack === "beskeder") return router.replace(`/beskeder/${id}${query}`);
    // Off a tab's stack: this page goes, and the thread opens on Beskeder, the inbox under it (as Shell's `open`).
    router.back();
    router.navigate(`/beskeder/${id}${query}` as never, { withAnchor: true });
    router.navigate(`/beskeder/${id}${query}` as never, { withAnchor: true });
  };
  const composerWasUp = useRef(false);
  const addLink = (key: string) => {
    if (!link || linked.current.has(key)) return;
    linked.current.add(key);
    const before = getDraft(key)?.text ?? "";
    // Into a thread: the link as the reader left it in this screen's composer (edited, or with a
    // note), which this render has not moved yet; otherwise the link itself.
    const written = key === draftKey ? "" : (getDraft(composerKey.current ?? draftKey)?.text ?? "").trim();
    addToDraft(key, written || link);
    const after = getDraft(key)?.text ?? "";
    if (key !== draftKey && after !== before) lent.current.set(key, { before, after });
  };
  // A thread shown in place, the one about to be opened instead (your notes) or the
  // one "Deltag igen" goes back to: the message is written in ITS draft.
  const thread = threadId ?? opensAtOnce ?? rejoinId;
  if (thread) addLink(`message:${thread}`);
  else if (composerUp && !composerWasUp.current) addLink(draftKey);
  useEffect(() => {
    composerWasUp.current = composerUp;
  }, [composerUp]);
  // Left behind — another person picked instead: that thread's draft as it
  // was, so the link waits in nobody's message unasked. (The thread still in
  // view keeps it: it is the one the reader goes on into.)
  useEffect(() => {
    for (const [key, { before, after }] of lent.current) {
      if (key === `message:${thread}`) continue;
      const now = getDraft(key);
      if (now?.text === after) setDraft(key, before, now.mentions, now.title, now.labels);
      lent.current.delete(key);
      linked.current.delete(key);
    }
  }); // After every commit: a render that never committed may have lent a draft too.
  // Backed out of instead: every thread's draft as it was, but the one gone on into.
  useEffect(
    () => () => {
      for (const [key, { before, after }] of lent.current) {
        const now = getDraft(key);
        if (key !== into.current && now?.text === after) setDraft(key, before, now.mentions, now.title, now.labels);
      }
    },
    [],
  );

  const pick = (u: UserSummary) => {
    if (picked.length >= MAX_OTHERS) return setError(tm.tooMany);
    setError(null);
    Haptics.selectionAsync().catch(() => {});
    // A note to yourself is with nobody else: somebody picked next to you makes it theirs.
    setPicked((p) => [...p.filter((x) => x.id !== self?.id), u]);
    setQuery("");
    // Picking in a row keeps the keyboard; otherwise it goes, so the thread shows.
    if (adding || inGroup) input.current?.focus();
    else input.current?.blur();
  };
  const startAdding = () => {
    setAdding(true);
    input.current?.focus();
  };
  const unpick = (u: UserSummary) => {
    setError(null);
    const next = picked.filter((x) => x.id !== u.id);
    setPicked(next);
    if (!next.length) setAdding(false);
  };

  // "Ny gruppesamtale": only from the bare screen, where nothing else says what the conversation is for.
  const bare = !toUserId && !toUserIds && !group && !within && !postId && !link;
  const offerGroupChat = bare && picked.length === 0 && !query.trim();
  const [naming, setNaming] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [creating, setCreating] = useState(false);
  // `creating` lands a render late: two taps in one frame would both create.
  const creatingNow = useRef(false);
  // The name step is a step of this page: the "‹", Android's back and the swipe go back to the
  // people, not out of Ny besked. Anything bigger (the dock's Beskeder popping to the inbox) is a
  // leave and goes through. Not while creating: the thread then takes this page's place.
  const navigation = useNavigation();
  usePreventRemove(naming && !creating, ({ data }) => {
    if (!isOneStepBack(data.action)) return navigation.dispatch(data.action);
    setNaming(false);
    setError(null);
  });
  // The step's name in the bar (the page's heading), and a "‹" that says "Tilbage", not "Tilbage til Beskeder".
  useLayoutEffect(() => {
    if (!bare) return;
    navigation.setOptions({
      title: naming ? tm.newGroupChat : tm.newMessage,
      headerLeft: naming ? () => <HeaderBack /> : () => <NewMessageBack />,
    });
  }, [navigation, bare, naming, tm]);
  const createGroupChat = async () => {
    // The name is optional: without one it is titled by who is in it.
    const name = groupName.trim() || null;
    if (creatingNow.current) return;
    creatingNow.current = true;
    setCreating(true);
    setError(null);
    try {
      const id = (await api.createGroupConversation(name)).data.id;
      qc.invalidateQueries({ queryKey: conversationsKey });
      // The thread in this page's place, which opens "Tilføj deltagere" with the link over itself: back is the thread.
      goTo(id, "?tilfoej=1");
    } catch {
      setError(tm.createFailed);
      creatingNow.current = false;
      setCreating(false);
    }
  };

  const [rejoining, setRejoining] = useState(false);
  const rejoin = async (id: number) => {
    setRejoining(true);
    setError(null);
    try {
      await api.rejoin(id);
      qc.invalidateQueries({ queryKey: conversationsKey });
      qc.invalidateQueries({ queryKey: ["dm", "messaging"] });
      goTo(id);
    } catch {
      setError(tm.rejoinFailed);
      setRejoining(false);
    }
  };

  const send = async (text: string) => {
    // A shared link's composer is up before anybody is picked: it says who is missing.
    // The text stays (`holdOnSend`).
    if (!picked.length) return setError(tm.pickRecipient);
    if (sending || lookingUp) return;
    setSending(true);
    setError(null);
    try {
      let id: number;
      // The post goes with the text wherever the message lands: its card is over this composer.
      const body = postLink ? shareMessage(postLink, text) : text;
      if (current != null) {
        await api.send(current, body);
        id = current;
      } else {
        id = (await api.createConversation(picked.map((u) => u.id), body)).data.id;
        // The ordinary rename, so the room says who named it; one that fails leaves it unnamed, not unsent.
        if (allPicked && scope) await api.rename(id, scope.name).catch(() => {});
      }
      qc.invalidateQueries({ queryKey: conversationsKey });
      // The lookups too, as `rejoin` does: a cached "no conversation yet" would
      // let the next Ny besked to the same people start a second one.
      qc.invalidateQueries({ queryKey: ["dm", "messaging"] });
      // Only now: a send that failed keeps its text (`holdOnSend`). The draft
      // directly too — the composer is gone if the chips were removed meanwhile.
      setDraft(draftKey, "", []);
      composer.current?.clear();
      if (link) {
        // Back to what was shared, told who it went to.
        toast(picked.length > 1 ? tm.sentToMany(picked.length) : tm.sentTo(toSelf ? tm.yourself : (picked[0].name ?? tc.unknown)));
        // Opened from a web link with nothing under it: the feed, not a back to nowhere.
        return router.canGoBack() ? router.back() : router.replace("/");
      }
      // The keyboard stays up in the thread, for the next message (OSO-1103).
      goTo(id, "?fokus=1");
    } catch {
      setError(tm.messageNotSent);
      setSending(false);
    }
  };

  // A post only a group's members may read: nobody else is ever offered — not while
  // the group loads, nor when it cannot be found or the reader is no longer in it.
  if (within && !active) {
    return (
      <View style={[styles.root, { backgroundColor: t.bg }]}>
        {groupQuery.isLoading ? <Loader /> : <Text style={[styles.note, { color: t.muted }]}>{tm.membersOnlyUnavailable}</Text>}
      </View>
    );
  }

  if (naming) {
    return (
      <View style={[styles.root, styles.naming, { backgroundColor: t.bg }]}>
        <Text accessibilityRole="header" style={[styles.namingHeading, { color: t.text }]}>{tm.newGroupChatHeading}</Text>
        <Text style={{ color: t.muted, lineHeight: 20 }}>{tm.newGroupChatBody}</Text>
        <TextField
          value={groupName}
          onChangeText={setGroupName}
          autoFocus
          placeholder={tm.nameConversation}
          accessibilityLabel={tm.conversationName}
          maxLength={80}
          returnKeyType="done"
          onSubmitEditing={createGroupChat}
          editable={!creating}
        />
        {error && <Text accessibilityRole="alert" style={{ color: t.danger }}>{error}</Text>}
        <Button label={tm.createConversation} onPress={createGroupChat} busy={creating} />
        <Button
          label={tc.cancel}
          variant="secondary"
          disabled={creating}
          onPress={() => {
            setNaming(false);
            setError(null);
          }}
        />
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: t.bg }]}>
      <RecipientField picked={picked} onUnpick={unpick} query={query} onQuery={setQuery} inputRef={input} autoFocus={!toUserId && !toUserIds && !postId && !link} onAdd={adding || inGroup ? undefined : startAdding} selfId={self?.id} />
      {leftOut !== null && <Text style={[styles.note, { color: t.muted }]}>{tm.postParticipants(leftOut)}</Text>}

      {rejoinId != null && !toSelf && (
        <View style={[styles.left, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.text, fontWeight: "600" }}>{tm.alreadyHaveConversation}</Text>
          <Button label={tm.returnToConversation} onPress={() => rejoin(rejoinId)} busy={rejoining} style={styles.leftButton} />
        </View>
      )}

      {/* Not over the thread itself, when it is shown in place. */}
      {current != null && !toSelf && !threadId && !opensAtOnce && !link && (
        <Pressable onPress={() => goTo(current)} accessibilityRole="link" style={[styles.existing, { backgroundColor: t.surface }]}>
          <MessagesIcon size={18} color={t.primary} />
          <Text style={{ color: t.text, flex: 1 }}>{tm.existingConversation}</Text>
          <Text style={{ color: t.primary, fontWeight: "600" }}>{tm.open}</Text>
        </Pressable>
      )}

      {!showList ? (
        // The thread brings its own composer; the spacer keeps Ny besked's at the bottom.
        threadId ? (
          <ThreadScreen key={threadId} id={threadId} embedded />
        ) : (
          <View style={styles.room}>
            {single && !toSelf && existing?.recipientReadOnly ? (
              // OSO-1577: they can read it, and not answer until they are verified.
              <Text style={[styles.request, { color: t.muted, backgroundColor: t.surface }]}>{tv.recipientReadOnly(firstName(single, locale))}</Text>
            ) : firstContact && single && (
              <Text style={[styles.request, { color: t.muted, backgroundColor: t.surface }]}>{tm.requestNotice(firstName(single, locale))}</Text>
            )}
          </View>
        )
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(u) => ("heading" in u ? `h-${u.heading}` : String(u.id))}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <>
            {offerGroupChat && <ButtonRow icon="people-outline" label={tm.newGroupChat} accessibilityHint={tm.newGroupChatHint} onPress={() => setNaming(true)} />}
            {/* The list's heading (WCAG 1.3.1). The suggestions' two are rows of the list (`rows`). */}
            {(typed || active) && (
              <View style={styles.sectionRow}>
                <Text accessibilityRole="header" style={[styles.section, { color: t.muted }]}>
                  {typed ? tm.peopleHeader : tm.groupMembers(active!.name)}
                </Text>
                {!typed && allOthers.length > 0 && picked.length < MAX_OTHERS && (
                  <Pressable onPress={pickAll} accessibilityRole="button" hitSlop={8} style={styles.pickAll}>
                    <Text style={{ color: t.primary, fontWeight: "600" }}>{tm.selectAll}</Text>
                  </Pressable>
                )}
              </View>
            )}
            </>
          }
          ListEmptyComponent={
            // "Nobody" only for an answer to what is typed now; your contacts are drawn before it.
            typed && (answered || failed) ? (
              <Text style={[styles.empty, { color: t.muted }]}>{failed ? (typeof failed === "object" ? failed.said : tp.failed(failed)) : tm.noRecipients(typed)}</Text>
            ) : typed ? (
              <Loader />
            ) : among && !members && membersFailed ? (
              // The day's allowance of people, say: never a blank page under the group's heading.
              <Text style={[styles.empty, { color: t.muted }]}>{serverMessage(membersFailed, tp.failed("theta"))}</Text>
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
          renderItem={({ item }) =>
            "heading" in item ? (
              <Text accessibilityRole="header" style={[styles.section, { color: t.muted }]}>
                {item.heading}
              </Text>
            ) : (
              <PersonRow user={item} onPress={() => pick(item)} selfId={self?.id} />
            )
          }
        />
      )}

      {/* Several picked: who gets the first message as a request (OSO-1576), over the composer that sends it. */}
      {composerUp && requested.length > 0 && (
        <Text style={[styles.groupRequest, { color: t.muted }]}>{tm.groupRequestNotice(requested.map((u) => firstName(u, locale)))}</Text>
      )}
      {error && <Text style={[styles.error, { color: t.danger }]}>{error}</Text>}
      {/* Not beside "Deltag igen i samtalen": that conversation is where to write, as on the web. */}
      {composerUp && (
        <StickyComposer bottomInset={insets.bottom}>
          {/* The text is a draft (the web's `message:new`): it outlives this
              composer, which goes with the last recipient, and the screen. */}
          <Composer
            ref={composer}
            t={t}
            bottomInset={insets.bottom}
            replyTo={null}
            editing={null}
            onCancel={() => {}}
            onSend={send}
            draftKey={draftKey}
            holdOnSend
            sending={sending || lookingUp}
            // The post this conversation is about, sent as a link under the text.
            above={postLink && leftOut !== null ? <LinkPreviewCard url={postLink} t={t} onOpenPath={openPath} /> : undefined}
            // The post alone only starts a conversation: never an empty message into one.
            allowEmpty={!!postLink && current == null}
          />
        </StickyComposer>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  naming: { padding: 16, gap: 12 },
  namingHeading: { fontSize: 18, fontWeight: "700", lineHeight: 24 },
  left: { gap: 8, margin: 12, padding: 14, borderRadius: 12 },
  leftButton: { alignSelf: "flex-start", marginTop: 4 },
  existing: { flexDirection: "row", alignItems: "center", gap: 10, margin: 12, padding: 12, borderRadius: 12 },
  sectionRow: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" },
  // Nearer the names it heads than the field above (proximity).
  section: { flexShrink: 1, fontSize: 13, fontWeight: "600", paddingHorizontal: 16, paddingTop: 20, paddingBottom: 4 },
  pickAll: { paddingHorizontal: 16, paddingBottom: 4 },
  empty: { textAlign: "center", padding: 24, lineHeight: 20 },
  error: { textAlign: "center", paddingBottom: 6 },
  groupRequest: { textAlign: "center", fontSize: 13, lineHeight: 18, paddingHorizontal: 16, paddingBottom: 6 },
  note: { fontSize: 13, paddingHorizontal: 16, paddingTop: 8 },
  room: { flex: 1, justifyContent: "flex-end", padding: 16 },
  request: { alignSelf: "center", textAlign: "center", fontSize: 14, lineHeight: 20, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, overflow: "hidden" },
});
