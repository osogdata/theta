import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { ActivityIndicator, Keyboard, ScrollView, StyleSheet, View } from "react-native";

import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { PersonRow, TypeMore, useContactSuggestions, useRecipientSearch } from "../dm/PeoplePicker";
import { ApiError } from "../dm/transport";
import { useTheme } from "../ui/theme";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, Section } from "../ui/List";
import { Text, TextInput } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { Loader } from "../ui/Loading";
import { Sheet } from "../ui/Sheet";
import { SheetTitle } from "../ui/SheetRow";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { QrSheet } from "../ui/QrSheet";
import { useT } from "../i18n";
import m from "../i18n/messages/admin";
import peopleSearch from "../i18n/messages/peopleSearch";
import common from "../i18n/messages/common";
import groupMessages from "../i18n/messages/group";
import subgroups from "../i18n/messages/subgroups";
import webQr from "../../../next-app/lib/i18n/messages/cQr";
import webAdmin from "../../../next-app/lib/i18n/messages/groupsAdmin2";
import { adminKey } from "../admin/hooks";
import { typedEmail } from "../admin/logic";
import type { GroupListItem as Group } from "./api";
import { share } from "./share";

/**
 * INVITING TO A GROUP (2026-12-03) — the two ways in, on Administration ›
 * Invitationer, as on the web (next-app/components/GroupInvite.tsx). The
 * open link is also Del link til gruppe's "Inviter til gruppen" sheet
 * (2026-12-12), which replaced the card's Inviter button.
 *
 * Who may use them is `group.can.invite`: every member of a public group, and
 * in a private or hidden one whoever the group's "Hvem kan invitere" names.
 * Deleting the open link and its join count stay with the admins (`manage`).
 */

const status = (e: unknown) => (e instanceof ApiError ? e.status : 0);

/** The group's one open link, shared by the sheet and the admin screen. */
export const inviteLinkKey = (slug: string) => [...adminKey(slug), "link"];

/**
 * INVITER EN PERSON: the DM picker (people you share a group with) or a typed
 * address. PICKING SENDS, as on the web. `onSent` lets the admin screen
 * refresh its list of invitations.
 */
export function InvitePersonSection({ slug, onSent }: { slug: string; onSent?: () => void }) {
  const t = useTheme();
  const api = useApi();
  const tm = useT(m);
  const tc = useT(common);
  const ts = useT(subgroups);
  const tp = useT(peopleSearch);
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  // Invited by name only from a shared group: the route refuses anybody else (OSO-1576). Nobody already in it (OSO-2343).
  const { typed, results, answered, hasMore, isFetching, failed } = useRecipientSearch(query, undefined, false, true, slug);
  const email = typedEmail(query);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ ok: boolean; text: string } | null>(null);
  // Shut by a pick until the next keystroke, so a refusal ("allerede sendt")
  // shows under the field, not under the list again.
  const [picked, setPicked] = useState(false);
  const open = !picked && !sending;
  const type = (text: string) => {
    // Only a real change: a keyboard committing the same text is not typing.
    if (text !== query) setPicked(false);
    setQuery(text);
  };
  const send = async (to: { userId: number } | { email: string }) => {
    const term = query;
    setPicked(true);
    // Picked: the keyboard goes, so the answer below the field shows.
    Keyboard.dismiss();
    setSending(true);
    // The last answer stays until the next one replaces it, so the drawer does not shrink and grow again.
    try {
      const invite = (await api.invite(slug, to)).data;
      // Whoever was invited is not suggested again (`notInGroup`).
      void qc.invalidateQueries({ queryKey: ["dm", "recipients"] });
      const who = invite.user ? invite.user.name?.trim() || tc.unknown : (invite.email ?? "");
      // OSO-1495 (D9): the parents accepting also joins, said with the confirmation.
      const parents = (invite.alsoJoins ?? []).map((g) => g.name);
      const sentText = invite.user ? tm.invitationSentTo(who) : tm.invitationSent;
      setSent({
        ok: true,
        text: parents.length > 0 ? `${sentText} ${ts.inviteeAlsoJoins(who, parents)}` : sentText,
      });
      // Cleared only if it still holds what was sent: a next name typed meanwhile stays.
      setQuery((now) => (now === term ? "" : now));
      // Picked from the contacts an empty field lists (OSO-2341): they stay up for the next one.
      if (!term.trim()) setPicked(false);
      onSent?.();
    } catch (e) {
      setSent({ ok: false, text: serverMessage(e, tm.somethingWentWrong) });
    }
    setSending(false);
  };

  // Nothing typed: your contacts (OSO-2341, D9), each marked "Kontakt"; the same pick sends.
  const contacts = useContactSuggestions(true, true, slug);
  // Typed: your contacts matching it at once, the search's answer under them (OSO-2363).
  const people = typed ? results : contacts;
  return (
    <Section
      title={tm.invitePerson}
      footer={<SteadyFooter help={tm.inviteHelp} message={sent} stale={sending} />}
    >
      <View style={styles.search}>
        <TextInput
          value={query}
          onChangeText={type}
          placeholder={tm.namePlaceholder}
          accessibilityLabel={tm.nameLabel}
          autoCapitalize="none"
          autoCorrect={false}
          style={[styles.input, { color: t.text }]}
        />
        {(sending || (isFetching && !!typed)) && <ActivityIndicator />}
      </View>
      {open && people.map((u) => <PersonRow key={u.id} user={u} onPress={() => void send({ userId: u.id })} />)}
      {open && hasMore && people.length > 0 && !failed && <TypeMore />}
      {/* Under the contacts it already offered (OSO-2363): the rest is missing, and says why. */}
      {open && !!typed && !!failed && people.length > 0 && (
        <Text style={[styles.none, { color: t.muted }]}>{typeof failed === "object" ? failed.said : tp.failed(failed)}</Text>
      )}
      {open && email && <ButtonRow icon="mail-outline" label={tm.sendInvitationTo(email)} onPress={() => void send({ email })} />}
      {/* Only for an answer to what is typed now. */}
      {open && !!typed && (answered || !!failed) && people.length === 0 && !email && (
        <Text style={[styles.none, { color: t.muted }]}>{failed ? (typeof failed === "object" ? failed.said : tp.failed(failed)) : tm.noPeopleFound}</Text>
      )}
    </Section>
  );
}

