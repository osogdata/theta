import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Linking, Platform, StyleSheet, View, useColorScheme } from "react-native";
import WebView, { type WebViewNavigation } from "react-native-webview";

import {
  parseBridgeMessage,
  bootstrapScript,
  fromTheta,
  liveLookScript,
  opensOutside,
  type BridgeMessage,
} from "./bridge";
import { THETA_URL, USER_AGENT_SUFFIX, staysInApp } from "./config";
import { isWebMitidStart } from "./shell/routes";
import { DOCK_HIDDEN_ROUTES } from "./tabs";
import { useLook } from "./settings/appearance";

export type TabWebViewHandle = {
  go: (path: string) => void;
  /** Go to `path` in place of the current history entry. */
  replace: (path: string) => void;
  /** The page's own `history.back()` — whatever `canGoBack` last said. */
  historyBack: () => void;
  goBack: () => boolean;
  reload: () => void;
  /** Run a script in the page. */
  inject: (script: string) => void;
  /** Answer a long-press menu (`menu` message) with what was picked. */
  menuSelect: (id: number, key: string, emoji?: string) => void;
};

type Props = {
  initialPath: string;
  dockSpace: number;
  /** Link paths the app takes over before the page navigates (bridge.ts). */
  takeOver: RegExp;
  onMessage: (msg: BridgeMessage) => void;
  /** iOS edge-swipe back through the page's history. */
  historyGestures?: boolean;
  /** Every navigation-state change the WebView reports, with its `canGoBack`. */
  onNavigation?: (canGoBack: boolean) => void;
  /** Under a native header (WebScreen): the page drops its own header. */
  pushed?: boolean;
  /** A group's admin page (AdminWebPage), under the app's own "‹": the page drops its way back and its admin menu. */
  embedded?: boolean;
  /** The page has loaded (and been drawn from the server's HTML). */
  onLoadEnd?: () => void;
  /** When the reader started waiting for this page — the page's loader counts from it (`loadClock`). */
  waitStart?: number;
  /** Android's renderer died: this WebView will never draw again, only a new one will. */
  onGone?: () => void;
};

/**
 * One web page's WebView: a web screen pushed on a tab's stack (WebScreen).
 * (Tab roots were kept-alive WebViews like this until
 * every one of them went native.)
 *
 * The session is the app's (src/auth): its login's `Set-Cookie: _t` lands in the
 * native cookie store, which these WebViews read (`sharedCookiesEnabled` on
 * iOS; one CookieManager on Android). They mount only after login, so every
 * one of them starts on the app's session.
 */
