import { defineMessages } from "../core";
import type { GroupReportReason } from "@/lib/api/groupReports";

const REASON_DA: Record<GroupReportReason, string> = {
  spam: "Spam eller svindel",
  hateful: "Hadefuldt eller ulovligt indhold",
  impersonation: "Udgiver sig for at være en anden",
  other: "Andet",
};
const REASON_EN: Record<GroupReportReason, string> = {
  spam: "Spam or scam",
  hateful: "Hateful or illegal content",
  impersonation: "Pretending to be someone else",
  other: "Something else",
};
// Unreviewed Greenlandic (OSO-1527)
const REASON_KL: Record<GroupReportReason, string> = {
  spam: "Spam imaluunniit peqquserlunneq",
  hateful: "Uumissuineq imaluunniit inatsisinik unioqqutitsineq",
  impersonation: "Inuk allaanerarpoq",
  other: "Allat",
};

/**
 * ANMELD GRUPPE (OSO-1527): the "⋯" menu beside Bliv medlem, the form, its
 * receipt, and the reported groups on the site admin's `/admin/reports`.
 */
export default defineMessages({
  da: {
    reportGroup: "Anmeld gruppe",
    shareGroup: "Del gruppe",
    /** The "⋯" beside Bliv medlem. */
    moreFor: (group: string) => `Flere muligheder for ${group}`,
    intro: "Din anmeldelse går til Thetas eget team. Gruppens administratorer får det ikke at vide.",
    why: "Hvorfor anmelder du gruppen?",
    reason: (reason: GroupReportReason) => REASON_DA[reason],
    more: "Fortæl gerne mere (valgfrit)",
    send: "Send anmeldelse",
    sending: "Sender…",
    failed: "Anmeldelsen blev ikke sendt. Prøv igen.",
    already: "Du har allerede anmeldt gruppen. Thetas team kigger på det.",
    thanks: "Tak for din anmeldelse",
    receipt: "Thetas team kigger på den. Du får besked i klokken, når den er behandlet.",
    // `/admin/reports`
    messagesHeading: "Beskeder",
    groupsHeading: "Grupper",
    groupsIntro: "Grupper anmeldt til Thetas team. Gruppens administratorer får det ikke at vide.",
    noGroupReports: "Ingen anmeldte grupper endnu",
    reported: (reporter: string, group: string) => `${reporter} anmeldte ${group}`,
    deletedGroup: "en slettet gruppe",
  },
  en: {
    reportGroup: "Report group",
    shareGroup: "Share group",
    moreFor: (group) => `More options for ${group}`,
    intro: "Your report goes to Theta's own team. The group's admins won't be told.",
    why: "Why are you reporting the group?",
    reason: (reason) => REASON_EN[reason],
    more: "Tell us more (optional)",
    send: "Send report",
    sending: "Sending…",
    failed: "The report wasn't sent. Please try again.",
    already: "You've already reported this group. Theta's team is looking at it.",
    thanks: "Thanks for your report",
    receipt: "Theta's team will look at it. You'll get a notification when it has been handled.",
    messagesHeading: "Messages",
    groupsHeading: "Groups",
    groupsIntro: "Groups reported to Theta's team. The group's admins aren't told.",
    noGroupReports: "No reported groups yet",
    reported: (reporter, group) => `${reporter} reported ${group}`,
    deletedGroup: "a deleted group",
  },
  kl: {
    reportGroup: "Eqimattaq nalunaarutigiuk",
    shareGroup: "Eqimattaq siammaruk",
    moreFor: (group) => `${group}: periarfissat allat`,
    intro: "Nalunaarutiginninnerit Theta-p nammineq sulisuinut ingerlassaaq. Eqimattap aqutsisui ilisimatinneqassanngillat.",
    why: "Sooq eqimattaq nalunaarutigiviuk?",
    reason: (reason) => REASON_KL[reason],
    more: "Annertunerusumik oqaluttuarit (pisariaqanngitsoq)",
    send: "Nalunaarutiginninneq nassiuguk",
    sending: "Nassiunneqarpoq…",
    failed: "Nalunaarutiginninneq nassiunneqanngilaq. Misileeqqigit.",
    already: "Eqimattaq nalunaarutigereerpat. Theta-p sulisui misissuipput.",
    thanks: "Nalunaarutiginninnernut qujanaq",
    receipt: "Theta-p sulisui misissuissapput. Suliarineqareerpat nalunaarfigineqassaatit.",
    messagesHeading: "Oqariartuutit",
    groupsHeading: "Eqimattat",
    groupsIntro: "Eqimattat Theta-p sulisuinut nalunaarutigineqartut. Eqimattap aqutsisui ilisimatinneqanngillat.",
    noGroupReports: "Suli eqimattanik nalunaarutiginnittoqanngilaq",
    reported: (reporter, group) => `${reporter}: ${group} nalunaarutigaa`,
    deletedGroup: "eqimattaq peerneqarsimasoq",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "reason",
  ],
});
