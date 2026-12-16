import { useCallback } from "react";

import ThetaCalls, { type CallMedia } from "../../../modules/theta-calls";
import { conversationTitle } from "../../dm/format";
import type { Conversation } from "../../dm/types";
import { useLocale, useT } from "../../i18n";
import m from "../../i18n/messages/calls";
import { useToast } from "../../ui/Toast";
import { callRefusal } from "./bridge";
import type { HeaderState } from "./headerState";

/**
 * The taps of the call touch points: start a call (a group's opens the native lobby), join a running
 * group call (the lobby with "Deltag"), bring back the live one, or say why not. A refusal of the
 * native side reads "Du er allerede i et opkald"; any other failure (signed out natively) reads the
 * header's "kan ikke ringe" notice.
 */
export function useCallActions(conversation: Conversation) {
  const t = useT(m);
  const locale = useLocale();
  const toast = useToast();
  const name = conversationTitle(conversation, locale);
  const id = conversation.id as number;

  /** The notice for a header or item state that cannot ring now. */
  const say = useCallback(
    (why: NonNullable<HeaderState["disabled"]>) => toast(why === "alreadyInCall" ? t.alreadyInCall : why === "notAccepted" ? t.notAccepted : t.cannotCall(name)),
    [toast, t, name],
  );
  const failed = useCallback(
    (err: unknown) => toast(callRefusal(err) === "alreadyInCall" ? t.alreadyInCall : t.cannotCall(name)),
    [toast, t, name],
  );
  const start = useCallback(
    (media: CallMedia) => ThetaCalls?.startCall({ conversationId: id, media, isGroup: conversation.isGroup }).catch(failed),
    [id, conversation.isGroup, failed],
  );
  const join = useCallback((callId: number) => ThetaCalls?.joinCall({ callId, conversationId: id }).catch(failed), [id, failed]);
  return { say, start, join, name };
}
