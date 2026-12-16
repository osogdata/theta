import { defineMessages } from "../core";

/**
 * A notification row's ⋯ and its "Vis mig mindre som dette" dialog
 * (OSO-1640), on /notifikationer and in the bell's dropdown. The type's name
 * is the settings page's (`settingsNotifications`).
 */
export default defineMessages({
  da: {
    /** The ⋯, named by its row's sentence. */
    actions: (row: string) => `Handlinger for notifikationen: ${row}`,
    showLess: "Vis mig mindre som dette",
    deleted: "Notifikationen er slettet.",
    deleteFailed: "Notifikationen kunne ikke slettes. Prøv igen.",
    futureOnly: "Det gælder de notifikationer, du får fra nu af.",
    categoryEverywhere: (type: string) => `${type} (alle steder)`,
    /** Over Push / I appen / E-mail: a ticked channel is one turned off (Niels, 2026-11-30). */
    turnOffFor: "Slå fra for",
    push: "Push",
    inApp: "I appen",
    email: "E-mail",
    /** Never the post's title: its words (`null` when it has none). */
    thisPost: (excerpt: string | null) => (excerpt ? `Dette opslag: “${excerpt}”` : "Dette opslag"),
    theEvent: (title: string) => `Begivenheden: ${title}`,
    theGroup: (name: string) => `Gruppen: ${name}`,
    saved: "Gemt.",
    seeAllSettings: "Se alle notifikationsindstillinger",
    saveFailed: "Indstillingerne kunne ikke gemmes. Prøv igen.",
    loadFailed: "Indstillingerne kunne ikke hentes.",
    nothingOffered: "Der er ikke længere noget at slå fra for denne notifikation.",
  },
  en: {
    actions: (row) => `Actions for the notification: ${row}`,
    showLess: "Show me less like this",
    deleted: "The notification has been deleted.",
    deleteFailed: "Couldn't delete the notification. Please try again.",
    futureOnly: "This applies to the notifications you get from now on.",
    categoryEverywhere: (type) => `${type} (everywhere)`,
    turnOffFor: "Turn off for",
    push: "Push",
    inApp: "In app",
    email: "Email",
    thisPost: (excerpt) => (excerpt ? `This post: “${excerpt}”` : "This post"),
    theEvent: (title) => `The event: ${title}`,
    theGroup: (name) => `The group: ${name}`,
    saved: "Saved.",
    seeAllSettings: "See all notification settings",
    saveFailed: "Couldn't save the settings. Please try again.",
    loadFailed: "Couldn't load the settings.",
    nothingOffered: "There is no longer anything to turn off for this notification.",
  },
  // Unreviewed Greenlandic (2026-11-30, OSO-1640): the nouns are the
  // glossary's (nalunaarut, allagarsiussaq, pisussaq, eqimattaq), the
  // channel names the settings page's columns.
  kl: {
    actions: (row) => `Nalunaarummut iliuutsit: ${row}`,
    showLess: "Taamaattunik annikinnerusunik takusassinnga",
    deleted: "Nalunaarut peerneqarpoq.",
    deleteFailed: "Nalunaarut peerneqarsinnaanngilaq. Misileeqqigit.",
    futureOnly: "Maannamiit nalunaarutisiannut atuuppoq.",
    categoryEverywhere: (type) => `${type} (sumi tamaani)`,
    turnOffFor: "Makkunaniittut qamikkit",
    push: "Push",
    inApp: "App-imi",
    email: "E-mail",
    thisPost: (excerpt) => (excerpt ? `Allagarsiussaq una: “${excerpt}”` : "Allagarsiussaq una"),
    theEvent: (title) => `Pisussaq: ${title}`,
    theGroup: (name) => `Eqimattaq: ${name}`,
    saved: "Toqqorneqareerpoq.",
    seeAllSettings: "Nalunaarutinut inissiiffiit tamaasa takukkit",
    saveFailed: "Inissiiffiit toqqorneqarsinnaanngillat. Misileeqqigit.",
    loadFailed: "Inissiiffiit aaneqarsinnaanngillat.",
    nothingOffered: "Nalunaarut una pillugu qamitassaaruppoq.",
  },
});
