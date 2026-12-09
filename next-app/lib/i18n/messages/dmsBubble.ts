import { defineMessages, klCase } from "../core";

/** One message in a conversation (`app/beskeder/MessageBubble.tsx`). */
export default defineMessages({
  da: {
    // System lines. `name` is the line's subject, not necessarily who did it.
    systemLeft: (name: string) => `${name} forlod samtalen`,
    systemRejoined: (name: string) => `${name} kom tilbage til samtalen`,
    systemRemoved: (name: string) => `${name} blev fjernet fra samtalen`,
    // OSO-1713: who removed whom, and somebody who came in by the invitation link.
    systemRemovedBy: (name: string, removed: string) => `${name} fjernede ${removed} fra samtalen`,
    systemJoinedViaLink: (name: string) => `${name} kom med via invitationslinket`,
    systemAdded: (name: string) => `${name} blev tilføjet til samtalen`,
    systemRenamed: (name: string, to: string) => `${name} ændrede samtalens navn til "${to}"`,
    systemNameCleared: (name: string) => `${name} fjernede samtalens navn`,
    systemUpdated: (name: string) => `${name} opdaterede samtalen`,

    // Editing.
    editLabel: "Redigér beskeden",
    saveFailed: "Beskeden kunne ikke gemmes. Prøv igen.",
    saveChanges: "Gem ændringer",

    // Actions.
    replyTo: (author: string) => `Svar på besked fra ${author}`,
    reply: "Svar",
    editYours: "Redigér din besked",
    edit: "Redigér",
    deleteYours: "Slet din besked",
    reportFrom: (author: string) => `Anmeld besked fra ${author}`,
    reportThis: "Anmeld denne besked",
    report: "Anmeld",
    react: "Reager med emoji",
    reactShort: "Reagér",
    yourActions: "Handlinger for din besked",
    actionsFor: (author: string) => `Handlinger for besked fra ${author}`,

    // State under the bubble.
    deleteMessage: "Slet beskeden",
    videoFailed: "Videoen kunne ikke behandles, så beskeden blev ikke sendt. Slet den, og send igen.",
    /** `videos`: how many the message holds; it waits for all of them. */
    awaitingVideo: (videos: number) => (videos > 1 ? "Sendes, når videoerne er klar" : "Sendes, når videoen er klar"),
    deleteFailed: "Beskeden kunne ikke slettes. Prøv igen.",
    /** When a message was sent, for a screen reader: "Sendt 14.32". */
    sentAt: (when: string) => `Sendt ${when}`,
    deleteConfirmTitle: "Slet beskeden?",
    deleteConfirmBody: "Beskeden forsvinder for alle i samtalen. Det kan ikke fortrydes.",
    deleting: "Sletter…",

    // The pictures over the bubble (OSO-1447): one, or a stack that opens the lightbox.
    showMedia: (n: number, videos: boolean) =>
      videos ? `Vis ${n} billeder og videoer` : n === 1 ? "Vis billede" : `Vis ${n} billeder`,
  },
  en: {
    systemLeft: (name) => `${name} left the conversation`,
    systemRejoined: (name) => `${name} re-entered the conversation`,
    systemRemoved: (name) => `${name} was removed from the conversation`,
    systemRemovedBy: (name, removed) => `${name} removed ${removed} from the conversation`,
    systemJoinedViaLink: (name) => `${name} joined through the invitation link`,
    systemAdded: (name) => `${name} was added to the conversation`,
    systemRenamed: (name, to) => `${name} renamed the conversation to “${to}”`,
    systemNameCleared: (name) => `${name} removed the conversation's name`,
    systemUpdated: (name) => `${name} updated the conversation`,

    editLabel: "Edit the message",
    saveFailed: "Couldn't save the message. Please try again.",
    saveChanges: "Save changes",

    replyTo: (author) => `Reply to message from ${author}`,
    reply: "Reply",
    editYours: "Edit your message",
    edit: "Edit",
    deleteYours: "Delete your message",
    reportFrom: (author) => `Report message from ${author}`,
    reportThis: "Report this message",
    report: "Report",
    react: "React with emoji",
    reactShort: "React",
    yourActions: "Actions for your message",
    actionsFor: (author) => `Actions for message from ${author}`,

    deleteMessage: "Delete the message",
    videoFailed: "The video couldn't be processed, so the message wasn't sent. Delete it and send it again.",
    awaitingVideo: (videos) => (videos > 1 ? "Sends when the videos are ready" : "Sends when the video is ready"),
    deleteFailed: "Couldn't delete the message. Please try again.",
    sentAt: (when) => `Sent ${when}`,
    deleteConfirmTitle: "Delete the message?",
    deleteConfirmBody: "The message disappears for everyone in the conversation. This can't be undone.",
    deleting: "Deleting…",
    showMedia: (n, videos) =>
      videos ? `Show ${n} pictures and videos` : n === 1 ? "Show picture" : `Show ${n} pictures`,
  },
  kl: {
    systemLeft: (name) => `${name} oqaloqatigiinnermit anivoq`,
    systemRejoined: (name) => `${name} oqaloqatigiinnermut uteqqippoq`,
    systemRemoved: (name) => `${name} oqaloqatigiinnermit peerneqarpoq`,
    // Unreviewed Greenlandic (OSO-1713).
    systemRemovedBy: (name, removed) => `${klCase(name, "-p", "-ip")} ${removed} oqaloqatigiinnermit peerpaa`,
    systemJoinedViaLink: (name) => `${name} qaaqqusissummut linki atorlugu peqataalerpoq`,
    systemAdded: (name) => `${name} oqaloqatigiinnermut ilanngunneqarpoq`,
    systemRenamed: (name, to) => `${name} oqaloqatigiinnerup aqqanik allannguivoq: "${to}"`,
    systemNameCleared: (name) => `${klCase(name, "-p", "-ip")} oqaloqatigiinnerup aqqa peerpaa`,
    systemUpdated: (name) => `${name} oqaloqatigiinnermik nutarterivoq`,

    editLabel: "Oqariartuut aaqqissoruk",
    saveFailed: "Oqariartuut toqqorneqarsinnaanngilaq. Misileeqqigit.",
    saveChanges: "Allannguutit toqqukkit",

    replyTo: (author) => `${author}: Oqariartuut akiguk`,
    reply: "Akiguk",
    editYours: "Oqariartuutit aaqqissoruk",
    edit: "Aaqqissoruk",
    deleteYours: "Oqariartuutit peeruk",
    reportFrom: (author) => `${author}: Oqariartuut nalunaarutigiuk`,
    reportThis: "Oqariartuut una nalunaarutigiuk",
    report: "Nalunaarutigiuk",
    react: "Emojimik qisuariarit",
    reactShort: "Qisuariarit",
    yourActions: "Oqariartuutinnut iliuutsit",
    actionsFor: (author) => `${author}: Oqariartuummut iliuutsit`,

    deleteMessage: "Oqariartuut peeruk",
    videoFailed: "Video suliarineqarsinnaanngilaq, taamaattumik oqariartuut nassiunneqanngilaq. Peeruk, nassiuteqqillugulu.",
    // The plural: unreviewed Greenlandic (2026-11-11).
    awaitingVideo: (videos) => (videos > 1 ? "Videot piareerpata nassiunneqassaaq" : "Video piareerpat nassiunneqassaaq"),
    deleteFailed: "Oqariartuut peerneqarsinnaanngilaq. Misileeqqigit.",
    sentAt: (when) => `Nassiunneqarpoq ${when}`,
    deleteConfirmTitle: "Oqariartuut peerniarpiuk?",
    deleteConfirmBody: "Oqariartuut oqaloqatigiinnermi tamanut peerneqassaq. Peqqissisoqarsinnaanngilaq.",
    deleting: "Peerneqarpoq…",
    showMedia: (n, videos) =>
      videos ? `Assit videollu ${n} takutikkit` : n === 1 ? "Asseq takutiguk" : `Assit ${n} takutikkit`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "systemJoinedViaLink", "systemRemovedBy",
  ],
});
