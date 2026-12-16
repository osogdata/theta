import { useCallback, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import type { Me } from "../../auth/AuthProvider";
import ThetaCalls from "../../../modules/theta-calls";
import { callsAvailable } from "./available";
import type { Health } from "./callHealth";

/** Asked again whenever the app comes back to the front (from the Settings page it opened). */
function subscribe(changed: () => void) {
  const sub = AppState.addEventListener("change", (s) => {
    if (s === "active") changed();
  });
  return () => sub.remove();
}

/**
 * The problem now: read from the module on each render and on each return to the front (a string or null,
 * so an unchanged answer renders nothing). Null on iOS, in an old binary and with calls off.
 */
export function useCallHealth(me: Me | null): Health {
  const available = callsAvailable(me);
  const ask = useCallback(
    (): Health => (available && typeof ThetaCalls?.callHealth === "function" ? ThetaCalls.callHealth() : null),
    [available],
  );
  return useSyncExternalStore(subscribe, ask);
}
