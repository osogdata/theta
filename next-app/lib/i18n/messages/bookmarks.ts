import { defineMessages } from "../core";

/**
 * GEMTE: the ⋮ row on a post ("Gem opslag" / "Fjern fra gemte") and on a
 * comment ("Gem kommentar", OSO-2354), their notices, the `/gemte` page with
 * its search, and its link in the account menu and on your own profile.
 * Private: nobody else sees a save.
 */
export default defineMessages({
  da: {
    title: "Gemte",
    save: "Gem opslag",
    saveComment: "Gem kommentar",
    unsave: "Fjern fra gemte",
    saved: "Gemt",
    removed: "Fjernet fra gemte",
    failed: "Opslaget kunne ikke gemmes. Prøv igen.",
    removeFailed: "Opslaget kunne ikke fjernes fra gemte. Prøv igen.",
    commentFailed: "Kommentaren kunne ikke gemmes. Prøv igen.",
    commentRemoveFailed: "Kommentaren kunne ikke fjernes fra gemte. Prøv igen.",
    empty: "Du har ikke gemt noget endnu. Vælg ⋮ på et opslag eller en kommentar og så Gem opslag eller Gem kommentar.",
    loadFailed: "Det, du har gemt, kunne ikke hentes",
    /** "Log ind for at se {what}." (`SignInToSee`). */
    signInToSeeWhat: "det, du har gemt",
    search: "Søg i gemte",
    noMatches: (q: string) => `Ingen gemte opslag eller kommentarer passer på “${q}”`,
    /** Read out after a search; `more`: there are more than the ones loaded. */
    found: (n: number, more: boolean) => (more ? `Flere end ${n} fundet` : n === 1 ? "1 fundet" : `${n} fundet`),
    /** A saved comment's line, when the post it is under has no text to quote. */
    commentOnAPost: "Kommentar til et opslag",
  },
  en: {
    title: "Saved",
    save: "Save post",
    saveComment: "Save comment",
    unsave: "Remove from saved",
    saved: "Saved",
    removed: "Removed from saved",
    failed: "The post could not be saved. Try again.",
    removeFailed: "The post could not be removed from saved. Try again.",
    commentFailed: "The comment could not be saved. Try again.",
    commentRemoveFailed: "The comment could not be removed from saved. Try again.",
    empty: "You have not saved anything yet. Choose ⋮ on a post or a comment and then Save post or Save comment.",
    loadFailed: "What you saved couldn't be loaded",
    signInToSeeWhat: "what you saved",
    search: "Search saved",
    noMatches: (q) => `No saved posts or comments match “${q}”`,
    found: (n, more) => (more ? `More than ${n} found` : `${n} found`),
    commentOnAPost: "Comment on a post",
  },
  kl: {
    title: "Toqqorsimasat",
    save: "Allagarsiussaq toqqoruk",
    saveComment: "Oqaaseqaat toqqoruk",
    unsave: "Toqqorsimasanit peeruk",
    saved: "Toqqorneqarpoq",
    removed: "Toqqorsimasanit peerneqarpoq",
    failed: "Allagarsiussaq toqqorneqarsinnaanngilaq. Misileeqqigit.",
    removeFailed: "Allagarsiussaq toqqorsimasanit peerneqarsinnaanngilaq. Misileeqqigit.",
    commentFailed: "Oqaaseqaat toqqorneqarsinnaanngilaq. Misileeqqigit.",
    commentRemoveFailed: "Oqaaseqaat toqqorsimasanit peerneqarsinnaanngilaq. Misileeqqigit.",
    empty: "Suli toqqorsisimanngilatit. Allagarsiussami oqaaseqaammiluunniit ⋮ toqqaruk, taava Allagarsiussaq toqqoruk imaluunniit Oqaaseqaat toqqoruk.",
    loadFailed: "Toqqorsimasatit aaneqarsinnaanngillat",
    signInToSeeWhat: "toqqorsimasatit",
    search: "Toqqorsimasani ujarlerit",
    noMatches: (q) => `Toqqorsimasani “${q}” nassaarineqanngilaq`,
    found: (n, more) => (more ? `${n} sinnerlugit nassaarineqarput` : `${n} nassaarineqarput`),
    commentOnAPost: "Allagarsiussamut oqaaseqaat",
  },
  // Greenlandic drafts, not yet reviewed: shown in Danish until they are.
  klPending: [
    "title",
    "save",
    "saveComment",
    "unsave",
    "saved",
    "removed",
    "failed",
    "removeFailed",
    "commentFailed",
    "commentRemoveFailed",
    "empty",
    "loadFailed",
    "signInToSeeWhat",
    "search",
    "noMatches",
    "found",
    "commentOnAPost",
  ],
});
