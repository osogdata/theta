import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";

import { share } from "../group/share";
import { useT } from "../i18n";
import admin from "../i18n/messages/admin";
import common from "../i18n/messages/common";
import m from "../i18n/messages/dm";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, Section } from "../ui/List";
import { Loader } from "../ui/Loading";
import { useQr } from "../ui/QrSheet";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { useApi } from "./hooks";

const linkKey = (id: number) => ["dm", "invite-link", id] as const;

/**
 * "DEL ET LINK" (OSO-1713): a group conversation's one invite link, at the top
 * of "Tilføj deltagere" for whoever `can.inviteLink`. With a live link: the
 * link and its QR code, drawn in place (the same drawing and "Del billede" as
 * `QrSheet`), Del, Kopiér, and a quiet "Udskift invitationslinket" under the
 * code, which stops the old one (not shown on a link made a moment ago).
 *
 * NO LINK IS MADE BY LOOKING. Without a live one there is a "Del et link"
 * button that makes it: a way into the conversation exists only because
 * somebody meant to share one. `create` is that intent already given ("Ny
 * gruppesamtale", made to be filled by its link): then it is made at once.
 *
 * The link is read again each time the screen opens, and nothing of the last
 * visit is shown meanwhile, neither the link nor its code: it may have been
 * replaced since. The URL is minted on demand; no read holds it.
 */
export function ConversationInviteLink({ id, name, create = false }: { id: number; name: string | null; create?: boolean }) {
  const t = useTheme();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tm = useT(m);
  const ta = useT(admin);
  const tc = useT(common);
  const { confirm } = useConfirm();
  const { width } = useWindowDimensions();
  const [making, setMaking] = useState(false);
  // `making` lands a render late: two taps in one frame would both ask.
  const makingNow = useRef(false);
  const link = useQuery({
    queryKey: linkKey(id),
    queryFn: async () => (await api.conversationInviteLink(id)).data,
  });
  const url = useQuery({
    queryKey: [...linkKey(id), link.data?.id],
    queryFn: async () => (await api.conversationInviteLinkUrl(id)).data.url,
    enabled: !!link.data,
    staleTime: Infinity,
  });
  const failed = link.isError || url.isError;
  // Only what is shown is drawn: nothing while the link is read again.
  const shown = !failed && !link.isFetching && link.data ? (url.data ?? null) : null;
  const qr = useQr(shown, name);

  /** The first link, or (`replace`) the next one in place of the live one. */
  const make = async (replace: boolean) => {
    if (makingNow.current) return;
    makingNow.current = true;
    setMaking(true);
    try {
      // Its id is new, so the URL is asked for again.
      qc.setQueryData(linkKey(id), (await api.createConversationInviteLink(id, replace)).data);
    } catch {
      toast(ta.couldNotCreateLink);
    }
    makingNow.current = false;
    setMaking(false);
  };
  // `create`: once, after the first read found none. Not part of the read: a later one (the app back in
  // front, the network back) must never make a link in place of one that was stopped meanwhile.
  const read = link.isSuccess && !link.isFetching;
  const created = useRef(false);
  useEffect(() => {
    if (!create || !read || created.current) return;
    created.current = true;
    if (!link.data) void make(false);
    // `make` closes over nothing that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [create, read]);
  const copy = () =>
    void Clipboard.setStringAsync(url.data!).then(
      () => SYSTEM_SAYS_COPIED || toast(ta.copiedBang),
      () => toast(ta.couldNotCopyLink),
    );

  return (
    <>
      {failed ? (
        <Section title={tm.shareALink} footer={tm.inviteLinkFailed}>
          <ButtonRow label={tc.tryAgain} busy={link.isFetching || url.isFetching} onPress={() => void (link.isError ? link.refetch() : url.refetch())} />
        </Section>
      ) : link.isFetching || (link.data && !shown) ? (
        <Section title={tm.shareALink} footer={tm.inviteLinkHelp}>
          <Loader />
        </Section>
      ) : !link.data ? (
        <Section title={tm.shareALink} footer={tm.inviteLinkHelp}>
          <ButtonRow icon="link-outline" label={tm.shareALink} busy={making} onPress={() => void make(false)} />
        </Section>
      ) : (
        <>
          <Section title={tm.shareALink} footer={[tm.inviteLinkHelp, link.data.joinCount ? tm.inviteJoinCount(link.data.joinCount) : ""].filter(Boolean).join(" ")}>
            <Text selectable style={[styles.url, { color: t.text }]}>
              {shown}
            </Text>
            <View style={styles.qr}>
              {/* As wide as the column, up to the web's 16rem. */}
              {qr.picture(Math.min(width - 64, 256))}
              {qr.actions}
              {/* Seldom needed, so a quiet line out of the way; not on a link made a moment ago. */}
              {!create && (
                <Pressable
                  onPress={() => confirm(tm.newLinkTitle, tm.newLinkBody, tm.newLink, () => void make(true))}
                  disabled={making}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: making, busy: making }}
                  style={({ pressed }) => [styles.replace, (pressed || making) && { opacity: 0.5 }]}
                >
                  <Text style={[styles.replaceText, { color: t.muted }]}>{tm.newLink}</Text>
                </Pressable>
              )}
            </View>
            <ButtonRow icon="share-outline" label={ta.shareLink} onPress={() => void share(shown!, tm.inviteShareTitle(name))} />
            <ButtonRow icon="copy-outline" label={ta.copyLink} onPress={copy} />
          </Section>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  url: { paddingHorizontal: 16, paddingVertical: 12, fontSize: 14 },
  qr: { paddingHorizontal: 16, paddingBottom: 12, gap: 12 },
  replace: { alignSelf: "center", minHeight: 32, justifyContent: "center" },
  replaceText: { fontSize: 13, textDecorationLine: "underline" },
});
