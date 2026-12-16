import { defineMessages, klCase } from "../core";

/** `/soeg`. */
export default defineMessages({
  da: {
    title: "Søg",
    /** The field's name and placeholder, unscoped (OSO-1339): what it finds — the header's field says the same. */
    fieldLabel: "Søg i grupper, opslag, begivenheder og personer",
    loadingMore: "Henter...",
    searching: "Søger…",
    failed: "Noget gik galt, og vi ved ikke hvorfor. Vi beklager.",
    showMoreResults: "Vis flere resultater",
    noResults: (query: string) => `Ingen resultater for “${query}”`,
    resultCount: (n: number) => (n === 1 ? "1 resultat" : `${n} resultater`),
    filterLabel: "Vis",
    filterAll: "Alle",
    filterGroups: "Grupper",
    filterPosts: "Opslag",
    filterEvents: "Begivenheder",
    // "Søg i {gruppe}" (OSO-1282): the pill in front of the field, and the field's name.
    scopedTo: (group: string) => `Søg i ${group}`,
    removeScope: (group: string) => `Fjern afgrænsningen til ${group}`,
    scopedPlaceholder: "Søg i opslag og begivenheder...",
  },
  en: {
    title: "Search",
    fieldLabel: "Search groups, posts, events and people",
    loadingMore: "Loading…",
    searching: "Searching…",
    failed: "Something went wrong, and we don't know why. We're sorry.",
    showMoreResults: "Show more results",
    noResults: (query) => `No results for “${query}”`,
    resultCount: (n) => (n === 1 ? "1 result" : `${n} results`),
    filterLabel: "Show",
    filterAll: "All",
    filterGroups: "Groups",
    filterPosts: "Posts",
    filterEvents: "Events",
    scopedTo: (group) => `Search in ${group}`,
    removeScope: (group) => `Stop searching only in ${group}`,
    scopedPlaceholder: "Search posts and events…",
  },
  kl: {
    title: "Ujarlerit",
    fieldLabel: "Eqimattanik, allagarsiussanik, pisussanik inunnillu ujarlerit",
    loadingMore: "Utaqqilaarit…",
    // Native's word for the same state (mobile/src/i18n/messages/search.ts).
    searching: "Utaqqilaarit…",
    // Native's (mobile/src/i18n/messages/search.ts).
    failed: "Ajutoorpoq, naluarput suna pissutaanersoq. Ajuusaarutigaarput.",
    showMoreResults: "Inernerit arlaqarnerusut takutikkit",
    noResults: (query) => `“${query}” ujarlerfigalugu nassaartoqanngilaq`,
    resultCount: (n) => (n === 1 ? "inerneq 1" : `inernerit ${n}`),
    filterLabel: "Takutiguk",
    filterAll: "Tamarmik",
    filterGroups: "Eqimattat",
    filterPosts: "Allagarsiussat",
    filterEvents: "Pisussat",
    scopedTo: (group) => `${klCase(group, "-mi", "-imi")} ujarlerit`,
    removeScope: (group) => `${klCase(group, "-mut", "-imut")} killilersuineq peeruk`,
    scopedPlaceholder: "Allagarsiussani pisussanilu ujarlerit...",
  },
});
