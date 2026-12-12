import { defineMessages } from "../lib/i18n.ts";

/**
 * Totrinsbekræftelse (OSO-2223, OSO-2224): the backend's sentences to people.
 * The words are the spec's (D1): Totrinsbekræftelse, Godkendelsesapp,
 * Adgangsnøgle, Reservekoder.
 */
export default defineMessages({
  da: {
    appUpdateRequired: "Opdater Theta-appen for at logge ind.",
    totpName: "Godkendelsesapp",
    wrongCode: "Koden passer ikke. Prøv igen.",
    tooManyTries: "For mange forkerte koder i dag. Prøv igen i morgen.",
    notEnabled: "Totrinsbekræftelse er ikke slået til.",
    enrolNotOpen: "Totrinsbekræftelse kan ikke slås til endnu.",
    totpExists: "Du har allerede en godkendelsesapp. Fjern den først, hvis du vil skifte.",
    enrolmentExpired: "Opsætningen er udløbet. Start forfra.",
    passkeyName: "Adgangsnøgle",
    passkeyFailed: "Adgangsnøglen kunne ikke bekræftes. Prøv igen.",
    passkeyExists: "Den adgangsnøgle er allerede gemt.",
    noPasskey: "Der er ingen adgangsnøgle på kontoen.",
    passkeysOff: "Adgangsnøgler er ikke slået til på Theta.",
    mitidNotOnAccount:
      "Kontoen er ikke verificeret med MitID, så totrinsbekræftelse kan ikke nulstilles på den måde. Kontakt os.",
    mitidMismatch: "Det MitID hører ikke til denne konto.",
    resetSelf: "Din egen totrinsbekræftelse ændrer du under Indstillinger.",
  },
  en: {
    appUpdateRequired: "Update the Theta app to sign in.",
    totpName: "Authenticator app",
    wrongCode: "The code doesn't match. Try again.",
    tooManyTries: "Too many wrong codes today. Try again tomorrow.",
    notEnabled: "Two-step verification isn't on.",
    enrolNotOpen: "Two-step verification can't be turned on yet.",
    totpExists: "You already have an authenticator app. Remove it first if you want to change it.",
    enrolmentExpired: "The setup has expired. Start again.",
    passkeyName: "Passkey",
    passkeyFailed: "The passkey couldn't be confirmed. Try again.",
    passkeyExists: "That passkey is already saved.",
    noPasskey: "There is no passkey on the account.",
    passkeysOff: "Passkeys are not switched on at Theta.",
    mitidNotOnAccount:
      "The account isn't verified with MitID, so two-step verification can't be reset that way. Contact us.",
    mitidMismatch: "That MitID doesn't belong to this account.",
    resetSelf: "You change your own two-step verification in Settings.",
  },
  // English until translated: no guessed Greenlandic (klPending shows the Danish).
  kl: {
    appUpdateRequired: "Update the Theta app to sign in.",
    totpName: "Authenticator app",
    wrongCode: "The code doesn't match. Try again.",
    tooManyTries: "Too many wrong codes today. Try again tomorrow.",
    notEnabled: "Two-step verification isn't on.",
    enrolNotOpen: "Two-step verification can't be turned on yet.",
    totpExists: "You already have an authenticator app. Remove it first if you want to change it.",
    enrolmentExpired: "The setup has expired. Start again.",
    passkeyName: "Passkey",
    passkeyFailed: "The passkey couldn't be confirmed. Try again.",
    passkeyExists: "That passkey is already saved.",
    noPasskey: "There is no passkey on the account.",
    passkeysOff: "Passkeys are not switched on at Theta.",
    mitidNotOnAccount:
      "The account isn't verified with MitID, so two-step verification can't be reset that way. Contact us.",
    mitidMismatch: "That MitID doesn't belong to this account.",
    resetSelf: "You change your own two-step verification in Settings.",
  },
  klPending: [
    "appUpdateRequired", "enrolNotOpen", "enrolmentExpired", "mitidMismatch", "mitidNotOnAccount",
    "noPasskey", "notEnabled", "passkeyExists", "passkeyFailed", "passkeyName", "resetSelf",
    "passkeysOff", "tooManyTries", "totpExists", "totpName", "wrongCode",
  ],
});
