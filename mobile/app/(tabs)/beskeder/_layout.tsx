import { Stack } from "expo-router";

import { useTheme } from "../../../src/ui/theme";
import { StackTabContext } from "../../../src/shell/WebScreen";
import { NewMessageBack } from "../../../src/dm/NewConversationScreen";
import { headerBack } from "../../../src/ui/HeaderBack";
import { HEADER_TITLE } from "../../../src/ui/Text";
import { headerTitle } from "../../../src/ui/PageHeader";
import { useT } from "../../../src/i18n";
import m from "../../../src/i18n/messages/dm";
import { pageMenus } from "../../../src/ui/ContextMenu";

/**
 * The inbox is under every screen of this stack, however it was reached. A
 * notification, a `theta://` link or a profile's "Besked" opens a thread on a
 * stack that may not be mounted yet (the tab is lazy), and without an anchor
 * the thread was its only screen: no back button, and no dock (OSO-848).
 * Anchors on a link at launch; the shell's `withAnchor` does it while running.
 */
export const unstable_settings = { anchor: "index" };

/** The native Beskeder tab: inbox → thread, on a native stack. See docs/native-dms.md. */
export default function BeskederLayout() {
  const t = useTheme();
  const tm = useT(m);
  return (
    // What a conversation opened (a group, an event: OSO-1163) pushes its own
    // screens here too, so back stays on this stack (stackHref).
    <StackTabContext.Provider value="beskeder">
      <Stack
        screenLayout={pageMenus}
        screenOptions={({ route }) => ({
          // A pushed screen names itself (setOptions), as on the tabs' stacks.
          title: "",
          // The group's and event's screens, as on their tab: the bar the grey of the page.
          ...(/^(?:grupper|begivenheder|kort)\//.test(route.name) ? { headerStyle: { backgroundColor: t.ground } } : {}),
          headerBackButtonDisplayMode: "minimal",
            // Titles in the middle on Android too (iOS's place): nothing reads as a
            // label on the "‹" beside it — the back button is the chevron alone.
            headerTitleAlign: "center",
          // The back button's VoiceOver label; the minimal button shows no text.
          headerBackTitle: "Tilbage",
          headerShadowVisible: false,
          headerTitleStyle: HEADER_TITLE,
          // Android: the same title, as a heading for TalkBack (PageHeader.tsx).
          headerTitle,
          // The app's own "‹" (HeaderBack) on every pushed screen (OSO-1114).
          headerLeft: headerBack,
        })}
      >
        {/* The inbox draws its own page title (PageHeader), as every tab does. */}
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="anmodninger" options={{ title: tm.messageRequests }} />
        <Stack.Screen name="[id]" options={{ title: "" }} />
        <Stack.Screen name="om/[id]" options={{ title: tm.aboutConversation }} />
        {/* Someone's profile from a conversation; it names the person itself. */}
        <Stack.Screen name="profil/[id]" options={{ title: "" }} />
        {/* A post from a conversation (OSO-1150); it names its group itself. */}
        <Stack.Screen name="opslag/[id]" options={{ title: "" }} />
        <Stack.Screen name="grupper/[slug]/opslag/[id]" options={{ title: "" }} />
        {/* A group, an event and all under them from a conversation (OSO-1163): the files under
            grupper/, begivenheder/ and kort/ (most re-export the tabs' own); each names itself. */}
        <Stack.Screen
          name="ny"
          options={({ route }) => ({
            // From a group card (`?group=`) it is a message to the group's members, as on the web.
            title: (route.params as { group?: string } | undefined)?.group ? tm.newGroupMessage : tm.newMessage,
            // "‹ Beskeder", or "‹ <gruppe>" from a group card — no Annullér (as the web).
            headerLeft: () => <NewMessageBack />,
          })}
        />
        <Stack.Screen name="tilfoej" options={{ title: tm.addParticipants }} />
        <Stack.Screen name="invitation" options={{ title: tm.inviteLandingTitle }} />
      </Stack>
    </StackTabContext.Provider>
  );
}
