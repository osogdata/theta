import { defineMessages } from "../core";

/**
 * GEMTE OPSLAG: the ⋮ row on a post ("Gem opslag" / "Fjern fra gemte"), its
 * notices, the `/gemte` page, and its link in the account menu and on your
 * own profile. Private: nobody else sees a save.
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
    loadFailed: "Dine gemte opslag kunne ikke hentes",
    /** "Log ind for at se {what}." (`SignInToSee`). */
    signInToSeeWhat: "dine gemte opslag",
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
    loadFailed: "Your saved posts couldn't be loaded",
    signInToSeeWhat: "your saved posts",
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
    loadFailed: "Allagarsiussatit toqqorsimasat aaneqarsinnaanngillat",
    signInToSeeWhat: "allagarsiussatit toqqorsimasat",
  },
  // Greenlandic drafts, not yet reviewed: shown in Danish until they are.
  klPending: ["title", "save", "unsave", "saved", "removed", "failed", "removeFailed", "empty", "loadFailed", "signInToSeeWhat"],
});
