import * as Notifications from "expo-notifications";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { useAuthMaybe } from "../auth/AuthProvider";

/**
 * This phone's push permission — read again whenever the screen comes back
 * into view, which is also the way back from the Settings app. When it turns
 * granted while this screen is up ("Slå push til", or the Settings app), the
 * device is registered: a refusal at sign-in left nothing registered.
 */
export function usePushPermission() {
  // By ref: auth is a new object on every /me poll, and each would re-read on focus.
  const authNow = useAuthMaybe();
  const auth = useRef(authNow);
  auth.current = authNow;
  const [state, setState] = useState<{ granted: boolean; canAskAgain: boolean; justGranted?: boolean } | null>(null);
  const wasGranted = useRef<boolean | null>(null);
  const refresh = useCallback(() => {
    Notifications.getPermissionsAsync()
      .then((r) => {
        // Just turned on: the footer points at the emails it may now repeat (OSO-925).
        const justGranted = r.granted && wasGranted.current === false;
        setState((s) => ({ granted: r.granted, canAskAgain: r.canAskAgain, justGranted: justGranted || (r.granted && s?.justGranted) }));
        if (justGranted) auth.current?.registerPush();
        wasGranted.current = r.granted;
      })
      .catch(() => setState(null));
  }, []);
  useFocusEffect(refresh);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => s === "active" && refresh());
    return () => sub.remove();
  }, [refresh]);
  return state && { ...state, refresh };
}
