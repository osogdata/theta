import type { Feather, Ionicons } from "./ui/icons";

type IconName = keyof typeof Ionicons.glyphMap;
type FeatherName = keyof typeof Feather.glyphMap;

export type TabKey = "feed" | "grupper" | "begivenheder" | "beskeder" | "notifikationer" | "profil";

export type Tab = {
  key: TabKey;
  /** The tab's root page. `profil`'s is really `/profil/{me.id}` (Shell's `own`). */
  path: string;
  icon: IconName;
  iconActive: IconName;
  /**
   * Draw this Feather glyph instead, in both states, where the web app's own
   * icon is a Feather one and the dock should show the same shape. Feather has
   * no filled variants; the active pill and colour carry the state.
   */
  feather?: FeatherName;
  /** Which `/me` badge the dock draws on this tab, if any. */
  badge?: "notifications" | "conversations";
  /** Draw Theta's own glyph instead — the mark the web header carries. */
  glyph?: boolean;
  /** Draw Beskeder's own picture (`MessagesIcon`), the web header's. */
  messages?: boolean;
};

/**
 * Home first, then your groups and events (the web's side menu), messages,
 * notifications, and you last. The same for everyone: a site administrator's
 * Admin is a button on their own profile (OSO-961).
 */
export const TABS: Tab[] = [
  // Theta's glyph, as the web header has it: the way home is the mark.
  { key: "feed", path: "/feed", icon: "home-outline", iconActive: "home", glyph: true },
  // Your own groups, not the directory — the directory is one tap away from there.
  { key: "grupper", path: "/grupper/mine", icon: "people-outline", iconActive: "people" },
  // The events list (the web's "Alle begivenheder"), a tab of its own.
  { key: "begivenheder", path: "/begivenheder", icon: "calendar-outline", iconActive: "calendar", feather: "calendar" },
  {
    key: "beskeder",
    path: "/beskeder",
    icon: "chatbubble-ellipses-outline",
    iconActive: "chatbubble-ellipses",
    // The two bubbles SiteHeader draws for Beskeder (Lucide messages-circle).
    messages: true,
    badge: "conversations",
  },
  {
    key: "notifikationer",
    path: "/notifikationer",
    icon: "notifications-outline",
    iconActive: "notifications",
    // The bell SiteHeader draws (Feather `bell`).
    feather: "bell",
    badge: "notifications",
  },
  // Your own profile, `/profil/{me.id}`. Indstillinger is a screen pushed
  // from its gear, not this tab's root.
  { key: "profil", path: "/profil", icon: "person-circle-outline", iconActive: "person-circle" },
];

/**
 * Paths where the dock gets out of the way because the page owns the bottom of
 * the screen — an open conversation has its composer there, and the login
 * pages are a full screen of their own.
 *
 * A regex, not a function, because the page needs it too: the injected
 * bootstrap (`src/bridge.ts`) tests it on every navigation so it can drop the
 * dock's bottom padding before first paint.
 */
export const DOCK_HIDDEN_ROUTES = /^\/(beskeder\/[^/?]+|kort\/naal|login|invitationer|u\/activate-account)/;

/**
 * Native screens that own the bottom edge, by route name in their stack: a
 * conversation and "Ny besked" have their composer there, the post screen its
 * comment box, and a page with a form (Nyt link, Tilføj emoji, …) has its
 * button there.
 *
 * Every form with a Gem / Opret / confirm of its own is here too (OSO-1560): a
 * tap on the dock there would throw away what was typed. The deeper pages that
 * are not forms (a group, an event, admin lists, settings lists) keep the dock.
 * `useShell().dockSpace` reads this same set, so these screens leave no room
 * for a dock they do not have.
 */
export const DOCKLESS_SCREENS = new Set([
  "[id]", "ny", "send-link", "tilfoej", "grupper/[slug]/emojis-tilfoej", "grupper/[slug]/ansoeg", "grupper/[slug]/admin/afgoerelse", "begivenheder/[id]/anmod", "begivenheder/[id]/afvis", "opslag/[id]", "grupper/[slug]/opslag/[id]", "kort/naal",
  // The forms (OSO-1560).
  "grupper/opret", "begivenheder/opret", "begivenheder/[id]/rediger",
  "grupper/[slug]/admin/indstillinger-navn", "grupper/[slug]/admin/indstillinger-om", "grupper/[slug]/admin/indstillinger-kort-rediger", "grupper/[slug]/admin/indstillinger-spoergsmaal-rediger",
  "grupper/[slug]/admin/regler-rediger", "grupper/[slug]/admin/undergrupper-opret", "grupper/[slug]/admin/medlem/[userId]/[action]",
  "grupper/[slug]/admin/indstillinger-maalgruppe", "grupper/[slug]/admin/indstillinger-flyt", "grupper/[slug]/admin/indstillinger-selvstaendig", "grupper/[slug]/admin/indstillinger-slet",
  "grupper/[slug]/admin/massepost",
  "indstillinger/adgangskode", "indstillinger/email", "indstillinger/slet-konto",
  // Slå totrinsbekræftelse til (OSO-2226): its steps' buttons at the foot.
  "indstillinger/totrinsbekraeftelse/opsaet",
]);

export function hidesDock(path: string): boolean {
  return DOCK_HIDDEN_ROUTES.test(path);
}

