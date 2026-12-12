import { defineMessages } from "../core";

/**
 * GEMTE OPSLAG: the ⋮ row on a post ("Gem opslag" / "Fjern fra gemte"), its
 * notices, the `/gemte` screen and its button on your own profile. Private:
 * nobody else sees a save. The web's messages/bookmarks.ts, same words.
 */
export default defineMessages({
  da: {
    title: "Gemte opslag",
    save: "Gem opslag",
    unsave: "Fjern fra gemte",
    saved: "Gemt",
    removed: "Fjernet fra gemte",
    failed: "Opslaget kunne ikke gemmes. Prøv igen.",
    removeFailed: "Opslaget kunne ikke fjernes fra gemte. Prøv igen.",
    empty: "Du har ikke gemt nogen opslag endnu. Vælg ⋮ på et opslag og så Gem opslag.",
  },
  en: {
    title: "Saved posts",
    save: "Save post",
    unsave: "Remove from saved",
    saved: "Saved",
    removed: "Removed from saved",
    failed: "The post could not be saved. Try again.",
    removeFailed: "The post could not be removed from saved. Try again.",
    empty: "You have not saved any posts yet. Choose ⋮ on a post and then Save post.",
  },
  kl: {
    title: "Allagarsiussat toqqorsimasat",
    save: "Allagarsiussaq toqqoruk",
    unsave: "Toqqorsimasanit peeruk",
    saved: "Toqqorneqarpoq",
    removed: "Toqqorsimasanit peerneqarpoq",
    failed: "Allagarsiussaq toqqorneqarsinnaanngilaq. Misileeqqigit.",
    removeFailed: "Allagarsiussaq toqqorsimasanit peerneqarsinnaanngilaq. Misileeqqigit.",
    empty: "Suli allagarsiussanik toqqorsisimanngilatit. Allagarsiussami ⋮ toqqaruk, taava Allagarsiussaq toqqoruk.",
  },
  // Greenlandic drafts, not yet reviewed: shown in Danish until they are (OSO-1646).
  klPending: ["title", "save", "unsave", "saved", "removed", "failed", "removeFailed", "empty"],
});
