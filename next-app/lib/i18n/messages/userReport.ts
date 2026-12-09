import { defineMessages } from "../core";
import type { UserReportReason } from "@/lib/api/userReports";

const REASON_DA: Record<UserReportReason, string> = {
  spam: "Spam eller svindel",
  hateful: "Hadefuld eller chikanerende",
  impersonation: "Falsk profil, eller udgiver sig for at være en anden",
  other: "Andet",
};
const REASON_EN: Record<UserReportReason, string> = {
  spam: "Spam or scam",
  hateful: "Hateful or harassing",
  impersonation: "Fake profile, or pretending to be someone else",
  other: "Something else",
};
// Unreviewed Greenlandic, from the group report's words; shown in Danish until reviewed.
const REASON_KL: Record<UserReportReason, string> = {
  spam: "Spam imaluunniit peqquserlunneq",
  hateful: "Uumissuineq imaluunniit qasutsitsineq",
  impersonation: "Inuk allaanerarpoq",
  other: "Allat",
};

/**
 * ANMELD PROFIL: the "⋯" on somebody else's profile, the form, its receipt,
 * and the reported people on the site admin's `/admin/reports`. The report
 * goes to Theta's own team only, and the person is never told who reported them.
 */
export default defineMessages({
  da: {
    reportPerson: "Anmeld profil",
    /** The "⋯" on somebody else's profile. */
    moreFor: (name: string) => `Flere muligheder for ${name}`,
    intro: "Din anmeldelse går kun til Thetas eget team. Personen får ikke at vide, hvem der har anmeldt dem.",
    why: "Hvorfor anmelder du profilen?",
    reason: (reason: UserReportReason) => REASON_DA[reason],
    more: "Fortæl gerne mere (valgfrit)",
    send: "Send anmeldelse",
    sending: "Sender…",
    failed: "Anmeldelsen blev ikke sendt. Prøv igen.",
    already: "Du har allerede anmeldt profilen. Thetas team kigger på det.",
    thanks: "Tak for din anmeldelse",
    receipt: "Thetas team kigger på den.",
    // `/admin/reports`
    peopleHeading: "Personer",
    peopleIntro:
      "Profiler anmeldt til Thetas team. Personen får det ikke at vide. Én afgørelse lukker alle personens åbne anmeldelser til og med den nyeste på kortet, også de ældre, der ikke vises. En nyere anmeldelse får sit eget kort.",
    noUserReports: "Ingen anmeldte personer endnu",
    deletedPerson: "En slettet konto",
    reportCount: (n: number) => (n === 1 ? "1 anmeldelse" : `${n} anmeldelser`),
    reportedBy: (reporter: string) => `Anmeldt af ${reporter}`,
    personId: (id: number) => `Id ${id}`,
    openInUsers: "Åbn i Brugere",
    /** Per reason, for the whole case: "Spam eller svindel: 12". */
    reasonCount: (reason: UserReportReason, n: number) => `${REASON_DA[reason]}: ${n}`,
    /** `open`: the verdict closes the hidden ones too, and the card says so. */
    olderNotShown: (n: number, open: boolean) =>
      (n === 1 ? "1 ældre anmeldelse vises ikke her." : `${n} ældre anmeldelser vises ikke her.`) +
      (open ? " Afgørelsen lukker også dem." : ""),
    handleAllFor: (name: string) => `Markér alle anmeldelser af ${name} som behandlet`,
    dismissAllFor: (name: string) => `Afvis alle anmeldelser af ${name}`,
  },
  en: {
    reportPerson: "Report profile",
    moreFor: (name) => `More options for ${name}`,
    intro: "Your report goes only to Theta's own team. The person won't be told who reported them.",
    why: "Why are you reporting this profile?",
    reason: (reason) => REASON_EN[reason],
    more: "Tell us more (optional)",
    send: "Send report",
    sending: "Sending…",
    failed: "The report wasn't sent. Please try again.",
    already: "You've already reported this profile. Theta's team is looking at it.",
    thanks: "Thanks for your report",
    receipt: "Theta's team will look at it.",
    peopleHeading: "People",
    peopleIntro:
      "Profiles reported to Theta's team. The person isn't told. One verdict closes every open report on the person up to the newest on the card, also the older ones not shown. A newer report gets its own card.",
    noUserReports: "No reported people yet",
    deletedPerson: "A deleted account",
    reportCount: (n) => (n === 1 ? "1 report" : `${n} reports`),
    reportedBy: (reporter) => `Reported by ${reporter}`,
    personId: (id) => `Id ${id}`,
    openInUsers: "Open in Users",
    reasonCount: (reason, n) => `${REASON_EN[reason]}: ${n}`,
    olderNotShown: (n, open) =>
      (n === 1 ? "1 older report isn't shown here." : `${n} older reports aren't shown here.`) +
      (open ? " The verdict closes them too." : ""),
    handleAllFor: (name) => `Mark every report on ${name} as handled`,
    dismissAllFor: (name) => `Dismiss every report on ${name}`,
  },
  kl: {
    reportPerson: "Profil nalunaarutigiuk",
    moreFor: (name) => `${name}: periarfissat allat`,
    intro: "Nalunaarutiginninnerit Theta-p nammineq sulisuinut kisiannut ingerlassaaq.",
    why: "Sooq profil nalunaarutigiviuk?",
    reason: (reason) => REASON_KL[reason],
    more: "Annertunerusumik oqaluttuarit (pisariaqanngitsoq)",
    send: "Nalunaarutiginninneq nassiuguk",
    sending: "Nassiunneqarpoq…",
    failed: "Nalunaarutiginninneq nassiunneqanngilaq. Misileeqqigit.",
    already: "Profil nalunaarutigereerpat. Theta-p sulisui misissuipput.",
    thanks: "Nalunaarutiginninnernut qujanaq",
    receipt: "Theta-p sulisui misissuissapput.",
    peopleHeading: "Inuit",
    peopleIntro: "Profilit Theta-p sulisuinut nalunaarutigineqartut.",
    noUserReports: "Suli inunnik nalunaarutiginnittoqanngilaq",
    deletedPerson: "Konto peerneqarsimasoq",
    reportCount: (n) => `Nalunaarutiginninnerit ${n}`,
    reportedBy: (reporter) => `${reporter}-p nalunaarutigaa`,
    personId: (id) => `Id ${id}`,
    openInUsers: "Atuisut ammaruk",
    reasonCount: (reason, n) => `${REASON_KL[reason]}: ${n}`,
    olderNotShown: (n) => `Nalunaarutiginninnerit pisoqaanerusut ${n} takutinneqanngillat.`,
    handleAllFor: (name) => `${name}: nalunaarutiginninnerit tamarmik suliarineqarsimasutut nalunaaqutsikkit`,
    dismissAllFor: (name) => `${name}: nalunaarutiginninnerit tamarmik itigartikkit`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "reportPerson",
    "moreFor",
    "intro",
    "why",
    "reason",
    "more",
    "send",
    "sending",
    "failed",
    "already",
    "thanks",
    "receipt",
    "peopleHeading",
    "peopleIntro",
    "noUserReports",
    "deletedPerson",
    "reportCount",
    "reportedBy",
    "personId",
    "openInUsers",
    "reasonCount",
    "olderNotShown",
    "handleAllFor",
    "dismissAllFor",
  ],
});
