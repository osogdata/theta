import { defineMessages } from "../core";

/** `AccountCodeField`: the code to your own address that proves it is you (OSO-1081). */
export default defineMessages({
  da: {
    sendCode: "Send kode",
    sending: "Sender...",
    codeSent: (email: string) => `Vi har sendt en kode til ${email}.`,
    code: "Kode fra mailen",
    sendAgain: "Send igen",
    sendFailed: "Kunne ikke sende koden. Prøv igen.",
  },
  en: {
    sendCode: "Send code",
    sending: "Sending...",
    codeSent: (email) => `We've sent a code to ${email}.`,
    code: "Code from the email",
    sendAgain: "Send again",
    sendFailed: "Couldn't send the code. Please try again.",
  },
  kl: {
    sendCode: "Kodi nassiuguk",
    sending: "Nassiunneqarpoq...",
    codeSent: (email) => `Kodi ${email}-mut nassiupparput.`,
    code: "Kodi e-mailimeersoq",
    sendAgain: "Nassiuteqqiguk",
    sendFailed: "Kodi nassiunneqarsinnaanngilaq. Misileeqqigit.",
  },
});
