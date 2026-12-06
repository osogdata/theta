import { defineMessages } from "../core";

/**
 * GROUPLESS EVENTS (OSO-1643), the app's words: "Ingen gruppe" and who can
 * find the event in the form, and on the event page the organizers' "Fjern
 * fra begivenheden" with its undo, and what a removed person sees instead of
 * the answer button.
 */
export default defineMessages({
  da: {
    noGroup: "Ingen gruppe",
    visibility: "Hvem kan finde den?",
    linkOnly: "Kun dem med linket",
    listed: "Vis på Theta",
    linkOnlyNote: "Kun dem, der har linket, kan finde begivenheden, medmindre du viser den på Theta.",
    listedNote: "Begivenheden vises på Theta sammen med andre offentlige begivenheder. Alle med linket kan stadig åbne den.",
    /** Instead of the answer button, for a person the organizers removed. */
    removedFromEvent: "Arrangøren har fjernet dig fra begivenheden.",
    removeFromEvent: "Fjern fra begivenheden",
    removeFromEventOf: (name: string) => `Fjern ${name} fra begivenheden`,
    removeConfirm: (name: string) => `Fjern ${name} fra begivenheden? ${name} kan ikke tilmelde sig igen eller læse diskussionen, før du fortryder.`,
    /** The organizers' list of the people they removed. */
    removed: "Fjernet",
    undo: "Fortryd",
    undoOf: (name: string) => `Fortryd fjernelsen af ${name}`,
    removeFailed: "Personen kunne ikke fjernes. Prøv igen.",
    undoFailed: "Det kunne ikke fortrydes. Prøv igen.",
    /** The co-organizer search: a groupless event's co-organizers come from its attendees. */
    searchAttendees: "Find en deltager",
  },
  en: {
    noGroup: "No group",
    visibility: "Who can find it?",
    linkOnly: "Only people with the link",
    listed: "Show on Theta",
    linkOnlyNote: "Only people who have the link can find the event, unless you show it on Theta.",
    listedNote: "The event is shown on Theta with other public events. Anyone with the link can still open it.",
    removedFromEvent: "The organizer has removed you from the event.",
    removeFromEvent: "Remove from the event",
    removeFromEventOf: (name) => `Remove ${name} from the event`,
    removeConfirm: (name) => `Remove ${name} from the event? ${name} can't sign up again or read the discussion until you undo it.`,
    removed: "Removed",
    undo: "Undo",
    undoOf: (name) => `Undo removing ${name}`,
    removeFailed: "The person couldn't be removed. Try again.",
    undoFailed: "It couldn't be undone. Try again.",
    searchAttendees: "Find an attendee",
  },
  // Drafts after docs/i18n/glossary-kl.md (pisussaq, peeruk, aaqqissuussisoq), not reviewed.
  kl: {
    noGroup: "Eqimattaqanngitsoq",
    visibility: "Kikkut nassaarisinnaavaat?",
    linkOnly: "Linkimik pigisallit kisimik",
    listed: "Theta-mi takutiguk",
    linkOnlyNote: "Linkimik pigisallit kisimik pisussaq nassaarisinnaavaat, Theta-mi takutinngikkukku.",
    listedNote: "Pisussaq Theta-mi pisussat tamanut ammasut allat peqatigalugit takutinneqassaaq. Linkimik pigisallit tamarmik suli ammarsinnaavaat.",
    removedFromEvent: "Aaqqissuussisup pisussamit peerpaatit.",
    removeFromEvent: "Pisussamit peeruk",
    removeFromEventOf: (name) => `${name} pisussamit peeruk`,
    removeConfirm: (name) => `${name} pisussamit peerniarpiuk? Utertinngikkukku nalunaarsinnaajunnaassaaq oqallinnerlu atuarsinnaajunnaassallugu.`,
    removed: "Peerneqartut",
    undo: "Utertiguk",
    undoOf: (name) => `${name} utertiguk`,
    removeFailed: "Peerneqarsinnaanngilaq. Misileeqqigit.",
    undoFailed: "Utertinneqarsinnaanngilaq. Misileeqqigit.",
    searchAttendees: "Peqataasumik ujarlerit",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "linkOnly", "linkOnlyNote", "listed", "listedNote", "noGroup", "removeConfirm", "removeFailed",
    "removeFromEvent", "removeFromEventOf", "removed", "removedFromEvent", "searchAttendees", "undo", "undoFailed", "undoOf", "visibility",
  ],
});
