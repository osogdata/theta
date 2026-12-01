import { Stack, useNavigation } from "expo-router";
import { useEffect } from "react";

import { useTheme } from "../../../src/ui/theme";
import { useShell } from "../../../src/shell/Shell";
import { StackTabContext } from "../../../src/shell/WebScreen";
import { stackTabOf, type StackTab } from "../../../src/shell/routes";
import { headerBack } from "../../../src/ui/HeaderBack";
import { HEADER_TITLE } from "../../../src/ui/Text";
import { headerTitle } from "../../../src/ui/PageHeader";
import { useT } from "../../../src/i18n";
import common from "../../../src/i18n/messages/common";
import { pageMenus } from "../../../src/ui/ContextMenu";

/**
 * ONE STACK PER TAB, SHARED SCREENS ON EACH (spec 2026-09-24 §1 Navigation).
 * The array group makes this layout, and every route beside it, once per tab:
 * `(feed)`, `(grupper)`, … — so a group or a post opens on top of the tab the
 * reader is in, and swipe-back returns there. The tab's root is the file named
 * after it (`(feed)/feed.tsx`), which is also the group's anchor.
 *
 * No `getId`: every open is a fresh screen, even of a post already deeper in
 * the stack (feed → post → group → the same post is three screens).
 */
export default function TabStack({ segment }: { segment: string }) {
  const tab = stackTabOf(segment) as StackTab;
  const { registerStack } = useShell();
  const tc = useT(common);
  const t = useTheme();
  // This layout is the tab navigator's screen: its `navigation` brings the tab
  // to the front with the stack as it is — what the shell does before pushing
  // on a tab that is not in front.
  const navigation = useNavigation();
  useEffect(() => {
    registerStack(tab, () => navigation.navigate(`(${tab})` as never));
    return () => registerStack(tab, null);
  }, [registerStack, tab, navigation]);
  return (
    <StackTabContext.Provider value={tab}>
      <Stack
        screenLayout={pageMenus}
        screenOptions={({ route }) => ({
          title: "",
          headerBackButtonDisplayMode: "minimal",
          // Titles in the middle on Android too (iOS's place): nothing reads as a
          // label on the "‹" beside it — the back button is the chevron alone.
          headerTitleAlign: "center",
          // The back button's VoiceOver label; the minimal button shows no text.
          headerBackTitle: tc.back,
          headerShadowVisible: false,
          // The bar — and the phone's own strip above it — the colour of the
          // page under it: the grey of most pages here; a white page (a post,
          // an event) says so itself (Thea, 2026-10-07).
          headerStyle: { backgroundColor: t.ground },
          headerTitleStyle: HEADER_TITLE,
          // Android: the same title, as a heading for TalkBack (PageHeader.tsx).
          headerTitle,
          // The app's own "‹" (HeaderBack), not the system's — an arrow on Android.
          // On every pushed screen, also the one right above the tab's root:
          // nobody should have to know the swipe or the dock is the way back
          // (OSO-1114, which dropped the 2026-10-07 "the dock is the way back" rule).
          headerLeft: headerBack,
          // A tab row's switch (the settings') replaces the
          // page in place, as the web's tabs do — no page sliding in.
          ...((route.params as { fane?: string } | undefined)?.fane ? { animation: "none" as const } : {}),
        })}
      >
        <Stack.Screen name={tab} options={{ headerShown: false }} />
      </Stack>
    </StackTabContext.Provider>
  );
}
