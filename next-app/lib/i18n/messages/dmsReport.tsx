import type { ReactNode } from "react";
import { defineMessages, klCase } from "../core";

/** "Anmeld" on a conversation (`app/beskeder/ReportDialog.tsx`). */
export default defineMessages({
  da: {
    title: "Anmeld",
    sendFailed: "Anmeldelsen kunne ikke sendes. Prøv igen.",
    fetching: "Henter…",
    /** The 404 (D7): the person or your seat is gone. No shared group is not one (OSO-1341). */
    gone: "Samtalen eller personen findes ikke længere, så der er ikke noget at anmelde.",
    prepareFailed: "Anmeldelsen kunne ikke forberedes. Prøv igen.",
    /** `name` is null when the person is not known. */
    alreadyReported: (name: string | null) =>
      `Anmeldt ✓. Du har allerede anmeldt ${name ?? "personen"} i denne samtale.`,
    /** `name` is the person's name, already set in bold. */
    aboutToReport: (name: ReactNode): ReactNode => <>Du er ved at anmelde {name}.</>,
    thePerson: "personen",
    sendTo: "Send anmeldelsen til administratorerne i",
    chooseGroup: "Vælg en gruppe",
    sendToStaff: "Anmeldelsen går til Theta",
    staffNote: "I deler ingen grupper, så Thetas medarbejdere ser på den i stedet for en gruppes administratorer.",
    reason: "Begrundelse",
    reasonPlaceholder: "Valgfri begrundelse...",
    blockAndHide: "Blokér afsenderen og skjul samtalen",
    adminsSee: (name: string | null) =>
      `Gruppens administratorer ser kun de beskeder, ${name ?? "personen"} har sendt dig. Resten af samtalen er privat.`,
    sending: "Sender...",
    send: "Send anmeldelse",
    /** `can.report` false and not filed yet: they wrote nothing in a thread you opened. */
    nothingToReport: (name: string | null) =>
      `${name ?? "Personen"} har ikke skrevet noget til dig, så der er intet at anmelde.`,
    staffSee: (name: string | null) =>
      `Theta ser kun de beskeder, ${name ?? "personen"} har sendt dig. Resten af samtalen er privat.`,
  },
  en: {
    title: "Report",
    sendFailed: "Couldn't send the report. Please try again.",
    fetching: "Loading…",
    gone: "The conversation or the person is no longer here, so there is nothing to report.",
    prepareFailed: "Couldn't prepare the report. Please try again.",
    alreadyReported: (name) =>
      `Reported ✓. You've already reported ${name ?? "this person"} in this conversation.`,
    aboutToReport: (name) => <>You are about to report {name}.</>,
    thePerson: "this person",
    sendTo: "Send the report to the admins of",
    chooseGroup: "Choose a group",
    sendToStaff: "The report goes to Theta",
    staffNote: "You share no groups, so Theta's staff will look at it instead of a group's admins.",
    reason: "Reason",
    reasonPlaceholder: "Optional reason...",
    blockAndHide: "Block the sender and hide the conversation",
    adminsSee: (name) =>
      `The group's admins only see the messages ${name ?? "this person"} has sent you. The rest of the conversation is private.`,
    sending: "Sending...",
    send: "Send report",
    nothingToReport: (name) => `${name ?? "This person"} hasn't written anything to you, so there is nothing to report.`,
    staffSee: (name) =>
      `Theta only sees the messages ${name ?? "this person"} has sent you. The rest of the conversation is private.`,
  },
  kl: {
    title: "Nalunaarutigiuk",
    sendFailed: "Nalunaarutiginninneq nassiunneqarsinnaanngilaq. Misileeqqigit.",
    fetching: "Utaqqilaarit…",
    gone: "Oqaloqatigiinneq inulluunniit piujunnaarpoq, taamaattumik nalunaarutigisassaqanngilaq.",
    prepareFailed: "Nalunaarutiginninneq piareersarneqarsinnaanngilaq. Misileeqqigit.",
    alreadyReported: (name) =>
      `Nalunaarutigineqarpoq ✓. ${name ?? "Inuk"} oqaloqatigiinnermi matumani nalunaarutigereerpat.`,
    aboutToReport: (name) => <>{name} nalunaarutigilerpat.</>,
    thePerson: "Inuttaa",
    sendTo: "Nalunaarutiginninneq aqutsisunut nassiuguk, eqimattat:",
    chooseGroup: "Eqimattamik toqqaagit",
    sendToStaff: "Nalunaarutiginninneq Theta-mut ingerlavoq",
    staffNote: "Eqimattat avitseqatigiissutigineq ajorpasi, taamaammat eqimattap aqutsisui taarserlugit Thetami sulisut misissuissapput.",
    reason: "Pissutaasoq",
    reasonPlaceholder: "Pissutaasoq, kissaatigigukku...",
    blockAndHide: "Nassiussisoq assersoruk oqaloqatigiinnerlu isertoruk",
    adminsSee: (name) =>
      `Eqimattami aqutsisut oqariartuutit ${name ? `${klCase(name, "-p", "-ip")}` : "inuup"} ilinnut nassiussai kisiisa takusinnaavaat. Oqaloqatigiinnerup sinnerani allanut matoqqavoq.`,
    sending: "Nassiunneqarpoq...",
    send: "Nalunaarutiginninneq nassiuguk",
    nothingToReport: (name) =>
      `${name ?? "Inuk"} ilinnut allassimanngilaq, taamaammallu nalunaarutigisassaqanngilaq.`,
    staffSee: (name) =>
      `Thetami oqariartuutit ${name ? `${klCase(name, "-p", "-ip")}` : "inuup"} ilinnut nassiussai kisimik takuneqartarput. Oqaloqatigiinnerup sinnera allanut matoqqasuuvoq.`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["staffSee", "staffNote"],
});
