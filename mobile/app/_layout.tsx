// First, so Sentry is running before any other module of ours is evaluated.
import { wrapRoot } from "../src/sentry";
// Before any animated view mounts (OSO-1518).
import "../src/ui/settledStyles";

import { Stack } from "expo-router";
import { NavigationBar } from "expo-navigation-bar";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Platform, StyleSheet, View, useColorScheme } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";

import { AuthProvider, useAuth, type Me } from "../src/auth/AuthProvider";
import { LanguageScreen, LoginScreen, OfflineScreen, OfflineToast } from "../src/auth/LoginScreen";
import { FIXTURES } from "../src/config";
import { fixtureTransport } from "../src/dm/fixtures";
import { FIXTURE_ME } from "../src/profile/fixtures";
import { KeyboardRoot } from "../src/dm/keyboard";
import { FloatingHost } from "../src/ui/Floating";
import { LocaleProvider, isLocale, type Locale } from "../src/i18n";
import { markPastFirstLaunch, offeredLocale, pastFirstLaunch, phoneLanguage, phoneLocale, setPhoneLocale } from "../src/i18n/phone";
import { useUpdateMe } from "../src/profile/hooks";
import { useApi } from "../src/dm/hooks";
import { createNativeTransport } from "../src/dm/transport";
import { requestStepUp } from "../src/auth/twoStep";
import { adoptAccountLook, adoptAccountTheme, applyStoredAppearance, LookProvider } from "../src/settings/appearance";
import { Providers } from "../src/shell/Providers";
import { ShellProvider } from "../src/shell/Shell";
import { holdSplash, releaseSplash } from "../src/shell/splash";
import { useAppFonts } from "../src/ui/fonts";
import { HEADER_TITLE } from "../src/ui/Text";
import { headerTitle } from "../src/ui/PageHeader";
import { pageMenus } from "../src/ui/ContextMenu";
import { useTurnsWithPhone } from "../src/shell/orientation";
import { SidesHost } from "../src/shell/sides";

// The Udseende choices, before anything draws: the login and loading screens follow them too.
applyStoredAppearance();
// Android's opening screen stays until the first screen is built (src/shell/splash.ts).
holdSplash();

export default wrapRoot(RootLayout);

/**
 * Fixture mode speaks Danish unless the browser says otherwise: on the web
 * target, `localStorage.theta_fixture_locale = "kl"` (or "en") before load
 * shows the fixture screens in that language — how the translation-review
 * capture (osogdata/theta-translation-review) photographs them, and a quick look
 * for anyone else.
 */
function fixtureLocale() {
  try {
    const stored = globalThis.localStorage?.getItem("theta_fixture_locale");
    return isLocale(stored) ? stored : "da";
  } catch {
    return "da";
  }
}

function RootLayout() {
  // The whole app turns with the phone, the login screen too (WCAG 1.3.4).
  useTurnsWithPhone();
  if (!useAppFonts()) return null;
  return (
    <LookProvider>
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <KeyboardRoot>
          {FIXTURES ? (
            <LocaleProvider locale={fixtureLocale()}>
              <Providers transport={fixtureTransport} userId={null}>
                {/* A fixture `me` (no session): the Profil root and settings need a signed-in user. */}
                <ShellProvider me={FIXTURE_ME} token={null}>
                  <FloatingHost>
                    <RootStack />
                  </FloatingHost>
                </ShellProvider>
              </Providers>
            </LocaleProvider>
          ) : (
            <AuthProvider>
              <Gate />
            </AuthProvider>
          )}
        </KeyboardRoot>
      </SafeAreaProvider>
    </GestureHandlerRootView>
    </LookProvider>
  );
}

/**
 * The routes mount only once there is a session: every WebView then starts
 * with the app's session cookie, and logging out unmounts them all.
 */
function Gate() {
  const { state } = useAuth();
  const dark = useColorScheme() === "dark";
  // The language picked on this phone (OSO-1605, src/i18n/phone.ts): asked
  // once, before the login, on a phone not in Danish. Signed in, the account's wins.
  const [picked, setPicked] = useState(phoneLocale);
  const [offer] = useState(() => (picked ? null : offeredLocale(phoneLanguage())));
  // Signed out at some point in this run: a first launch, even one a login link signed in before an answer.
  const sawSignedOut = useRef(false);
  // Signed in, the feed lets the opening screen go once it has its posts.
  useEffect(() => {
    if (state.status === "offline" || state.status === "signedOut" || state.status === "pending") releaseSplash();
    if (state.status === "signedOut") sawSignedOut.current = true;
    // Signed in from the start, with nothing asked: this phone's first launch was before the question.
    if (state.status === "signedIn" && !picked && !sawSignedOut.current) markPastFirstLaunch();
  }, [state.status, picked]);
  if (state.status === "loading") return <View style={[styles.root, { backgroundColor: dark ? "#030712" : "#ffffff" }]} />;
  // These turn with the phone too: the same room at the sides as the app's pages.
  if (state.status === "offline") return <LocaleProvider locale={picked ?? "da"}><SidesHost><OfflineScreen /></SidesHost></LocaleProvider>;
  // Pending (two-step, OSO-2226): the login screen opens on its two-step card.
  if (state.status === "signedOut" || state.status === "pending") {
    const choose = (locale: Locale) => {
      setPhoneLocale(locale);
      setPicked(locale);
    };
    return (
      <LocaleProvider locale={picked ?? "da"}>
        {/* FloatingHost: the app's drawer, for the login's "Jeg har glemt min adgangskode" (ui/Sheet). */}
        <FloatingHost>
          <SidesHost>{state.status === "signedOut" && !picked && offer && !pastFirstLaunch() ? <LanguageScreen other={offer} onChoose={choose} /> : <LoginScreen />}</SidesHost>
        </FloatingHost>
      </LocaleProvider>
    );
  }
  return <SignedIn me={state.me} token={state.token} picked={picked} />;
}

