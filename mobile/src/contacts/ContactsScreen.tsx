import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Stack } from "expo-router";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import webQr from "../../../next-app/lib/i18n/messages/cQr";
import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import type { UserSummary } from "../dm/types";
import { share } from "../group/share";
import { useOnReturn, useRefresh } from "../group/ui";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/contacts";
import verifiedName from "../i18n/messages/verifiedName";
import verification from "../i18n/messages/verification";
import { isReadOnly, openVerificationSheet } from "../verification/gate";
import { useMessagePerson } from "../profile/useMessagePerson";
import { useShell } from "../shell/Shell";
import { useActionSheet } from "../ui/ActionSheet";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { useConfirm } from "../ui/confirm";
import { Empty } from "../ui/Empty";
import { BadgeCheckIcon } from "../ui/icons";
import { EDGE } from "../ui/layout";
import { ButtonRow, ListScreen, Section, SectionHeading } from "../ui/List";
import { Loader } from "../ui/Loading";
import { QrSheet } from "../ui/QrSheet";
import { ROW_MENU_ROOM, RowMenu } from "../ui/RowMenu";
import { SearchField } from "../ui/SearchField";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { contactLinkKey, useContactWrite, useMyContacts } from "./hooks";

/** From this many contacts on, the list has a search over it; fewer are read at a glance. */
const SEARCH_FROM = 6;

/**
 * KONTAKTER (OSO-2341, spec 2026-12-13-kontakter-design D11): the web's
 * `/kontakter`, native, opened from your own profile. Top to bottom: your
 * link (Del, Kopiér, QR, and a quiet "Udskift linket"), the requests waiting
 * on you (Accepter / Afvis), your contacts A-Å (a row opens the profile; its
 * ⋮ has Send besked and Fjern som kontakt), and "Sendt", your own requests,
 * each with Træk tilbage. Nothing at all yet: one line on what contacts are,
 * over the link.
 *
 * Only the reader ever sees any of it: every list is `GET /me/contacts`, the
 * reader's own relations.
 */
