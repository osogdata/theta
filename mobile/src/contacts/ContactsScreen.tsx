import { router, useNavigation } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { AccessibilityInfo, findNodeHandle, Pressable, StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import type { UserSummary } from "../dm/types";
import { useOnReturn, useRefresh } from "../group/ui";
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
import { HeaderStart, pullBearing } from "../ui/HeaderButtons";
import { BadgeCheckIcon, Ionicons } from "../ui/icons";
import { CARD_INSET, EDGE } from "../ui/layout";
import { ButtonRow, ListScreen, NavRow, Section, SectionHeading } from "../ui/List";
import { Loader } from "../ui/Loading";
import { MoreButton } from "../ui/MoreButton";
import { SearchField } from "../ui/SearchField";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { ToastProvider } from "../ui/Toast";
import { useContactWrite, useMyContacts } from "./hooks";

/** From this many contacts on, the list has a search over it; fewer are read at a glance. */
const SEARCH_FROM = 6;
/** Contacts drawn before "Vis alle". A search looks through all of them (the web's FIRST). */
const FIRST = 20;

/**
 * KONTAKTER ON YOUR OWN PROFILE (OSO-2341, spec 2026-12-13-kontakter-design R10):
 * one row under the profile card, "Kontakter" with what there is ("3 kontakter,
 * 1 anmodning", a badge while requests wait), so the profile's menu under it
 * stays in reach. It opens the list as a sheet over the profile (`/kontakter`,
 * app/kontakter.tsx). Read again when the profile comes back to the front: the
 * sheet closed, a profile's button pressed meanwhile.
 */
export function ContactsRow() {
  const tm = useT(m);
  const { openPath } = useShell();
  const query = useMyContacts();
  useOnReturn(() => void query.refetch());
  const data = query.data;
  const parts = data ? [data.contacts.length > 0 && tm.contactCount(data.contacts.length), data.incoming.length > 0 && tm.requestCount(data.incoming.length)].filter(Boolean).join(", ") : "";
  return (
    // Out to the screen's edge: the section stands at EDGE as on any list screen, the page already did CARD_INSET.
    <View style={styles.whole}>
      <Section>
        <NavRow
          label={tm.title}
          hint={data ? parts || tm.noneYet : undefined}
          badge={data?.incoming.length}
          // The hint counts the requests already: the badge's "2 venter" would say it twice.
          accessibilityLabel={data ? `${tm.title}, ${parts || tm.noneYet}` : tm.title}
          onPress={() => openPath("/kontakter")}
        />
      </Section>
    </View>
  );
}

/**
 * KONTAKTER (OSO-2341, spec D11 and R10): the sheet over your own profile,
 * where its row, `/kontakter` and a notification of several requests rolled
 * into one lead (src/shell/routes.ts); one request opens the asker's profile. Top to bottom: the requests waiting on you (Accepter /
 * Afvis), your contacts A-Å (a row opens the profile; its ⋮ has Send besked and
 * Fjern som kontakt), 20 then "Vis alle", with a search over all from
 * SEARCH_FROM, and "Sendt", your own requests, each with Træk tilbage. A
 * contact is only ever made by a request accepted (R1). Del din profil is the
 * profile card's share button (R8). Nothing at all yet: one line on what
 * contacts are, pointing to that button.
 *
 * A modal over the tabs (app/_layout.tsx), so what it opens (a profile, a
 * conversation) closes it first: the shell opens a path once the tabs are in
 * front again. Its toasts are its own: on iOS a modal covers the app's.
 * Only the reader ever sees any of it: every list is `GET /me/contacts`.
 */
/** 48dp, so TalkBack and the scanners see the whole target, not just the glyph. */
const closeTarget = { minWidth: 48, minHeight: 48, justifyContent: "center" } as const;

export function ContactsScreen() {
  return (
    <ToastProvider>
      <ContactsList />
    </ToastProvider>
  );
}

function ContactsList() {
  const tm = useT(m);
  const tc = useT(common);
  const t = useTheme();
  const api = useApi();
  const navigation = useNavigation();
  const sheet = useActionSheet();
  const { confirm } = useConfirm();
  const { openPath } = useShell();
  const query = useMyContacts();
  const refresh = useRefresh(() => query.refetch());
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const { busy, run } = useContactWrite();

  /** Once: a second tap while the sheet slides away would go back a screen under it. */
  const leaving = useRef(false);
  const close = () => {
    if (leaving.current) return false;
    leaving.current = true;
    if (router.canGoBack()) router.back();
    else router.replace("/");
    return true;
  };
  useLayoutEffect(() => {
    navigation.setOptions({
      title: tm.title,
      headerLeft: () => (
        <HeaderStart>
          <Pressable onPress={close} accessibilityRole="button" accessibilityLabel={tc.close} style={closeTarget}>
            <Ionicons name="close" size={26} color={t.text} style={pullBearing(6)} />
          </Pressable>
        </HeaderStart>
      ),
    });
  }, [navigation, t, tm, tc]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Leaves the sheet for `go`: the shell holds a path opened meanwhile until the tabs are in front. */
  const leave = (go: () => void) => {
    if (close()) go();
  };

  const data = query.data;
  const nameOf = (u: UserSummary) => u.name ?? tc.unknown;
  const openProfile = (u: UserSummary) => leave(() => openPath(`/profil/${u.id}`));
  const empty = !!data && data.contacts.length === 0 && data.incoming.length === 0 && data.outgoing.length === 0;
  const term = search.trim().toLocaleLowerCase();
  const matching = data ? (term ? data.contacts.filter((c) => nameOf(c.user).toLocaleLowerCase().includes(term)) : data.contacts) : [];
  const shown = term || showAll ? matching : matching.slice(0, FIRST);

  const revealed = useRevealFocus(showAll);

  const contactMenu = (u: UserSummary, message: () => void) =>
    sheet(nameOf(u), [
      // The sheet closes once the lookup has answered (`useMessagePerson`'s `beforeOpen`), not before.
      { text: tm.sendMessage, icon: "messages", onPress: message },
      {
        text: tm.remove,
        icon: "person-remove-outline",
        destructive: true,
        onPress: () => confirm(tm.removeTitle(nameOf(u)), tm.removeBody, tm.remove, () => void run(`remove:${u.id}`, u.id, () => api.removeContact(u.id), () => tm.removed)),
      },
    ]);

  return (
    <ListScreen refreshControl={refresh}>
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
              {data.incoming.map((r) => (
                <PersonLine key={r.id} user={r.user} text={tm.wantsYou(nameOf(r.user))} onOpen={() => openProfile(r.user)}>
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
                    onLeave={close}
                  />
                ))}
                {shown.length < matching.length && <ButtonRow label={tm.showAll(matching.length)} onPress={() => setShowAll(true)} />}
              </Section>
            </>
          )}

          {data.outgoing.length > 0 && (
            <Section title={tm.sent}>
              {data.outgoing.map((r) => (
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
    </ListScreen>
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
  onLeave,
  personRef,
}: {
  user: UserSummary;
  name: string;
  onOpen: () => void;
  onMenu: (u: UserSummary, message: () => void) => void;
  /** Closes the sheet, once Send besked's lookup has answered. */
  onLeave: () => void;
  personRef?: Ref<View>;
}) {
  const tm = useT(m);
  const { go } = useMessagePerson(user.id, name, false, onLeave);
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
});
