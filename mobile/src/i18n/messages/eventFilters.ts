import type { EventSort, TimeChoice } from "../../events/filters";
import { defineMessages } from "../core";

/**
 * Begivenheder's filters (OSO-2357): the Sted and Tid chips, their drawers,
 * the order, the note on events with no place and the empty lists. The web's
 * wording (next-app/lib/i18n/messages/events.ts); no middle dots, a button
 * names what it does. Greenlandic is not reviewed: every key is on
 * `klPending`, `kl` is the English (check-i18n keeps æøå out of `kl`) and
 * shows as Danish.
 */
const da = {
  place: "Sted",
  /** The chip with a place: "Aarhus C, 10 km". */
  placeAround: (label: string, km: number) => `${label}, ${km} km`,
  /** The chip's name read out, its value in it: "Sted: Aarhus C, 10 km". */
  placeName: (value: string) => `Sted: ${value}`,
  /** No place: the chip, and the Sted drawer's first choice (OSO-2360). */
  everywhere: "Overalt",
  profileArea: "Mit område",
  unplaced: "Uden sted",
  time: "Tid",
  timeName: (value: string) => `Tid: ${value}`,
  timeChoice: (key: TimeChoice): string =>
    ({ today: "I dag", weekend: "I weekenden", week: "Næste 7 dage", month: "Næste 30 dage", upcoming: "Alle kommende", past: "Tidligere", dates: "Vælg datoer" })[key],
  /** Vælg datoer's chip: "20. dec. til 24. dec.", one day alone when they are the same. */
  dateSpan: (from: string, to: string) => (from === to ? from : `${from} til ${to}`),
  /** Vælg datoer with only a first day: from it on. */
  dateFrom: (from: string) => `Fra ${from}`,
  fromDate: "Fra dato",
  toDate: "Til dato",

  // The Sted drawer
  searchPlace: "Søg efter by eller adresse",
  searching: "Søger",
  noHits: "Intet sted fundet. Prøv et bynavn eller et postnummer.",
  hits: (n: number) => (n === 1 ? "1 sted fundet" : `${n} steder fundet`),
  /** Under the towns, which the app has itself, when the address search does not answer. */
  addressesDown: "Adresser kan ikke søges lige nu. Søg efter en by eller et postnummer.",
  distance: "Afstand",
  km: (n: number) => `${n} km`,
  /** An empty list's way out of a place. */
  searchEverywhere: "Søg overalt",

  // The list
  sort: (key: EventSort): string => ({ soonest: "Tidligst", nearest: "Nærmest" })[key],
  /** Tidligst under Tidligere, where the list runs backwards. */
  newestFirst: "Nyeste først",
  sortName: (current: string) => `Sortér begivenheder: ${current}`,
  /** `n` is a number, or "100+" past the server's cap. */
  unplacedNote: (n: number | string) => (n === 1 ? "1 begivenhed uden sted er ikke med." : `${n} begivenheder uden sted er ikke med.`),
  showThem: "Vis dem",
  showThemName: "Vis begivenhederne uden sted",
  /** On a card, read out after the place: "3,2 km væk". */
  away: (distance: string) => `${distance} væk`,
  /** A distance that rounds to nothing. */
  veryNear: "under 100 m",

  // Empty lists, each with the next step
  noneWithin: (km: number) => `Ingen begivenheder inden for ${km} km`,
  tryWider: "Prøv en større afstand eller en anden tid.",
  searchWithin: (km: number) => `Søg inden for ${km} km`,
  noneInTime: "Ingen begivenheder i den periode",
  tryOtherTime: "Prøv en anden tid.",
  showUpcoming: "Vis alle kommende",
  noneMine: "Ingen begivenheder fra dine grupper",
  noneMineText: "Her står begivenhederne i dine grupper, og dem du har svaret Deltager eller Interesseret til.",
  showAll: "Vis alle",
  noneUnplaced: "Ingen begivenheder uden sted",
};

