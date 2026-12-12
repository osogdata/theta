"use client";

import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";
import mn from "@/lib/i18n/messages/settingsNotifications";

/**
 * "Notifikationer om nyheder" is on, and this browser cannot show it: one line
 * saying so, then how, in the notifications page's own words (OSO-2326).
 * Null where it can.
 */
export function usePushHereHint(pushHere: "yes" | "no" | "unsupported"): string | null {
  const t = useT(m);
  const tn = useT(mn);
  if (pushHere === "yes") return null;
  return `${t.browserCantShow} ${pushHere === "no" ? tn.pushBlockedHow : tn.pushUnsupportedHow}`;
}
