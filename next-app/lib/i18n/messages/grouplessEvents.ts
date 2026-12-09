import { defineMessages, klCase } from "../core";

/**
 * OSO-1643, events with no group: the form's Begivenhedstype "Personlig"
 * (OSO-1714) and who can find one, and its organisers taking a person off it
 * and back on.
 */
export default defineMessages({
  da: {
    eventType: "Begivenhedstype",
    personal: "Personlig",
    groupEvent: "Gruppebegivenhed",
    eventTypeInfo: "Hvad er forskellen?",
    personalExplained:
      "Personlig: Du er selv arrangør, og begivenheden hører ikke til en gruppe. Alle med linket kan se den og tilmelde sig, og du vælger, om den også vises på Theta.",
    groupEventExplained:
      "Gruppebegivenhed: Begivenheden hører til en af dine grupper, og gruppens medlemmer kan se den og tilmelde sig.",
    groupSearch: "Søg efter en gruppe",
    visibility: "Hvem kan finde den?",
    linkOnly: "Kun dem med linket",
    showOnTheta: "Vis på Theta",
    visibilityNote: "Kun dem med linket kan finde begivenheden, medmindre du viser den på Theta.",
    removeFromEvent: "Fjern fra begivenheden",
    removeNamed: (name: string) => `Fjern ${name} fra begivenheden`,
    removeTitle: (name: string) => `Fjern ${name} fra begivenheden?`,
    removeBody: "Personen kan ikke tilmelde sig igen eller være med i diskussionen. Du kan fortryde det under Fjernet.",
    removing: "Fjerner...",
    removedTab: "Fjernet",
    noneRemoved: "Du har ikke fjernet nogen.",
    undo: "Fortryd",
    undoNamed: (name: string) => `Fortryd at ${name} blev fjernet`,
    failed: "Det lykkedes ikke. Prøv igen.",
    youWereRemoved: "Arrangørerne har fjernet dig fra begivenheden, så du kan ikke tilmelde dig.",
    findAttendee: "Find en deltager",
    noGroup: "Ingen gruppe. Det er din personlige begivenhed.",
    moveToGroup: "Flyt til en gruppe",
    moveNote:
      "Det kan ikke fortrydes. Begivenheden og diskussionen kommer ind i gruppen. Deltagere, der ikke er medlemmer, kan kun blive ved med at se den, hvis gruppen tillader offentlige opslag.",
  },
  en: {
    eventType: "Event type",
    personal: "Personal",
    groupEvent: "Group event",
    eventTypeInfo: "What's the difference?",
    personalExplained:
      "Personal: You are the organiser, and the event belongs to no group. Anyone with the link can see it and sign up, and you choose whether it is also shown on Theta.",
    groupEventExplained:
      "Group event: The event belongs to one of your groups, and the group's members can see it and sign up.",
    groupSearch: "Search for a group",
    visibility: "Who can find it?",
    linkOnly: "Only people with the link",
    showOnTheta: "Show on Theta",
    visibilityNote: "Only people with the link can find the event, unless you show it on Theta.",
    removeFromEvent: "Remove from event",
    removeNamed: (name) => `Remove ${name} from the event`,
    removeTitle: (name) => `Remove ${name} from the event?`,
    removeBody: "They can't sign up again or take part in the discussion. You can undo this under Removed.",
    removing: "Removing...",
    removedTab: "Removed",
    noneRemoved: "You haven't removed anyone.",
    undo: "Undo",
    undoNamed: (name) => `Undo removing ${name}`,
    failed: "That didn't work. Try again.",
    youWereRemoved: "The organisers have removed you from this event, so you can't sign up.",
    findAttendee: "Find someone attending",
    noGroup: "No group. This is your personal event.",
    moveToGroup: "Move to a group",
    moveNote:
      "This can't be undone. The event and its discussion move into the group. People attending who aren't members can only keep seeing it if the group allows public posts.",
  },
  // Unreviewed Greenlandic (round 4 drafts): shown in Danish until reviewed (klPending).
  kl: {
    eventType: "Pisussap suussusia",
    personal: "Namminerisaq",
    groupEvent: "Eqimattami pisussaq",
    eventTypeInfo: "Qanoq assigiinngissuteqarpat?",
    personalExplained:
      "Namminerisaq: Illit nammineq aaqqissuussisuuvutit, pisussarlu eqimattamut atanngilaq. Linkeqartut tamarmik takusinnaavaat nalunaarsinnaallutillu, Theta-milu aamma takutinneqassanersoq illit aalajangissavat.",
    groupEventExplained:
      "Eqimattami pisussaq: Pisussaq eqimattavit ilaannut atavoq, eqimattallu ilaasortaasa takusinnaavaat nalunaarsinnaallutillu.",
    groupSearch: "Eqimattamik ujarlerit",
    visibility: "Kikkut nassaarisinnaavaat?",
    linkOnly: "Linkeqartut kisimik",
    showOnTheta: "Theta-mi takutiguk",
    visibilityNote: "Linkeqartut kisimik pisussaq nassaarisinnaavaat, Theta-mi takutinngikkukku.",
    removeFromEvent: "Pisussamit peeruk",
    // The icon button's name: its title's words first (WCAG 2.5.3).
    removeNamed: (name) => `Pisussamit peeruk: ${name}`,
    removeTitle: (name) => `${name} pisussamit peerniarpiuk?`,
    removeBody: "Inuk nalunaaqqissinnaanngilaq oqallinnermilu peqataasinnaanani. Peerneqartut ataanni peqqissimisinnaavutit.",
    removing: "Peerneqarpoq...",
    removedTab: "Peerneqartut",
    noneRemoved: "Peerneqartoqanngilaq.",
    undo: "Peqqissimigit",
    undoNamed: (name) => `Peqqissimigit: ${klCase(name, "-p", "-ip")} peerneqarnera`,
    failed: "Iluatsinngilaq. Misileeqqigit.",
    youWereRemoved: "Aaqqissuussisut pisussamit peerpaatsit, taamaattumik nalunaarsinnaanngilatit.",
    findAttendee: "Peqataasumik ujarlerit",
    noGroup: "Eqimattaqanngilaq. Pisussaq namminerisaavoq.",
    moveToGroup: "Eqimattamut nuuguk",
    moveNote:
      "Utertinneqarsinnaanngilaq. Pisussaq oqallinnerlu eqimattamut nuunneqassapput. Peqataasut ilaasortaanngitsut eqimattap saqqummersitsinissamut ammaffigineqarnerani kisimi takusinnaajuassavaat.",
  },
  // Greenlandic not yet reviewed: shown in Danish.
  klPending: [
    "eventType", "eventTypeInfo", "failed", "findAttendee", "groupEvent", "groupEventExplained", "groupSearch",
    "linkOnly", "moveNote", "moveToGroup", "noGroup", "noneRemoved", "personal", "personalExplained", "removeBody", "removeFromEvent", "removeNamed",
    "removeTitle", "removedTab", "removing", "showOnTheta", "undo", "undoNamed", "visibility",
    "visibilityNote", "youWereRemoved",
  ],
});
