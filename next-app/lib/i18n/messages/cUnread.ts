import { defineMessages } from "../core";

/** `UnreadMarker`, `UnreadSwitch`, and the read/unread rows of a list row's ⋯ (OSO-1640). */
export default defineMessages({
  da: {
    unread: "Ulæst",
    /** Alle / Ulæste (`UnreadSwitch`): every row, or the unread ones. */
    showAll: "Alle",
    showUnread: "Ulæste",
    markRead: "Markér som læst",
    markUnread: "Markér som ulæst",
  },
  en: {
    unread: "Unread",
    showAll: "All",
    showUnread: "Unread",
    markRead: "Mark as read",
    markUnread: "Mark as unread",
  },
  kl: {
    markRead: "Atuarneqartutut nalunaaqutseruk",
    markUnread: "Atuarneqanngitsutut nalunaaqutseruk",
    unread: "Atuarneqanngitsoq",
    // Unreviewed Greenlandic (2026-11-27, OSO-1339): "Tamarmik" is cDms.statusAll's,
    // "Atuarneqanngitsut" the old "Kun ulæste"'s without "kisimik".
    showAll: "Tamarmik",
    showUnread: "Atuarneqanngitsut",
  },
});
