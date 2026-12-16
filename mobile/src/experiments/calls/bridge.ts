import type { CallsSession, VoipTokenEvent } from "../../../modules/theta-calls";
import type { AuthState, Me } from "../../auth/AuthProvider";
import { API_BASE } from "../../auth/http";
import type { Locale } from "../../i18n";
import { callsOn } from "./available";

/**
 * The session the native side keeps its own copy of (R1): only while signed in
 * with the `calls` experiment on, else null (Review Focus 5). `locale` is the
 * account's, which the native strings follow.
 */
export function sessionFor(state: AuthState, me: Me | null, locale: Locale, haptics: boolean): CallsSession | null {
  if (state.status !== "signedIn" || !callsOn(me)) return null;
  // The own picture: Android's self-PiP shows it blurred while the camera is off.
  return { token: state.token, apiBase: API_BASE, locale, haptics, avatar: me?.avatar?.large ?? null };
}

/** `POST /me/push-subscriptions` for this phone's PushKit token; the server makes the topic `<bundleId>.voip`. */
export function voipBody(
  e: VoipTokenEvent,
  bundleId: string | null,
): { kind: "voip"; deviceToken: string; env: "sandbox" | "production"; bundleId?: string } {
  return { kind: "voip", deviceToken: e.token, env: e.env, ...(bundleId ? { bundleId } : {}) };
}

/**
 * Why `startCall`/`joinCall` said no, from the rejection's `code`: `alreadyInCall` while another
 * conversation has the live call (the caller shows `alreadyInCall`); null for anything else.
 */
export function callRefusal(err: unknown): "alreadyInCall" | null {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "alreadyInCall" ? "alreadyInCall" : null;
}
