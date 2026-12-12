import { defineMessages } from "../lib/i18n.ts";

/**
 * Totrinsbekræftelse (OSO-2223): the backend's sentences to people. The words
 * are the spec's (D1): Totrinsbekræftelse, Godkendelsesapp, Adgangsnøgle,
 * Reservekoder.
 */
export default defineMessages({
  da: {
    appUpdateRequired: "Opdater Theta-appen for at logge ind.",
    totpName: "Godkendelsesapp",
    wrongCode: "Koden passer ikke. Prøv igen.",
    tooManyTries:
      "For mange forkerte koder i dag. Brug en adgangsnøgle, eller prøv igen i morgen.",
    passkeyNotYet: "Adgangsnøgler kan ikke bruges endnu.",
    notEnabled: "Totrinsbekræftelse er ikke slået til.",
    enrolNotOpen: "Totrinsbekræftelse kan ikke slås til endnu.",
    totpExists: "Du har allerede en godkendelsesapp. Fjern den først, hvis du vil skifte.",
    enrolmentExpired: "Opsætningen er udløbet. Start forfra.",
  },
  en: {
    appUpdateRequired: "Update the Theta app to sign in.",
    totpName: "Authenticator app",
    wrongCode: "The code doesn't match. Try again.",
    tooManyTries: "Too many wrong codes today. Use a passkey, or try again tomorrow.",
    passkeyNotYet: "Passkeys can't be used yet.",
    notEnabled: "Two-step verification isn't on.",
    enrolNotOpen: "Two-step verification can't be turned on yet.",
    totpExists: "You already have an authenticator app. Remove it first if you want to change it.",
    enrolmentExpired: "The setup has expired. Start again.",
  },
  // English until translated: no guessed Greenlandic (klPending shows the Danish).
  kl: {
    appUpdateRequired: "Update the Theta app to sign in.",
    totpName: "Authenticator app",
    wrongCode: "The code doesn't match. Try again.",
    tooManyTries: "Too many wrong codes today. Use a passkey, or try again tomorrow.",
    passkeyNotYet: "Passkeys can't be used yet.",
    notEnabled: "Two-step verification isn't on.",
    enrolNotOpen: "Two-step verification can't be turned on yet.",
    totpExists: "You already have an authenticator app. Remove it first if you want to change it.",
    enrolmentExpired: "The setup has expired. Start again.",
  },
  klPending: [
    "appUpdateRequired", "enrolNotOpen", "enrolmentExpired", "notEnabled", "passkeyNotYet",
    "tooManyTries", "totpExists", "totpName", "wrongCode",
  ],
});
