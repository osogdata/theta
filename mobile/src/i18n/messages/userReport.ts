import type { components } from "@theta/api-client";
import { defineMessages } from "../core";

type UserReportReason = components["schemas"]["UserReportReason"];

/** The reasons in the form's order, as the web's `USER_REPORT_REASONS`. */
export const USER_REPORT_REASONS: readonly UserReportReason[] = ["spam", "hateful", "impersonation", "other"];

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
 * ANMELD PROFIL: the row in the "…" on somebody else's profile, the form and
 * its receipt. The web's `userReport` messages, word for word.
 */
export default defineMessages({
  da: {
    reportPerson: "Anmeld profil",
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
  },
  en: {
    reportPerson: "Report profile",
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
  },
  kl: {
    reportPerson: "Profil nalunaarutigiuk",
    intro: "Nalunaarutiginninnerit Theta-p nammineq sulisuinut kisiannut ingerlassaaq.",
    why: "Sooq profil nalunaarutigiviuk?",
    reason: (reason) => REASON_KL[reason],
    more: "Annertunerusumik oqaluttuarit (piumagaanni)",
    send: "Nalunaarutiginninneq nassiuguk",
    sending: "Nassiunneqarpoq…",
    failed: "Nalunaarutiginninneq nassiunneqanngilaq. Misileeqqigit.",
    already: "Profil nalunaarutigereerpat. Theta-p sulisui misissuipput.",
    thanks: "Nalunaarutiginninninnut qujanaq",
    receipt: "Theta-p sulisui misissuissapput.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["reportPerson", "intro", "why", "reason", "more", "send", "sending", "failed", "already", "thanks", "receipt"],
});