export const TabWebView = forwardRef<TabWebViewHandle, Props>(
  function TabWebView({ initialPath, dockSpace, takeOver, onMessage, historyGestures = true, onNavigation, pushed = false, embedded = false, onLoadEnd, waitStart, onGone }, ref) {
    const web = useRef<WebView>(null);
    const canGoBack = useRef(false);
    // Frozen at mount: a new `source` would reload the page under the reader.
    const [startUrl] = useState(THETA_URL + initialPath);

    // THE PAGE IS IN THE APP'S SCHEME, whatever the WebView's own media query
    // says: told "dark" or "light" — the scheme the app resolved, never
    // "system" — at load, and again when it changes while the page is open. A
    // page can stay open a long time: /admin does, and its
    // Feedback log is the same page moving on (Thea, 2026-10-07: "admin
    // dashboard and feedback log is incorrectly white for dark mode").
    // A load that fails (the server restarting, a moment offline) is tried
    // again, a few times, a little later each time — not left as Android's
    // "Webpage not available" in a tab that stays open all day (Thea, 2026-10-07).
    const retries = useRef(0);
    // A 5xx still "loads" (the error page): only a load that did not fail
    // starts the count again, or a server answering 500 was reloaded every
    // 1.5s for ever, and anything typed went each time.
    const failed = useRef(false);
    const onError = () => {
      failed.current = true;
      if (retries.current >= 5) return;
      retries.current += 1;
      setTimeout(() => web.current?.reload(), 1500 * retries.current);
    };

    const dark = useColorScheme() === "dark";
    const loadedDark = useRef(dark);
    useEffect(() => {
      if (dark === loadedDark.current) return;
      loadedDark.current = dark;
      web.current?.injectJavaScript(
        `try{localStorage.setItem("theta-theme","${dark ? "dark" : "light"}")}catch(e){}document.documentElement.classList.toggle("dark",${dark});true;`,
      );
    }, [dark]);

    // Udseende's text size, bold text and high contrast the same way: at
    // load, and again in the open page when they change (OSO-1243/1244/1245).
    const look = useLook();
    const loadedLook = useRef(look);
    useEffect(() => {
      if (look === loadedLook.current) return;
      loadedLook.current = look;
      web.current?.injectJavaScript(liveLookScript(look));
    }, [look]);

    useImperativeHandle(ref, () => ({
      go: (path) =>
        web.current?.injectJavaScript(
          `window.__thetaShell&&__thetaShell.go(${JSON.stringify(path)});true;`,
        ),
      replace: (path) =>
        web.current?.injectJavaScript(
          `window.__thetaShell&&__thetaShell.go(${JSON.stringify(path)},true);true;`,
        ),
      historyBack: () => web.current?.injectJavaScript("history.back();true;"),
      goBack: () => {
        if (!canGoBack.current) return false;
        web.current?.goBack();
        return true;
      },
      reload: () => web.current?.reload(),
      inject: (script) => web.current?.injectJavaScript(script),
      menuSelect: (id, key, emoji) =>
        web.current?.injectJavaScript(
          `window.dispatchEvent(new CustomEvent("theta:native-menu",{detail:${JSON.stringify({ id, key, emoji })}}));true;`,
        ),
    }));

    const onNavigationStateChange = (nav: WebViewNavigation) => {
      onNavigation?.(nav.canGoBack);
      canGoBack.current = nav.canGoBack;
    };

    // Our own View around it: react-native-webview wraps the web view in a
    // container whose default style is `flex: 1`, and `style` only reaches the
    // web view inside it (the lesson of OSO-745).
    return (
      <View style={StyleSheet.absoluteFill}>
        {/* invert-ok: web content: photos here may show inverted under Smart Invert; the website has no inverted-colors rule (not verified on a device). */}
        <WebView
          ref={web}
          style={styles.web}
          source={{ uri: startUrl }}
          applicationNameForUserAgent={USER_AGENT_SUFFIX}
          // A page drawn inside one of the app's own screens (the Udforsk map) keeps
          // its drags when that screen scrolls: on Android the screen's ScrollView
          // took every vertical drag, and the map could not be moved north or south.
          nestedScrollEnabled={embedded}
          injectedJavaScriptBeforeContentLoaded={bootstrapScript(dockSpace, DOCK_HIDDEN_ROUTES, takeOver, pushed, dark ? "dark" : "light", embedded, waitStart, look)}
          onMessage={(e) => {
            // From Theta's own pages only: not MitID's, not an embed's (bridge.ts `fromTheta`).
            if (!fromTheta(e.nativeEvent.url)) return;
            const msg = parseBridgeMessage(e.nativeEvent.data);
            if (msg) onMessage(msg);
          }}
          onNavigationStateChange={onNavigationStateChange}
          onLoadEnd={onLoadEnd}
          onError={onError}
          onHttpError={(e) => e.nativeEvent.statusCode >= 500 && onError()}
          onLoadStart={() => (failed.current = false)}
          onLoad={() => {
            if (!failed.current) retries.current = 0;
          }}
          // A page's content process ended (iOS takes it back for memory,
          // often while the app is away): no error, no event, just a blank
          // page until it loads again (OSO-1267).
          onContentProcessDidTerminate={() => web.current?.reload()}
          onRenderProcessGone={onGone}
          onShouldStartLoadWithRequest={(req) => {
            // A data export (OSO-693) is a zip the WebView cannot save: the
            // native Privatliv screen downloads it with the app's bearer and
            // hands it to the share sheet — opened as a tapped link would be.
            if (/\/api\/v1\/me\/data-exports\/\d+\/download$/.test(req.url.split("?")[0]!)) {
              onMessage({ type: "open", path: "/indstillinger/privatliv" });
              return false;
            }
            // The web's MitID flow STARTING by a load (a link tap is the bridge's
            // `open`): MitID cannot run in a WebView, the app runs it (OSO-846).
            const own = fromTheta(req.url) ? new URL(req.url) : null;
            const path = own ? own.pathname + own.search + own.hash : null;
            if (path && req.isTopFrame !== false && isWebMitidStart(path)) {
              onMessage({ type: "open", path });
              return false;
            }
            if (staysInApp(req.url)) return true;
            // Only a top-frame navigation goes to the browser; an embed's iframe
            // (YouTube, a map) is left to load where it is.
            if (req.isTopFrame === false) return true;
            // A web page, a mail or a call; any other scheme (another app's) stays shut.
            if (opensOutside(req.url)) Linking.openURL(req.url).catch(() => {});
            return false;
          }}
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          allowsBackForwardNavigationGestures={historyGestures}
          pullToRefreshEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          setSupportMultipleWindows={false}
          // iOS only. On Android the string reaches the native delegate, which
          // casts every value of this prop to Double: ClassCastException when
          // the first WebView mounts, i.e. right after login (THETA-MOBILE-2).
          // Only WebView.ios.tsx turns "normal" into a number.
          decelerationRate={Platform.OS === "ios" ? "normal" : undefined}
        />
      </View>
    );
  },
);

const styles = StyleSheet.create({
  web: { flex: 1, backgroundColor: "transparent" },
});