function SignedIn({ me, token, picked }: { me: Me; token: string; picked: Locale | null }) {
  const { expired, twoStepRequired } = useAuth();
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const transport = useMemo(
    () => createNativeTransport(() => tokenRef.current, expired, { required: twoStepRequired, stepUp: requestStepUp }),
    [expired, twoStepRequired],
  );
  // A theme chosen on another device, or before this phone's was cleared.
  useEffect(() => adoptAccountTheme(me.theme), [me.theme]);
  // The rest of Udseende, the same way; a server older than the fields sends none.
  const { textSize, boldText, highContrast } = me;
  useEffect(() => adoptAccountLook({ textSize, boldText, highContrast }), [textSize, boldText, highContrast]);
  return (
    <LocaleProvider locale={isLocale(me.locale) ? me.locale : (picked ?? "da")}>
      <Providers transport={transport} userId={me.id}>
        {picked && me.locale === null && <GiveAccountLocale meId={me.id} locale={picked} />}
        <ShellProvider me={me} token={token}>
          <FloatingHost>
            <RootStack />
            <OfflineToast />
          </FloatingHost>
        </ShellProvider>
      </Providers>
    </LocaleProvider>
  );
}

/**
 * The language picked before the login, onto an account that has none yet
 * (OSO-1605), so the web, mail and push speak it too. Once: never over a
 * language the account has (`me.locale` null, not merely absent as from an
 * older server), and asked of the server first: the `me` a launch opens on is
 * the one kept from the last, and a language set on the web since must not
 * be overwritten. Then everything cached is read again for the server's
 * words in it, as Udseende's change does. A failed write is tried at the next launch.
 */
function GiveAccountLocale({ meId, locale }: { meId: number; locale: Locale }) {
  const api = useApi();
  const updateMe = useUpdateMe(meId);
  const qc = useQueryClient();
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    api
      .me()
      .then(({ data }) => (data.locale === null ? updateMe({ locale }).then(() => qc.invalidateQueries()) : undefined))
      .catch(() => {});
  }, [api, updateMe, qc, locale]);
  return null;
}

/**
 * The tabs, and the post composer (app/skriv.tsx) presented over them — a
 * native modal, so iOS gives it the swipe-down its draft guard catches — and
 * Anmeld (app/rapporter.tsx), pushed as a page. No animation for the rest: `index` and `[...path]` are redirects that REPLACE
 * themselves with the tabs, which must appear, not slide in.
 *
 * `initialRouteName`: Gate unmounts this stack on logout, which clears the
 * router's state, so the next login mounts it with no route to show. Without
 * it the stack opens on its first screen — `skriv`, first because it is the
 * one declared below — and the app lands on "Opret opslag" with no tabs under it.
 */
function RootStack() {
  // The phone's clock and icons dark on Lys, light on Mørk — the app's own
  // choice, not the phone's (Thea, 2026-10-07: white on white in Lys).
  const dark = useColorScheme() === "dark";
  // On iOS a modal is its own window, out of SidesHost's padding, while its
  // pages read the sides as clear: sideways it keeps clear of the camera here.
  // (Android draws it in the stack, inside the padding.)
  const { left, right } = useSafeAreaInsets();
  const modalSides = Platform.OS === "ios" ? { paddingLeft: left, paddingRight: right } : undefined;
  // Sideways, the camera and the phone's buttons are at the sides (src/shell/sides.tsx).
  // Not round FloatingHost: what floats is placed in window coordinates.
  return (
    <SidesHost>
    <StatusBar style={dark ? "light" : "dark"} />
    {/* Android's own buttons: dark on the white dock (Lys), light on the dark one.
        With no contrast scrim behind them (app.json, expo-navigation-bar
        `enforceContrast: false`) the dock's colour runs on under them. */}
    <NavigationBar style={dark ? "light" : "dark"} />
    <Stack screenLayout={pageMenus} initialRouteName="index" screenOptions={{ headerShown: false, animation: "none" }}>
      <Stack.Screen name="skriv" options={{ presentation: "modal", animation: "default", contentStyle: modalSides, headerShown: true, headerShadowVisible: false, headerTitleStyle: HEADER_TITLE, headerTitleAlign: "center", headerTitle }} />
      {/* Del i Theta (app/del.tsx): where pictures shared from another app go (OSO-1585). */}
      <Stack.Screen name="del" options={{ presentation: "modal", animation: "default", contentStyle: modalSides, headerShown: true, headerShadowVisible: false, headerTitleStyle: HEADER_TITLE, headerTitleAlign: "center", headerTitle }} />
      {/* Kontakter (app/kontakter.tsx): the list as a sheet over your profile, or wherever a notification is tapped. */}
      <Stack.Screen name="kontakter" options={{ presentation: "modal", animation: "default", contentStyle: modalSides, headerShown: true, headerShadowVisible: false, headerTitleStyle: HEADER_TITLE, headerTitleAlign: "center", headerTitle }} />
      {/* Anmeld (app/rapporter.tsx): a page pushed over the tabs, with "‹" as every page. */}
      <Stack.Screen name="rapporter" options={{ animation: "default", headerShown: true, headerShadowVisible: false, headerTitleStyle: HEADER_TITLE, headerTitleAlign: "center", headerTitle }} />
      {/* Giv feedback: a dialog over whatever is showing (app/feedback.tsx). */}
      <Stack.Screen name="feedback" options={{ presentation: "transparentModal", animation: "fade", headerShown: false, contentStyle: { backgroundColor: "transparent" } }} />
    </Stack>
    </SidesHost>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
