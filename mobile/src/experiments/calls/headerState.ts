import type { Me } from "../../auth/AuthProvider";
import type { CallStateEvent } from "../../../modules/theta-calls";
import type { Conversation } from "../../dm/types";
import { callsAvailable } from "./available";

export interface HeaderState {
  kind: "none" | "oneToOne" | "group" | "joinPill" | "returnPill";
  /** Why the buttons cannot be used now (they still take the tap, to say it), or null. */
  disabled: null | "alreadyInCall" | "notAccepted" | "cannotCall";
}

/**
 * What a thread's header shows (spec §3.2), as the web's HeaderCallButtons decides it: nothing without
 * calls; voice and video in a 1:1; one video button in a group, a "Deltag" pill while the group is in a
 * call, "Tilbage" once this phone is in it. `current` is this phone's live call.
 */
export function headerState(conv: Conversation, current: CallStateEvent | null, me: Me | null): HeaderState {
  if (!callsAvailable(me)) return { kind: "none", disabled: null };
  const id = conv.id as number;
  const live = current !== null;
  const call = conv.activeCall;
  // A group's pill goes back to its call; a 1:1 goes back only to the live session of this thread.
  const inThisCall = call !== null && (call.joined || current?.callId === (call.id as number));
  const liveHere = live && current.conversationId === id;

  let disabled: HeaderState["disabled"] = null;
  if (live && !(conv.isGroup ? inThisCall : liveHere)) disabled = "alreadyInCall";
  else if (!live && !conv.can.call) disabled = conv.state !== "accepted" ? "notAccepted" : "cannotCall";

  if (!conv.isGroup) return { kind: "oneToOne", disabled };
  if (call) return { kind: inThisCall ? "returnPill" : "joinPill", disabled };
  return { kind: "group", disabled };
}
