import { config } from "../../config.ts";

/**
 * TOTRINSBEKRÆFTELSE'S ROLLOUT (D13): one date, `THETA_TWO_STEP_FROM`.
 *
 *   before it (or unset)   only platform staff may turn it on, so they can set
 *                          up ahead; no staff gate.
 *   from it                everyone may; the staff gate (D5) is on.
 *
 * The pending gate does not read this: a session of an account WITH a factor
 * is pending until it passes one, before the date too.
 *
 * Computed per call, not with the config: the date passes while the process
 * runs.
 */
export function twoStepLive(now: number = Date.now()): boolean {
  const from = config().twoStepFrom;
  return from !== null && now >= from.from.getTime();
}

/** Staff powers need a second factor this recent (D5): the web's cookie, the app's bearer. */
export const STAFF_WINDOW_MS = { cookie: 7 * 86_400_000, bearer: 30 * 86_400_000 } as const;

/** D6: a step-up is fresh for this long. */
export const STEP_UP_WINDOW_MS = 15 * 60_000;
