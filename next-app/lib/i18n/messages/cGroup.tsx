import type { ReactNode } from "react";
import type { Group } from "@theta/api-client";
import { defineMessages, klCase } from "../core";

const PRIVACY_DA: Record<Group["privacyLevel"], string> = {
  public_group: "Offentlig",
  private_group: "Privat",
  secret_group: "Skjult",
};
const PRIVACY_EN: Record<Group["privacyLevel"], string> = {
  public_group: "Public",
  private_group: "Private",
  secret_group: "Hidden",
};
const PRIVACY_KL: Record<Group["privacyLevel"], string> = {
  public_group: "Tamanut ammasoq",
  private_group: "Matoqqasoq",
  secret_group: "Toqqortaq",
};
/** Allative ("to X") on a name: `-mut` after a vowel, `-imut` after a consonant. */
const toName = (name: string) => klCase(name, "-mut", "-imut");

/**
 * The smaller group components: `GroupCard`, `GroupDiscovery`,
 * `GroupExploreMap(Inner)`, `GroupWelcomeCard`, `SideMenu` and
 * `GroupInfoSidebar`.
 */
export default defineMessages({
  da: {
    privacy: (level: Group["privacyLevel"]) => PRIVACY_DA[level],
    member: "Medlem",
    /** OSO-1377: a sub-group's card in Udforsk grupper names the group it sits under. */
    subGroupOf: (name: string) => `Undergruppe af ${name}`,
    // OSO-1477: the group's card on hover, named as the profile card is.
    groupCardFor: (name: string) => `Gruppekort for ${name}`,

    // GroupDiscovery
    sortGroups: "Sortér grupper",
    sortGroupsBy: (order: string) => `Sortér grupper: ${order}`,
    /** The trigger's name while Kun offentlige is on (OSO-1430). */
    sortGroupsByPublic: (order: string) => `Sortér grupper: ${order}, kun offentlige`,
    sortRecommended: "Anbefalet",
    sortLargest: "Største",
    sortNewest: "Nyeste",
    sortNearest: "Nærmest",
    publicOnly: "Kun offentlige grupper",
    howRecommendedWorks: "Sådan virker Anbefalet",
    /** On the map the menu has no orders, only Kun offentlige: its button is a filter's. */
    filterGroups: "Filtrér grupper",
    filterGroupsPublic: "Filtrér grupper: kun offentlige",
    nearYou: "Nær dig",
    inYourArea: "I dit område",
    nearApproximate: "Ud fra midten af dit område",
    nearFailed: "Grupperne kunne ikke indlæses.",
    nearAreaPrompt: "Vælg dit område på din profil for at se grupper nær dig",
    nearAreaPick: "Vælg område",
    searchGroups: "Søg efter grupper...",
    loadingMoreGroups: "Indlæser flere grupper…",
    noGroupsFound: "Ingen grupper fundet",

    // GroupExploreMap
    loadingMap: "Indlæser kort…",
    mapFailed: "Kortet kunne ikke indlæses.",
    noPlacesYet: "Ingen grupper har valgt en placering endnu.",
    noPublicPlacesYet: "Ingen offentlige grupper har valgt en placering endnu.",
    groupWord: (n: number) => (n === 1 ? "gruppe" : "grupper"),
    /** Counts already formatted: "1.234 grupper på kortet · 12 uden placering". */
    openGroup: (name: string) => `Gå til ${name}`,
    showNearestResult: "Vis det nærmeste resultat",
    withoutLocation: (n: number, count: string) => `${count} har ingen placering`,
    // An admin's subgroup map (Statistik).
    subGroupWord: (n: number) => (n === 1 ? "undergruppe" : "undergrupper"),
    subGroupsWithoutLocation: (n: number, count: string) => `${count} ${n === 1 ? "undergruppe" : "undergrupper"} har ingen placering`,

    // GroupWelcomeCard
    welcomeGreetingFrom: (group: string) => `Velkomsthilsen fra ${group}`,
    welcomeGreeting: "Velkomsthilsen",
    welcomeTo: (group: string) => `Velkommen til ${group}`,
    defaultGreeting: "Her kan gruppen dele opslag, billeder og dokumenter med hinanden. Skriv gerne en hilsen i tråden.",
    noDescriptionYet: (settingsLink: (label: string) => ReactNode) => (
      <>Gruppen har ingen beskrivelse endnu. Skriv en under {settingsLink("Gruppeindstillinger")}.</>
    ),

    // UnifiedGroupSidebar, SideMenu
    groups: "Grupper",
    yourCommunities: "Dine fællesskaber",
    showAllGroups: (n: number) => `Vis alle ${n} grupper`,
    events: "Begivenheder",
    upcomingEvents: "Kommende events",
    createGroup: "Opret gruppe",
    discoverGroups: "Opdag nye grupper",

    // GroupInfoSidebar (WCAG 2.4.6: the cards say what they hold)
    about: "Beskrivelse",
    showMoreText: "Vis mere",
    rules: "Regler",
    info: "Fakta",
    created: (monthYear: string) => `Oprettet ${monthYear}`,
    shareLink: "Del link til gruppe",
    /** The group card's share button: its tooltip and its menu's header. */
    shareGroup: "Del gruppen",
    hiddenLinkNote: "Gruppen vises ikke i søgning og forslag — kun dem med linket kan finde den.",
  },
  en: {
    privacy: (level) => PRIVACY_EN[level],
    member: "Member",
    subGroupOf: (name) => `Subgroup of ${name}`,
    groupCardFor: (name) => `Group card for ${name}`,

    sortGroups: "Sort groups",
    sortGroupsBy: (order: string) => `Sort groups: ${order}`,
    sortGroupsByPublic: (order: string) => `Sort groups: ${order}, public only`,
    sortRecommended: "Recommended",
    sortLargest: "Largest",
    sortNewest: "Newest",
    sortNearest: "Nearest",
    publicOnly: "Public groups only",
    howRecommendedWorks: "How Recommended works",
    filterGroups: "Filter groups",
    filterGroupsPublic: "Filter groups: public only",
    nearYou: "Near you",
    inYourArea: "In your area",
    nearApproximate: "Based on the centre of your area",
    nearFailed: "Couldn't load the groups.",
    nearAreaPrompt: "Choose your area on your profile to see groups near you",
    nearAreaPick: "Choose area",
    searchGroups: "Search for groups...",
    loadingMoreGroups: "Loading more groups…",
    noGroupsFound: "No groups found",

    loadingMap: "Loading map…",
    mapFailed: "Couldn't load the map.",
    noPlacesYet: "No groups have chosen a location yet.",
    noPublicPlacesYet: "No public groups have chosen a location yet.",
    groupWord: (n) => (n === 1 ? "group" : "groups"),
    openGroup: (name) => `Go to ${name}`,
    showNearestResult: "Show the nearest result",
    withoutLocation: (n, count) => (n === 1 ? `${count} has no location` : `${count} have no location`),
    subGroupWord: (n) => (n === 1 ? "subgroup" : "subgroups"),
    subGroupsWithoutLocation: (n, count) => (n === 1 ? `${count} subgroup has no location` : `${count} subgroups have no location`),

    welcomeGreetingFrom: (group) => `Welcome message from ${group}`,
    welcomeGreeting: "Welcome message",
    welcomeTo: (group) => `Welcome to ${group}`,
    defaultGreeting: "Here the group can share posts, pictures and documents with each other. Feel free to say hello in the thread.",
    noDescriptionYet: (settingsLink) => (
      <>The group has no description yet. Write one under {settingsLink("Group settings")}.</>
    ),

    groups: "Groups",
    yourCommunities: "Your communities",
    showAllGroups: (n) => `Show all ${n} groups`,
    events: "Events",
    upcomingEvents: "Upcoming events",
    createGroup: "Create group",
    discoverGroups: "Discover new groups",

    about: "Description",
    showMoreText: "Show more",
    rules: "Rules",
    info: "Facts",
    created: (monthYear) => `Created ${monthYear}`,
    shareLink: "Share link to group",
    shareGroup: "Share the group",
    hiddenLinkNote: "The group isn't shown in search or suggestions — only people with the link can find it.",
  },
  kl: {
    privacy: (level) => PRIVACY_KL[level],
    member: "Ilaasortaq",
    subGroupOf: (name) => `${name}: eqimattap ataaniittoq`,
    // As cProfile's "Profilip allagartaa"; not yet through a kl review round.
    groupCardFor: (name) => `Eqimattap allagartaa: ${name}`,

    sortGroups: "Eqimattat tulleriiaakkit",
    sortGroupsBy: (order: string) => `Eqimattat tulleriiaakkit: ${order}`,
    // Unreviewed Greenlandic (2026-11-05, OSO-1430): "Anbefalet" from Ordbogen's
    // *anbefale* = innersuussivoq; "kun offentlige" as the glossary's
    // *tamanut ammasut* + *kisimi* ("Kun for medlemmer": Ilaasortanut kisimi).
    sortGroupsByPublic: (order: string) => `Eqimattat tulleriiaakkit: ${order}, tamanut ammasut kisiisa`,
    sortRecommended: "Innersuussat",
    sortLargest: "Annerpaat",
    sortNewest: "Nutaanerpaat",
    sortNearest: "Qaninnerpaat",
    publicOnly: "Eqimattat tamanut ammasut kisimik",
    howRecommendedWorks: "Innersuussat imatut atuuttarput",
    filterGroups: "Eqimattat immikkoortitikkit",
    filterGroupsPublic: "Eqimattat immikkoortitikkit: tamanut ammasut kisiisa",
    nearYou: "Eqqanni",
    inYourArea: "Sumiiffinni",
    nearApproximate: "Sumiiffivit qeqqaniit",
    nearFailed: "Eqimattat aaneqarsinnaanngillat.",
    nearAreaPrompt: "Eqimattat qaninnerit takuniarlugit profilinni sumiiffimmik toqqaagit",
    nearAreaPick: "Sumiiffimmik toqqaagit",
    searchGroups: "Eqimattanik ujaasigit...",
    loadingMoreGroups: "Eqimattat allat aaneqarput…",
    noGroupsFound: "Eqimattat nassaarineqanngillat",

    loadingMap: "Nunap assinga aaneqarpoq…",
    mapFailed: "Nunap assinga aaneqarsinnaanngilaq.",
    noPlacesYet: "Suli eqimattat inissiiffimmik toqqaasimanngillat.",
    noPublicPlacesYet: "Suli eqimattat tamanut ammasut inissiiffimmik toqqaasimanngillat.",
    groupWord: () => "eqimattat",
    openGroup: (name) => klCase(name, "-mukarit", "-imukarit"),
    showNearestResult: "Inerneq qaninneq takutiguk",
    // Unreviewed Greenlandic (2026-10-26): the old map line's "inissiiffeqanngitsut".
    withoutLocation: (n, count) => (n === 1 ? `Eqimattaq ${count} inissiiffissaqanngilaq` : `Eqimattat ${count} inissiiffissaqanngillat`),
    subGroupWord: () => "eqimattat ataaniittut",
    subGroupsWithoutLocation: (n, count) => (n === 1 ? `Eqimattap ataaniittoq ${count} inissiiffissaqanngilaq` : `Eqimattat ataaniittut ${count} inissiiffissaqanngillat`),

    welcomeGreetingFrom: (group) => `${group}: tikilluaqqusissut`,
    welcomeGreeting: "Tikilluaqqusissut",
    welcomeTo: (group) => `${toName(group)} tikilluarit`,
    defaultGreeting: "Maani eqimattat allagarsiussanik, assinik allakkianillu imminnut siammaasinnaapput. Oqaaseqarfimmi inuulluaqqusissummik allagit.",
    noDescriptionYet: (settingsLink) => (
      <>Eqimattat suli nassuiaateqanngillat. {settingsLink("Eqimattat inissiiffii")} ataani allagit.</>
    ),

    groups: "Eqimattat",
    yourCommunities: "Peqataaffitit",
    showAllGroups: (n) => `Eqimattat ${n}-t tamaasa takukkit`,
    events: "Pisussat",
    upcomingEvents: "Pisussat pilersaarutaasut",
    createGroup: "Eqimattanik pilersitsigit",
    discoverGroups: "Eqimattanik nutaanik nassaarit",

    about: "Nassuiaat",
    showMoreText: "Amerlanerit takukkit",
    rules: "Malittarisassat",
    info: "Eqqortut",
    created: (monthYear) => `Pilersinneqarpoq ${monthYear}`,
    shareLink: "Linki eqimattanut siammaruk",
    shareGroup: "Eqimattaq siammaruk",
    hiddenLinkNote: "Eqimattat ujaasinermi siunnersuutinilu takussaanngillat - linkimik pigisallit kisiisa nassaarisinnaavatit",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["withoutLocation"],
});
