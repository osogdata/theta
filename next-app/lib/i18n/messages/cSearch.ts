import { defineMessages, klCase } from "../core";

/**
 * `SearchResultRow`: one hit in the header's search and on `/soeg`. The
 * people's words (OSO-1427) are the app's search screen's too.
 */
export default defineMessages({
  da: {
    private: "Privat",
    inGroup: (group: string) => `i ${group}`,
    postInGroup: (group: string) => `Opslag i ${group}`,
    // A comment whose text matched (OSO-1583), and the start of the post it sits under.
    commentInGroup: (group: string) => `Kommentar i ${group}`,
    commentOn: (post: string) => `Kommentar til “${post}”`,
    group: "Gruppe",
    event: "Begivenhed",
    anonymous: "Anonym",
    people: "Personer",
    person: "Person",
    sharedGroups: (n: number) => (n === 1 ? "1 fælles gruppe" : `${n} fælles grupper`),
    // Personer with one letter: the server finds people from two (OSO-1427).
    peopleMinLength: "Skriv mindst 2 bogstaver for at finde personer",
    // One term finds 20 people at most (backend `PEOPLE_SEARCH_MAX`).
    peopleTypeMore: "Vi viser højst 20 personer. Skriv lidt mere af navnet for at finde den rigtige.",
  },
  en: {
    private: "Private",
    inGroup: (group) => `in ${group}`,
    postInGroup: (group) => `Post in ${group}`,
    commentInGroup: (group) => `Comment in ${group}`,
    commentOn: (post) => `Comment on “${post}”`,
    group: "Group",
    event: "Event",
    anonymous: "Anonymous",
    people: "People",
    person: "Person",
    sharedGroups: (n) => (n === 1 ? "1 group in common" : `${n} groups in common`),
    peopleMinLength: "Type at least 2 letters to find people",
    peopleTypeMore: "We show at most 20 people. Type a little more of the name to find the right one.",
  },
  kl: {
    private: "Matoqqasoq",
    inGroup: (group) => `${klCase(group, "-mi", "-imi")}`,
    postInGroup: (group) => `Allagarsiussaq ${klCase(group, "-mi", "-imi")}`,
    commentInGroup: (group) => `Oqaaseqaat ${klCase(group, "-mi", "-imi")}`,
    commentOn: (post) => `“${post}”${klCase(post, "-mut", "-imut").slice(post.length)} oqaaseqaat`,
    group: "Eqimattaq",
    event: "Pisussaq",
    anonymous: "Ateqanngitsoq",
    people: "Inuit",
    person: "Inuk",
    sharedGroups: (n) => (n === 1 ? "Eqimattaq ataatsimoorfik 1" : `Eqimattat ataatsimoorfiit ${n}`),
    peopleMinLength: "Inunnik nassaarniarlutit naqinnerit minnerpaamik marluk allakkit",
    peopleTypeMore: "Inernerit amerlavallaartut nassaaraagut. Atermi allannerulaarit, inernerit eqikkaamisinniassavagut.",
  },
});
