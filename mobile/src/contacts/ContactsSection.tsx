import { useFocusEffect, useNavigation } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { AccessibilityInfo, findNodeHandle, Pressable, StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import type { UserSummary } from "../dm/types";
import { useOnReturn } from "../group/ui";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/contacts";
import verifiedName from "../i18n/messages/verifiedName";
import { useMessagePerson } from "../profile/useMessagePerson";
import { useShell } from "../shell/Shell";
import { useActionSheet } from "../ui/ActionSheet";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { useConfirm } from "../ui/confirm";
import { Empty } from "../ui/Empty";
import { BadgeCheckIcon, Ionicons } from "../ui/icons";
import { CARD_INSET, EDGE } from "../ui/layout";
import { ButtonRow, Section, SectionHeading } from "../ui/List";
import { Loader } from "../ui/Loading";
import { MoreButton } from "../ui/MoreButton";
import { SearchField } from "../ui/SearchField";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { useContactWrite, useMyContacts } from "./hooks";

/** From this many contacts on, the list has a search over it; fewer are read at a glance. */
const SEARCH_FROM = 6;
/**
 * Short, so the own profile's menu under it (Indstillinger … Log ud) stays in reach (spec R9): the
 * contacts drawn before "Vis alle" (a search looks through all of them), the requests before "Vis alle
 * anmodninger". Sendt starts folded into one row.
 */
const FIRST = 5;
const FIRST_REQUESTS = 3;

/**
 * KONTAKTER (OSO-2341, spec 2026-12-13-kontakter-design D11 and R7): the
 * section under the card of your own profile, where `/kontakter` (a contact
 * request's notification, an old link) lands (src/shell/routes.ts). Top to
 * bottom: the requests waiting on you (Accepter / Afvis), your contacts A-Å
 * (a row opens the profile; its ⋮ has Send besked and Fjern som kontakt), and
 * "Sendt", your own requests, each with Træk tilbage, folded into one row
 * until it is opened (R9: 3 requests and 5 contacts first). A contact is only ever
 * made by a request accepted (R1). Del din profil is the card's share button,
 * beside Redigér (R8, ShareProfileButton). Nothing at all yet: one line on
 * what contacts are, pointing to that button.
 *
 * Inside the profile's own scroll view, so rows are mapped, not a virtualized
 * list; from SEARCH_FROM contacts on, the search keeps a long list short.
 * Only the reader ever sees any of it: every list is `GET /me/contacts`, the
 * reader's own relations. `onReady`: where it starts, once its lists (or
 * their failure) are drawn and the page below it is as long as it will be,
 * for the profile to scroll to; `headingRef`, for the screen reader's focus there.
 */
export function ContactsSection({ onReady, headingRef }: { onReady?: (y: number) => void; headingRef?: Ref<ComponentRef<typeof Text>> }) {
  const tm = useT(m);
  const tc = useT(common);
  const t = useTheme();
  const api = useApi();
  const sheet = useActionSheet();
  const { confirm } = useConfirm();
  const { openPath } = useShell();
  const query = useMyContacts();
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [allRequests, setAllRequests] = useState(false);
  const [sentOpen, setSentOpen] = useState(false);
  // Left, it starts over: no search, the first rows, Sendt folded. Not for a screen pushed on top (a contact's
  // profile): back from it, the search and "Vis alle" are as they were, as the profile's editor does.
  const navigation = useNavigation();
  useFocusEffect(
    useCallback(() => {
      const topKey = () => {
        const s = navigation.getState();
        return s?.routes[s.index ?? s.routes.length - 1]?.key;
      };
      const mine = topKey();
      return () => {
        if (topKey() !== mine) return;
        setSearch("");
        setShowAll(false);
        setAllRequests(false);
        setSentOpen(false);
      };
    }, [navigation]),
  );
  const { busy, run } = useContactWrite();
  // Read again when the profile comes back to the front (a profile's button pressed meanwhile).
  useOnReturn(() => void query.refetch());

  const data = query.data;
  const nameOf = (u: UserSummary) => u.name ?? tc.unknown;
  const openProfile = (u: UserSummary) => openPath(`/profil/${u.id}`);
  const empty = !!data && data.contacts.length === 0 && data.incoming.length === 0 && data.outgoing.length === 0;
  const term = search.trim().toLocaleLowerCase();
  const matching = data ? (term ? data.contacts.filter((c) => nameOf(c.user).toLocaleLowerCase().includes(term)) : data.contacts) : [];
  const shown = term || showAll ? matching : matching.slice(0, FIRST);
  const incoming = data ? (allRequests ? data.incoming : data.incoming.slice(0, FIRST_REQUESTS)) : [];
  const loaded = !!data || query.isError;

  const revealed = useRevealFocus(showAll);
  const revealedRequest = useRevealFocus(allRequests);

  const contactMenu = (u: UserSummary, message: () => void) =>
    sheet(nameOf(u), [
      { text: tm.sendMessage, icon: "messages", onPress: message },
      {
        text: tm.remove,
        icon: "person-remove-outline",
        destructive: true,
        onPress: () => confirm(tm.removeTitle(nameOf(u)), tm.removeBody, tm.remove, () => void run(`remove:${u.id}`, u.id, () => api.removeContact(u.id), () => tm.removed)),
      },
    ]);

  return (
    // Out to the screen's edge: the sections stand at EDGE as on any list screen, the page already did CARD_INSET.
    <View onLayout={(e) => loaded && onReady?.(e.nativeEvent.layout.y)} style={styles.whole}>
      <Text ref={headingRef} accessibilityRole="header" style={[styles.heading, { color: t.text }]}>
        {tm.title}
      </Text>
      {empty && <Empty icon="people-outline" title={tm.emptyTitle} text={tm.emptyText} />}

      {!data ? (
        query.isError ? (
          <Section footer={tm.loadFailed}>
            <ButtonRow label={tc.tryAgain} busy={query.isFetching} onPress={() => void query.refetch()} />
          </Section>
        ) : (
          <Loader fill={false} label={tm.loading} />
        )
      ) : (
        <>
          {data.incoming.length > 0 && (
            <Section title={tm.requests}>
              {incoming.map((r, i) => (
                <PersonLine
                  key={r.id}
                  user={r.user}
                  text={tm.wantsYou(nameOf(r.user))}
                  onOpen={() => openProfile(r.user)}
                  pressRef={allRequests && i === FIRST_REQUESTS ? revealedRequest : undefined}
                >
                  <View style={styles.buttons}>
                    <Button
                      label={tm.accept}
                      accessibilityLabel={tm.acceptFor(nameOf(r.user))}
                      busy={busy === `accept:${r.id}`}
                      disabled={busy !== null && busy !== `accept:${r.id}`}
                      onPress={() => void run(`accept:${r.id}`, r.user.id, () => api.acceptContactRequest(r.id), (a) => (a.data.state === "contact" ? tm.nowContact(nameOf(r.user)) : null))}
                      style={styles.tap}
                    />
                    <Button
                      variant="secondary"
                      label={tm.decline}
                      accessibilityLabel={tm.declineFor(nameOf(r.user))}
                      busy={busy === `decline:${r.id}`}
                      disabled={busy !== null && busy !== `decline:${r.id}`}
                      onPress={() => void run(`decline:${r.id}`, r.user.id, () => api.declineContactRequest(r.id), () => tm.declined)}
                      style={styles.tap}
                    />
                  </View>
                </PersonLine>
              ))}
              {incoming.length < data.incoming.length && <ButtonRow label={tm.showAllRequests(data.incoming.length)} onPress={() => setAllRequests(true)} />}
            </Section>
          )}

          {data.contacts.length > 0 && (
            <>
              <SectionHeading title={tm.yourContacts} />
              {data.contacts.length >= SEARCH_FROM && <SearchField value={search} onChangeText={setSearch} placeholder={tm.search} style={styles.search} />}
              <Section footer={term && shown.length === 0 ? tm.noMatch(search.trim()) : undefined}>
                {shown.map((c, i) => (
                  <ContactRow
                    key={c.user.id}
                    personRef={showAll && i === FIRST ? revealed : undefined}
                    user={c.user}
                    name={nameOf(c.user)}
                    onOpen={() => openProfile(c.user)}
                    onMenu={contactMenu}
                  />
                ))}
                {shown.length < matching.length && <ButtonRow label={tm.showAll(matching.length)} onPress={() => setShowAll(true)} />}
              </Section>
            </>
          )}

          {data.outgoing.length > 0 && (
            <Section>
              <Pressable
                onPress={() => setSentOpen(!sentOpen)}
                accessibilityRole="button"
                accessibilityLabel={tm.sentLabel(data.outgoing.length)}
                accessibilityState={{ expanded: sentOpen }}
                style={({ pressed }) => [styles.fold, pressed && { backgroundColor: t.surface2 }]}
              >
                <Text style={[styles.name, styles.foldLabel, { color: t.text }]}>{tm.sentCount(data.outgoing.length)}</Text>
                <Ionicons name={sentOpen ? "chevron-up" : "chevron-down"} size={20} color={t.muted} />
              </Pressable>
              {sentOpen && data.outgoing.map((r) => (
                <PersonLine key={r.id} user={r.user} onOpen={() => openProfile(r.user)}>
                  <View style={styles.buttons}>
                    <Button
                      variant="secondary"
                      label={tm.withdraw}
                      accessibilityLabel={tm.withdrawFor(nameOf(r.user))}
                      busy={busy === `withdraw:${r.id}`}
                      disabled={busy !== null && busy !== `withdraw:${r.id}`}
                      onPress={() => void run(`withdraw:${r.id}`, r.user.id, () => api.withdrawContactRequest(r.id), () => tm.withdrawn)}
                      style={styles.tap}
                    />
                  </View>
                </PersonLine>
              ))}
            </Section>
          )}
        </>
      )}
    </View>
  );
}

/**
 * "Vis alle" goes as it is pressed: the screen reader's focus to the first row it showed (`on`).
 * A moment after, as useReturnFocus: TalkBack drops a focus set in the same frame as the rows are drawn.
 */
function useRevealFocus(on: boolean) {
  const revealed = useRef<View>(null);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => {
      const node = findNodeHandle(revealed.current);
      if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 150);
    return () => clearTimeout(timer);
  }, [on]);
  return revealed;
}

