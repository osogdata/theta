import * as SecureStore from "expo-secure-store";

import type { VoipTokenEvent } from "../../../modules/theta-calls";
import { apiFetch } from "../../auth/http";
import { voipBody } from "./bridge";

/** This phone's VoIP registration: the server's id, the PushKit token and whose it is (R7). */
export const VOIP_KEY = "theta.voip-subscription";
type SavedVoip = { id: string; token: string; userId: number };

export async function savedVoip(): Promise<SavedVoip | null> {
  const raw = await SecureStore.getItemAsync(VOIP_KEY).catch(() => null);
  try {
    const v = raw ? (JSON.parse(raw) as Partial<SavedVoip>) : null;
    return v?.id && v.token && typeof v.userId === "number" ? (v as SavedVoip) : null;
  } catch {
    return null;
  }
}

export const deleteRow = (id: string, token: string) =>
  apiFetch(`/me/push-subscriptions/${encodeURIComponent(id)}`, { method: "DELETE", token }).catch(() => {});

// By session and PushKit token: registered on this launch, and on their way.
const registered = new Set<string>();
const asking = new Set<string>();

/**
 * Registers this phone's PushKit token with the session (R7), once per launch
 * even when it is saved: the server upserts by token, so a row it pruned comes
 * back. `live` is false once the session is going (a logout, a sign-out, calls
 * switched off): asked before the POST and again when it answers, so nothing
 * is stored after the saved row was forgotten; a row made meanwhile is taken
 * back with the session that made it. A POST that did not register (offline,
 * a 5xx) is tried again at the next ask.
 */
export async function registerVoip(
  e: VoipTokenEvent,
  { token, userId, bundleId, live }: { token: string; userId: number; bundleId: string | null; live: () => boolean },
): Promise<void> {
  const key = `${token} ${e.token}`;
  if (registered.has(key) || asking.has(key) || !live()) return;
  asking.add(key);
  try {
    const saved = await savedVoip();
    if (!live()) return;
    const res = await apiFetch("/me/push-subscriptions", {
      method: "POST",
      token,
      body: voipBody(e, bundleId),
      headers: { "Idempotency-Key": `voip-${e.token.slice(-24)}-${Date.now()}` },
    });
    const id = (res.body as { data?: { id?: string | number } } | null)?.data?.id;
    if (id === undefined) return;
    if (!live()) return void deleteRow(String(id), token);
    registered.add(key);
    if (saved && saved.userId === userId && saved.id !== String(id)) void deleteRow(saved.id, token);
    await SecureStore.setItemAsync(VOIP_KEY, JSON.stringify({ id: String(id), token: e.token, userId })).catch(() => {});
  } finally {
    asking.delete(key);
  }
}

/**
 * Signed out (R7): the saved row is forgotten at once, and its DELETE goes out
 * with the session that made it, best-effort. `wait` holds a logout until the
 * DELETE has answered, before that session is revoked; otherwise it is not waited for.
 */
export async function forgetVoipSubscription(sessionToken: string | null, { wait = false } = {}): Promise<void> {
  const saved = await savedVoip();
  await SecureStore.deleteItemAsync(VOIP_KEY).catch(() => {});
  const gone = saved && sessionToken ? deleteRow(saved.id, sessionToken) : null;
  if (wait) await gone;
}
