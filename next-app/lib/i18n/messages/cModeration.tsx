import type { ReactNode } from "react";
import { defineMessages, klCase } from "../core";

/** `ModerationQueue` and `RemoveContentDialog`. */
export default defineMessages({
  da: {
    statusPending: "Afventer",
    statusKept: "Beholdt",
    statusHidden: "Skjult",
    statusDeleted: "Slettet",
    all: "Alle",
    loadingDots: "Indlæser...",
    backToModeration: "Indhold & moderering",
    loadingMore: "Indlæser flere…",
    alreadyHandled: "Anmeldelsen er allerede behandlet af en anden moderator.",
    actionFailed: "Handlingen kunne ikke gennemføres. Prøv igen.",
    queueLoadFailed: "Køen kunne ikke hentes.",
    nothingPending: "Ingen indhold afventer gennemgang",
    noResults: "Ingen resultater",
    /** The Skjult tab: posts and comments the moderators hid, however they hid them. */
    noHiddenPosts: "Ingen skjulte opslag eller kommentarer",
    hiddenLoadFailed: "De skjulte opslag kunne ikke hentes.",
    /** Who hid it; the time stands beside it, as on a report. */
    hiddenBy: (name: string) => `Skjult af ${name}`,
    /** An old hide, from before Theta noted who did it. */
    hiddenByUnknown: "Skjult",
    showAgain: "Vis igen",
    /** "Vis igen: opslaget fra Ida", the button's name for a screen reader; it starts with the words on the button (WCAG 2.5.3). */
    showAgainOn: (isComment: boolean, name: string) =>
      `Vis igen: ${isComment ? "kommentaren" : "opslaget"} fra ${name}`,

    automatic: "Automatisk",
    reportedByDeletedUser: "Anmeldt af en slettet bruger",
    reportedBy: (name: string) => `Anmeldt af ${name}`,
    /** "· regel 2: Vær venlig" */
    ruleRef: (position: number, title: string) => `· regel ${position}: ${title}`,
    /** "Beholdt af <b>Mette</b>" — `status` is one of the status labels. */
    reviewedBy: (status: string, name: ReactNode): ReactNode => (
      <>
        {status} af{" "}
        {name}
      </>
    ),
    aModerator: "en moderator",

    copyDeleted: (isComment: boolean) =>
      `Forfatteren har slettet ${isComment ? "kommentaren" : "opslaget"}. Du ser en kopi, der blev gemt, da det blev anmeldt.`,
    copyEdited: (isComment: boolean) =>
      `Forfatteren har redigeret ${isComment ? "kommentaren" : "opslaget"} efter anmeldelsen. Du ser teksten, som den var, da det blev anmeldt.`,
    copyUnavailable: "Det anmeldte kan ikke længere vises. Du ser en kopi, der blev gemt, da det blev anmeldt.",
    copyTextOnly: "Kopien er kun teksten — billeder og filer er ikke med.",

    reportedContent: "Anmeldt indhold",
    post: "Opslag",
    comment: "Kommentar",
    deletedComment: "Slettet kommentar",
    deletedPost: "Slettet opslag",
    /** A removed post or comment with no text to show; whether it had pictures is not known (OSO-1204). */
    removedGone: "Indholdet kan ikke længere vises.",
    /** A picture's description, shown to the moderator under the pictures (OSO-1339). */
    pictureDescription: (n: number) => `Billede ${n} – beskrivelse:`,
    videoDescription: (n: number) => `Video ${n} – beskrivelse:`,
    anonymous: "Anonym",
    showInContext: "Vis i kontekst",
    citeRuleOptional: "Henvis til regel (valgfrit)",
    citeRuleOnHideOrDelete: "Henvis til regel ved Skjul eller Slet",
    noteOptional: "Note (valgfrit)",
    /** The note field's name: the placeholder's words, which are gone once you type. */
    noteLabel: "Note",
    /** Under the note, before a verdict is chosen: who reads it depends on which. */
    noteHint:
      "Skjuler eller sletter du, får forfatteren noten. Beholder du, kan kun gruppens administratorer og moderatorer se den.",
    keep: "Behold",
    /** Behold, Skjul or Slet, named by what it rules on (OSO-1339): "Skjul opslaget fra Ida". */
    verdictOn: (verb: string, isComment: boolean, name: string) =>
      `${verb} ${isComment ? "kommentaren" : "opslaget"} fra ${name}`,
    addNote: "+ Note",

    deletePostTitle: "Slet opslag?",
    deletePostBody: "Er du sikker på, at du vil slette dette opslag?",
    hidePostTitle: "Skjul opslag?",
    hidePostBody: "Opslaget skjules for alle andre end forfatteren og gruppens moderatorer.",
    deleteCommentTitle: "Slet kommentar?",
    deleteCommentBody: "Er du sikker på, at du vil slette denne kommentar?",
    hideCommentTitle: "Skjul kommentar?",
    hideCommentBody: "Kommentaren skjules for alle andre end forfatteren og gruppens moderatorer.",
    deleting: "Sletter…",
    hiding: "Skjuler…",
    authorIsNotified: "Forfatteren får besked om afgørelsen.",
    /** Follows `authorIsNotified` in the same paragraph, hence the space. */
    youCanCiteRule: " Du kan henvise til den regel, der er brudt.",
    loadingRules: "Henter gruppens regler…",
    citeARuleOptional: "Henvis til en regel (valgfrit)",
    whichRuleBroken: "Hvilken regel er brudt?",
  },
  en: {
    statusPending: "Pending",
    statusKept: "Kept",
    statusHidden: "Hidden",
    statusDeleted: "Deleted",
    all: "All",
    loadingDots: "Loading...",
    backToModeration: "Content & moderation",
    loadingMore: "Loading more…",
    alreadyHandled: "Another moderator has already handled this report.",
    actionFailed: "Couldn't complete the action. Please try again.",
    queueLoadFailed: "Couldn't load the queue.",
    nothingPending: "Nothing is waiting for review",
    noResults: "No results",
    noHiddenPosts: "No hidden posts or comments",
    hiddenLoadFailed: "The hidden posts could not be loaded.",
    hiddenBy: (name) => `Hidden by ${name}`,
    hiddenByUnknown: "Hidden",
    showAgain: "Show again",
    showAgainOn: (isComment, name) => `Show again: the ${isComment ? "comment" : "post"} from ${name}`,

    automatic: "Automatic",
    reportedByDeletedUser: "Reported by a deleted user",
    reportedBy: (name) => `Reported by ${name}`,
    ruleRef: (position, title) => `· rule ${position}: ${title}`,
    reviewedBy: (status, name) => (
      <>
        {status} by{" "}
        {name}
      </>
    ),
    aModerator: "a moderator",

    copyDeleted: (isComment) =>
      `The author has deleted the ${isComment ? "comment" : "post"}. You're seeing a copy that was saved when it was reported.`,
    copyEdited: (isComment) =>
      `The author edited the ${isComment ? "comment" : "post"} after it was reported. You're seeing the text as it was when it was reported.`,
    copyUnavailable: "The reported content can no longer be shown. You're seeing a copy that was saved when it was reported.",
    copyTextOnly: "The copy is only the text — images and files aren't included.",

    reportedContent: "Reported content",
    post: "Post",
    comment: "Comment",
    deletedComment: "Deleted comment",
    deletedPost: "Deleted post",
    removedGone: "The content can no longer be shown.",
    pictureDescription: (n) => `Picture ${n} – description:`,
    videoDescription: (n) => `Video ${n} – description:`,
    anonymous: "Anonymous",
    showInContext: "Show in context",
    citeRuleOptional: "Cite a rule (optional)",
    citeRuleOnHideOrDelete: "Cite a rule when hiding or deleting",
    noteOptional: "Note (optional)",
    noteLabel: "Note",
    noteHint: "If you hide or delete, the author gets the note. If you keep, only the group's admins and moderators can see it.",
    keep: "Keep",
    verdictOn: (verb, isComment, name) => `${verb} the ${isComment ? "comment" : "post"} from ${name}`,
    addNote: "+ Note",

    deletePostTitle: "Delete post?",
    deletePostBody: "Are you sure you want to delete this post?",
    hidePostTitle: "Hide post?",
    hidePostBody: "The post will be hidden from everyone except the author and the group's moderators.",
    deleteCommentTitle: "Delete comment?",
    deleteCommentBody: "Are you sure you want to delete this comment?",
    hideCommentTitle: "Hide comment?",
    hideCommentBody: "The comment will be hidden from everyone except the author and the group's moderators.",
    deleting: "Deleting…",
    hiding: "Hiding…",
    authorIsNotified: "The author will be told about the decision.",
    youCanCiteRule: " You can cite the rule that was broken.",
    loadingRules: "Loading the group's rules…",
    citeARuleOptional: "Cite a rule (optional)",
    whichRuleBroken: "Which rule was broken?",
  },
  kl: {
    backToModeration: "Imarisaq & nakkutilliineq",
    statusPending: "Utaqqivoq",
    statusKept: "Tigummiinnarneqarpoq",
    statusHidden: "Isertorneqarpoq",
    statusDeleted: "Peerneqarpoq",
    all: "Tamaasa",
    loadingDots: "Utaqqilaarit...",
    loadingMore: "Utaqqilaarit…",
    alreadyHandled: "Nalunaarutiginninneq nakkutilliisumit allamit suliarineqareerpoq.",
    actionFailed: "Iliuuseq naammassineqarsinnaanngilaq. Misileeqqigit.",
    queueLoadFailed: "Suliassat aaneqarsinnaanngillat.",
    nothingPending: "Misissugassaqanngilaq",
    noResults: "Nassaartoqanngilaq",
    // Unreviewed Greenlandic (2026-12-07), from statusHidden and verdictOn; showAgain is cPost's, reviewed.
    noHiddenPosts: "Isertugaqanngilaq",
    hiddenLoadFailed: "Isertugaasut aaneqarsinnaanngillat.",
    hiddenBy: (name) => `${name}-mit isertorneqarpoq`,
    hiddenByUnknown: "Isertorneqarpoq",
    showAgain: "Takuteqqiguk",
    showAgainOn: (_isComment, name) => `Takuteqqiguk: ${name}`,

    automatic: "Nammineq",
    reportedByDeletedUser: "Atuisumit peerneqarsimasumit nalunaarutigineqarpoq",
    reportedBy: (name) => `${klCase(name, "-mit", "-imit")} nalunaarutigineqarpoq`,
    ruleRef: (position, title) => `· malittarisassaq ${position}: ${title}`,
    reviewedBy: (status, name) => (
      <>
        {status} —{" "}
        {name}
      </>
    ),
    aModerator: "nakkutilliisoq",

    copyDeleted: (isComment) =>
      `Allattup ${isComment ? "oqaaseqaat" : "allagarsiussaq"} peerpaa. Nalunaarutigineqartup assilinera toqqortaq takuat.`,
    copyEdited: (isComment) =>
      `Allattup ${isComment ? "oqaaseqaat" : "allagarsiussaq"} nalunaarutigineqareersoq aaqqissorpaa. Allagaq nalunaaruteqannginnermi piusoq takuat.`,
    copyUnavailable: "Nalunaarutigineqartoq takuneqarsinnaajunnaarpoq. Nalunaarutigineqarnerani assilinera toqqortaq takuat.",
    copyTextOnly: "Assinga allagaannaavoq - assit filillu ilaanngillat.",

    reportedContent: "Nalunaarutigineqartoq",
    post: "Allagarsiussaq",
    comment: "Oqaaseqaat",
    deletedComment: "Oqaaseqaat peerneqartoq",
    deletedPost: "Allagarsiussaq peerneqartoq",
    // Unreviewed Greenlandic (OSO-1204)
    removedGone: "Imai takutinneqarsinnaajunnaarput.",
    // Unreviewed Greenlandic (2026-11-17, OSO-1339): cAttachments' "asseq" and "nassuiaruk".
    pictureDescription: (n) => `Asseq ${n} – nassuiaaneq:`,
    videoDescription: (n) => `Video ${n} – nassuiaaneq:`,
    anonymous: "Ateqanngitsoq",
    showInContext: "Ataqatigiinnerani takuuk",
    citeRuleOptional: "Malittarisassamut innersuussigit (piumagaanni)",
    citeRuleOnHideOrDelete: "Isertorneqarpat peerneqarpalluunniit malittarisassamut innersuussigit",
    noteOptional: "Nalunaarsugaq (piumagaanni)",
    noteLabel: "Nalunaarsugaq",
    noteHint:
      "Isertuukkukku peerukkuluunniit allattup nalunaarsugaq tigussavaa. Tigummiinnarukku eqimattap aqutsisuinit nakkutilliisuinillu kisimi takuneqarsinnaavoq.",
    keep: "Tigummiinnaruk",
    // Unreviewed Greenlandic (OSO-1339): Native's `actOn` pattern, the button's own word first.
    verdictOn: (verb, _isComment, name) => `${verb}: ${name}`,
    addNote: "+ Nalunaarsugaq",

    deletePostTitle: "Ilanngussaq peerniarpiuk?",
    deletePostBody: "Ilumut ilanngussaq peerniarpiuk?",
    hidePostTitle: "Allagarsiussaq isertorniarpiuk?",
    hidePostBody: "Allagarsiussaq allattumut eqimattallu nakkutilliisuinut kisimi takussaassaaq.",
    deleteCommentTitle: "Oqaaseqaat peerniarpiuk?",
    deleteCommentBody: "Oqaaseqaat una peerniarluinnarpiuk?",
    hideCommentTitle: "Oqaaseqaat isertorniarpiuk?",
    hideCommentBody: "Oqaaseqaat allattup eqimattallu nakkutilliisuinit taamaallaat takuneqassaaq.",
    deleting: "Peerneqarpoq…",
    hiding: "Isertorneqarpoq…",
    authorIsNotified: "Allattoq aalajangiineq pillugu nalunaarfigineqassaaq.",
    youCanCiteRule: " Malittarisassaq unioqqutinneqartoq innersuussutigisinnaavat.",
    loadingRules: "Eqimattap malittarisassai aaneqarput...",
    citeARuleOptional: "Malittarisassamut innersuussigit (piumagaanni)",
    whichRuleBroken: "Malittarisassaq sorleq unioqqutinneqarpa?",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "hiddenBy", "hiddenByUnknown", "hiddenLoadFailed", "noHiddenPosts", "noteHint", "noteLabel",
    "pictureDescription", "removedGone", "showAgainOn", "verdictOn", "videoDescription",
  ],
});
