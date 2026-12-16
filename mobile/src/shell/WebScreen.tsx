import { useNavigation, useRoute } from "expo-router";
import { StackActions, usePreventRemove } from "expo-router/react-navigation";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View, useColorScheme } from "react-native";

import type { TabWebViewHandle } from "../TabWebView";
import { isInvitation, type ScreenStack } from "./routes";
import { useShell } from "./Shell";
import { WebPage } from "./WebPage";
import { LoadingScreen } from "../ui/Loading";
import { HeaderBack, isOneStepBack } from "../ui/HeaderBack";
import { useT } from "../i18n";
import groups from "../i18n/messages/groups";
import events from "../i18n/messages/events";
import adminSettings from "../i18n/messages/adminSettings";
import profile from "../i18n/messages/profile";
import settings from "../i18n/messages/settings";
import thetaNews from "../i18n/messages/thetaNews";

/**
 * Which stack a screen is on: set by app/(tabs)/(feed,grupper,begivenheder,notifikationer,profil)/_layout.tsx,
 * and by app/(tabs)/beskeder/_layout.tsx for what a conversation opened (OSO-1163).
 */
export const StackTabContext = createContext<ScreenStack>("feed");

/**
 * A web page pushed on a tab's stack: any path without a native screen.
 *
 * Links in it to a native route push that screen, like everywhere else; any
 * other link navigates inside this WebView, as a browser would (a pushed screen
 * per link would push on every `router.replace` a page does to its own query).
 * So back walks the page's own history first — the header button and
 * Android's back key step back in the page while it has somewhere to go, and
 * on iOS the edge swipe is the page's then, the stack's after — and only then
 * pops the screen.
 */
export function WebScreen({ path }: { path: string }) {
  const shell = useShell();
  const tab = useContext(StackTabContext);
  const { key } = useRoute();
  const navigation = useNavigation();
  const dark = useColorScheme() === "dark";
  const ref = useRef<TabWebViewHandle>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  // Anything the page does: a route report, a WebView navigation event.
  const moved = useRef(0);

  // A FORM PAGE — Opret gruppe, Opret undergruppe, Opret begivenhed — and Om
  // Theta have their name above them and a "‹" back, even straight above a
  // tab's root: a task you leave, a page you came to from your profile, not
  // pages the dock leads to (Thea, 2026-10-07). The page's own card drops its
  // title then (`native:sr-only` on the web).
  // Where the page is now: a link inside it (Om Theta's to Tilgængelighed) stays in this WebView,
  // and the header names the page shown, not the one the screen opened on.
  const [here, setHere] = useState(path);
  const title = useNamedPageTitle(here);
  useLayoutEffect(() => {
    // Always the "‹": these pages are only ever reached from another screen,
    // and the header did not always know it could go back (Thea, 2026-10-07).
    if (title) navigation.setOptions({ title, headerLeft: () => <HeaderBack />, headerBackVisible: false });
    // An unnamed page shows no name:
    // the stack's own `title: ""` (the tab layouts), not the last page's.
    else navigation.setOptions({ title: "" });
  }, [navigation, title]);

  // D9 (OSO-1452): an invitation into a sub-group for its parent's members
  // asks an outsider to join the parent first, and the parent's page may open
  // natively over this one. Back here, the page reads the link again, so the
  // same link now takes them in (the refusal never spent it).
  useEffect(() => {
    if (!isInvitation(path)) return;
    let away = false;
    const offBlur = navigation.addListener("blur", () => {
      away = true;
    });
    const offFocus = navigation.addListener("focus", () => {
      if (!away) return;
      away = false;
      ref.current?.reload();
    });
    return () => {
      offBlur();
      offFocus();
    };
  }, [navigation, path]);

  // One back gesture at a time: the WebView's swipe while it has history, the stack's after.
  useLayoutEffect(() => {
    navigation.setOptions({ gestureEnabled: !canGoBack });
  }, [navigation, canGoBack]);

  // A single step back (header, Android) is the page's; anything bigger — a
  // tab re-tap popping to the root — goes through untouched.
  usePreventRemove(canGoBack, ({ data }) => {
    // `canGoBack` can lag — iOS reports nothing for a history.back() to the
    // first entry — so a back the page does not answer within a moment pops
    // the screen after all: never a trap.
    const oneStep = isOneStepBack(data.action);
    const before = moved.current;
    if (!oneStep || !ref.current?.goBack()) navigation.dispatch(data.action);
    else setTimeout(() => moved.current === before && navigation.dispatch(data.action), 600);
  });

  return (
    <View style={[styles.root, { backgroundColor: dark ? "#030712" : "#f3f4f6" }]}>
      <WebPage
        ref={ref}
        initialPath={path}
        dockSpace={shell.dockSpace}
        pushed
        placeholder={<LoadingScreen />}
        historyGestures={canGoBack}
        onNavigation={(b) => {
          moved.current++;
          setCanGoBack(b);
        }}
        onMessage={(msg) => {
          if (msg.type === "route") {
            moved.current++;
            setHere(msg.path);
          }
          shell.onWebMessage({ id: key, tab, start: path, view: ref.current, pop: () => navigation.dispatch({ ...StackActions.pop(), source: key }) }, msg);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });

/** The native header's title for a form page, Om Theta or Tilgængelighed (see WebScreen), or null for any other web page. */
function useNamedPageTitle(path: string): string | null {
  const tg = useT(groups);
  const te = useT(events);
  const ta = useT(adminSettings);
  const tp = useT(profile);
  const ts = useT(settings);
  const tn = useT(thetaNews);
  // A route report's path carries the query and the hash (bridge.ts): `/tilgaengelighed#kontakt` is the page too.
  const [pathname, query = ""] = path.split("#")[0].split("?");
  if (/^\/grupper\/opret\/?$/.test(pathname)) return new URLSearchParams(query).has("parent_group_id") ? ta.createSubGroup : tg.createNewGroup;
  if (/^\/begivenheder\/opret\/?$/.test(pathname)) return te.createEvent;
  if (/^\/om\/?$/.test(pathname)) return tp.aboutTheta;
  // The changelog (OSO-2326, D1): named as the blog's link to it names it. The blog itself is native.
  if (/^\/om\/nyheder\/changelog\/?$/.test(pathname)) return tn.allChanges;
  if (/^\/tilgaengelighed\/?$/.test(pathname)) return tp.accessibility;
  if (/^\/privatlivspolitik\/?$/.test(pathname)) return ts.privacyPolicy;
  return null;
}
