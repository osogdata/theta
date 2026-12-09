import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";

import { mitidReturn } from "../settings/logic";
import { MITID_RETURN, mitidLink } from "../shell/routes";
import { apiFetch } from "./http";
import { serverSentence } from "./twoStep";

/**
 * "KAN DU IKKE BRUGE DIN ADGANGSNØGLE ELLER APP?" → MITID (spec D7.2,
 * OSO-2226). The pending session runs the app's MitID flow (src/settings/
 * mitid.ts: the system's auth session, Idura, back by `theta://verificer`)
 * for the reset (`/two-step/mitid-reset/app-flow`, backend OSO-2224): the
 * MitID the account is verified with takes every factor away, signs out every
 * other session and leaves this one a full session.
 *
 * Simpler than verification's flow: the shell is not up (no WebView, no
 * kept record across a cold start). A link Android delivers outside the
 * session (the tab closed before it answered) is waited for a moment.
 */
export type MitidResetOutcome = "done" | "cancelled" | { message: string | null };

const LATE_LINK_MS = 3000;
const ok = (status: number) => status >= 200 && status < 300;

export async function resetTwoStepWithMitid(token: string): Promise<MitidResetOutcome> {
  const start = await apiFetch("/two-step/mitid-reset/app-flow", { method: "POST", token, body: {} });
  const flow = (start.body as { data?: { authorizeUrl?: string; state?: string } } | null)?.data;
  if (!ok(start.status) || !flow?.authorizeUrl || !flow.state) return { message: serverSentence(start.body) };
  let late: (url: string | null) => void = () => {};
  const viaLink = new Promise<string | null>((resolve) => (late = resolve));
  mitidLink.take = (url) => late(url);
  mitidLink.live = true;
  try {
    // In Theta's own task, as verification's (src/settings/mitid.ts `TAB_IN_THETAS_TASK`).
    const r = await WebBrowser.openAuthSessionAsync(flow.authorizeUrl, MITID_RETURN, { createTask: false });
    let url = r.type === "success" ? r.url : null;
    if (!url && r.type === "dismiss" && Platform.OS === "android") {
      setTimeout(() => late(null), LATE_LINK_MS);
      url = await viaLink;
    }
    if (!url) return "cancelled";
    const back = mitidReturn(url);
    if (!("code" in back)) return back.reason === "user_aborted" ? "cancelled" : { message: null };
    if (back.state !== flow.state) return { message: null };
    const done = await apiFetch("/two-step/mitid-reset/app-flow/complete", { method: "POST", token, body: { code: back.code, state: back.state } });
    return ok(done.status) ? "done" : { message: serverSentence(done.body) };
  } catch {
    return { message: null };
  } finally {
    mitidLink.live = false;
    mitidLink.take = null;
    mitidLink.pending = null;
  }
}