export default defineMessages({
  da,
  en: {
    place: "Place",
    placeAround: (label, km) => `${label}, ${km} km`,
    placeName: (value) => `Place: ${value}`,
    everywhere: "Everywhere",
    profileArea: "My area",
    unplaced: "No place",
    time: "Time",
    timeName: (value) => `Time: ${value}`,
    timeChoice: (key) => ({ today: "Today", weekend: "This weekend", week: "Next 7 days", month: "Next 30 days", upcoming: "All upcoming", past: "Past", dates: "Choose dates" })[key],
    dateSpan: (from, to) => (from === to ? from : `${from} to ${to}`),
    dateFrom: (from) => `From ${from}`,
    fromDate: "From date",
    toDate: "To date",
    searchPlace: "Search for a town or address",
    searching: "Searching",
    noHits: "No place found. Try a town name or a postcode.",
    hits: (n) => (n === 1 ? "1 place found" : `${n} places found`),
    addressesDown: "Addresses cannot be searched right now. Search for a town or a postcode.",
    distance: "Distance",
    km: (n) => `${n} km`,
    searchEverywhere: "Search everywhere",
    sort: (key) => ({ soonest: "Soonest", nearest: "Nearest" })[key],
    newestFirst: "Newest first",
    sortName: (current) => `Sort events: ${current}`,
    unplacedNote: (n) => (n === 1 ? "1 event with no place is not included." : `${n} events with no place are not included.`),
    showThem: "Show them",
    showThemName: "Show the events with no place",
    away: (distance) => `${distance} away`,
    veryNear: "under 100 m",
    noneWithin: (km) => `No events within ${km} km`,
    tryWider: "Try a longer distance or another time.",
    searchWithin: (km) => `Search within ${km} km`,
    noneInTime: "No events in that period",
    tryOtherTime: "Try another time.",
    showUpcoming: "Show all upcoming",
    noneMine: "No events from your groups",
    noneMineText: "Your groups' events show here, and the ones you answered Going or Interested to.",
    showAll: "Show all",
    noneUnplaced: "No events without a place",
  },
  kl: {
    place: "Place",
    placeAround: (label, km) => `${label}, ${km} km`,
    placeName: (value) => `Place: ${value}`,
    everywhere: "Everywhere",
    profileArea: "My area",
    unplaced: "No place",
    time: "Time",
    timeName: (value) => `Time: ${value}`,
    timeChoice: (key) => ({ today: "Today", weekend: "This weekend", week: "Next 7 days", month: "Next 30 days", upcoming: "All upcoming", past: "Past", dates: "Choose dates" })[key],
    dateSpan: (from, to) => (from === to ? from : `${from} to ${to}`),
    dateFrom: (from) => `From ${from}`,
    fromDate: "From date",
    toDate: "To date",
    searchPlace: "Search for a town or address",
    searching: "Searching",
    noHits: "No place found. Try a town name or a postcode.",
    hits: (n) => (n === 1 ? "1 place found" : `${n} places found`),
    addressesDown: "Addresses cannot be searched right now. Search for a town or a postcode.",
    distance: "Distance",
    km: (n) => `${n} km`,
    searchEverywhere: "Search everywhere",
    sort: (key) => ({ soonest: "Soonest", nearest: "Nearest" })[key],
    newestFirst: "Newest first",
    sortName: (current) => `Sort events: ${current}`,
    unplacedNote: (n) => (n === 1 ? "1 event with no place is not included." : `${n} events with no place are not included.`),
    showThem: "Show them",
    showThemName: "Show the events with no place",
    away: (distance) => `${distance} away`,
    veryNear: "under 100 m",
    noneWithin: (km) => `No events within ${km} km`,
    tryWider: "Try a longer distance or another time.",
    searchWithin: (km) => `Search within ${km} km`,
    noneInTime: "No events in that period",
    tryOtherTime: "Try another time.",
    showUpcoming: "Show all upcoming",
    noneMine: "No events from your groups",
    noneMineText: "Your groups' events show here, and the ones you answered Going or Interested to.",
    showAll: "Show all",
    noneUnplaced: "No events without a place",
  },
  klPending: Object.keys(da) as (keyof typeof da)[],
});