/**
 * The section's footer, where the answer to a pick REPLACES the help in the
 * same place: as tall as the help, so a short answer moves nothing, and a
 * longer one eases the drawer (or the page) to its new height. With reduced
 * motion it changes at once.
 */
function SteadyFooter({ help, message, stale }: { help: string; message: { ok: boolean; text: string } | null; stale: boolean }) {
  const t = useTheme();
  const reduced = useReducedMotion();
  const [helpH, setHelpH] = useState(0);
  const [messageH, setMessageH] = useState(0);
  const height = useSharedValue(0);
  const target = message ? Math.max(helpH, messageH) : helpH;
  useEffect(() => {
    if (!target) return;
    height.value = height.value === 0 || reduced ? target : withTiming(target, { duration: 200, easing: Easing.out(Easing.cubic) });
  }, [target, reduced, height]);
  const sized = useAnimatedStyle(() => (height.value > 0 ? { height: height.value } : {}));
  return (
    <Animated.View style={[styles.footerBox, sized]}>
      {/* Held in place, unseen, while the answer shows: its height is the footer's least. */}
      <Text
        onLayout={(e) => setHelpH(e.nativeEvent.layout.height)}
        accessibilityElementsHidden={!!message}
        importantForAccessibility={message ? "no-hide-descendants" : "auto"}
        style={[styles.footerText, { color: t.muted, opacity: message ? 0 : 1 }]}
      >
        {help}
      </Text>
      {message && (
        // Dimmed while the next invitation is on its way, so it does not read as that one's answer.
        <View style={[styles.footerOver, stale && { opacity: 0.5 }]} onLayout={(e) => setMessageH(e.nativeEvent.layout.height)}>
          <LiveText style={[styles.footerText, { color: message.ok ? t.green : t.danger }]}>{message.text}</LiveText>
        </View>
      )}
    </Animated.View>
  );
}

/**
 * ÅBENT INVITATIONSLINK. "Opret link" makes the group's link AND copies it:
 * the press is for sharing it. Once there is one: Del, Kopiér and QR; an admin
 * (`manage`) may also delete it and sees how many joined.
 */
