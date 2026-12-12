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
    // Open sign-up's code refused (2026-12-08): why, as far as the requests tell it (`fields[0].code`).
    signupCodeWrong: "Koden passer ikke. Tjek de 6 cifre, og prøv igen.",
    signupCodeExpired: "Koden virker ikke længere. Tryk 'Send igen' for at få en ny.",
    signupCodeTooManyTries: "For mange forkerte forsøg. Tryk 'Send igen' for at få en ny kode.",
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
    mitidBoundElsewhere:
      "Dit MitID er allerede knyttet til en anden konto på Theta. Log ind på den konto i stedet. " +
      "Har du brug for at flytte det, så skriv til support@theta.dk.",
    mitidNotConfigured: "MitID er ikke sat op på denne installation.",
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
    signupCodeWrong: "That code doesn't match. Check the 6 digits and try again.",
    signupCodeExpired: "The code no longer works. Tap 'Send again' to get a new one.",
    signupCodeTooManyTries: "Too many wrong tries. Tap 'Send again' to get a new code.",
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
    mitidBoundElsewhere:
      "Your MitID is already linked to another account on Theta. Sign in to that account instead. " +
      "If you need to move it, write to support@theta.dk.",
    mitidNotConfigured: "MitID isn't set up on this installation.",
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
    mitidBoundElsewhere:
      "Dit MitID er allerede knyttet til en anden konto på Theta. Log ind på den konto i stedet. " +
      "Har du brug for at flytte det, så skriv til support@theta.dk.",
    mitidNotConfigured: "MitID uani aaqqissuunneqarsimanngilaq.",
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
    // Unreviewed Greenlandic drafts (2026-12-08): klPending, so readers get the Danish.
    signupCodeWrong: "Kodi naleqqutinngilaq. Kisitsisit 6-it misissukkit misileeqqillutillu.",
    signupCodeExpired: "Kodi atorsinnaajunnaarpoq. Nutaamik pissarsiniaruit 'Nassiuteqqiguk' tooruk.",
    signupCodeTooManyTries: "Kukkusumik misiliivallaarputit. Kodi nutaaq pissarsiarniarlugu 'Nassiuteqqiguk' tooruk.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "emailChangeNeedsCode", "emailChangeNeedsPassword", "identityBanned", "loginCodeInvalid",
    "mitidUnderage", "mitidNoBirthdate", "mitidBoundElsewhere",
    "signupCodeExpired", "signupCodeTooManyTries", "signupCodeWrong",
  ],
});
