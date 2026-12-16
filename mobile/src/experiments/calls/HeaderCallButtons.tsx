import { Pressable, StyleSheet } from "react-native";

import type { Conversation } from "../../dm/types";
import { useT } from "../../i18n";
import m from "../../i18n/messages/calls";
import { useShell } from "../../shell/Shell";
import { HEADER_END_ICON } from "../../ui/HeaderButtons";
import { Ionicons } from "../../ui/icons";
import { Text } from "../../ui/Text";
import { useTheme } from "../../ui/theme";
import { headerState } from "./headerState";
import { useCallActions } from "./useCallActions";
import { useCurrentCall } from "./useCallsBridge";

/**
 * The call buttons of a thread's header (spec §3.2), as the web's: voice and video in a 1:1, one video
 * button in a group DM that becomes a green "Deltag"/"Tilbage" pill while the group is in a call.
 * A button that cannot be used keeps `accessibilityState.disabled` and still takes the tap, to say why.
 * Nothing without the experiment or the native module.
 */
export function HeaderCallButtons({ conversation }: { conversation: Conversation }) {
  const { me } = useShell();
  const current = useCurrentCall();
  const t = useTheme();
  const tm = useT(m);
  const actions = useCallActions(conversation);
  const state = headerState(conversation, current, me);
  if (state.kind === "none") return null;

  const { disabled } = state;
  const act = (run: () => void) => () => (disabled ? actions.say(disabled) : run());
  const dim = disabled ? styles.dim : null;

  if (state.kind === "joinPill" || state.kind === "returnPill") {
    const call = conversation.activeCall!;
    const label = state.kind === "returnPill" ? tm.back : tm.join;
    return (
      <Pressable
        onPress={act(() => void actions.join(call.id as number))}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !!disabled }}
        hitSlop={6}
        style={[styles.pill, { backgroundColor: t.green }, dim]}
      >
        <Text style={[styles.pillText, { color: t.onDanger }]}>{label}</Text>
      </Pressable>
    );
  }

  const button = (label: string, icon: "call-outline" | "videocam-outline", media: "audio" | "video") => (
    <Pressable
      key={media}
      onPress={act(() => void actions.start(media))}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      hitSlop={10}
      style={[HEADER_END_ICON, dim]}
    >
      <Ionicons name={icon} size={26} color={t.primary} />
    </Pressable>
  );
  return state.kind === "oneToOne" ? (
    <>
      {button(tm.voiceCall, "call-outline", "audio")}
      {button(tm.videoCall, "videocam-outline", "video")}
    </>
  ) : (
    button(tm.videoCall, "videocam-outline", "video")
  );
}

const styles = StyleSheet.create({
  dim: { opacity: 0.4 },
  pill: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5, marginHorizontal: 4 },
  pillText: { fontSize: 14, fontWeight: "600" },
});
