import * as Sentry from "@sentry/react-native";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";

import ThetaCalls, { type EndedCall } from "../../../modules/theta-calls";
import { useApi } from "../../dm/hooks";
import { useT } from "../../i18n";
import m from "../../i18n/messages/calls";
import { useToast } from "../../ui/Toast";
import { nextFeedbackCall, type CallFeedbackBody } from "./feedback";

// The calls already offered in this run: a sheet closed with "Ikke nu" does not come back.
const seen = new Set<number>();

/**
 * The call to ask "Hvordan var opkaldet?" about. Asked of the native side (`takeEndedCall`) when the
 * shell mounts, each time the app comes to the front, and when a call ends (`callEnded`), so a call
 * that ended before JS booted (a cold start by a push) is asked about the next time the app opens,
 * within the native side's 30 minutes. One pending call at a time; a newer one replaces it.
 *
 * Mounted only while signed in, so a call that ended signed out is still there to ask about after the login.
 */
export function useCallFeedback() {
  const api = useApi();
  const toast = useToast();
  const t = useT(m);
  const [pending, setPending] = useState<EndedCall | null>(null);

  useEffect(() => {
    if (typeof ThetaCalls?.takeEndedCall !== "function") return;
    // Only in front: a call taken in the background would live only in React state, and a process the OS
    // reclaims before the member opens the app would lose it. The `change -> active` listener asks then.
    const ask = () => {
      if (AppState.currentState !== "active") return;
      const e = nextFeedbackCall(ThetaCalls, seen);
      if (e) setPending(e);
    };
    ask();
    const app = AppState.addEventListener("change", (s) => {
      if (s === "active") ask();
    });
    // Only a build with `takeEndedCall` sends `callEnded`; the event's call is the one `takeEndedCall` hands out.
    const ended = ThetaCalls.addListener("callEnded", ask);
    return () => {
      app.remove();
      ended.remove();
    };
  }, []);

  const dismiss = useCallback(() => setPending(null), []);

  /** Closes the sheet at once; the thanks once the server has it. A failure is not the member's to see. */
  const send = useCallback(
    (body: CallFeedbackBody) => {
      if (!pending) return;
      const { callId } = pending;
      setPending(null);
      api.callFeedback(callId, body).then(
        () => toast(t.feedbackThanks),
        () => Sentry.captureMessage("[calls] feedback post failed", "info"),
      );
    },
    [pending, api, toast, t],
  );

  return { pending, dismiss, send };
}
