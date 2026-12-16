import { defineMessages, klNum } from "../core";

/**
 * Signing up for a public event without an account (OSO-785): the form on the
 * event page, the confirmation page a mail links to (`/tilmelding/<token>`),
 * and the banner the event page shows once it is done. The name, address and
 * "check your mail" words are `auth`'s.
 */
export default defineMessages({
  da: {
    // The form
    formHeading: "Tilmeld dig",
    formIntro:
      "Du behøver ikke at have en bruger på Theta i forvejen. Når du har bekræftet din email er du både tilmeldt begivenheden og du har fået oprettet en Theta-bruger.",
    haveThetaUser: "Har du allerede en Theta-bruger?",
    submit: "Tilmeld",
    full: "Begivenheden er fuld",
    emailSent: (email: string) =>
      `Vi har sendt en e-mail til ${email}. Tryk på knappen i den for at bekræfte din tilmelding.`,
    resend: "Send igen",
    resent: "Sendt igen.",
    fixAddress: "Ret adressen",
    checkFields: "Tjek felterne og prøv igen.",
    closed: "Der er lukket for tilmelding.",
    /** The limit is per hour: "vent et øjeblik" would send them straight back into it. */
    rateLimited: "Der er kommet for mange tilmeldinger herfra. Prøv igen senere.",

    // /tilmelding/<token>
    confirmTitle: "Bekræft din tilmelding",
    confirmIntro: "Tryk på knappen for at bekræfte din tilmelding. Så er du også logget ind på Theta.",
    confirm: "Bekræft tilmelding",
    confirming: "Bekræfter…",
    linkGone: "Linket er udløbet eller allerede brugt. Du kan tilmelde dig igen på begivenhedens side.",
    /** The same, when the link carried no event to point back to. */
    linkGoneNoEvent: "Linket er udløbet eller allerede brugt. Har du allerede en konto, kan du logge ind.",
    closedSignedIn: "Der er lukket for tilmelding, så du er ikke skrevet op. Du er logget ind på Theta.",
    toEvent: "Gå til begivenheden",
    toFeed: "Gå til forsiden",

    // The banner on the event page
    signedUpWelcome: "Du er tilmeldt. Velkommen til Theta!",
    signedUp: "Du er tilmeldt",
    becameFull: "Begivenheden blev fuld, så du er skrevet op som interesseret",
    closedNotice: "Der er lukket for tilmelding, så du er ikke skrevet op.",
    welcome: "Velkommen til Theta.",
    getStarted: "Kom godt i gang",
    dismiss: "Luk",

    // The page of its own, /begivenheder/<id>/tilmeld
    organizedBy: (names: string) => `Arrangeret af ${names}`,
    seatsLeft: (n: number) => (n === 1 ? "1 plads tilbage" : `${n} pladser tilbage`),
    youAreInterested: "Du er skrevet op som interesseret",
    signUpInterested: "Skriv mig op som interesseret",
    signingUpAs: "Du er ved at tilmelde dig som",
    seeEvent: "Se begivenheden på Theta",
    notFound: "Begivenheden findes ikke, eller den er ikke offentlig.",
    poweredBy: "Tilmeldingen sker gennem Theta, hvor foreninger og fællesskaber mødes.",
    /** Only when the page's scripts never ran: an old browser, or JavaScript turned off. */
    browserCannot:
      "Kommer siden ikke frem? Så kan din browser ikke vise den. Prøv at åbne linket i en anden eller nyere browser, eller på din telefon.",
    // For the organizer, on the event page
    pageHeading: "Tilmeldingsside",
    pageHint: "En side kun med begivenheden og tilmeldingen, til at dele med folk, der ikke er på Theta.",
    sharePage: "Del tilmeldingssiden",
    openPage: "Åbn",
  },
  en: {
    formHeading: "Sign up",
    formIntro:
      "You don't need to have a Theta user already. Once you've confirmed your email, you're both signed up for the event and have a Theta user.",
    haveThetaUser: "Already a Theta user?",
    submit: "Sign up",
    full: "The event is full",
    emailSent: (email) =>
      `We've sent an email to ${email}. Press the button in it to confirm your sign-up.`,
    resend: "Send again",
    resent: "Sent again.",
    fixAddress: "Change the address",
    checkFields: "Check the fields and try again.",
    closed: "Sign-up is closed.",
    rateLimited: "Too many sign-ups have come from here. Please try again later.",

    confirmTitle: "Confirm your sign-up",
    confirmIntro: "Press the button to confirm your sign-up. You'll be signed in to Theta too.",
    confirm: "Confirm sign-up",
    confirming: "Confirming…",
    linkGone: "The link has expired or has already been used. You can sign up again on the event's page.",
    linkGoneNoEvent: "The link has expired or has already been used. If you already have an account, you can sign in.",
    closedSignedIn: "Sign-up is closed, so you haven't been added. You're signed in to Theta.",
    toEvent: "Go to the event",
    toFeed: "Go to the front page",

    signedUpWelcome: "You're signed up. Welcome to Theta!",
    signedUp: "You're signed up",
    becameFull: "The event filled up, so you're down as interested",
    closedNotice: "Sign-up is closed, so you haven't been added.",
    welcome: "Welcome to Theta.",
    getStarted: "Get started",
    dismiss: "Close",

    organizedBy: (names) => `Organised by ${names}`,
    seatsLeft: (n) => (n === 1 ? "1 place left" : `${n} places left`),
    youAreInterested: "You're down as interested",
    signUpInterested: "Put me down as interested",
    signingUpAs: "You're signing up as",
    seeEvent: "See the event on Theta",
    notFound: "The event doesn't exist, or it isn't public.",
    poweredBy: "Sign-up happens through Theta, where associations and communities meet.",
    browserCannot:
      "Is the page not showing? Then your browser can't display it. Try opening the link in another or newer browser, or on your phone.",
    pageHeading: "Sign-up page",
    pageHint: "A page with just the event and the sign-up, to share with people who aren't on Theta.",
    sharePage: "Share the sign-up page",
    openPage: "Open",
  },
  kl: {
    formHeading: "Nalunaarit",
    formIntro:
      "Theta-mi kontoqareertariaqanngilatit. E-mailit uppernarsarukku pisussamut nalunaarsimassaatit Theta-milu kontoqalissallutit.",
    haveThetaUser: "Theta-mi kontoqareerpit?",
    submit: "Nalunaarit",
    full: "Pisussami inissat tamarmik atorneqareerput",
    emailSent: (email) =>
      `E-mail uunga nassiupparput: ${email}. Nalunaarnerit uppernarsarniarlugu attataasaq tassaniittoq tooruk.`,
    resend: "Nassiuteqqiguk",
    resent: "Nassiuteqqinneqarpoq.",
    fixAddress: "E-mailerfissaq iluarsiuk",
    checkFields: "Allassimasut takoriarlugit misileeqqigit.",
    closed: "Nalunaartussanut matuvoq.",
    rateLimited: "Maangaanniit nalunaarnerit amerlavallaarput. Kingusinnerusukkut misileeqqigit.",

    confirmTitle: "Nalunaarnerit uppernarsaruk",
    confirmIntro: "Nalunaarnerit uppernarsarniarlugu attataasaq tooruk. Taava aamma Theta-mut isissaatit.",
    confirm: "Nalunaarneq uppernarsaruk",
    confirming: "Uppernarsarneqarpoq…",
    linkGone: "Linki atorunnaarpoq imaluunniit atorneqareerpoq. Pisussap quppernerani nalunaaqqissinnaavutit.",
    linkGoneNoEvent: "Linki atorunnaarpoq imaluunniit atorneqareerpoq. Kontoqareeruit isersinnaavutit.",
    closedSignedIn: "Nalunaartussanut matuvoq, taamaammat allatsinngilatit. Thetami isersimavutit.",
    toEvent: "Pisussamukarit",
    toFeed: "Saqqaanukarit",

    signedUpWelcome: "Nalunaarsimavutit. Theta-mut tikilluarit!",
    signedUp: "Nalunaarsimavutit",
    becameFull: "Pisussami inissat tamakkerput, taamaattumik soqutiginnittutut nalunaarsorneqarputit",
    closedNotice: "Nalunaartussanut matuvoq, taamaammat allatsissinnaanngilatit.",
    welcome: "Theta-mut tikilluarit.",
    getStarted: "Aallartigit",
    dismiss: "Matujuk",

    organizedBy: (names) => `Aaqqissuussisoq: ${names}`,
    seatsLeft: (n) => `${klNum(n, "-t", "-it")} inissat nunngutaat`,
    youAreInterested: "Soqutiginnittutut nalunaarsorneqarputit",
    signUpInterested: "Soqutiginnittutut nalunaarsoringa",
    signingUpAs: "Ateq una atorlugu nalunaarniarputit:",
    seeEvent: "Pisussaq Theta-mi takuuk",
    notFound: "Pisussaq peqanngilaq, imaluunniit tamanut ammasuunngilaq.",
    poweredBy: "Nalunaarneq Theta aqqutigalugu pivoq, tassani peqatigiiffiit peqatigiinnerillu naapittarput.",
    browserCannot:
      "Qupperneq takussaanngila? Taava browserippit takutissinnaasimanngilaa. Browseri allat nutaanerluunniit atorlugu linki ammaruk imaluunniit oqarasuaatit atorlugu.",
    pageHeading: "Nalunaarfissaq",
    pageHint: "Qupperneq pisussamik nalunaarnermillu taamaallaat imalik, Theta-miinngitsunut siammarniarlugu.",
    sharePage: "Nalunaarfissaq siammarteruk",
    openPage: "Ammaruk",
  },
});
