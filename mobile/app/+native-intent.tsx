import * as Linking from "expo-linking";

import {
  holdLink,
  incomingLink,
  isMitidResume,
  isMitidReturn,
  isOldLoginLink,
  mitidReturnLink,
  oldLoginLinkArrived,
  webPathOfLink,
} from "../src/shell/routes";
import { isShareLink, lookForShare } from "../src/share/incoming";

/**
 * Every `theta://…` link, and every app link to app.theta.dk (OSO-1010), goes
 * through the route table (src/shell/routes.ts), opened by the shell — pushed
 * on the tab in front, like a tapped link — and the router is told to stay
 * put: its own navigation from the root would stack a second set of tabs on
 * the first. With no shell up (the app starting, or signed out) the link is
 * held for it and the router goes to the tabs; the shell opens it once it is
 * mounted, after a login too (OSO-1011).
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  // The link is in hand: forget it natively, or an update's reload would be
  // handed it again as the launch link (src/shell/OtaUpdates.tsx, OSO-1683).
  // expo-linking calls the native function with `?.`: a binary without it keeps the link.
  try {
    Linking.clearInitialURL();
  } catch {}
  try {
    // expo-sharing saying a share arrived (OSO-1585): the files are the
    // shell's to fetch (src/share/incoming.ts); the router stays put.
    if (isShareLink(path)) {
      void lookForShare();
      return initial ? "/" : null;
    }
    // MitID's answer (OSO-846): the flow's, never the router's, which stays where it is.
    if (isMitidReturn(path)) {
      mitidReturnLink(path);
      return null;
    }
    // The MitID app waking Theta mid-flow (app switch): the session finishes on its own.
    if (isMitidResume(path)) return null;
    // An old login mail's link (retired 2026-12-01): nothing to redeem, and
    // never a WebView. Signed out, the login screen says so (AuthProvider);
    // signed in, the app starts on the feed, or stays where it is if it was running.
    if (isOldLoginLink(path)) {
      oldLoginLinkArrived();
      return initial ? "/" : null;
    }
    const web = webPathOfLink(path);
    if (web === null) return path;
    if (web === "/") return "/";
    if (!initial && incomingLink.open) {
      incomingLink.open(web);
      return null;
    }
    holdLink(web);
    return "/";
  } catch {
    return path;
  }
}
