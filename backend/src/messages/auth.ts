import { defineMessages } from "../lib/i18n.ts";

/** Sign-in, sign-up, activation, password reset and MitID. */
export default defineMessages({
  da: {
    accountNotActivated: "Kontoen er ikke aktiveret endnu.",
    accountCannotSignIn:
      "Kontoen kan ikke logge ind lige nu. Kontakt en administrator, hvis du " +
      "mener, det er en fejl.",
    resetLinkInvalid: "Nulstillingslinket er ugyldigt eller udløbet.",
    loginCodeInvalid: "Koden er forkert eller udløbet. Bed om en ny kode.",
    loginLinkInvalid: "Login-linket er ugyldigt, udløbet eller allerede brugt.",
    emailChangeCodeInvalid: "Koden er forkert eller udløbet. Bed om en ny kode.",
    wrongCurrentPassword: "Den nuværende adgangskode er forkert.",
    confirmWithPassword: "Din konto har en adgangskode. Bekræft med den.",
    accountCodeMissing: "Bed om en kode på mail, og skriv den her.",
    emailChangeNeedsPassword: "Opdater appen for at skifte e-mail, eller gør det på theta.dk.",
    emailChangeNeedsCode: "Opdater appen for at skifte e-mail, eller gør det på theta.dk.",
    signupsDisabled: "Nye registreringer er deaktiveret.",
    emailTaken: "Der findes allerede en konto med denne e-mailadresse.",
    choosePasswordToActivate: "Vælg en adgangskode for at aktivere din konto.",
    choosePassword: "Vælg en adgangskode.",
    activationLinkInvalid: "Aktiveringslinket er ugyldigt eller udløbet.",
    mitidUnverifiable: "MitID-svaret kunne ikke bekræftes.",
    mitidNoIdentity: "MitID-svaret indeholder ingen identitet.",
    identityBanned: "Dette MitID kan ikke bruges på Theta.",
    mitidUnderage: "Du skal være fyldt 18 år for at blive verificeret på Theta.",
    mitidNoBirthdate: "MitID-svaret indeholder ingen fødselsdato, så vi kan ikke se, om du er fyldt 18. Prøv igen.",
    mitidMoveCooldown: (day: string) =>
      `Dette MitID er flyttet til en anden konto inden for de sidste 30 dage. Du kan flytte det igen fra ${day}.`,
    mitidNotConfigured: "MitID er ikke sat op på denne installation.",
    mitidTakeoverOffer: (email: string) =>
      `Dette MitID verificerer allerede en anden konto (${email}). Du kan flytte verificeringen hertil.`,
    mitidFlowExpired: "MitID-forløbet er udløbet. Prøv igen.",
    mitidFlowUnrecognised: "MitID-forløbet kunne ikke genkendes. Prøv igen.",
    alreadyVerified: "Du er allerede verificeret.",
    verificationRequestOpen: "Vi har allerede modtaget din anmodning. Du hører fra os på e-mail.",
    verificationReasonHasCpr:
      "Skriv ikke dit CPR-nummer her. Vi ser det først i mødet, og det bliver ikke gemt.",
    passwordTooShort: (min: number) => `Adgangskoden skal være mindst ${min} tegn.`,
    passwordTooLong: "Adgangskoden er for lang.",
    invalidEmail: "Ugyldig e-mailadresse.",
    enterFirstName: "Indtast dit fornavn.",
    enterLastName: "Indtast dit efternavn.",
  },
  en: {
    accountNotActivated: "This account hasn't been activated yet.",
    accountCannotSignIn:
      "This account can't sign in right now. Contact an admin if you think " +
      "this is a mistake.",
    resetLinkInvalid: "The reset link is invalid or has expired.",
    loginCodeInvalid: "The code is wrong or has expired. Ask for a new code.",
    loginLinkInvalid: "The sign-in link is invalid, has expired or has already been used.",
    emailChangeCodeInvalid: "The code is wrong or has expired. Ask for a new code.",
    wrongCurrentPassword: "Your current password is incorrect.",
    confirmWithPassword: "Your account has a password. Confirm with it.",
    accountCodeMissing: "Ask for a code by email, and enter it here.",
    emailChangeNeedsPassword: "Update the app to change your email, or do it on theta.dk.",
    emailChangeNeedsCode: "Update the app to change your email, or do it on theta.dk.",
    signupsDisabled: "New sign-ups are switched off.",
    emailTaken: "There's already an account with this email address.",
    choosePasswordToActivate: "Choose a password to activate your account.",
    choosePassword: "Choose a password.",
    activationLinkInvalid: "The activation link is invalid or has expired.",
    mitidUnverifiable: "The MitID response couldn't be verified.",
    mitidNoIdentity: "The MitID response contains no identity.",
    identityBanned: "This MitID cannot be used on Theta.",
    mitidUnderage: "You must be 18 or older to be verified on Theta.",
    mitidNoBirthdate: "The MitID response has no date of birth, so we can't tell whether you're 18. Try again.",
    mitidMoveCooldown: (day) =>
      `This MitID was moved to another account in the last 30 days. You can move it again from ${day}.`,
    mitidNotConfigured: "MitID isn't set up on this installation.",
    mitidTakeoverOffer: (email) =>
      `This MitID already verifies another account (${email}). You can move the verification here.`,
    mitidFlowExpired: "The MitID session has expired. Try again.",
    mitidFlowUnrecognised: "The MitID session wasn't recognised. Try again.",
    alreadyVerified: "You're already verified.",
    verificationRequestOpen: "We've already received your request. You'll hear from us by email.",
    verificationReasonHasCpr:
      "Please don't write your CPR number here. We only see it in the meeting, and it isn't stored.",
    passwordTooShort: (min) => `Your password must be at least ${min} characters.`,
    passwordTooLong: "Your password is too long.",
    invalidEmail: "Invalid email address.",
    enterFirstName: "Enter your first name.",
    enterLastName: "Enter your last name.",
  },
  kl: {
    accountNotActivated: "Konto suli aallartinneqanngilaq.",
    accountCannotSignIn:
      "Konto maanna iserfigineqarsinnaanngilaq. Kukkusoqarsimasorigukku aqutsisumut " +
      "saaffiginnigit.",
    resetLinkInvalid: "Isissutissamut linki atorsinnaanngilaq imaluunniit atorunnaareerpoq.",
    wrongCurrentPassword: "Isissutissaq atorneqartoq kukkuvoq.",
    confirmWithPassword: "Kontot isissutissaqarpoq. Taanna atorlugu uppernarsaagit.",
    accountCodeMissing: "E-mailikkut kodimik qinnuteqarit, maanilu allaguk.",
    emailChangeNeedsPassword: "E-mailit taarserniarlugu app nutarteruk, imaluunniit theta.dk-mi taarseruk.",
    emailChangeNeedsCode: "E-mailit taarserniarlugu app nutarteruk, imaluunniit theta.dk-mi taarseruk.",
    signupsDisabled: "Nalunaarsuinernut nutaanut matoqqavoq.",
    emailTaken: "E-mail una kontomut allamut atareerpoq.",
    choosePasswordToActivate: "Kontot aallartinniarlugu isissutissamik toqqaagit.",
    choosePassword: "Isissutissamik toqqaagit.",
    activationLinkInvalid: "Aallartitsinissamut linki atorsinnaanngilaq imaluunniit atorunnaareerpoq.",
    mitidUnverifiable: "MitID-mit akissut uppernarsarneqarsinnaanngilaq.",
    mitidNoIdentity: "MitID-mit akissut kinaassusermik imaqanngilaq.",
    identityBanned: "Dette MitID kan ikke bruges på Theta.",
    mitidUnderage: "Du skal være fyldt 18 år for at blive verificeret på Theta.",
    mitidNoBirthdate: "MitID-svaret indeholder ingen fødselsdato, så vi kan ikke se, om du er fyldt 18. Prøv igen.",
    mitidMoveCooldown: (day) =>
      `Dette MitID er flyttet til en anden konto inden for de sidste 30 dage. Du kan flytte det igen fra ${day}.`,
    mitidNotConfigured: "MitID uani aaqqissuunneqarsimanngilaq.",
    mitidTakeoverOffer: (email) =>
      `MitID-kinaassuseq una konto alla uppernarsarniarlugu atorneqareerpoq (${email}). Uppernarsaaneq maanga nuussinnaavat.`,
    mitidFlowExpired: "MitID-kkut ingerlatsineq atorunnaareerpoq. Misileeqqigit.",
    mitidFlowUnrecognised: "MitID-kkut ingerlatsineq ilisarineqarsinnaanngilaq. Misileeqqigit.",
    // English until translated: no guessed Greenlandic.
    alreadyVerified: "Uppernarsarneqareerputit.",
    verificationRequestOpen: "Qinnuteqaatit tigoreerparput. E-mailikkut akineqassaatit.",
    verificationReasonHasCpr:
      "CPR-normut maani allassanngilat. Ataatsimiinnermi aatsaat takussavarput, toqqorneqassanngilarlu.",
    passwordTooShort: (min) => `Isissutissaq minnerpaamik naqinnernik ${min}-inik imaqassaaq.`,
    passwordTooLong: "Isissutissaq takivallaarpoq.",
    invalidEmail: "E-mail atorsinnaanngitsoq.",
    enterFirstName: "Atit allaguk.",
    enterLastName: "Naggatit allaguk.",
    loginCodeInvalid: "Kodi kukkuvoq imaluunniit atorunnaarpoq. Kodimik nutaamik qinnuteqarit.",
    loginLinkInvalid: "Isernissamut linki atorsinnaanngilaq, atorunnaarpoq imaluunniit atorneqareerpoq.",
    emailChangeCodeInvalid: "Kodi kukkuvoq imaluunniit atorunnaarpoq. Kodimik nutaamik qinnuteqarit.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "emailChangeNeedsCode", "emailChangeNeedsPassword", "identityBanned", "loginCodeInvalid",
    "mitidTakeoverOffer", "mitidUnderage", "mitidNoBirthdate", "mitidMoveCooldown",
  ],
});
