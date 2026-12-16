import { defineMessages } from "../core";

/**
 * GEMTE: the ⋮ row on a post ("Gem opslag" / "Fjern fra gemte") and on a
 * comment ("Gem kommentar", OSO-2354), their notices, the `/gemte` screen (one
 * list of both, with a search) and its button on your own profile. Private:
 * nobody else sees a save. The web's messages/bookmarks.ts, same words.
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
    empty: "Du har ikke gemt noget endnu. Vælg ⋮ på et opslag eller en kommentar og så Gem.",
    search: "Søg i dine gemte",
    noMatches: (q: string) => `Intet af det, du har gemt, passer til “${q}”.`,
    found: (n: number, more: boolean) => (more ? `Mindst ${n} fundet` : `${n} fundet`),
    /** A saved comment's row: which post it is on (the start of its text, never a title) and where. */
    commentOn: (excerpt: string) => `Kommentar til: “${excerpt}”`,
    commentOnPost: "Kommentar til et opslag",
    /** The row read out whole, so it says what it is before whose words. */
    commentBy: (name: string) => `Kommentar fra ${name}`,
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
    empty: "You have not saved anything yet. Choose ⋮ on a post or a comment and then Save.",
    search: "Search what you saved",
    noMatches: (q) => `Nothing you saved matches “${q}”.`,
    found: (n, more) => (more ? `At least ${n} found` : `${n} found`),
    commentOn: (excerpt) => `Comment on: “${excerpt}”`,
    commentOnPost: "Comment on a post",
    commentBy: (name) => `Comment from ${name}`,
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
    empty: "Suli toqqorsisimanngilatit. Allagarsiussami oqaaseqaammiluunniit ⋮ toqqaruk, taava Toqqoruk.",
    search: "Toqqorsimasatit ujarlerit",
    noMatches: (q) => `Toqqorsimasatit akornanni “${q}” nassaarineqanngilaq.`,
    found: (n, more) => (more ? `Minnerpaamik ${n} nassaarineqarput` : `${n} nassaarineqarput`),
    commentOn: (excerpt) => `“${excerpt}” oqaaseqaat`,
    commentOnPost: "Allagarsiussamut oqaaseqaat",
    commentBy: (name) => `${name}-p oqaaseqaataa`,
  },
  // Greenlandic drafts, not yet reviewed: shown in Danish until they are (OSO-1646).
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
    "search",
    "noMatches",
    "found",
    "commentOn",
    "commentOnPost",
    "commentBy",
  ],
});