export function OpenLinkSection({
  group,
  manage = false,
  onQr,
}: {
  group: Group;
  manage?: boolean;
  /** Inside a drawer: the QR code is the next drawer, opened by the caller once this one is down. */
  onQr?: (url: string) => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tm = useT(m);
  const tc = useT(common);
  const tg = useT(groupMessages);
  const ts = useT(subgroups);
  const tq = useT(webQr);
  const { confirm } = useConfirm();
  const slug = group.slug;
  const linkKey = inviteLinkKey(slug);
  const link = useQuery({
    queryKey: linkKey,
    queryFn: async () => (await api.inviteLink(slug)).data,
    enabled: group.can.invite,
  });
  const url = useQuery({
    queryKey: [...linkKey, link.data?.id],
    queryFn: async () => (await api.inviteLinkUrl(link.data!.id)).data.url,
    enabled: !!link.data,
    staleTime: Infinity,
  });
  const [linkBusy, setLinkBusy] = useState(false);
  // By the link's id: when that link goes, the sheet goes and does not reopen for the next one.
  const [qrLinkId, setQrLinkId] = useState<number | null>(null);

  const createLink = async () => {
    setLinkBusy(true);
    try {
      const made = (await api.createInviteLink(slug)).data;
      // Shown at once: the link exists now, whether or not copying it works.
      qc.setQueryData(linkKey, made);
      try {
        const minted = (await api.inviteLinkUrl(made.id)).data.url;
        // The shown link is this one: no second round trip to fetch it again.
        qc.setQueryData([...linkKey, made.id], minted);
        await Clipboard.setStringAsync(minted);
        if (!SYSTEM_SAYS_COPIED) toast(tm.copiedBang);
      } catch {
        toast(tm.couldNotCopyLink);
      }
    } catch {
      toast(tm.couldNotCreateLink);
    }
    setLinkBusy(false);
  };
  const deleteLink = (id: number) =>
    confirm(tm.deleteLinkTitle, tm.deleteLinkBody, tc.delete, async () => {
      try {
        await api.revokeInviteLink(id);
      } catch (e) {
        toast(status(e) === 404 ? tm.linkAlreadyDeleted : tm.couldNotDeleteLink);
        if (status(e) !== 404) return;
      }
      qc.setQueryData(linkKey, null);
    });

  return (
    <>
      <Section
        title={tm.openLink}
        footer={[
          tm.openLinkHelp,
          manage && link.data ? tm.joinCount(link.data.joinCount) : "",
          // OSO-1495 (D9): the parents the link also opens.
          (link.data?.alsoJoins?.length ?? 0) > 0 ? ts.linkAlsoJoins(link.data!.alsoJoins.map((g) => g.name)) : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {link.isLoading ? (
          <Loader />
        ) : link.data ? (
          [
            <ButtonRow
              key="share"
              icon="share-outline"
              label={tm.shareLink}
              disabled={!url.data}
              onPress={() => void share(url.data!, tg.inviteTo(group.name))}
            />,
            <ButtonRow
              key="copy"
              icon="copy-outline"
              label={tm.copyLink}
              disabled={!url.data}
              onPress={() =>
                void Clipboard.setStringAsync(url.data!).then(
                  () => SYSTEM_SAYS_COPIED || toast(tm.copiedBang),
                  () => toast(tm.couldNotCopyLink),
                )
              }
            />,
            <ButtonRow
              key="qr"
              icon="qr-code-outline"
              label={tq.open}
              disabled={!url.data}
              onPress={() => (onQr ? onQr(url.data!) : setQrLinkId(link.data!.id))}
            />,
            ...(manage ? [<ButtonRow key="delete" icon="trash-outline" destructive label={tm.deleteLink} onPress={() => deleteLink(link.data!.id)} />] : []),
          ]
        ) : (
          <ButtonRow icon="link-outline" label={tm.createLink} busy={linkBusy} onPress={() => void createLink()} />
        )}
      </Section>
      {!onQr && <QrSheet url={link.data && qrLinkId === link.data.id ? (url.data ?? null) : null} name={group.name} onClose={() => setQrLinkId(null)} />}
    </>
  );
}

/**
 * "INVITER TIL GRUPPEN" — Del link til gruppe's row for everybody the group
 * lets invite (`can.invite`), admins included (2026-12-12): the open link
 * alone. Inviting a person is Administration › Invitationer's.
 */
export function InviteSheet({ group, open, onClose }: { group: Group; open: boolean; onClose: () => void }) {
  const tw = useT(webAdmin);
  // One drawer at a time (ui/Sheet): QR-kode closes this one and opens its own.
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  return (
    <>
      <Sheet open={open} onClose={onClose} maxHeightRatio={0.85}>
        <ScrollView keyboardShouldPersistTaps="handled">
          <SheetTitle>{tw.inviteToGroup}</SheetTitle>
          <OpenLinkSection
            group={group}
            onQr={(u) => {
              onClose();
              setQrUrl(u);
            }}
          />
        </ScrollView>
      </Sheet>
      <QrSheet url={qrUrl} name={group.name} onClose={() => setQrUrl(null)} />
    </>
  );
}

const styles = StyleSheet.create({
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  input: { flex: 1, fontSize: 16, minHeight: 48 },
  none: { paddingHorizontal: 16, paddingVertical: 12, fontSize: 15 },
  footerBox: { marginHorizontal: 16, marginTop: 6, overflow: "hidden" },
  footerText: { fontSize: 13, fontWeight: "400", lineHeight: 18 },
  footerOver: { position: "absolute", top: 0, left: 0, right: 0 },
});