/** A contact's row: the person, and the ⋮ with Send besked (`useMessagePerson`, asked on the press) and Fjern som kontakt. */
function ContactRow({
  user,
  name,
  onOpen,
  onMenu,
  personRef,
}: {
  user: UserSummary;
  name: string;
  onOpen: () => void;
  onMenu: (u: UserSummary, message: () => void) => void;
  personRef?: Ref<View>;
}) {
  const tm = useT(m);
  const { go } = useMessagePerson(user.id, name, false);
  return (
    <View style={styles.row}>
      <PersonLine user={user} onOpen={onOpen} pressRef={personRef} />
      {/* RowMenu's ⋮, at a finger's 48 rather than its 44. */}
      <View style={styles.menuSlot} pointerEvents="box-none">
        <MoreButton label={tm.moreFor(name)} onPress={() => onMenu(user, () => void go())} style={styles.menu} />
      </View>
    </View>
  );
}

/**
 * One person in a section: the face and the name (or `text`, a sentence
 * naming them), which open the profile; `children` (the row's buttons) under
 * the words, beside the press rather than in it.
 */
function PersonLine({
  user,
  text,
  onOpen,
  pressRef,
  children,
}: {
  user: UserSummary;
  text?: string;
  onOpen: () => void;
  pressRef?: Ref<View>;
  children?: ReactNode;
}) {
  const t = useTheme();
  const tc = useT(common);
  const tn = useT(verifiedName);
  const name = user.name ?? tc.unknown;
  // The row is one link: a screen reader hears "Navn bekræftet" in its name, as a picker's row.
  const said = text ?? (user.nameVerified ? `${name}, ${tn.badge}` : name);
  return (
    <View>
      <Pressable
        ref={pressRef}
        onPress={onOpen}
        accessibilityRole="link"
        accessibilityLabel={said}
        style={({ pressed }) => [styles.person, pressed && { backgroundColor: t.surface2 }]}
      >
        <Avatar user={user} size={40} />
        <View style={styles.words}>
          <Text style={[styles.name, { color: t.text }]}>{text ?? name}</Text>
          {/* A mark, not a button: the row is the press. */}
          {user.nameVerified && !text && <BadgeCheckIcon size={15} color={t.blue} />}
        </View>
      </Pressable>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  whole: { marginHorizontal: -CARD_INSET },
  // The profile's box titles' size (17, semibold), over the sections' own small headings, at their inset.
  heading: { fontSize: 17, fontWeight: "600", marginHorizontal: EDGE + 16, marginBottom: 12 },
  search: { marginHorizontal: EDGE, marginBottom: 8 },
  person: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8 },
  words: { flex: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  name: { fontSize: 16, flexShrink: 1 },
  // Under the words, lined up with them (16 + the 40pt face + 12).
  // Wrapping, so large text puts Afvis under Accepter instead of past the edge.
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 68, paddingRight: 16, paddingBottom: 8 },
  // A finger's 48 (Android's touch target), the regular Button's 44 and a little.
  tap: { minHeight: 48 },
  row: { paddingRight: 48 },
  menuSlot: { position: "absolute", right: 0, top: 0, bottom: 0, width: 48, justifyContent: "center" },
  menu: { width: 48, minHeight: 48, flex: 1 },
  // Sendt's fold: a list row's height and inset (List's ButtonRow), the chevron at its end.
  fold: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 10 },
  foldLabel: { flex: 1 },
});
