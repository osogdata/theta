import { isValidElement, type ReactNode } from "react";

import type { LoginError, SignedOutNotice } from "../../auth/AuthProvider";
import { defineMessages, klCase } from "../core";

/** The text of a value the screen hands over already wrapped (a bold `<Text>`). */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";
}

/** `klCase`'s ending alone, for such a wrapped value: the ending goes after the element (the web's `klEnding`). */
function klEnding(value: ReactNode, afterVowel: string, afterConsonant: string): string {
  const text = textOf(value);
  return klCase(text, afterVowel, afterConsonant).slice(text.length);
}

export default defineMessages({
  da: {
    email: "E-mail",
    password: "Adgangskode",
    forgotPassword: "Jeg har glemt min adgangskode",
    signingIn: "Logger ind...",
    signIn: "Log ind",
    privacyPolicy: "Privatlivspolitik",
    // THE FRONT DOOR (Figma "Theta — Opslagskort", App, 2026-11-27): the
    // welcome screen, its pitch (the web's, src next-app auth.tsx) and the cards.
    pitchHeadline: "Et demokratisk ejet,\nnon-profit alternativ til eksisterende sociale medier",
    pitchOwned:
      "Theta bygges af kooperativet Os & Data. Det hostes hos DTU Computerome i Danmark, finansieres af danske fonde og ejes demokratisk af danske civilsamfundsorganisationer.",
    pitchFeatures:
      "På Theta kan vi lave grupper og begivenheder og skrive sammen, ligesom på Facebook, Messenger, WhatsApp eller Signal.",
    pitchFeedback:
      "Vi er stadig i gang med at udvikle Theta og vil sætte pris på, at du fortæller os hvad der virker og ikke virker.",
    /** The slider's place, for a screen reader: "1 af 3". */
    pitchPoint: (n: number, of: number) => `${n} af ${of}`,
    createAccount: "Opret konto",
    /** The welcome's second button and the login card's way to the sign-up (Figma "Login screen tweaks", 2026-12-18), as the web's. */
    newHere: "Ny på Theta? Opret konto",
    /** Under "Få tilsendt engangskode" in "Jeg har glemt min adgangskode"'s drawer. */
    codeChoiceIntro: "Hvis du har en profil, kan vi sende dig en kode, du kan bruge til at logge ind med.",
    signInHeading: "Log ind på Theta",
    sendCode: "Få tilsendt engangskode",
    askCodeIntro: "Angiv din email, så sender vi en kode du kan bruge til at logge ind med.",
    continueLabel: "Fortsæt",
    enterCode: "Indtast kode",
    loginCodeSent: (email: ReactNode): ReactNode => (
      <>Hvis der findes en konto med den adresse, har vi sendt en mail til {email} med en seks-cifret kode.</>
    ),
    noMail: "Har du ikke modtaget en mail?",
    close: "Luk",
    back: "Tilbage",
    signupIntro: "Opret en konto for at komme med. Du vælger selv, hvilke grupper du vil være med i.",
    firstNames: "Fornavn(e)",
    lastNames: "Efternavn(e)",
    realNameHint: "Vi anbefaler at du bruger dit rigtige navn",
    newPasswordLabel: "Adgangskode (mindst 10 tegn)",
    passwordTooShort: "Adgangskoden skal være mindst 10 tegn.",
    creatingAccount: "Opretter konto...",
    /** The sign-up's required tick (the web's wording): Theta is for adults. */
    confirmedAdult: "Jeg er fyldt 18 år",
    privacyNote: (policy: (text: string) => ReactNode, terms: (text: string) => ReactNode): ReactNode => (
      <>Når du opretter en konto, accepterer du vores {terms("vilkår for brug")}, og vi behandler dine oplysninger som beskrevet i vores {policy("privatlivspolitik")}.</>
    ),
    signupCodeSent: (email: ReactNode): ReactNode => (
      <>Vi har sendt en mail til {email} med en seks-cifret kode. Skriv den her for at gøre din konto færdig.</>
    ),
    // Glemt adgangskode (the web's /login/forgot-password, in its words)
    resetHeading: "Nulstil adgangskode",
    resetIntro: "Indtast din e-mail, så sender vi et link til at nulstille din adgangskode.",
    sendResetLink: "Send nulstillingslink",
    resetSent:
      "Hvis der findes en konto med den oplysning, har vi sendt en e-mail med instruktioner til at nulstille din adgangskode.",
    goToLogin: "Gå til login",
    sending: "Sender...",
    checkEmail: "Tjek din mail",
    invitationHeld: "Du har fået en invitation. Log ind, så åbner den bagefter.",
    invitationNewcomer: "Ny på Theta? Opret din konto via invitationen",
    // A signed-out link to a group, a document, a post or an event (OSO-1257); a public one reads in the browser.
    publicLinkHeld: (kind: "group" | "document" | "post" | "event") =>
      ({
        group: "Du åbnede et link til en gruppe. Log ind, så åbner den bagefter.",
        document: "Du åbnede et link til et dokument. Log ind, så åbner det bagefter.",
        post: "Du åbnede et link til et opslag. Log ind, så åbner det bagefter.",
        event: "Du åbnede et link til en begivenhed. Log ind, så åbner den bagefter.",
      })[kind],
    readInBrowser: "Læs i browseren",
    sendAgain: "Send igen",
    changeEmail: "Brug en anden e-mail",
    codeResent: "Vi har sendt en ny mail.",
    // Open sign-up's "Send igen" (2026-12-08), the web's words.
    signupCodeResent: "Ny kode sendt. Koderne fra de tidligere mails virker også, indtil de udløber.",
    /** The seconds until "Send igen" can mail again. */
    resendIn: (seconds: number) => `(${seconds} s)`,
    signupCodeHelp: "Problemer med koden?",
    writeTo: (address: string) => `Skriv til ${address}`,
    noConnection: "Ingen forbindelse",
    serverUnreachable: "Theta kunne ikke nå serveren. Tjek dit netværk.",
    offlineShowingKept: "Ingen forbindelse — viser det sidst hentede",
    notSavedTitle: "Ikke gemt på telefonen",
    notSavedText: "Du er offline, og det her har appen ikke hentet før. Det kommer frem, når du er online igen.",
    offlineTitle: "Du er offline",
    offlineText: "Du ser det, appen sidst hentede. Nyt kommer frem, når du er online igen.",
    error: (e: LoginError): string =>
      ({
        invalidCredentials: "Login fejlede. Tjek e-mailadresse og adgangskode.",
        invalidCode: "Koden er forkert eller udløbet. Tjek koden og prøv igen. Har du fået flere mails, så brug koden fra den nyeste. Ellers bed om en ny kode, eller log ind med adgangskode.",
        rateLimited: "For mange forsøg. Vent et øjeblik og prøv igen.",
        offline: "Ingen forbindelse. Tjek dit netværk og prøv igen.",
        unknown: "Noget gik galt. Prøv igen.",
        // Open sign-up's code, why it was refused (2026-12-08): the web's words.
        signupCodeWrong: "Koden passer ikke. Tjek de 6 cifre, og prøv igen.",
        signupCodeExpired: "Koden virker ikke længere. Tryk 'Send igen' for at få en ny.",
        signupCodeTooManyTries: "For mange forkerte forsøg. Tryk 'Send igen' for at få en ny kode.",
        // Totrinsbekræftelse (OSO-2226): the server's words (backend messages/problems.ts).
        appUpdateRequired: "Opdater Theta-appen for at logge ind.",
        twoStepRequired: "Bekræft, at det er dig, med totrinsbekræftelse.",
      })[e],
    notice: (n: SignedOutNotice): string =>
      ({
        loggedOut: "Du er blevet logget ud. Log ind igen.",
        loginBroken: "Noget gik galt med login. Log ind igen.",
        accountDeleted: "Din konto er slettet.",
        linkRetired: "Dette link virker ikke længere. Log ind med en kode fra din e-mail i stedet.",
      })[n],
  },
  en: {
    email: "Email",
    password: "Password",
    forgotPassword: "I've forgotten my password",
    signingIn: "Signing in…",
    signIn: "Sign in",
    privacyPolicy: "Privacy policy",
    pitchHeadline: "A democratically owned,\nnon-profit alternative to today's social media",
    pitchOwned:
      "Theta is built by the cooperative Os & Data. It's hosted at DTU Computerome in Denmark, funded by Danish foundations and democratically owned by Danish civil society organisations.",
    pitchFeatures: "On Theta we can create groups and events and message each other, just like on Facebook, Messenger, WhatsApp or Signal.",
    pitchFeedback: "We're still building Theta and would love you to tell us what works and what doesn't.",
    pitchPoint: (n, of) => `${n} of ${of}`,
    createAccount: "Create account",
    newHere: "New to Theta? Create an account",
    codeChoiceIntro: "If you have an account, we can send you a code to sign in with.",
    signInHeading: "Sign in to Theta",
    sendCode: "Email me a one-time code",
    askCodeIntro: "Enter your email and we'll send you a code you can sign in with.",
    continueLabel: "Continue",
    enterCode: "Enter code",
    loginCodeSent: (email) => <>If there's an account with that address, we've sent an email to {email} with a six-digit code.</>,
    noMail: "Didn't get an email?",
    close: "Close",
    back: "Back",
    signupIntro: "Create an account to join in. You choose which groups you want to be part of.",
    firstNames: "First name(s)",
    lastNames: "Last name(s)",
    realNameHint: "We recommend using your real name",
    newPasswordLabel: "Password (at least 10 characters)",
    passwordTooShort: "The password must be at least 10 characters.",
    creatingAccount: "Creating account…",
    confirmedAdult: "I am 18 or older",
    privacyNote: (policy, terms) => <>When you create an account, you accept our {terms("terms of use")}, and we process your information as described in our {policy("privacy policy")}.</>,
    signupCodeSent: (email) => <>We've sent an email to {email} with a six-digit code. Enter it here to finish your account.</>,
    resetHeading: "Reset password",
    resetIntro: "Enter your email and we'll send you a link to reset your password.",
    sendResetLink: "Send reset link",
    resetSent: "If there's an account with that address, we've sent you an email with instructions for resetting your password.",
    goToLogin: "Go to sign in",
    sending: "Sending…",
    checkEmail: "Check your email",
    invitationHeld: "You have an invitation. Log in, and it opens afterwards.",
    invitationNewcomer: "New to Theta? Create your account through the invitation",
    publicLinkHeld: (kind) =>
      ({
        group: "You opened a link to a group. Log in, and it opens afterwards.",
        document: "You opened a link to a document. Log in, and it opens afterwards.",
        post: "You opened a link to a post. Log in, and it opens afterwards.",
        event: "You opened a link to an event. Log in, and it opens afterwards.",
      })[kind],
    readInBrowser: "Read in the browser",
    sendAgain: "Send again",
    changeEmail: "Use a different email",
    codeResent: "We've sent a new email.",
    signupCodeResent: "New code sent. The codes from the earlier emails also work until they expire.",
    resendIn: (seconds) => `(${seconds} s)`,
    signupCodeHelp: "Trouble with the code?",
    writeTo: (address) => `Write to ${address}`,
    noConnection: "No connection",
    serverUnreachable: "Theta couldn't reach the server. Check your network.",
    offlineShowingKept: "No connection — showing what was last loaded",
    notSavedTitle: "Not saved on this phone",
    notSavedText: "You're offline, and the app hasn't loaded this before. It will appear when you're back online.",
    offlineTitle: "You're offline",
    offlineText: "You're seeing what the app last loaded. New things appear when you're back online.",
    error: (e) =>
      ({
        invalidCredentials: "Sign-in failed. Check your email address and password.",
        invalidCode: "The code is wrong or has expired. Check the code and try again. If you got more than one email, use the code from the newest. Otherwise ask for a new code, or sign in with your password.",
        rateLimited: "Too many attempts. Wait a moment and try again.",
        offline: "No connection. Check your network and try again.",
        unknown: "Something went wrong. Try again.",
        signupCodeWrong: "That code doesn't match. Check the 6 digits and try again.",
        signupCodeExpired: "The code no longer works. Tap 'Send again' to get a new one.",
        signupCodeTooManyTries: "Too many wrong tries. Tap 'Send again' to get a new code.",
        appUpdateRequired: "Update the Theta app to sign in.",
        twoStepRequired: "Confirm it's you with two-step verification.",
      })[e],
    notice: (n) =>
      ({
        loggedOut: "You've been signed out. Sign in again.",
        loginBroken: "Something went wrong with sign-in. Sign in again.",
        accountDeleted: "Your account has been deleted.",
        linkRetired: "This link no longer works. Sign in with a code from your email instead.",
      })[n],
  },
  kl: {
    email: "E-mail",
    password: "Isissutissaq",
    forgotPassword: "Isissutissara puigorpara",
    signingIn: "Isertinneqarputit...",
    signIn: "Iserit",
    sending: "Nassiunneqarpoq...",
    checkEmail: "E-mailit takujuk",
    invitationHeld: "Qaaqqusaavutit. Iserit, taava kingorna ammassaaq.",
    invitationNewcomer: "Theta-mi nutaajuvit? Qaaqqusissut atorlugu kontomik pilersitsigit",
    publicLinkHeld: (kind) =>
      ({
        group: "Eqimattamut linki ammarpat. Iseruit ammassaaq.",
        document: "Allakkiamut linki ammarpat. Iseruit ammassaaq.",
        post: "Allagarsiussamut linki ammarpat. Iseruit ammassaaq.",
        event: "Pisussamut linki ammarpat. Iseruit ammassaaq.",
      })[kind],
    readInBrowser: "Browserimi atuaruk",
    sendAgain: "Nassiuteqqiguk",
    changeEmail: "E-mail alla atoruk",
    codeResent: "E-mailimik nutaamik nassiussaqarpugut.",
    // Unreviewed Greenlandic drafts (2026-12-08): klPending, so readers get the Danish.
    signupCodeResent: "Kodi nutaaq nassiunneqarpoq. Kodit e-mailini siusinnerusuni atorunnaarnissamik tungaanut atorsinnaapput.",
    resendIn: (seconds) => `(${seconds} s)`,
    signupCodeHelp: "Kodimut ajornartorsiorpit?",
    writeTo: (address) => `${address}-mut allagit`,
    privacyPolicy: "Namminermut paasissutissat pillugit politikki",
    pitchHeadline: "Tamat pigisaat, inuit attaveqatigiittarfiisa atuuttut saniatigut periarfissat iluanaarniutaanngitsut",
    pitchOwned: "Theta piginneqatigiinnit Os & Data-mit sananeqarpoq. DTU-mi Computerome-miippoq toqqorneqartarluni, danskit aningaasaateqarfiinit aningaasalersugaavoq danskitullu innuttaassusillit kattuffiinit peqatigiillutik pigisaraat.",
    pitchFeatures:
      "Theta-mi eqimattanik pisussanillu pilersitsisinnaavugut allaqatigiissinnaallutalu, soorlu Facebook-imi, Messenger-imi, WhatsApp-imi Signal-imiluunniit.",
    pitchFeedback: "Theta suli ineriartortipparput qujanassaqaarlu oqaluttuarisinnaasuugukkit suut iluatsinnersut suullu iluatsissimannginnersut.",
    pitchPoint: (n, of) => `${n} / ${of}`,
    createAccount: "Kontomik pilersitsigit",
    newHere: "Theta-mi nutaajuvit? Kontomik pilersitsigit",
    // Not translated yet (2026-12-18): the Danish, for the translator; shown in Danish meanwhile (klPending).
    codeChoiceIntro: "Hvis du har en profil, kan vi sende dig en kode, du kan bruge til at logge ind med.",
    signInHeading: "Theta-mut iserit",
    sendCode: "Kodimik ataasiartakkamik nassitigit",
    askCodeIntro: "E-mailit allaguk, taava kodimik isernermut atorsinnaasannik nassitsissaagut.",
    continueLabel: "Nangiguk",
    enterCode: "Kodi allaguk",
    loginCodeSent: (email) => <>Taanna kontoqarfiuppat e-mailimik nassitsiffissaq, kodimik arfinilinnik kisitsisitalimmik nassiussivugut uunga: {email}.</>,
    noMail: "E-mail tigusimanngiliuk?",
    close: "Matujuk",
    back: "Uterit",
    signupIntro: "Peqataaniaruit kontomik pilersitsigit. Eqimattat sorliit peqataaffigerusunnerlugit nammineq aalajangissavat.",
    firstNames: "Ateq (atit)",
    lastNames: "Naggat (naggatit)",
    realNameHint: "Atit ilumoortoq atoqqullugu kajumissaarpatsigit",
    newPasswordLabel: "Isissutissaq (minnerpaamik naqinnerit 10)",
    passwordTooShort: "Isissutissaq minnerpaamik naqinnernik 10-inik imaqassaaq.",
    creatingAccount: "Kontomik pilersitsisoqarpoq…",
    // A draft, not yet reviewed (klPending): readers see the Danish.
    confirmedAdult: "18-inik ukioqalereerpunga",
    privacyNote: (policy, terms) => <>Kontomik pilersitsiguit {terms("atugassaritaasut uagut aalajangersakkagut")} akuerissavatit, taava {policy("paasissutissat namminermut tunngasut")} pillugit politikkitsinni allassimasut malillugit ilinnut tunngasut suliarissavagut.</>,
    signupCodeSent: (email) => <>{email}{klEnding(email, "-mut", "-imut")} mailimik nassitsivugut kodimik arfinilimmik kisitsisitalimmik. Maana allaguk kontot naammassillugu suliarineqarniassammat.</>,
    resetHeading: "Isissutissaq peeruk",
    resetIntro: "E-mailit allaguk, taava isissutissappit nutarternissaanut linkimik nassitsissaagut.",
    sendResetLink: "Isissutissap nutarternissaanut linki nassiuguk.",
    resetSent: "Konto paasissutissamik imalik pigineqarpat isissutissat nutarterniarlugu ilitsersuummik e-mailikkut nassiussivugut.",
    goToLogin: "Iserfissamukarit",
    noConnection: "Attaveqanngilaq",
    serverUnreachable: "Theta serverimut attaveqarsinnaanngilaq. Internettimut attaveqarnerit misissoruk.",
    // Only the first half of the Danish ("no connection"), until a reviewer words "showing what was last loaded".
    // OSO-1068, from the glossary's words (docs/i18n/glossary-kl.md), not yet read by the reviewer.
    offlineShowingKept: "Attaveqanngilaq — toqqorneqarsimasut takutinneqarput",
    notSavedTitle: "Oqarasuaammi toqqorneqanngillat",
    notSavedText: "Attaveqanngilatit app-illu siornatigut aasimanngilaa. Attavinikkuit saqqummeqqissapput.",
    offlineTitle: "Attaveqanngilatit",
    offlineText: "Kingullermik aasat app-imi takusinnaavatit. Attavineqqikkuit nutaanik saqqummertoqassaaq.",
    error: (e) =>
      ({
        invalidCredentials: "Iserniarneq iluatsinngilaq. E-mailip allassimanera kodilu isissutissaq misissukkit.",
        invalidCode: "Kodi kukkuvoq atuukkunnaarsimalluniluunniit. Kodi misissoruk misileeqqillutillu. E-mailinik arlalinnik tigusaqarsimaguit kodi e-mailimi nutaanerpaamiittoq atoruk. Taamaanngippat kodi nutaaq qinnutigiuk imaluunniit kodi isissutissaq atorlugu iserit.",
        rateLimited: "Misiliinerit amerlavallaarput. Utaqqilaarit misileeqqillutillu.",
        offline: "Attaveqanngilaq. Attavitit misissukkit misileeqqillutillu.",
        unknown: "Ajutoorpoq. Misileeqqigit.",
        signupCodeWrong: "Kodi naleqqutinngilaq. Kisitsisit 6-it misissukkit misileeqqillutillu.",
        signupCodeExpired: "Kodi atorsinnaajunnaarpoq. Nutaamik pissarsiniaruit 'Nassiuteqqiguk' tooruk.",
        signupCodeTooManyTries: "Kukkusumik misiliivallaarputit. Kodi nutaaq pissarsiarniarlugu 'Nassiuteqqiguk' tooruk.",
        // Not written yet: `error` is pending, so the Danish shows.
        appUpdateRequired: "Update the Theta app to sign in.",
        twoStepRequired: "Confirm it's you with two-step verification.",
      })[e],
    notice: (n) =>
      ({
        loggedOut: "Anisinneqarputit. Iseqqigit.",
        loginBroken: "Iserniarneq iluatsinngilaq. Iseqqigit.",
        accountDeleted: "Kontot peerneqarpoq.",
        linkRetired: "Linki una atorsinnaajunnaarpoq. Taarsiullugu kodi e-mailikkut nassiunneqartoq atorlugu iserit.",
      })[n],
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "error", "confirmedAdult", "signupCodeResent", "signupCodeHelp", "writeTo",
    "askCodeIntro", "codeChoiceIntro",
  ],
});
