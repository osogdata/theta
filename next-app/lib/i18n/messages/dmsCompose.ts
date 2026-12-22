import type { SearchFailure } from "../../hooks/useRecipientSearch";
import { defineMessages, klCase } from "../core";
import { joinList } from "../../joinList";

/** Ny besked (`/beskeder/ny`), and the people picker it shares with "Tilføj deltagere". */
export default defineMessages({
  da: {
    title: "Ny besked",
    heading: "Ny besked",
    to: "Til",
    pickRecipient: "Vælg mindst én modtager",
    sendFailed: "Beskeden kunne ikke sendes. Prøv igen.",

    // A thread with these people already exists.
    alreadyHaveConversation: "I har allerede en samtale",
    goToConversation: "Gå til samtale",
    returnToConversation: "Deltag igen i samtalen",
    rejoinFailed: "Du kunne ikke komme tilbage til samtalen. Prøv igen.",

    // The server has said no.
    cantWriteTo: (name: string) => `Du kan ikke skrive til ${name}`,
    noSharedGroup: "Beskeder går kun mellem folk, der deler mindst én gruppe, og det gør I ikke.",

    // Before the first message to somebody you have not written with (OSO-1310).
    requestNotice: (name: string) => `Din første besked er en anmodning. ${name} skal sige ja, før I kan skrive videre.`,
    attachLater: "Billeder og filer kan du vedhæfte, når samtalen er accepteret.",
    /** OSO-1576: 2+ picked, naming those the first message reaches as a request. */
    groupRequestNotice: (names: string[]) =>
      `${joinList(names, "og")} får beskeden som en anmodning, fordi I ikke har skrevet sammen før.`,

    // The picker.
    searchPlaceholder: "Søg efter en person…",
    removePerson: (name: string) => `Fjern ${name}`,
    /** The "+" after the picked people: the list again, to add more (Native's `addParticipants`). */
    addPeople: "Tilføj deltagere",
    tooMany: "Du kan højst have 100 deltagere i en samtale",
    suggestions: "Forslag",
    noneFound: "Ingen personer fundet",
    /** A person's second line: the groups you share, the first few by name; "+N" is drawn beside it (OSO-1232). */
    sharedGroups: (names: string[]) => `Fælles: ${names.join(", ")}`,
    searchFailed: (why: SearchFailure): string =>
      ({
        spent: "Du har søgt efter mange personer i dag. Prøv igen i morgen.",
        offline: "Ingen internetforbindelse",
        theta: "Der er en fejl på Theta, beklager. Prøv venligst igen senere.",
        noAccess: "Du har ikke længere adgang til gruppen.",
        signedOut: "Du er logget ud af Theta",
      })[why],
    typeMore: "Vi fandt alt for mange resultater. Skriv venligst lidt mere af navnet, så vi kan snævre resultaterne ind",

    // From a group's "Opret gruppechat" (OSO-890).
    groupMembers: (group: string) => `Medlemmer af ${group}`,
    selectAll: "Vælg alle",
    // "Send som besked" for a post only its group can see (OSO-1532), when the
    // group's members cannot be offered: it failed to load, or you are not one.
    membersOnlyUnavailable: "Kun gruppens medlemmer kan se opslaget, og dem kan vi ikke finde lige nu. Prøv igen senere.",
    // A `?del=` that is not one of Theta's own post or group addresses (OSO-1532).
    shareRefused: "Linket kan ikke deles herfra.",

    // From a post's "Skriv til deltagerne" (OSO-1047); `leftOut` did not fit.
    postParticipants: (leftOut: number) =>
      leftOut > 0
        ? `Opslagets forfatter og dem, der har kommenteret — de første 99. ${leftOut} mere fik ikke plads, for en samtale kan højst have 100 deltagere.`
        : "Opslagets forfatter og dem, der har kommenteret.",
  },
  en: {
    title: "New message",
    heading: "New message",
    to: "To",
    pickRecipient: "Choose at least one recipient",
    sendFailed: "Couldn't send the message. Please try again.",

    alreadyHaveConversation: "You already have a conversation",
    goToConversation: "Go to conversation",
    returnToConversation: "Re-enter the conversation",
    rejoinFailed: "Couldn't return to the conversation. Please try again.",

    cantWriteTo: (name) => `You can't write to ${name}`,
    noSharedGroup: "Messages only go between people who share at least one group, and you don't.",

    requestNotice: (name) => `Your first message is a request. ${name} has to say yes before you can carry on.`,
    attachLater: "You can attach images and files once the conversation is accepted.",
    groupRequestNotice: (names) =>
      `${joinList(names, "and")} ${names.length === 1 ? "gets" : "get"} the message as a request, because you haven't written together before.`,

    searchPlaceholder: "Search for a person…",
    removePerson: (name) => `Remove ${name}`,
    addPeople: "Add participants",
    tooMany: "A conversation can have at most 100 participants",
    suggestions: "Suggestions",
    noneFound: "No people found",
    sharedGroups: (names) => `In common: ${names.join(", ")}`,
    searchFailed: (why) =>
      ({
        spent: "You have searched for a lot of people today. Try again tomorrow.",
        offline: "No internet connection",
        theta: "Something went wrong on Theta, sorry. Please try again later.",
        noAccess: "You no longer have access to the group.",
        signedOut: "You're signed out of Theta",
      })[why],
    typeMore: "We found far too many results. Please type a little more of the name so we can narrow them down",

    groupMembers: (group) => `Members of ${group}`,
    selectAll: "Select all",
    membersOnlyUnavailable: "Only the group's members can see this post, and we can't find them right now. Please try again later.",
    shareRefused: "This link can't be shared from here.",

    postParticipants: (leftOut) =>
      leftOut > 0
        ? `The post's author and everyone who commented — the first 99. ${leftOut} more didn't fit, as a conversation can have at most 100 participants.`
        : "The post's author and everyone who commented.",
  },
  kl: {
    title: "Oqariartuut nutaaq",
    heading: "Oqariartuut nutaaq",
    to: "Uunga",
    pickRecipient: "Tigusisussaq minnerpaamik ataaseq toqqaruk",
    sendFailed: "Oqariartuut nassiunneqarsinnaanngilaq. Misileeqqigit.",

    alreadyHaveConversation: "Oqaloqatigiinnermeereerpusi",
    goToConversation: "Oqaloqatigiinnermukarit",
    returnToConversation: "Oqaloqatigiinnermut uteqqigit",
    rejoinFailed: "Oqaloqatigiinnermut uteqqissinnaanngilatit. Misileeqqigit.",

    cantWriteTo: (name) => `${name} allaffigisinnaanngilat`,
    noSharedGroup: "Oqariartuutit eqimattameeqatissi akornanni ikinnerpaamik ataatsimut ingerlasarput - taamaanngilasi.",

    requestNotice: (name) =>
      `Oqariartuutit siulleq qinnuteqaataavoq. ${name} akuersereerpat aatsaat allaffigeqatigiinnersi nangissinnaavarsi.`,
    attachLater: "Assit filillu oqaloqatigiinneq akuerineqareerpat ilanngussinnaavatit.",
    groupRequestNotice: (names) =>
      `Oqariartuut ${klCase(joinList(names, "aamma"), "-mi", "-imi")} qinnuteqaatitut tiguneqarpoq, siornatigut allaqatigiissimannginnersi pissutigalugu.`,

    searchPlaceholder: "Inummik ujarlerit…",
    removePerson: (name) => `${name} peeruk`,
    // Native's wording (mobile dm.ts).
    addPeople: "Peqataasunik ilanngussigit",
    tooMany: "Oqaloqatigiinnermi peqataasut 100-t sinnersinnaanngillat",
    suggestions: "Siunnersuutit",
    noneFound: "Inuit nassaarineqanngillat",
    sharedGroups: (names) => `Ataatsimoorfigisat: ${names.join(", ")}`,
    searchFailed: (why) =>
      ({
        // Greenlandic not yet written: shown in Danish.
        spent: "Du har søgt efter mange personer i dag. Prøv igen i morgen.",
        offline: "Internettimut attaveqanngilaq",
        theta: "Kukkuneq Thetameersuuvoq ajuusaarutigaarpullu. Kingusinnerusukkut misileeqqikkina.",
        noAccess: "Eqimattamut isersinnaajunnaarputit.",
        signedOut: "Theta-mit anivutit",
      })[why],
    typeMore: "Inernerit amerlavallaartut nassaaraagut. Atermi allannerulaarit, inernerit eqikkaamisinniassavagut.",

    groupMembers: (group) => `Eqimattap ilaasortai: ${group}`,
    selectAll: "Tamaasa toqqakkit",
    membersOnlyUnavailable: "Allagarsiussaq eqimattami ilaasortat kisimik takusinnaavaat taakkuli massakkut nassaarisinnaanngilagut. Kingusinnerusukkut misileeqqikkina.",
    shareRefused: "Linki maanngaanniit siammarneqarsinnaanngilaq.",

    postParticipants: (leftOut) =>
      leftOut > 0
        ? `Allagarsiussap allattua oqaaseqarsimasullu — siulliit 99. ${leftOut} ilanngunneqarsinnaanngillat, oqaloqatigiinnermi peqataasut 100-t sinnersinnaanngimmata.`
        : "Allagarsiussap allattua oqaaseqarsimasullu.",
  },
});
