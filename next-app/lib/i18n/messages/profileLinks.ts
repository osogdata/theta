import { defineMessages } from "../core";

/**
 * OSO-1290 — the links on a profile: the list on the web's profile and the
 * app's (mobile/src/profile/ProfileScreen.tsx), and their editor. No site is
 * named anywhere in here, on purpose: the list is for any link.
 */
export default defineMessages({
  da: {
    heading: "Links",
    intro: (n: number) => `Op til ${n} links til steder, hvor man også kan finde dig.`,
    urlOf: (n: number) => `Adresse på link ${n}`,
    labelOf: (n: number) => `Titel på link ${n}`,
    urlPlaceholder: "eksempel.dk",
    labelPlaceholder: "fx Min blog",
    labelColumn: "Titel (valgfri)",
    urlColumn: "Adresse",
    add: "+ Tilføj link",
    remove: (n: number) => `Fjern link ${n}`,
    invalid: "Skriv en webadresse, fx eksempel.dk.",
    missing: "Skriv adressen til linket.",
    tooLong: "Adressen er for lang.",
  },
  en: {
    heading: "Links",
    intro: (n) => `Up to ${n} links to where else people can find you.`,
    urlOf: (n) => `Address of link ${n}`,
    labelOf: (n) => `Title of link ${n}`,
    urlPlaceholder: "example.com",
    labelPlaceholder: "e.g. My blog",
    labelColumn: "Title (optional)",
    urlColumn: "Address",
    add: "+ Add link",
    remove: (n) => `Remove link ${n}`,
    invalid: "Enter a web address, e.g. example.com.",
    missing: "Enter the address for this link.",
    tooLong: "The address is too long.",
  },
  // Not yet through a kl review round (OSO-1290).
  kl: {
    heading: "Linkit",
    intro: (n) => `Linkit ${n} tikillugit, sumi aamma nassaarineqarsinnaanerit.`,
    urlOf: (n) => `Linkip ${n} allassimaffia`,
    labelOf: (n) => `Linkip ${n}: taaguutaa`,
    urlPlaceholder: "assersuut.dk",
    labelPlaceholder: "ass. Blog-era",
    labelColumn: "Taaguut (piumagaanni)",
    urlColumn: "Allassimaffik",
    add: "+ Linkimik ilanngussigit",
    remove: (n) => `Linki ${n} peeruk`,
    invalid: "Nittartakkap sumiiffia allaguk, assersuutigalugu assersuut.dk.",
    missing: "Linkip allassimaffia allaguk.",
    tooLong: "Linkip allassimaffia takivallaarpoq.",
  },
});
