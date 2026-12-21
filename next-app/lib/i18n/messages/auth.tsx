import { isValidElement, type ReactNode } from "react";
import { defineMessages, klCase } from "../core";

/** A link the page draws around the words a message hands it. */
type LinkFn = (text: string) => ReactNode;

/** The text of a value the page hands over already wrapped (`<strong>anna@eksempel.dk</strong>`). */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";
}

/** `klCase`'s ending alone, for such a wrapped value: the ending goes after the element. */
function klEnding(value: ReactNode, afterVowel: string, afterConsonant: string): string {
  const text = textOf(value);
  return klCase(text, afterVowel, afterConsonant).slice(text.length);
}

/**
 * Signing in, signing up, password reset and account activation:
 * `/login/*` and `/u/*`.
 */
export default defineMessages({
  da: {
    loading: "Indlæser...",
    email: "E-mail",
    password: "Adgangskode",
    showPassword: "Vis adgangskode",
    /** The eye, where one form has several password fields: which one it shows (OSO-1339). */
    showCurrentPassword: "Vis nuværende adgangskode",
    showNewPassword: "Vis ny adgangskode",
    showRepeatedPassword: "Vis gentaget adgangskode",
    privacyPolicy: "Privatlivspolitik",
    checkEmail: "Tjek din mail",
    rateLimited: "For mange forsøg. Vent et øjeblik og prøv igen.",
    somethingWentWrong: "Noget gik galt. Prøv igen.",
    passwordTooShort: "Adgangskoden skal være mindst 10 tegn.",

    // /login
    signInTitle: "Log ind",
    forgotPassword: "Jeg har glemt min adgangskode",
    invalidCredentials: "Login fejlede. Tjek e-mailadresse og adgangskode.",
    signingIn: "Logger ind...",
    signIn: "Log ind",

    // /login, the code from the mail (OSO-866)
    codeInvalid: "Koden er forkert eller udløbet. Bed om en ny kode.",
    sentAgain: "Vi har sendt en ny mail.",

    // /login, as drawn in Figma "Theta — Opslagskort" (Login, 2026-11-27)
    signInHeading: "Log ind på Theta",
    sendCode: "Få tilsendt engangskode",
    /** Under "Få tilsendt engangskode" in "Jeg har glemt min adgangskode"'s dialog (2026-12-18). */
    codeChoiceIntro: "Hvis du har en profil, kan vi sende dig en kode, du kan bruge til at logge ind med.",
    // The code asked for with no address typed: a step of its own (Figma "Get one time key").
    askCodeHeading: "Få tilsendt engangskode",
    askCodeIntro: "Angiv din email, så sender vi en kode du kan bruge til at logge ind med.",
    sendCodeButton: "Send engangskode",
    newHere: "Ny på Theta? Opret konto",
    codeSent: (email: ReactNode): ReactNode => (
      <>
        Hvis der findes en konto med den adresse, har vi sendt en mail til {email} med en seks-cifret kode.
      </>
    ),
    enterCode: "Indtast kode",
    continueWithCode: "Fortsæt",
    noMail: (again: LinkFn): ReactNode => (
      <>
        Har du ikke modtaget en mail? {again("Send igen")}
      </>
    ),
    back: "Tilbage",
    // The pitch beside the form (the grey half): what Theta is.
    pitchHeadline: (br: ReactNode): ReactNode => (
      <>
        Et demokratisk ejet,{br}non-profit alternativ til eksisterende sociale medier
      </>
    ),
    pitchIntro: "Lad os tilbageerobre vores digitale demokrati",
    pitchOwned:
      "Theta bygges af kooperativet Os & Data. Det hostes hos DTU Computerome i Danmark, finansieres af danske fonde og ejes demokratisk af danske civilsamfundsorganisationer.",
    pitchFeatures:
      "På Theta kan vi lave grupper og begivenheder og skrive sammen, ligesom på Facebook, Messenger, WhatsApp eller Signal.",
    pitchFeedback:
      "Vi er stadig i gang med at udvikle Theta og vil sætte pris på, at du fortæller os hvad der virker og ikke virker.",

    // /adgang/[token], where an old login mail's link lands (the mail is code-only since 2026-12-01)
    linkRetiredTitle: "Dette link virker ikke længere",
    linkRetiredIntro: "Log ind med en kode fra din e-mail i stedet.",

    // /login/forgot-password
    forgotPasswordTitle: "Glemt adgangskode",
    resetSent:
      "Hvis der findes en konto med den oplysning, har vi sendt en e-mail med instruktioner til at nulstille din adgangskode.",
    resetPasswordHeading: "Nulstil adgangskode",
    resetIntro: "Indtast din e-mail, så sender vi et link til at nulstille din adgangskode.",
    sending: "Sender...",
    sendResetLink: "Send nulstillingslink",

    // /login/opret-konto
    signUpTitle: "Opret konto",
    validatingInvite: "Validerer invitation...",
    invalidInviteHeading: "Ugyldig invitation",
    // Open sign-up (2026-11-27): a spent invitation no longer means a waiting list.
    invalidInvite: "Denne invitation er ugyldig eller allerede brugt. Du kan stadig oprette en konto uden den.",
    confirmationSent: (email: ReactNode): ReactNode => (
      <>
        Vi har sendt en bekræftelsesmail til {email}.
        Klik på linket for at aktivere din konto.
      </>
    ),
    createAccount: "Opret konto",
    signedInAsOtherHeading: "Du er logget ind som en anden",
    signedInAsOther: (invited: ReactNode, name: ReactNode): ReactNode => (
      <>
        Invitationen er til {invited}, men du er logget ind som {name}. Log ud for at oprette en konto til invitationen.
      </>
    ),
    logOutAndSignUp: "Log ud og opret konto",
    staySignedIn: "Bliv logget ind",
    ownInviteHeading: "Invitationen er til dig",
    ownInvite: "Du har allerede en konto med den adresse, invitationen er sendt til.",
    seeInvite: "Se invitationen",
    invitedTo: (group: ReactNode): ReactNode => (
      <>
        Du er inviteret til {group}. Opret en
        konto for at blive medlem.
      </>
    ),
    firstNames: "Fornavn(e)",
    lastNames: "Efternavn(e)",
    realNameHint: "Vi anbefaler at du bruger dit rigtige navn",
    // Open sign-up (2026-11-27, Figma "Create account"): no invitation needed here.
    openSignupIntro: "Opret en konto for at komme med. Du vælger selv, hvilke grupper du vil være med i.",
    signupCodeSent: (email: ReactNode): ReactNode => (
      <>
        Vi har sendt en mail til {email} med en seks-cifret kode. Skriv den her for at gøre din konto færdig.
      </>
    ),
    signupCodeInvalid: "Koden er forkert eller udløbet. Har du fået flere mails, så brug koden fra den nyeste. Ellers bed om en ny kode.",
    // Why the code was refused (2026-12-08): the 401's `fields[0].code`. Unknown or missing: `signupCodeInvalid`.
    signupCodeWrong: "Koden passer ikke. Tjek de 6 cifre, og prøv igen.",
    signupCodeExpired: "Koden virker ikke længere. Tryk 'Send igen' for at få en ny.",
    signupCodeTooManyTries: "For mange forkerte forsøg. Tryk 'Send igen' for at få en ny kode.",
    /** After "Send igen": the same window's earlier codes still work (backend signup-requests.ts). */
    signupNewCodeSent: "Ny kode sendt. Koderne fra de tidligere mails virker også, indtil de udløber.",
    /** "Send igen" waits a minute between mails: the seconds left, beside it (not read aloud). */
    resendIn: (seconds: number) => `(${seconds} s)`,
    /** "Send igen" after a reload: the password is never kept, so the form asks for it again. */
    signupPasswordAgain: "Skriv din adgangskode igen for at få en ny kode.",
    signupCodeHelp: (mail: LinkFn, address: string): ReactNode => (
      <>
        Problemer med koden? {mail(`Skriv til ${address}`)}
      </>
    ),
    creatingAccount: "Opretter konto...",
    /** OSO-1390: under every Opret konto (`SignupPrivacyNote`). Information, not a consent: no checkbox. */
    /** The terms of use link first, then the privacy policy (OSO-1390). */
    privacyNote: (policy: LinkFn, terms: LinkFn): ReactNode => (
      <>
        Når du opretter en konto, accepterer du vores {terms("vilkår for brug")}, og vi
        behandler dine oplysninger som beskrevet i vores {policy("privatlivspolitik")}.
      </>
    ),
    haveAccount: "Har du allerede en konto?",
    checkDetails: "Tjek de indtastede oplysninger.",
    emailTaken: "Der findes allerede en konto med denne e-mail.",
    couldNotCreate: "Kunne ikke oprette konto. Prøv igen.",

    // /login/opret-konto/[token]
    choosePassword: "Vælg en adgangskode",
    choosePasswordIntro: "Så er din konto klar, og du er inde i gruppen.",
    createAccountAgain: "Har du ikke en konto endnu, så opret den igen via invitationslinket.",
    newPasswordLabel: "Adgangskode (mindst 10 tegn)",
    oneMoment: "Et øjeblik...",
    join: "Bliv medlem",
    continue: "Fortsæt",
    // … when the link has run out or was used (OSO-1237)
    linkExpiredTitle: "Linket er udløbet",
    linkGoneTitle: "Linket er udløbet eller allerede brugt",
    linkExpiredIntro: "Linket virker ikke længere. Vi kan sende et nyt til samme e-mail.",
    sendNewLink: "Send et nyt link",
    newLinkSent: "Vi har sendt et nyt link. Tjek din mail, også spam. Linket virker i 48 timer.",
    alreadyHaveAccount: "Du har allerede en konto",
    alreadyHaveAccountIntro: "Log ind med din e-mail.",

    // /u/activate-account
    activateTitle: "Aktiver konto",
    invalidActivationLink: "Ugyldigt aktiveringslink.",
    linkGone: "Linket er udløbet eller allerede brugt.",
    couldNotActivate: "Kunne ikke aktivere kontoen. Prøv igen.",
    activating: "Aktiverer din konto...",
    pleaseWait: "Vent venligst.",
    activationFailed: "Aktivering fejlede",
    goToLogin: "Gå til login",

    // /u/password-reset
    passwordsDiffer: "Adgangskoderne er ikke ens.",
    invalidResetLink: "Ugyldigt nulstillingslink.",
    resetLinkGone: "Linket er udløbet eller allerede brugt. Bed om et nyt.",
    passwordRejected: "Adgangskoden opfylder ikke kravene.",
    couldNotReset: "Kunne ikke nulstille adgangskoden. Prøv igen.",
    passwordChanged: "Adgangskode ændret",
    passwordChangedIntro:
      "Din adgangskode er blevet nulstillet, og du er logget ind. Alle dine andre enheder er blevet logget ud.",
    continueToTheta: "Fortsæt til Theta",
    newPasswordHeading: "Ny adgangskode",
    newPasswordIntro: "Vælg en ny adgangskode til din konto.",
    newPassword: "Ny adgangskode",
    confirmPassword: "Bekræft adgangskode",
    resetting: "Nulstiller...",
  },
  en: {
    loading: "Loading…",
    email: "Email",
    password: "Password",
    privacyPolicy: "Privacy policy",
    showPassword: "Show password",
    showCurrentPassword: "Show current password",
    showNewPassword: "Show new password",
    showRepeatedPassword: "Show repeated password",
    checkEmail: "Check your email",
    rateLimited: "Too many attempts. Wait a moment and try again.",
    somethingWentWrong: "Something went wrong. Please try again.",
    passwordTooShort: "Your password must be at least 10 characters.",

    signInTitle: "Sign in",
    forgotPassword: "I've forgotten my password",
    invalidCredentials: "Sign-in failed. Check your email address and password.",
    signingIn: "Signing in…",
    signIn: "Sign in",

    codeInvalid: "The code is wrong or has expired. Ask for a new code.",
    sentAgain: "We've sent a new email.",

    signInHeading: "Sign in to Theta",
    sendCode: "Email me a one-time code",
    codeChoiceIntro: "If you have an account, we can send you a code to sign in with.",
    askCodeHeading: "Get a one-time code",
    askCodeIntro: "Enter your email and we'll send you a code you can sign in with.",
    sendCodeButton: "Send the code",
    newHere: "New to Theta? Create an account",
    codeSent: (email) => <>If there&apos;s an account with that address, we&apos;ve sent an email to {email} with a six-digit code.</>,
    enterCode: "Enter code",
    continueWithCode: "Continue",
    noMail: (again) => <>Didn&apos;t get an email? {again("Send again")}</>,
    back: "Back",
    pitchHeadline: (br) => <>A democratically owned,{br}non-profit alternative to today&apos;s social media</>,
    pitchIntro: "Let's reclaim our digital democracy",
    pitchOwned:
      "Theta is built by the cooperative Os & Data. It's hosted at DTU Computerome in Denmark, funded by Danish foundations and democratically owned by Danish civil society organisations.",
    pitchFeatures:
      "On Theta we can create groups and events and message each other, just like on Facebook, Messenger, WhatsApp or Signal.",
    pitchFeedback: "We're still building Theta and would love you to tell us what works and what doesn't.",

    linkRetiredTitle: "This link no longer works",
    linkRetiredIntro: "Sign in with a code from your email instead.",

    forgotPasswordTitle: "Forgot password",
    resetSent:
      "If there's an account with that address, we've sent you an email with instructions for resetting your password.",
    resetPasswordHeading: "Reset password",
    resetIntro: "Enter your email and we'll send you a link to reset your password.",
    sending: "Sending…",
    sendResetLink: "Send reset link",

    signUpTitle: "Create account",
    validatingInvite: "Checking your invitation…",
    invalidInviteHeading: "Invalid invitation",
    invalidInvite: "This invitation is invalid or has already been used. You can still create an account without it.",
    confirmationSent: (email) => (
      <>
        We&apos;ve sent a confirmation email to {email}.
        Click the link to activate your account.
      </>
    ),
    createAccount: "Create account",
    signedInAsOtherHeading: "You're signed in as someone else",
    signedInAsOther: (invited, name) => (
      <>
        The invitation is for {invited}, but you&apos;re signed in as {name}. Sign out to create an account for the invitation.
      </>
    ),
    logOutAndSignUp: "Sign out and create account",
    staySignedIn: "Stay signed in",
    ownInviteHeading: "The invitation is for you",
    ownInvite: "You already have an account with the address the invitation was sent to.",
    seeInvite: "See the invitation",
    invitedTo: (group) => (
      <>
        You&apos;ve been invited to {group}. Create an
        account to join.
      </>
    ),
    firstNames: "First name(s)",
    lastNames: "Last name(s)",
    realNameHint: "We recommend using your real name",
    openSignupIntro: "Create an account to join in. You choose which groups you want to be part of.",
    signupCodeSent: (email) => <>We&apos;ve sent an email to {email} with a six-digit code. Enter it here to finish your account.</>,
    signupCodeInvalid: "The code is wrong or has expired. If you got more than one email, use the code from the newest. Otherwise ask for a new one.",
    signupCodeWrong: "That code doesn't match. Check the 6 digits and try again.",
    signupCodeExpired: "The code no longer works. Press 'Send again' to get a new one.",
    signupCodeTooManyTries: "Too many wrong tries. Press 'Send again' to get a new code.",
    signupNewCodeSent: "New code sent. The codes from the earlier emails also work until they expire.",
    resendIn: (seconds) => `(${seconds} s)`,
    signupPasswordAgain: "Enter your password again to get a new code.",
    signupCodeHelp: (mail, address) => <>Trouble with the code? {mail(`Write to ${address}`)}</>,
    creatingAccount: "Creating account…",
    privacyNote: (policy, terms) => (
      <>
        When you create an account, you accept our {terms("terms of use")}, and we process
        your information as described in our {policy("privacy policy")}.
      </>
    ),
    haveAccount: "Already have an account?",
    checkDetails: "Check the details you entered.",
    emailTaken: "There's already an account with this email.",
    couldNotCreate: "Couldn't create the account. Please try again.",

    choosePassword: "Choose a password",
    choosePasswordIntro: "Then your account is ready and you're in the group.",
    createAccountAgain: "If you don't have an account yet, create it again through the invitation link.",
    newPasswordLabel: "Password (at least 10 characters)",
    oneMoment: "One moment…",
    join: "Join",
    continue: "Continue",
    linkExpiredTitle: "The link has expired",
    linkGoneTitle: "The link has expired or has already been used",
    linkExpiredIntro: "The link no longer works. We can send a new one to the same email.",
    sendNewLink: "Send a new link",
    newLinkSent: "We've sent a new link. Check your email, including spam. The link works for 48 hours.",
    alreadyHaveAccount: "You already have an account",
    alreadyHaveAccountIntro: "Sign in with your email.",

    activateTitle: "Activate account",
    invalidActivationLink: "Invalid activation link.",
    linkGone: "The link has expired or has already been used.",
    couldNotActivate: "Couldn't activate the account. Please try again.",
    activating: "Activating your account…",
    pleaseWait: "Please wait.",
    activationFailed: "Activation failed",
    goToLogin: "Go to sign in",

    passwordsDiffer: "The passwords don't match.",
    invalidResetLink: "Invalid reset link.",
    resetLinkGone: "The link has expired or has already been used. Ask for a new one.",
    passwordRejected: "The password doesn't meet the requirements.",
    couldNotReset: "Couldn't reset the password. Please try again.",
    passwordChanged: "Password changed",
    passwordChangedIntro:
      "Your password has been reset and you're signed in. All your other devices have been signed out.",
    continueToTheta: "Continue to Theta",
    newPasswordHeading: "New password",
    newPasswordIntro: "Choose a new password for your account.",
    newPassword: "New password",
    confirmPassword: "Confirm password",
    resetting: "Resetting…",
  },
  kl: {
    loading: "Utaqqilaarit…",
    email: "E-mail",
    password: "Isissutissaq",
    showPassword: "Isissutissaq takutiguk",
    showCurrentPassword: "Isissutissaq maanna atorneqartoq takutiguk",
    showNewPassword: "Isissutissaq nutaaq takutiguk",
    showRepeatedPassword: "Isissutissaq nutaaq uppernarsagaq takutiguk",
    privacyPolicy: "Namminermut paasissutissat pillugit politikki",
    checkEmail: "E-mailit misissoruk",
    rateLimited: "Misiliinerit amerlavallaarput. Utaqqilaarlutit misileeqqigit.",
    somethingWentWrong: "Ajutoorpoq. Misileeqqigit.",
    passwordTooShort: "Isissutissaq minnerpaamik naqinnernik 10-inik imaqassaaq.",

    signInTitle: "Iserit",
    forgotPassword: "Isissutissara puigorpara",
    invalidCredentials: "Isissut ajutoorpoq. E-mailip allassimanera isissutissarlu misissukkit.",
    signingIn: "Isertinneqarputit…",
    signIn: "Iserit",

    forgotPasswordTitle: "Isissutissaq puigorpiuk?",
    resetSent:
      "Konto paasissutissamik imalik pigineqarpat isissutissat nutarterniarlugu ilitsersuummik e-mailikkut nassiussivugut.",
    resetPasswordHeading: "Isissutissaq peeruk",
    resetIntro: "E-mailit allaguk, taava isissutissappit nutarternissaanut linkimik nassitsissaagut.",
    sending: "Nassiunneqarpoq…",
    sendResetLink: "Isissutissap nutarternissaanut linki nassiuguk.",

    signUpTitle: "Kontomik pilersitsigit",
    validatingInvite: "Qaaqqusissut misissorneqarpoq…",
    invalidInviteHeading: "Qaaqqusissut atorsinnaanngitsoq",
    invalidInvite: "Qaaqqusissut una atorsinnaanngilaq imaluunniit atorneqareerpoq. Taamaattoq qaaqqusissut atornagu kontomik pilersitsisinnaavutit.",
    confirmationSent: (email) => (
      <>
        Uppernarsaatitut e-mail uunga nassiupparput: {email}.
        Kontot aallartinniarlugu linki tooruk.
      </>
    ),
    createAccount: "Kontomik pilersitsigit",
    signedInAsOtherHeading: "Allatut ilisarnaateqarlutit isersimavutit",
    signedInAsOther: (invited, name) => (
      <>
        Qaaqqusissut {invited}{klEnding(invited, "-mukartuuvoq", "-imukartuuvoq")} illillu iserputit {name}{klEnding(name, "-tut", "-itut")}. Aneriarlutit qaaqqusissummut kontomik pilersitsissaatit.
      </>
    ),
    logOutAndSignUp: "Anigit kontomillu pilersitsillutit",
    staySignedIn: "Isersimaannarit",
    ownInviteHeading: "Qaaqqusissut ilinnut tunngavoq",
    ownInvite: "Kontoqareerputit qaaqqusissummik nassitiffigisannik.",
    seeInvite: "Qaaqqusissut takuuk",
    invitedTo: (group) => (
      <>
        Uunga qaaqqusaavutit: {group}. Ilaasortanngorniarlutit
        kontomik pilersitsigit.
      </>
    ),
    firstNames: "Ateq (atit)",
    lastNames: "Naggat (naggatit)",
    realNameHint: "Atit ilumoortoq atoqqullugu kajumissaarpatsigit",
    openSignupIntro: "Peqataaniaruit kontomik pilersitsigit. Eqimattat sorliit peqataaffigerusunnerlugit nammineq aalajangissavat.",
    signupCodeSent: (email) => (
      <>
        {email}{klEnding(email, "-mut", "-imut")} mailimik nassitsivugut kodimik arfinilimmik kisitsisitalimmik. Maana allaguk kontot naammassillugu suliarineqarniassammat.
      </>
    ),
    signupCodeInvalid: "Kodi kukkuvoq imaluunniit atorunnaarsimavoq. Mailinik arlalinnik tigusaqarsimaguit kodi nutaanerpaaq atussavat. Aamma kodimik nutaamik piniarsinnaavutit.",
    // Unreviewed Greenlandic drafts (2026-12-08): klPending, so readers get the Danish.
    signupCodeWrong: "Kodi naleqqutinngilaq. Kisitsisit 6-it misissukkit misileeqqillutillu.",
    signupCodeExpired: "Kodi atorsinnaajunnaarpoq. Nutaamik pissarsiniaruit 'Nassiuteqqiguk' tooruk.",
    signupCodeTooManyTries: "Kukkusumik misiliivallaarputit. Kodi nutaaq pissarsiarniarlugu 'Nassiuteqqiguk' tooruk.",
    signupNewCodeSent: "Kodi nutaaq nassiunneqarpoq. Kodit e-mailini siusinnerusuni atorunnaarnissamik tungaanut atorsinnaapput.",
    resendIn: (seconds) => `(${seconds} s)`,
    signupPasswordAgain: "Kodi nutaaq pissarsiarniarlugu isissutissat allaqqiguk.",
    signupCodeHelp: (mail, address) => <>Kodimut ajornartorsiorpit? {mail(`${address}-mut allagit`)}</>,
    creatingAccount: "Konto pilersinneqarpoq…",
    privacyNote: (policy, terms) => (
      <>
        Kontomik pilersitsiguit {terms("atugassaritaasut uagut aalajangersakkagut")} akuerissavatit,
        taava {policy("paasissutissat namminermut tunngasut")}
        {" "}pillugit politikkitsinni allassimasut malillugit ilinnut tunngasut suliarissavagut.
      </>
    ),
    haveAccount: "Kontoqareerpit?",
    checkDetails: "Paasissutissat allatatit misissukkit.",
    emailTaken: "E-mail una kontomut allamut atareerpoq.",
    couldNotCreate: "Konto pilersinneqarsinnaanngilaq. Misileeqqigit.",

    choosePassword: "Isissutissamik toqqaagit",
    choosePasswordIntro: "eqimattamilu ilaasortaavutit.",
    createAccountAgain: "Suli kontoqanngikkuit, linki qaaqqusissut atorlugu konto pilerseqqiuk.",
    newPasswordLabel: "Isissutissaq (minnerpaamik naqinnerit 10)",
    oneMoment: "Utaqqilaarit…",
    join: "Ilaasortanngorit",
    continue: "Nangiguk",
    linkExpiredTitle: "Linki atorunnaareerpoq",
    linkGoneTitle: "Linki atorunnaareerpoq imaluunniit atorneqareerpoq",
    linkExpiredIntro: "Linki atorsinnaajunnaarpoq. E-mailimut atorneqartumut nutaamik nassiussisinnaavugut.",
    sendNewLink: "Linkimik nutaamik nassiussigit",
    newLinkSent: "Linkimik nutaamik nassiussivugut. E-mailit misissoruk, aamma spam. Linki nalunaaquttap akunnerini 48-ni atorsinnaavoq.",
    alreadyHaveAccount: "Kontoqareerputit",
    alreadyHaveAccountIntro: "E-mailit atorlugu iserit.",

    activateTitle: "Konto aallartiguk",
    invalidActivationLink: "Aallartitsinissamut linki atorsinnaanngilaq.",
    linkGone: "Linki atorunnaareerpoq imaluunniit atorneqareerpoq.",
    couldNotActivate: "Konto aallartinneqarsinnaanngilaq. Misileeqqigit.",
    activating: "Kontot aallartiguk",
    pleaseWait: "Utaqqilaarit.",
    activationFailed: "Aallartitsineq ajutoorpoq",
    goToLogin: "Iserfissamukarit",

    passwordsDiffer: "Isissutissat assigiinngillat.",
    invalidResetLink: "Isissutissamut linki atorsinnaanngilaq.",
    resetLinkGone: "Linki atorunnaareerpoq imaluunniit atorneqareerpoq. Nutaamik qinnuteqarit.",
    passwordRejected: "Isissutissaq piumasaqaatinut naapertuutinngilaq.",
    couldNotReset: "Isissutissaq nutaanngortinneqarsinnaanngilaq. Misileeqqigit.",
    passwordChanged: "Isissutissaq allanngortinneqarpoq",
    passwordChangedIntro:
      "Isissutissat nutaanngortinneqarpoq, isersimavutillu. Attaveqaatit allat tamarmik anisinneqarput.",
    continueToTheta: "Theta-mut nangiguk",
    newPasswordHeading: "Isissutissaq nutaaq",
    newPasswordIntro: "Kontonnut isissutissamik nutaamik toqqaagit.",
    newPassword: "Isissutissaq nutaaq",
    confirmPassword: "Isissutissaq uppernarsaruk",
    resetting: "Nutaanngortinneqarpoq…",
    codeInvalid: "Kodi kukkuvoq imaluunniit atorunnaarsimalluni. Kodimik nutaamik qinnuteqarit.",
    sentAgain: "E-mailimik nutaamik nassiussaqarpugut.",
    // Unreviewed Greenlandic (2026-11-27, the login redesign): built from the
    // glossary (kodi, Nangiguk, Uterit, Kontomik pilersitsigit, eqimattat,
    // pisussat); the pitch lines are machine-assisted and want a reviewer.
    signInHeading: "Theta-mut iserit",
    sendCode: "Kodimik ataasiaannartakkamik nassitigit",
    // Not translated yet (2026-12-18): the Danish, for the translator; shown in Danish meanwhile (klPending).
    codeChoiceIntro: "Hvis du har en profil, kan vi sende dig en kode, du kan bruge til at logge ind med.",
    askCodeHeading: "Kodimik e-mailikkut nassiussititsigit",
    askCodeIntro: "E-mailit nalunaarutigiuk, taava kodimik isissutissannik nassissavatsigit.",
    sendCodeButton: "Kodimik ataasiaannartakkamik nassiussigit",
    newHere: "Theta-mi nutaajuvit? Kontomik pilersitsigit",
    codeSent: (email) => (
      <>
        Kontomut tassunga nassitsisinnaagutta e-mailimut {email}{klEnding(email, "-mut", "-imut")} kodimik arfinilinnik kisitsisitalimmik nassitsivugut.
      </>
    ),
    enterCode: "Kodi allaguk",
    continueWithCode: "Nangiguk",
    noMail: (again) => <>E-mail tigusimanngiliuk? {again("Nassiuteqqiguk")}</>,
    back: "Uterit",
    pitchHeadline: (br) => <>Inuit attaveqatigiittarfiisa atuuttut saniatigut periarfissaq{" "}{br}tamat pigisaat iluanaarniutaanngitsorlu</>,
    pitchIntro: "Oqartussaaqataanerup digitalimi atuunnissaa atuutilerseqqitsigu",
    pitchOwned: "Theta piginneqatigiinnit Os & Data-mit sananeqarpoq. DTU Computerome-mit ingerlanneqartarpoq, danskit aningaasaateqarfiinit aningaasalersorneqarpoq piginnittuuppullu oqartussaaqataallutik danskit innuttaasut kattuffii.",
    pitchFeatures:
      "Theta-mi eqimattanik pisussanillu pilersitsisinnaavugut allaqatigiissinnaallutalu, soorlu Facebook-imi, Messenger-imi, WhatsApp-imi Signal-imiluunniit.",
    pitchFeedback: "Theta suli ineriartortipparput iluarissaqaarpullu suut atorsinnaaneri suullu atorsinnaannginneri oqaluttuarisinnaasuugukkit.",
    // Unreviewed Greenlandic (2026-12-01, an old login mail's link).
    linkRetiredTitle: "Linki atorsinnaajunnaarpoq",
    linkRetiredIntro: "E-mailimiittoq kodi atorlugu iserit.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "signupCodeWrong", "signupCodeExpired", "signupCodeTooManyTries", "signupNewCodeSent",
    "signupPasswordAgain", "signupCodeHelp",
    "askCodeIntro", "codeChoiceIntro",
  ],
});
