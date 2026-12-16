import type { ReactNode } from "react";
import { daGenitive, defineMessages, klCase } from "../core";

/** `DmReportQueue` (a group's spam reports) and `DmSignal` (the unread marks). */
export default defineMessages({
  da: {
    statusPending: "Afventer",
    statusHandled: "Behandlet",
    statusDismissed: "Afvist",
    statusAll: "Alle",
    noteHandled: "Valgfri note om, hvad der blev gjort",
    noteDismissed: "Valgfri note om, hvorfor anmeldelsen afvises",
    /** Under the note, in a group's queue and in Theta's: neither sends it to anybody. */
    noteInternal: "Intern note: kun dem, der behandler anmeldelserne her, kan se den. Den sendes ikke til nogen.",
    updateFailed: "Anmeldelsen kunne ikke opdateres. Prøv igen.",
    loadingDots: "Indlæser...",
    loadFailed: "Anmeldelserne kunne ikke hentes. Prøv igen.",
    noReportsYet: "Ingen spam-anmeldelser endnu",
    reported: (reporter: string, reported: string) => `${reporter} anmeldte ${reported}`,
    /** `when` is a `<TimeAgo>`. */
    reportedAt: (when: ReactNode) => <>Anmeldt {when}</>,
    onlyTheirMessages: (name: string) => `Du ser kun de beskeder, ${name} har sendt. Resten af samtalen er privat.`,
    /** `when` is a `<TimeAgo>`, or null. */
    handledBy: (name: string, when: ReactNode) => (
      <>
        Behandlet af {name}
        {when && <> {when}</>}
      </>
    ),
    markHandled: "Markér som behandlet",
    dismissReport: "Afvis anmeldelse",
    /** The same two, named by the report they close (OSO-1339): about whom, or by whom. */
    markHandledOf: (name: string) => `Markér anmeldelsen af ${name} som behandlet`,
    dismissReportOf: (name: string) => `Afvis anmeldelsen af ${name}`,
    markHandledBy: (name: string) => `Markér ${daGenitive(name)} anmeldelse som behandlet`,
    dismissReportBy: (name: string) => `Afvis ${daGenitive(name)} anmeldelse`,
    seeMember: "Se medlem",
    loading: "Henter…",
    loadMore: "Hent flere",

    unreadMessages: "Ulæste beskeder",
    unreadConversations: (n: number) => `${n} ulæste samtaler`,
  },
  en: {
    statusPending: "Pending",
    statusHandled: "Handled",
    statusDismissed: "Dismissed",
    statusAll: "All",
    noteHandled: "Optional note on what was done",
    noteDismissed: "Optional note on why the report is dismissed",
    noteInternal: "Internal note: only those who handle the reports here can see it. It is sent to nobody.",
    updateFailed: "Couldn't update the report. Please try again.",
    loadingDots: "Loading...",
    loadFailed: "Couldn't load the reports. Please try again.",
    noReportsYet: "No spam reports yet",
    reported: (reporter, reported) => `${reporter} reported ${reported}`,
    reportedAt: (when) => <>Reported {when}</>,
    onlyTheirMessages: (name) => `You only see the messages ${name} sent. The rest of the conversation is private.`,
    handledBy: (name, when) => (
      <>
        Handled by {name}
        {when && <> {when}</>}
      </>
    ),
    markHandled: "Mark as handled",
    dismissReport: "Dismiss report",
    markHandledOf: (name) => `Mark the report about ${name} as handled`,
    dismissReportOf: (name) => `Dismiss the report about ${name}`,
    markHandledBy: (name) => `Mark ${name}'s report as handled`,
    dismissReportBy: (name) => `Dismiss ${name}'s report`,
    seeMember: "See member",
    loading: "Loading…",
    loadMore: "Load more",

    unreadMessages: "Unread messages",
    unreadConversations: (n) => (n === 1 ? "1 unread conversation" : `${n} unread conversations`),
  },
  kl: {
    statusPending: "Utaqqineqarpoq",
    statusHandled: "Suliarineqarsimavoq",
    statusDismissed: "Itigartinneqarsimavoq",
    statusAll: "Tamarmik",
    noteHandled: "Kissaatigineqarpat iliuuseq pillugu allagaq.",
    noteDismissed: "Kissaatigineqarpat suna pillugu nalunaarutiginninnerup itigartitaaneranik allanneq.",
    noteInternal: "Nalunaarsugaq maani nalunaarutiginninnernik suliaqartuinnarnit takuneqarsinnaavoq. Kimulluunniit nassiunneqassanngilaq.",
    updateFailed: "Nalunaarutiginninneq nutarterneqarsinnaanngilaq. Misileeqqigit.",
    loadingDots: "Utaqqilaarit...",
    loadFailed: "Nalunaarutiginninnerit aaneqarsinnaanngillat. Misileeqqigit.",
    noReportsYet: "Spam pillugu suli nalunaarutiginnittoqanngilaq",
    reported: (reporter, reported) =>
      `${klCase(reporter, "-p", "-ip")} ${reported} nalunaarutigaa`,
    reportedAt: (when) => <>Nalunaarutigineqarpoq {when}</>,
    onlyTheirMessages: (name) =>
      `Oqariartuutit ${klCase(name, "-p", "-ip")} nassiussai kisiisa takuatit. Oqaloqatigiinnerup sinnera allanut matoqqavoq.`,
    handledBy: (name, when) => (
      <>
        Sullissisoq: {name}
        {when && <> {when}</>}
      </>
    ),
    markHandled: "Suliarineqareersutut nalunaaqutseruk",
    dismissReport: "Nalunaarutiginninneq itigartiguk",
    // The button's own words first (WCAG 2.5.3). "-p/-ip … nalunaarutigineqarnera" = the report about them,
    // "-p/-ip … nalunaarutiginninnera" = their report.
    markHandledOf: (name) => `Suliarineqareersutut nalunaaqutseruk: ${klCase(name, "-p", "-ip")} nalunaarutigineqarnera`,
    dismissReportOf: (name) => `Nalunaarutiginninneq itigartiguk: ${klCase(name, "-p", "-ip")} nalunaarutigineqarnera`,
    markHandledBy: (name) =>
      `Suliarineqareersutut nalunaaqutseruk: ${klCase(name, "-p", "-ip")} nalunaarutiginninnera`,
    dismissReportBy: (name) => `Nalunaarutiginninneq itigartiguk: ${klCase(name, "-p", "-ip")} nalunaarutiginninnera`,
    seeMember: "Ilaasortaq takuuk",
    loading: "Utaqqilaarit…",
    loadMore: "Arlaqarnerusut aakkit",

    unreadMessages: "Oqariartuutit atuarneqanngitsut",
    unreadConversations: (n) => (n === 1 ? "Oqaloqatigiinneq 1 atuarneqanngitsoq" : `Oqaloqatigiinnerit ${n} atuarneqanngitsut`),
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "noteInternal",
    ],
});
