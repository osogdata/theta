import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/dm";
import { usePageColor } from "../shell/sides";
import { AvatarImage } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { Ionicons, MessagesIcon } from "../ui/icons";
import { Loader } from "../ui/Loading";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { openVerificationSheet, refusalCode } from "../verification/gate";
import { conversationsKey, useApi } from "./hooks";
import { ApiError } from "./transport";

/**
 * A GROUP CONVERSATION'S INVITE LINK, OPENED (OSO-1713): the web's
 * `/invitationer/samtale/<token>` as a screen, for somebody signed in (signed
 * out, the login screen offers the web page, where an account is made).
 *
 * It shows what the server lets a stranger see: the conversation's name, who
 * made the link and how many are in it, under a tile with Beskeder's sign and a
 * heading that says "gruppesamtalen", so it is not taken for a group's invitation. Never a message or a participant.
 * "Gå med i samtalen" seats the reader and opens the thread; somebody already
 * in it goes straight there.
 *
 * A LINK THAT DOES NOT WORK is one page whatever the reason (revoked, its
 * maker gone, a block, somebody who was removed): the server says 404 and
 * nothing more, on the read or only on the join.
 *
 * AN UNVERIFIED ACCOUNT'S JOIN IS KEPT (`403 joinHeld`): the verification
 * sheet says so, and the join runs once the person is verified.
 */
export function ConversationInviteScreen({ token }: { token: string }) {
  const t = useTheme();
  usePageColor(t.bg);
  const api = useApi();
  const qc = useQueryClient();
  const router = useRouter();
  const focused = useIsFocused();
  const tm = useT(m);
  const tc = useT(common);
  const preview = useQuery({
    queryKey: ["dm", "invite-preview", token],
    queryFn: async () => (await api.conversationInvitePreview(token)).data,
    retry: false,
  });
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dead, setDead] = useState(false);
  const [held, setHeld] = useState(false);
  // `joining` lands a render late: two taps in one frame would both ask.
  const joiningNow = useRef(false);

  // Already in it (or in by now: verified, and the kept join ran): the thread, in this page's place.
  const inId = preview.data?.alreadyParticipant ? preview.data.conversationId : null;
  // Learnt while another screen was in front (verifying opens the thread itself, over this page):
  // back here there is nothing left to show, and the thread is not opened a second time.
  const passed = useRef(false);
  // Once: this page leaves, whichever way, and nothing after it navigates again.
  const left = useRef(false);
  useEffect(() => {
    if (!inId || left.current) return;
    if (!focused) return void (passed.current = true);
    left.current = true;
    if (passed.current) router.dismissTo("/beskeder");
    else router.replace(`/beskeder/${inId}`);
  }, [inId, focused, router]);

  const data = preview.data;
  const sayHeld = () => openVerificationSheet({ heldConversation: data?.conversationName ?? tm.aGroupConversation });
  const join = async () => {
    if (joiningNow.current || left.current) return;
    joiningNow.current = true;
    setJoining(true);
    setError(null);
    try {
      const { conversationId } = (await api.joinConversationByLink(token)).data;
      void qc.invalidateQueries({ queryKey: conversationsKey });
      left.current = true;
      return router.replace(`/beskeder/${conversationId}`);
    } catch (e) {
      const refusal = refusalCode(e);
      const status = e instanceof ApiError ? e.status : 0;
      if (refusal === "joinHeld") {
        // The sheet is up already (`gateRefusal`); now it names what is kept.
        sayHeld();
        setHeld(true);
      } else if (refusal) {
        // The rule's other refusal: the sheet is the whole answer.
      } else if (status === 404) setDead(true);
      else setError(status === 422 ? tm.inviteFull : tm.joinFailed);
    }
    joiningNow.current = false;
    setJoining(false);
  };

  const notFound = dead || (preview.error instanceof ApiError && preview.error.status === 404);
  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ backgroundColor: t.bg }} contentContainerStyle={styles.page}>
      {notFound ? (
        <>
          <Ionicons name="unlink-outline" size={40} color={t.muted} />
          <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>{tm.inviteDeadTitle}</Text>
          <Text style={[styles.line, { color: t.muted }]}>{tm.inviteDeadBody}</Text>
          <Button label={tm.messages} variant="secondary" onPress={() => router.dismissTo("/beskeder")} style={styles.button} />
        </>
      ) : preview.isError ? (
        <>
          <Text accessibilityRole="alert" style={[styles.line, { color: t.muted }]}>{tm.inviteLoadFailed}</Text>
          <Button label={tc.tryAgain} variant="secondary" busy={preview.isFetching} onPress={() => void preview.refetch()} style={styles.button} />
        </>
      ) : !data || inId ? (
        <Loader />
      ) : (
        <>
          {/* Where a group's invitation shows the group's picture: Beskeder's own sign, so this reads as a conversation. */}
          <View style={[styles.tile, { backgroundColor: t.surface, borderColor: t.border }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <MessagesIcon size={32} color={t.muted} />
          </View>
          <View style={styles.what}>
            <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
              {tm.invitedTo(data.conversationName ? tm.theGroupChat(data.conversationName) : tm.aGroupConversation)}
            </Text>
            {data.inviter?.name?.trim() ? (
              <View style={styles.inviter}>
                <AvatarImage url={data.inviter.avatar?.small} size={24} />
                <Text style={[styles.line, { color: t.muted, flexShrink: 1 }]}>{tm.inviterLine(data.inviter.name.trim())}</Text>
              </View>
            ) : null}
            <Text style={[styles.line, { color: t.muted }]}>{tm.inviteParticipants(data.participantCount)}</Text>
          </View>
          {error ? <Text accessibilityRole="alert" style={[styles.line, { color: t.danger }]}>{error}</Text> : null}
          {held ? (
            <>
              <Text accessibilityLiveRegion="polite" style={[styles.line, { color: t.text }]}>{tm.joinHeldNote}</Text>
              <Button label={tm.getVerified} onPress={sayHeld} style={styles.button} />
            </>
          ) : (
            <Button label={tm.joinConversation} busy={joining} onPress={() => void join()} style={styles.button} />
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { alignItems: "center", gap: 16, paddingHorizontal: 24, paddingTop: 48, paddingBottom: 32 },
  what: { alignItems: "center", gap: 8 },
  tile: { width: 64, height: 64, borderRadius: 12, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  inviter: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 22, fontWeight: "700", textAlign: "center" },
  line: { fontSize: 15, lineHeight: 21, textAlign: "center" },
  button: { alignSelf: "stretch", marginTop: 8 },
});
