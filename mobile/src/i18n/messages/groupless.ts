import { defineMessages, klCase } from "../core";

/**
 * GROUPLESS EVENTS (OSO-1643), the app's words: the form's Begivenhedstype
 * (OSO-1714), Personlig or Gruppebegivenhed, and who can find the event; on
 * the event page the organizers' "Fjern fra begivenheden" with its undo, and
 * what a removed person sees instead of the answer button.
 */
export default defineMessages({
  da: {
    eventType: "Begivenhedstype",
    personal: "Personlig",
    groupEvent: "Gruppebegivenhed",
    eventTypeInfo: "Hvad er forskellen?",
    personalExplained: "Personlig: Du er selv arrangør, og begivenheden hører ikke til en gruppe. Alle med linket kan se den og tilmelde sig, og du vælger, om den også vises på Theta.",
    groupEventExplained: "Gruppebegivenhed: Begivenheden hører til en af dine grupper, og gruppens medlemmer kan se den og tilmelde sig.",
    groupSearch: "Søg efter en gruppe",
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
    eventType: "Event type",
    personal: "Personal",
    groupEvent: "Group event",
    eventTypeInfo: "What's the difference?",
    personalExplained: "Personal: You are the organiser, and the event belongs to no group. Anyone with the link can see it and sign up, and you choose whether it is also shown on Theta.",
    groupEventExplained: "Group event: The event belongs to one of your groups, and the group's members can see it and sign up.",
    groupSearch: "Search for a group",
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
    // OSO-1714: unreviewed Greenlandic drafts (round 4); Danish is shown until reviewed (klPending).
    eventType: "Pisussap suussusaa",
    personal: "Namminerisaq",
    groupEvent: "Eqimattami pisussaq",
    eventTypeInfo: "Assigiinngissutaat sunaava?",
    personalExplained: "Namminerisaq: Illit nammineq aaqqissuussisuuvutit, pisussarlu eqimattamut atanngilaq. Linkeqartut tamarmik takusinnaavaat nalunaarsinnaallutillu, Theta-milu aamma takutinneqassanersoq illit aalajangissavat.",
    groupEventExplained: "Eqimattami pisussaq: Pisussaq eqimattat ilaasortaaffigisavit arlaannut atavoq, eqimattallu ilaasortaasa takusinnaavaat nalunaarsinnaallutillu.",
    groupSearch: "Eqimattamik ujarlerit",
    visibility: "Kikkut nassaarisinnaavaat?",
    linkOnly: "Linkeqartut kisimik",
    listed: "Theta-mi takutiguk",
    linkOnlyNote: "Linkeqartut kisimik pisussaq nassaarisinnaavaat, Theta-mi takutinngikkukku.",
    listedNote: "Pisussaq Theta-mi pisussat tamanut ammasut allat ilagalugit takutinneqassaaq. Linkeqartut tamarmik suli ammarsinnaavaat.",
    removedFromEvent: "Aaqqissuussisup pisussamit peerpaatit.",
    removeFromEvent: "Pisussamit peeruk",
    removeFromEventOf: (name) => `${name} pisussamit peeruk`,
    removeConfirm: (name) => `${name} pisussamit peerniarpiuk? Peqqissiminngikkuit ${name} nalunaaqqissinnaanngilaq oqallinnerlu atuarsinnaanagu.`,
    removed: "Peerneqartut",
    undo: "Peqqissimigit",
    undoOf: (name) => `Peqqissimigit: ${klCase(name, "-p", "-ip")} peerneqarnera`,
    removeFailed: "Inuk peerneqarsinnaanngilaq. Misileeqqigit.",
    undoFailed: "Peqqissimissutigineqarsinnaanngilaq. Misileeqqigit.",
    searchAttendees: "Peqataasumik ujarlerit",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "eventType", "eventTypeInfo", "groupEvent", "groupEventExplained", "groupSearch", "personal", "personalExplained",
    "linkOnly", "linkOnlyNote", "listed", "listedNote", "removeConfirm", "removeFailed",
    "removeFromEvent", "removeFromEventOf", "removed", "removedFromEvent", "searchAttendees", "undo", "undoFailed", "undoOf", "visibility",
  ],
});
