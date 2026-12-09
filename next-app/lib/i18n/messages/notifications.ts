import { defineMessages } from "../core";

/** `/notifikationer`. The sentence on each row comes from the server. */
export default defineMessages({
  da: {
    title: "Notifikationer",
    markAllRead: "Marker alle som læst",
    empty: "Ingen notifikationer endnu",
    /** The switch under the title (OSO-1339), Beskeder's: every notification, or the unread ones. */
    showLabel: "Vis notifikationer",
    /** Under Ulæste (OSO-1280). */
    noUnread: "Ingen ulæste notifikationer",
    /** The list could not be fetched; "Prøv igen" (`common.tryAgain`) under it. */
    loadFailed: "Notifikationerne kunne ikke hentes.",
    loadingNotifications: "Indlæser notifikationer",
    loadingMore: "Indlæser flere…",
    /** The quoted excerpt under a row. */
    quoted: (text: string) => `“${text}”`,
  },
  en: {
    title: "Notifications",
    markAllRead: "Mark all as read",
    empty: "No notifications yet",
    showLabel: "Show notifications",
    noUnread: "No unread notifications",
    loadFailed: "Couldn't load your notifications.",
    loadingNotifications: "Loading notifications",
    loadingMore: "Loading more…",
    quoted: (text) => `“${text}”`,
  },
  kl: {
    loadingNotifications: "Nalunaarutit aaneqarput...",
    title: "Nalunaarutit",
    markAllRead: "Tamaasa atuarneqartutut nalunaaqutsikkit",
    empty: "Nalunaaruteqanngilaq suli",
    // Unreviewed Greenlandic (2026-11-27, OSO-1339): dms.showLabel's,
    // with "Nalunaarutit" the title's.
    showLabel: "Nalunaarutit takutikkit",
    noUnread: "Nalunaarutinik atuarneqanngitsunik peqanngilaq",
    // Unreviewed Greenlandic (2026-11-27): dms.inboxFailed's, with
    // "Nalunaarutit" the title's.
    loadFailed: "Nalunaarutit aaneqarsinnaanngillat.",
    loadingMore: "Suli aaneqarput…",
    quoted: (text) => `“${text}”`,
  },
});