export function ContactsScreen() {
  const tm = useT(m);
  const tc = useT(common);
  const api = useApi();
  const sheet = useActionSheet();
  const { confirm } = useConfirm();
  const { dockSpace, openPath } = useShell();
  const query = useMyContacts();
  const [search, setSearch] = useState("");
  const { busy, run } = useContactWrite();
  // Read again when the screen comes back to the front (a profile's button pressed meanwhile), and on a pull.
  useOnReturn(() => void query.refetch());
  const refreshControl = useRefresh(() => query.refetch());

  const data = query.data;
  const nameOf = (u: UserSummary) => u.name ?? tc.unknown;
  const openProfile = (u: UserSummary) => openPath(`/profil/${u.id}`);
  const empty = !!data && data.contacts.length === 0 && data.incoming.length === 0 && data.outgoing.length === 0;
  const term = search.trim().toLocaleLowerCase();
  const shown = data ? (term ? data.contacts.filter((c) => nameOf(c.user).toLocaleLowerCase().includes(term)) : data.contacts) : [];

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
    <ListScreen dockSpace={dockSpace} refreshControl={refreshControl}>
      <Stack.Screen options={{ title: tm.title }} />
      {empty && <Empty icon="people-outline" title={tm.emptyTitle} text={tm.emptyText} />}
      <LinkSection />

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
                {shown.map((c) => (
                  <ContactRow key={c.user.id} user={c.user} name={nameOf(c.user)} onOpen={() => openProfile(c.user)} onMenu={contactMenu} />
                ))}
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

/** A contact's row: the person, and the ⋮ with Send besked (`useMessagePerson`, asked on the press) and Fjern som kontakt. */
function ContactRow({ user, name, onOpen, onMenu }: { user: UserSummary; name: string; onOpen: () => void; onMenu: (u: UserSummary, message: () => void) => void }) {
  const tm = useT(m);
  const { go } = useMessagePerson(user.id, name, false);
  return (
    <View style={{ paddingRight: ROW_MENU_ROOM }}>
      <PersonLine user={user} onOpen={onOpen} />
      <RowMenu label={tm.moreFor(name)} onPress={() => onMenu(user, () => void go())} />
    </View>
  );
}

/**
 * One person in a section: the face and the name (or `text`, a sentence
 * naming them), which open the profile; `children` (the row's buttons) under
 * the words, beside the press rather than in it.
 */
function PersonLine({ user, text, onOpen, children }: { user: UserSummary; text?: string; onOpen: () => void; children?: ReactNode }) {
  const t = useTheme();
  const tc = useT(common);
  const tn = useT(verifiedName);
  const name = user.name ?? tc.unknown;
  // The row is one link: a screen reader hears "Navn bekræftet" in its name, as a picker's row.
  const said = text ?? (user.nameVerified ? `${name}, ${tn.badge}` : name);
  return (
    <View>
      <Pressable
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

/**
 * DIT LINK (D3): the newest of your personal links, made if you have none —
 * whoever opens it becomes your contact. Del (the share sheet), Kopiér, the
 * QR code in its sheet, and "Udskift linket" quiet under them, behind a
 * confirm: the old one stops for everybody who has it.
 */
function LinkSection() {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const tq = useT(webQr);
  const tv = useT(verification);
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const { me } = useShell();
  // Making the link is a write: a read-only account (OSO-1577) is not asked to make one by looking,
  // which would bring the verification sheet up unasked; it gets the way to verify instead.
  const readOnly = isReadOnly(me?.verification);
  const link = useQuery({
    queryKey: contactLinkKey,
    queryFn: async () => (await api.contactLink()).data,
    enabled: !readOnly,
    // A refusal (a 403 that may not invite) says the same again: only a transport failure is retried.
    retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
  });
  const [qr, setQr] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const url = link.data?.url ?? null;

  const replace = async () => {
    setReplacing(true);
    try {
      qc.setQueryData(contactLinkKey, (await api.replaceContactLink()).data);
      toast(tm.replaced);
    } catch (e) {
      toast(serverMessage(e, tm.replaceFailed));
    }
    setReplacing(false);
  };
  const copy = () =>
    void Clipboard.setStringAsync(url!).then(
      () => SYSTEM_SAYS_COPIED || toast(tm.copied),
      () => toast(tm.copyFailed),
    );

  if (readOnly) {
    return (
      <Section title={tm.linkTitle} footer={tm.linkHelp}>
        <ButtonRow icon="shield-checkmark-outline" label={tv.verifyWithMitid} onPress={() => openVerificationSheet()} />
      </Section>
    );
  }
  if (!url) {
    // A refusal is the server's answer, and asking again would not change it: no "Prøv igen" for a 4xx.
    const refused = link.error instanceof ApiError && link.error.status >= 400 && link.error.status < 500;
    return (
      <Section title={tm.linkTitle} footer={link.isError ? serverMessage(link.error, tm.linkFailed) : tm.linkHelp}>
        {link.isError ? (refused ? null : <ButtonRow label={tc.tryAgain} busy={link.isFetching} onPress={() => void link.refetch()} />) : <Loader fill={false} />}
      </Section>
    );
  }
  return (
    <>
      <Section title={tm.linkTitle} footer={tm.linkHelp}>
        <Text selectable style={[styles.url, { color: t.text }]}>
          {url}
        </Text>
        <ButtonRow icon="share-outline" label={tm.share} accessibilityHint={tm.shareHint} onPress={() => void share(url, tm.shareTitle)} />
        <ButtonRow icon="copy-outline" label={tm.copy} accessibilityHint={tm.copyHint} onPress={copy} />
        <ButtonRow icon="qr-code-outline" label={tq.open} onPress={() => setQr(true)} />
      </Section>
      {/* Seldom needed, so a quiet line out of the way. */}
      <Pressable
        onPress={() => confirm(tm.replaceTitle, tm.replaceBody, tm.replace, () => void replace())}
        disabled={replacing}
        accessibilityRole="button"
        // Always named: Android keeps a stale "busy" description once the state clears.
        accessibilityLabel={tm.replace}
        accessibilityState={{ disabled: replacing, busy: replacing }}
        style={({ pressed }) => [styles.replace, (pressed || replacing) && { opacity: 0.5 }]}
      >
        <Text style={[styles.replaceText, { color: t.muted }]}>{tm.replace}</Text>
      </Pressable>
      <QrSheet url={qr ? url : null} onClose={() => setQr(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  url: { paddingHorizontal: 16, paddingVertical: 12, fontSize: 14 },
  // A finger's 48 tall in its own box (no hitSlop to fall outside it), in the place the 32 one had.
  replace: { alignSelf: "center", minHeight: 48, justifyContent: "center", marginTop: -20, marginBottom: 12 },
  replaceText: { fontSize: 13, textDecorationLine: "underline" },
  search: { marginHorizontal: EDGE, marginBottom: 8 },
  person: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8 },
  words: { flex: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  name: { fontSize: 16, flexShrink: 1 },
  // Under the words, lined up with them (16 + the 40pt face + 12).
  // Wrapping, so large text puts Afvis under Accepter instead of past the edge.
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 68, paddingRight: 16, paddingBottom: 8 },
  // A finger's 48 (Android's touch target), the regular Button's 44 and a little.
  tap: { minHeight: 48 },
});
