import * as SecureStore from "expo-secure-store";

import type { Me } from "../../auth/AuthProvider";
import ThetaCalls from "../../../modules/theta-calls";
import { callsAvailable } from "./available";

/** What keeps a ring from showing on this phone (Android, A11); null where all is well and on iOS. */
export type Health = "fullScreenIntent" | "notifications" | "channel" | null;
export type HealthProblem = Exclude<Health, null>;

/** "Ikke nu" hides the inbox card this long (Signal's megaphone cadence). */
export const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000;
export const SNOOZE_KEY = "theta.calls.healthSnooze";

/**
 * The inbox card (F13): only with calls on, a module that can say (`callHealth` is absent on iOS and in an
 * old binary), a problem to fix, and not hidden by "Ikke nu" in the last three days.
 */
export function healthCardState(
  mod: typeof ThetaCalls,
  me: Me | null,
  snoozedAt: number | null,
  now: number,
): { show: false } | { show: true; problem: HealthProblem } {
  if (!callsAvailable(me, mod) || typeof mod?.callHealth !== "function") return { show: false };
  const problem = mod.callHealth();
  if (!problem) return { show: false };
  if (snoozedAt !== null && now - snoozedAt < SNOOZE_MS) return { show: false };
  return { show: true, problem };
}

export async function savedSnooze(): Promise<number | null> {
  const n = Number(await SecureStore.getItemAsync(SNOOZE_KEY).catch(() => null));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function saveSnooze(at: number): Promise<void> {
  await SecureStore.setItemAsync(SNOOZE_KEY, String(at)).catch(() => {});
}
