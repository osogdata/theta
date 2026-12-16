import { defineMessages, klCase, klNum } from "../lib/i18n.ts";

/**
 * The transactional mails (src/modules/mail/templates.ts). They are rendered
 * in the RECIPIENT's language: a mail built inside a request for somebody
 * else is wrapped in `withLocale(recipient.locale, …)` at the call site.
 *
 * A message that names a group takes the name already rendered, so the same
 * sentence serves the plain-text part (the raw name) and the HTML part
 * (`strong(name)`, escaped).
 */
/** "A og B", "A, B og C": a list of names in running text. */
const listIn = (word: string) => (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${word} ${names[names.length - 1]}`;

export default defineMessages({
  da: {
    htmlLang: "da",
    sentFromTheta: "Denne e-mail blev sendt fra Theta",
    changeEmailSettings: "Skift dine e-mailindstillinger",
    changeEmailSettingsText: (url: string) => `Skift dine e-mailindstillinger: ${url}`,
    buttonNotWorking: "Virker knappen ikke? Kopier dette link:",

    inviteSubject: (group: string) => `Du er inviteret til ${group}`,
    inviteHeading: "Du er inviteret!",
    inviteBody: (group: string) =>
      `Du er blevet inviteret til gruppen ${group}. Opret en konto for at blive medlem.`,
    inviteCta: "Opret konto",
    inviteExistingBody: (group: string) =>
      `Du er blevet inviteret til gruppen ${group}. Du har allerede en bruger på Theta med denne e-mailadresse, så du skal ikke oprette en ny — log ind som du plejer, og accepter eller afvis invitationen.`,
    inviteExistingCta: "Se invitation",
    /** OSO-1495: the parents accepting also joins. */
    inviteAlsoJoins: (groups: readonly string[]) => `Du bliver også medlem af ${listIn("og")(groups)}.`,

    linkActivationSubject: (group: string) => `Vælg en adgangskode og bliv medlem af ${group}`,
    linkActivationHeading: "Du mangler kun en adgangskode",
    linkActivationBody: (group: string) =>
      `Du er ved at blive medlem af gruppen ${group} på Theta. Vælg en adgangskode, så er du inde.`,
    linkActivationCta: "Vælg adgangskode",
    linkActivationFine: (hours: number) =>
      `Linket virker i ${hours} timer. Har du ikke selv oprettet en konto, kan du roligt ignorere denne e-mail.`,

    linkExistingSubject: (group: string) => `Bliv medlem af ${group}`,
    linkExistingHeading: "Du har allerede en konto",
    linkExistingBody: (group: string) =>
      `Nogen har brugt din e-mailadresse til at oprette en konto på Theta, men du har allerede en. Log ind og følg linket herunder for at blive medlem af ${group}.`,
    linkExistingCta: "Bliv medlem",
    linkExistingFine: "Var det ikke dig, behøver du ikke gøre noget — din konto er uændret.",

    /**
     * A group conversation's invite link (OSO-1713). `name` is `null` for a
     * conversation nobody has named; a set one arrives already rendered.
     */
    conversationLinkActivationSubject: (name: string | null) =>
      `Vælg en adgangskode og kom med i ${name ?? "en gruppesamtale"}`,
    conversationLinkActivationBody: (name: string | null) =>
      `Du er inviteret med i ${name === null ? "en gruppesamtale" : `samtalen ${name}`} på Theta. Vælg en adgangskode for at oprette din konto.`,
    conversationLinkExistingSubject: (name: string | null) => `Kom med i ${name ?? "en gruppesamtale"}`,
    conversationLinkExistingBody: (name: string | null) =>
      `Nogen har brugt din e-mailadresse til at oprette en konto på Theta, men du har allerede en. Log ind og følg linket herunder for at komme med i ${name === null ? "en gruppesamtale" : `samtalen ${name}`}.`,
    conversationLinkExistingCta: "Gå med i samtalen",
    conversationLinkExistingFine: "Var det ikke dig, behøver du ikke gøre noget. Din konto er uændret.",

    /** A member's personal invitation link (OSO-454): the inviter, not a group. */
    personalLinkActivationSubject: (inviter: string) => `${inviter} har inviteret dig til Theta`,
    personalLinkActivationBody: (inviter: string) =>
      `${inviter} har inviteret dig til Theta. Vælg en adgangskode, så er du inde.`,
    personalLinkExistingSubject: (inviter: string) => `${inviter} har inviteret dig til Theta`,
    personalLinkExistingBody: (inviter: string) =>
      `Nogen har brugt din e-mailadresse til at oprette en konto på Theta via en invitation fra ${inviter}, men du har allerede en. Log ind og følg linket herunder for at se de grupper, ${inviter} anbefaler.`,
    personalLinkExistingCta: "Se invitationen",
    /** The resend to an unfinished link signup: names no link, see `signUpThroughLink`. */
    linkResumeBody: "Du er ved at oprette en konto på Theta. Vælg en adgangskode, så er du inde.",

    activationSubject: "Aktivér din Theta-konto",
    activationHeading: "Aktivér din konto",
    activationBody: "Velkommen til Theta. Bekræft din e-mailadresse for at aktivere din konto.",
    activationCta: "Aktivér konto",

    resetSubject: "Nulstil din adgangskode",
    resetHeading: "Nulstil din adgangskode",
    resetBody: (hours: number) =>
      "Vi har modtaget en anmodning om at nulstille adgangskoden til din Theta-konto. " +
      `Linket virker i ${hours} timer og kan kun bruges én gang.`,
    resetCta: "Vælg ny adgangskode",
    resetFine:
      "Har du ikke bedt om det, kan du roligt ignorere denne e-mail. Din adgangskode er uændret.",

    loginSubject: "Log ind på Theta",
    loginHeading: "Log ind på Theta",
    loginBody: "Skriv koden på siden, hvor du logger ind:",
    loginLifetime: (minutes: number) => `Koden virker i ${minutes} minutter og kan kun bruges én gang.`,
    loginFine:
      "Har du ikke bedt om at logge ind, kan du roligt ignorere denne e-mail. Ingen kommer ind uden koden.",

    // Open sign-up (2026-11-27): the code that makes the account. The same
    // mail whether or not the address has one — there, the code signs it in.
    // The send time in the subject (2026-12-08): each mail its own, so a mail
    // client does not thread "Send igen"'s mails into one.
    signupCodeSubject: (hour: string, minute: string) => `Bekræft din e-mail til Theta (kl. ${hour}.${minute})`,
    signupCodeHeading: "Bekræft din e-mail",
    signupCodeBody: "Skriv koden i Theta, på siden hvor du opretter din konto:",
    // OSO-1741: people answered the mail with the code, thinking that confirmed it.
    signupCodeNoReply: "Du skal ikke svare på denne e-mail: skriv koden i Theta.",
    signupCodeLifetime: (minutes: number) => `Koden virker i ${minutes} minutter og kan kun bruges én gang.`,
    // 2026-12-08: what to do when it does not work, and where to get help.
    signupCodeTrouble:
      "Virker koden ikke? Gå tilbage til Theta, og tryk 'Send igen'. Har du fået flere mails, så brug koden fra den nyeste.",
    /** `address`: the support address, as text or as a link. */
    signupCodeHelp: (address: string) => `Brug for hjælp? Skriv til ${address}.`,
    signupCodeFine:
      "Har du ikke selv oprettet en konto på Theta, kan du roligt ignorere denne e-mail. Der bliver ikke oprettet nogen konto uden koden.",

    // An event sign-up from the anonymous form (OSO-785): a new account, or a
    // login link for an existing one. Only the reader of the inbox sees which.
    eventSignupSubject: (event: string) => `Bekræft din tilmelding til ${event}`,
    eventSignupHeading: "Bekræft din tilmelding",
    eventSignupNewBody: (event: string) =>
      `Tryk på knappen for at bekræfte din tilmelding til ${event}. Så opretter vi samtidig din konto på Theta, og du bliver logget ind.`,
    eventSignupExistingBody: (event: string) =>
      `Tryk på knappen for at bekræfte din tilmelding til ${event}. Du bliver logget ind på din Theta-konto.`,
    eventSignupCta: "Bekræft tilmelding",
    eventSignupNewFine: (hours: number) =>
      `Linket virker i ${hours} timer. Har du ikke selv tilmeldt dig, kan du roligt ignorere denne e-mail. Så sker der ingenting.`,
    eventSignupExistingFine: (minutes: number) =>
      `Linket virker i ${minutes} minutter og kan kun bruges én gang. Har du ikke selv tilmeldt dig, kan du roligt ignorere denne e-mail.`,

    // The launch page (OSO-1499, OSO-1554): the creator's code, typed back into
    // the page, and the link for another device. The same mail whether the
    // address has an account: only the code or the click decides.
    groupCreationSubject: (group: string) => `Bekræft din nye gruppe ${group}`,
    groupCreationHeading: "Bekræft din nye gruppe",
    groupCreationBody: (group: string) =>
      `Skriv koden på siden for at oprette ${group} på Theta. Du bliver logget ind, og har du ikke en konto i forvejen, opretter vi den samtidig.`,
    groupCreationCodeLifetime: (minutes: number) => `Koden virker i ${minutes} minutter.`,
    groupCreationOrLink: "Er du på en anden enhed? Så tryk på knappen i stedet.",
    /** The plain-text part has no button: the link stands where it would. */
    groupCreationOrLinkText: "Er du på en anden enhed? Så tryk på linket i stedet:",
    groupCreationCta: "Opret gruppen",
    groupCreationFine: (days: number) =>
      `Linket virker i ${days} dage. Koden og linket kan kun bruges én gang. Har du ikke selv udfyldt formularen, kan du roligt ignorere denne e-mail. Så sker der ingenting.`,

    emailChangeSubject: "Bekræft din nye e-mailadresse",
    emailChangeHeading: "Din bekræftelseskode",
    emailChangeBody: (minutes: number) =>
      "Skriv koden i Theta for at skifte din e-mailadresse til denne. " +
      `Den virker i ${minutes} minutter og kan kun bruges én gang.`,
    emailChangeFine:
      "Har du ikke bedt om det, kan du roligt ignorere denne e-mail. Intet ændres uden koden.",

    // Totrinsbekræftelse (OSO-2223, D9): one mail per change, sent at once.
    twoStepEnabledSubject: "Totrinsbekræftelse er slået til på din Theta-konto",
    twoStepEnabledBody:
      "Fra nu af beder Theta om et ekstra trin, når du logger ind. Gem dine reservekoder et sikkert sted.",
    twoStepDisabledSubject: "Totrinsbekræftelse er slået fra på din Theta-konto",
    twoStepDisabledBody: "Theta beder ikke længere om et ekstra trin, når du logger ind.",
    twoStepFactorAddedSubject: "Ny måde at bekræfte, at det er dig, på Theta",
    twoStepFactorAddedBody: (name) => `${name} kan nu bruges til totrinsbekræftelse på din Theta-konto.`,
    twoStepFactorRemovedSubject: "En måde at bekræfte, at det er dig, er fjernet på Theta",
    twoStepFactorRemovedBody: (name) =>
      `${name} kan ikke længere bruges til totrinsbekræftelse på din Theta-konto.`,
    twoStepRecoveryCodeUsedSubject: "En reservekode er brugt på din Theta-konto",
    twoStepRecoveryCodeUsedBody: (left) =>
      `Der er lige brugt en af dine reservekoder på din Theta-konto. Du har ${left} tilbage.`,
    twoStepNotYou: "Var det ikke dig, så skriv til support@theta.dk.",
    twoStepResetMitidSubject: "Totrinsbekræftelse er nulstillet med MitID på din Theta-konto",
    twoStepResetMitidBody:
      "Din godkendelsesapp og dine reservekoder er fjernet, og du er logget ud alle andre steder. " +
      "Du kan slå totrinsbekræftelse til igen under Indstillinger.",
    twoStepResetAdminSubject: "Theta har nulstillet totrinsbekræftelse på din Theta-konto",
    twoStepResetAdminBody:
      "Din godkendelsesapp og dine reservekoder er fjernet, og du er logget ud alle steder. " +
      "Log ind igen, og slå totrinsbekræftelse til igen under Indstillinger.",
    twoStepStaffResetSubject: (name: string) => `Totrinsbekræftelse er nulstillet for ${name}`,
    twoStepStaffResetBody: (name: string, byAdmin: boolean) =>
      `${name} er personale på Theta. Totrinsbekræftelse på kontoen er lige nulstillet ${byAdmin ? "af en administrator" : "med MitID"}. ` +
      "Kontoen kan ikke bruge personaleværktøjerne, før den er slået til igen.",
    twoStepStaffResetFine: "Ser det forkert ud, så se kontoens sikkerhedslog under Administration.",
    // OSO-1596: staff suspended the account. Reply-To is the shared inbox, where staff answer by hand.
    accountSuspendedSubject: "Din konto på Theta er suspenderet",
    accountSuspendedHeading: "Din konto er suspenderet",
    accountSuspendedBody:
      "Thetas team har suspenderet din konto. Du er logget ud overalt og kan ikke logge ind, " +
      "så længe suspenderingen varer. Det, du har skrevet, og dine grupper er ikke ændret.",
    accountSuspendedUntil: (until: string) => `Suspenderingen varer til ${until}.`,
    accountSuspendedUntilLifted: "Suspenderingen varer, til Thetas team ophæver den.",
    accountSuspendedReply: "Mener du, at det er en fejl, så svar på denne mail.",
    contentRemovedSubject: (isComment: boolean): string =>
      isComment ? "Theta har fjernet din kommentar" : "Theta har fjernet dit opslag",
    contentRemovedHeading: (isComment: boolean, removal: string) =>
      `${isComment ? "Din kommentar" : "Dit opslag"} er ${removal === "deleted" ? "slettet" : "skjult"}`,
    contentRemovedBody: (isComment: boolean, removal: string, group: string | null) =>
      `${isComment ? "En kommentar" : "Et opslag"}, du har skrevet${group ? ` i ${group}` : ""}, er blevet ` +
      `anmeldt til Theta som ulovligt indhold. Thetas team har set på det og har ` +
      `${removal === "deleted" ? "slettet" : "skjult"} det, så andre ikke kan se det.`,
    contentRemovedCategory: (category: string) => `Årsag: ${category}`,
    contentRemovedNote: (note: string) => `Note fra Theta: ${note}`,
    contentRemovedExcerpt: "Det fjernede indhold:",
    contentRemovedCta: "Se afgørelsen",
    contentRemovedReply:
      "Er det en fejl, så svar på denne mail. Vi fortæller aldrig, hvem der har anmeldt.",

    emailChangedSubject: "Din e-mailadresse på Theta er ændret",
    emailChangedHeading: "Din e-mailadresse er ændret",
    emailChangedBody:
      "Din Theta-konto bruger ikke længere denne e-mailadresse. Mails fra Theta går nu " +
      "til den nye adresse.",
    emailChangedNotYou: "Var det ikke dig, der skiftede adressen, så skriv til support@theta.dk.",

    /** A name change's mail, with its "Fortryd" link (drizzle/0200). Names arrive rendered. */
    nameChangedSubject: "Dit navn på Theta er ændret",
    nameChangedHeading: "Dit navn er ændret",
    nameChangedBody: (from: string, to: string) => `Dit navn på Theta er ændret fra ${from} til ${to}.`,
    nameChangedVerifiedOffBody: (to: string) => `Bekræftet navn er slået fra, og dit navn er nu ${to}.`,
    nameChangedNotYou:
      "Var det ikke dig? Så kan du fortryde ændringen. Så får du også dit navneskift tilbage.",
    nameChangedNotYouOff: "Var det ikke dig? Så kan du fortryde ændringen.",
    nameChangedCta: "Fortryd ændringen",
    nameChangedFine: "Linket virker i 30 dage, eller indtil du skifter navn igen.",

    staffDmReportSubject: "Ny anmeldelse af en besked til Theta",
    staffDmReportHeading: "En anmeldelse venter",
    staffDmReportBody:
      "Et medlem har anmeldt en besked fra en person, de ikke deler en gruppe med. Den slags anmeldelser kommer til Theta i stedet for til en gruppes administratorer.",
    staffDmReportCta: "Åbn anmeldelserne",
    staffDmReportFine: "Du får denne e-mail, fordi du er administrator på Theta.",

    verificationAnnouncementSubject: (date: string) =>
      `Fra ${date} skal du være verificeret for at deltage på Theta`,
    verificationAnnouncementHeading: "Verificering bliver et krav",
    verificationAnnouncementBody: (date: string) =>
      `Fra ${date} skal alle på Theta have bekræftet, hvem de er, for at kunne skrive opslag, ` +
      "kommentere, reagere, sende beskeder og blive medlem af grupper. Du kan stadig læse med uden.",
    // Once the date has passed (OSO-1577): the same mail, saying it is so now.
    verificationAnnouncementPassedSubject: "Nu skal du være verificeret for at deltage på Theta",
    verificationAnnouncementPassedHeading: "Verificering er nu et krav",
    verificationAnnouncementPassedBody: (date: string) =>
      `Siden ${date} skal alle på Theta have bekræftet, hvem de er, for at kunne skrive opslag, ` +
      "kommentere, reagere, sende beskeder og blive medlem af grupper. Du kan stadig læse med.",
    verificationAnnouncementPassedAdmins:
      "Administrerer du en gruppe? Indtil du er verificeret, kan du ikke godkende medlemmer, fjerne " +
      "indhold eller ændre gruppens indstillinger.",
    verificationAnnouncementHow: "Det tager under et minut med MitID.",
    verificationAnnouncementCta: "Verificer din bruger",
    verificationAnnouncementFallback:
      "Har du ikke MitID? Så kan du samme sted bede om et kort videomøde med os, hvor du viser " +
      "billedlegitimation med dit CPR-nummer. Også der gemmer vi kun en envejskode af nummeret, ikke " +
      "selve nummeret.",
    verificationAnnouncementAdmins: (date: string) =>
      `Administrerer du en gruppe? Fra ${date} kan du heller ikke godkende medlemmer, fjerne ` +
      "indhold eller ændre gruppens indstillinger, før du er verificeret.",
    verificationAnnouncementWhyTitle: "Hvorfor skal man verificere sig?",
    verificationAnnouncementWhy:
      "Theta skal være et sted, hvor der sidder en medborger i den anden ende. På andre platforme " +
      "er en stor del af profilerne falske, og de bliver brugt til at så splid, svindle og sprede " +
      "ekstremt indhold. Når hver konto hører til ét rigtigt menneske, bliver det meget sværere, og " +
      "den, der bliver udelukket, kan ikke bare oprette en ny konto.",
    verificationAnnouncementDataTitle: "Hvad gør vi med dine oplysninger?",
    verificationAnnouncementData:
      "Verificering betyder ikke, at vi ved, hvem du er. Vi ved bare, at du er nogen. Når du bruger " +
      "MitID, får vi ikke dit navn, din adresse eller dit CPR-nummer. Vi får kun et tilfældigt nummer, " +
      "der hører til dit MitID. Det nummer gemmer vi ikke. Vi laver det om til en envejskode og gemmer " +
      "kun koden.",
    verificationAnnouncementHash:
      "En envejskode (også kaldet envejskryptering eller hashing) er en regnemetode, der laver et " +
      "nummer om til en lang række tegn. Det samme nummer giver altid den samme kode, men man kan " +
      "ikke regne baglæns fra koden til nummeret. Vi bruger kun koden til én ting: Prøver nogen at " +
      "verificere en konto mere med det samme MitID, kan vi se, at koden findes i forvejen, og sige nej.",
    verificationAnnouncementMore: "Du kan læse det hele samme sted, som du verificerer dig.",
    verificationAnnouncementFine:
      "Du får denne e-mail, fordi din konto på Theta ikke er verificeret endnu.",

    thetaVerifiedSubject: "Du er nu verificeret af Theta",
    thetaVerifiedHeading: "Du er verificeret",
    thetaVerifiedBody:
      "Vi har bekræftet, hvem du er. Du kan nu skrive opslag, kommentere, reagere, sende beskeder " +
      "og blive medlem af grupper.",
    thetaVerifiedJoined: (groups: string) => `Du er nu medlem af: ${groups}.`,
    thetaVerifiedRequested: (groups: string) =>
      `Din anmodning om medlemskab er sendt til: ${groups}.`,
    thetaVerifiedCreated: (groups: string) => `Dit fællesskab er oprettet: ${groups}.`,
    thetaVerifiedCta: "Åbn Theta",

    accountCodeSubject: "Din kode fra Theta",
    accountCodeHeading: "Din kode fra Theta",
    accountCodeBody: "Brug koden for at bekræfte, at det er dig:",
    accountCodeLifetime: (minutes: number) =>
      `Koden virker i ${minutes} minutter og kan kun bruges én gang.`,
    accountCodeFine: "Har du ikke selv bedt om koden, så ignorer denne mail.",

    deletedSubject: "Din Theta-konto er slettet",
    deletedHeading: "Din konto er slettet",
    deletedBody:
      "Din Theta-konto er slettet. Dine opslag, kommentarer og beskeder er " +
      "erstattet af \"slettet\", og dine dokumenter, begivenheder og filer er " +
      "fjernet. Du kan ikke logge ind med kontoen igen.",
    deletedNotYou: "Var det ikke dig, der slettede kontoen, så skriv til support@theta.dk.",

    exportSubject: "Dine data er klar til download",
    exportHeading: "Dine data er klar",
    exportBody: (until: string) =>
      "Din eksport af dine data fra Theta er klar. Du henter den som en zip-fil " +
      `under Indstillinger → Privatliv, hvor du skal være logget ind. Den kan hentes indtil ${until}.`,
    exportCta: "Hent dine data",
    exportNotYou: "Har du ikke bestilt en eksport, så skriv til support@theta.dk.",

    replyIntro: (recipient: string, admin: string) =>
      `Hej ${recipient}, ${admin} har svaret på den feedback du sendte til Theta.`,
    replyNote: (address: string) =>
      `Du kan svare direkte på denne e-mail. Dit svar går til ${address}.`,
    replyOriginal: "Din oprindelige besked:",
    replyHeading: "Svar på din feedback",
    /** "Hej der": the greeting when the submitter gave no name. */
    replyNoName: "der",

    // OSO-2344 (drizzle/0217): an organisation vouches for an adult.
    vouchSubject: (organisation: string) => `${organisation} har inviteret dig til Theta`,
    vouchHeading: "Du er inviteret til Theta",
    vouchBody: (organisation: string, voucher: string | null) =>
      voucher
        ? `${voucher} fra ${organisation} har inviteret dig og bekræfter, hvem du er.`
        : `${organisation} har inviteret dig og bekræfter, hvem du er.`,
    vouchGroups: (groups: readonly string[]) => `Du bliver medlem af ${listIn("og")(groups)}.`,
    vouchScope:
      "Bekræftelsen gælder i de grupper, organisationen driver. Vil du skrive andre steder på Theta, kan du verificere dig med MitID.",
    vouchCta: "Se invitationen",
    vouchFine: (days: number) => `Linket virker i ${days} dage og kun én gang.`,
  },
  en: {
    htmlLang: "en",
    sentFromTheta: "This email was sent from Theta",
    changeEmailSettings: "Change your email settings",
    changeEmailSettingsText: (url) => `Change your email settings: ${url}`,
    buttonNotWorking: "Button not working? Copy this link:",

    inviteSubject: (group) => `You're invited to ${group}`,
    inviteHeading: "You're invited!",
    inviteBody: (group) =>
      `You've been invited to the group ${group}. Create an account to join.`,
    inviteCta: "Create account",
    inviteExistingBody: (group) =>
      `You've been invited to the group ${group}. You already have a Theta account with this email address, so there is no need to create a new one — log in as usual and accept or decline the invitation.`,
    inviteAlsoJoins: (groups) => `You will also become a member of ${listIn("and")(groups)}.`,
    inviteExistingCta: "View invitation",

    linkActivationSubject: (group) => `Choose a password and join ${group}`,
    linkActivationHeading: "All you need is a password",
    linkActivationBody: (group) =>
      `You're about to join the group ${group} on Theta. Choose a password and you're in.`,
    linkActivationCta: "Choose password",
    linkActivationFine: (hours) =>
      `The link works for ${hours} hours. If you didn't create an account yourself, you can safely ignore this email.`,

    linkExistingSubject: (group) => `Join ${group}`,
    linkExistingHeading: "You already have an account",
    linkExistingBody: (group) =>
      `Someone used your email address to create an account on Theta, but you already have one. Sign in and follow the link below to join ${group}.`,
    linkExistingCta: "Join",
    linkExistingFine: "If it wasn't you, you don't need to do anything — your account is unchanged.",

    conversationLinkActivationSubject: (name) =>
      `Choose a password and join ${name ?? "a group conversation"}`,
    conversationLinkActivationBody: (name) =>
      `You have been invited to join ${name === null ? "a group conversation" : `the conversation ${name}`} on Theta. Choose a password to create your account.`,
    conversationLinkExistingSubject: (name) => `Join ${name ?? "a group conversation"}`,
    conversationLinkExistingBody: (name) =>
      `Someone used your email address to create an account on Theta, but you already have one. Sign in and follow the link below to join ${name === null ? "a group conversation" : `the conversation ${name}`}.`,
    conversationLinkExistingCta: "Join the conversation",
    conversationLinkExistingFine: "If it wasn't you, you don't need to do anything. Your account is unchanged.",

    personalLinkActivationSubject: (inviter) => `${inviter} has invited you to Theta`,
    personalLinkActivationBody: (inviter) =>
      `${inviter} has invited you to Theta. Choose a password and you're in.`,
    personalLinkExistingSubject: (inviter) => `${inviter} has invited you to Theta`,
    personalLinkExistingBody: (inviter) =>
      `Someone used your email address to create an account on Theta through an invitation from ${inviter}, but you already have one. Sign in and follow the link below to see the groups ${inviter} recommends.`,
    personalLinkExistingCta: "See the invitation",
    linkResumeBody: "You're creating an account on Theta. Choose a password and you're in.",

    activationSubject: "Activate your Theta account",
    activationHeading: "Activate your account",
    activationBody: "Welcome to Theta. Confirm your email address to activate your account.",
    activationCta: "Activate account",

    resetSubject: "Reset your password",
    resetHeading: "Reset your password",
    resetBody: (hours) =>
      "We've received a request to reset the password for your Theta account. " +
      `The link works for ${hours} hours and can only be used once.`,
    resetCta: "Choose a new password",
    resetFine:
      "If you didn't ask for this, you can safely ignore this email. Your password is unchanged.",

    loginSubject: "Sign in to Theta",
    loginHeading: "Sign in to Theta",
    loginBody: "Enter the code on the page where you're signing in:",
    loginLifetime: (minutes) => `The code works for ${minutes} minutes and can only be used once.`,
    loginFine:
      "If you didn't ask to sign in, you can safely ignore this email. Nobody gets in without the code.",

    signupCodeSubject: (hour, minute) => `Confirm your email for Theta (at ${hour}:${minute})`,
    signupCodeHeading: "Confirm your email",
    signupCodeBody: "Enter the code in Theta, on the page where you're creating your account:",
    signupCodeNoReply: "There's no need to reply to this email: enter the code in Theta.",
    signupCodeLifetime: (minutes) => `The code works for ${minutes} minutes and can only be used once.`,
    signupCodeTrouble:
      "Code not working? Go back to Theta and tap 'Send again'. If you got more than one email, use the code from the newest.",
    signupCodeHelp: (address) => `Need help? Write to ${address}.`,
    signupCodeFine:
      "If you didn't create an account on Theta yourself, you can safely ignore this email. No account is created without the code.",

    eventSignupSubject: (event) => `Confirm your sign-up for ${event}`,
    eventSignupHeading: "Confirm your sign-up",
    eventSignupNewBody: (event) =>
      `Press the button to confirm your sign-up for ${event}. We'll create your Theta account at the same time and sign you in.`,
    eventSignupExistingBody: (event) =>
      `Press the button to confirm your sign-up for ${event}. You'll be signed in to your Theta account.`,
    eventSignupCta: "Confirm sign-up",
    eventSignupNewFine: (hours) =>
      `The link works for ${hours} hours. If you didn't sign up yourself, you can safely ignore this email. Nothing will happen.`,
    eventSignupExistingFine: (minutes) =>
      `The link works for ${minutes} minutes and can only be used once. If you didn't sign up yourself, you can safely ignore this email.`,

    groupCreationSubject: (group) => `Confirm your new group ${group}`,
    groupCreationHeading: "Confirm your new group",
    groupCreationBody: (group) =>
      `Enter the code on the page to create ${group} on Theta. You will be signed in, and if you do not have an account yet, we create it at the same time.`,
    groupCreationCodeLifetime: (minutes) => `The code works for ${minutes} minutes.`,
    groupCreationOrLink: "On another device? Press the button instead.",
    groupCreationOrLinkText: "On another device? Open the link instead:",
    groupCreationCta: "Create the group",
    groupCreationFine: (days) =>
      `The link works for ${days} days. The code and the link can be used once. If you did not fill in the form yourself, you can safely ignore this email. Nothing will happen.`,

    emailChangeSubject: "Confirm your new email address",
    emailChangeHeading: "Your confirmation code",
    emailChangeBody: (minutes) =>
      "Enter this code in Theta to change your email address to this one. " +
      `It works for ${minutes} minutes and can only be used once.`,
    emailChangeFine:
      "If you didn't ask for this, you can safely ignore this email. Nothing changes without the code.",

    twoStepEnabledSubject: "Two-step verification is on for your Theta account",
    twoStepEnabledBody:
      "From now on Theta asks for an extra step when you sign in. Keep your recovery codes somewhere safe.",
    twoStepDisabledSubject: "Two-step verification is off for your Theta account",
    twoStepDisabledBody: "Theta no longer asks for an extra step when you sign in.",
    twoStepFactorAddedSubject: "A new way to confirm it's you on Theta",
    twoStepFactorAddedBody: (name) => `${name} can now be used for two-step verification on your Theta account.`,
    twoStepFactorRemovedSubject: "A way to confirm it's you was removed on Theta",
    twoStepFactorRemovedBody: (name) =>
      `${name} can no longer be used for two-step verification on your Theta account.`,
    twoStepRecoveryCodeUsedSubject: "A recovery code was used on your Theta account",
    twoStepRecoveryCodeUsedBody: (left) =>
      `One of your recovery codes was just used on your Theta account. You have ${left} left.`,
    twoStepNotYou: "If this wasn't you, write to support@theta.dk.",
    twoStepResetMitidSubject: "Two-step verification was reset with MitID on your Theta account",
    twoStepResetMitidBody:
      "Your authenticator app and your recovery codes have been removed, and you have been signed out everywhere else. " +
      "You can turn two-step verification on again in Settings.",
    twoStepResetAdminSubject: "Theta has reset two-step verification on your Theta account",
    twoStepResetAdminBody:
      "Your authenticator app and your recovery codes have been removed, and you have been signed out everywhere. " +
      "Sign in again, and turn two-step verification on again in Settings.",
    twoStepStaffResetSubject: (name) => `Two-step verification was reset for ${name}`,
    twoStepStaffResetBody: (name, byAdmin) =>
      `${name} is Theta staff. Two-step verification on the account was just reset ${byAdmin ? "by an admin" : "with MitID"}. ` +
      "The account cannot use the staff tools until it is turned on again.",
    twoStepStaffResetFine: "If this looks wrong, see the account's security log under Administration.",
    accountSuspendedSubject: "Your account on Theta has been suspended",
    accountSuspendedHeading: "Your account has been suspended",
    accountSuspendedBody:
      "Theta's team has suspended your account. You have been signed out everywhere and cannot sign in " +
      "while the suspension lasts. What you have written and your groups are unchanged.",
    accountSuspendedUntil: (until) => `The suspension lasts until ${until}.`,
    accountSuspendedUntilLifted: "The suspension lasts until Theta's team lifts it.",
    accountSuspendedReply: "If you think this is a mistake, reply to this email.",
    contentRemovedSubject: (isComment) => (isComment ? "Theta has removed your comment" : "Theta has removed your post"),
    contentRemovedHeading: (isComment, removal) =>
      `${isComment ? "Your comment" : "Your post"} has been ${removal === "deleted" ? "deleted" : "hidden"}`,
    contentRemovedBody: (isComment, removal, group) =>
      `${isComment ? "A comment" : "A post"} you wrote${group ? ` in ${group}` : ""} was reported to Theta ` +
      `as illegal content. Theta's team has looked at it and has ${removal === "deleted" ? "deleted" : "hidden"} ` +
      `it, so others can't see it.`,
    contentRemovedCategory: (category) => `Reason: ${category}`,
    contentRemovedNote: (note) => `Note from Theta: ${note}`,
    contentRemovedExcerpt: "What was removed:",
    contentRemovedCta: "See the decision",
    contentRemovedReply: "If this is a mistake, reply to this email. We never say who reported it.",

    emailChangedSubject: "Your email address on Theta has changed",
    emailChangedHeading: "Your email address has changed",
    emailChangedBody:
      "Your Theta account no longer uses this email address. Email from Theta now goes " +
      "to the new address.",
    emailChangedNotYou: "If you didn't change the address, write to support@theta.dk.",

    nameChangedSubject: "Your name on Theta has changed",
    nameChangedHeading: "Your name has changed",
    nameChangedBody: (from, to) => `Your name on Theta has been changed from ${from} to ${to}.`,
    nameChangedVerifiedOffBody: (to) => `Confirmed name has been turned off, and your name is now ${to}.`,
    nameChangedNotYou:
      "Wasn't it you? Then you can undo the change. You also get your name change back.",
    nameChangedNotYouOff: "Wasn't it you? Then you can undo the change.",
    nameChangedCta: "Undo the change",
    nameChangedFine: "The link works for 30 days, or until you change your name again.",

    staffDmReportSubject: "New message report to Theta",
    staffDmReportHeading: "A report is waiting",
    staffDmReportBody:
      "A member has reported a message from someone they share no group with. Such reports come to Theta instead of to a group's admins.",
    staffDmReportCta: "Open the reports",
    staffDmReportFine: "You're getting this email because you're an administrator on Theta.",

    verificationAnnouncementSubject: (date) =>
      `From ${date} you need to be verified to take part on Theta`,
    verificationAnnouncementHeading: "Verification becomes a requirement",
    verificationAnnouncementBody: (date) =>
      `From ${date}, everyone on Theta needs to have confirmed who they are in order to post, ` +
      "comment, react, send messages and join groups. You can still read without it.",
    verificationAnnouncementPassedSubject: "You now need to be verified to take part on Theta",
    verificationAnnouncementPassedHeading: "Verification is now a requirement",
    verificationAnnouncementPassedBody: (date) =>
      `Since ${date}, everyone on Theta needs to have confirmed who they are in order to post, ` +
      "comment, react, send messages and join groups. You can still read along.",
    verificationAnnouncementPassedAdmins:
      "Do you administer a group? Until you are verified, you can't approve members, remove " +
      "content or change the group's settings.",
    verificationAnnouncementHow: "It takes less than a minute with MitID.",
    verificationAnnouncementCta: "Verify your account",
    verificationAnnouncementFallback:
      "Don't have MitID? Then, in the same place, you can ask for a short video meeting with us, where " +
      "you show photo ID carrying your CPR number. There too we keep only a one-way code of the " +
      "number, not the number itself.",
    verificationAnnouncementAdmins: (date) =>
      `Do you administer a group? From ${date} you also can't approve members, remove content ` +
      "or change the group's settings until you are verified.",
    verificationAnnouncementWhyTitle: "Why verify?",
    verificationAnnouncementWhy:
      "Theta should be a place where there is a fellow citizen at the other end. On other platforms " +
      "a large share of the profiles are fake, and they are used to sow division, commit fraud and " +
      "push extreme content. That is much harder when every account belongs to one real person, and " +
      "someone who is removed can't simply make a new account.",
    verificationAnnouncementDataTitle: "What do we do with your information?",
    verificationAnnouncementData:
      "Verifying doesn't mean we know who you are. We only know that you are somebody. When you use " +
      "MitID we don't get your name, your address or your CPR number. We only get a random number " +
      "that belongs to your MitID. We don't keep that number. We turn it into a one-way code and keep " +
      "only the code.",
    verificationAnnouncementHash:
      "A one-way code (also called one-way encryption, or hashing) is a calculation that turns a " +
      "number into a long row of characters. The same number always gives the same code, but nobody " +
      "can work backwards from the code to the number. We use the code for one thing only: if " +
      "somebody tries to verify another account with the same MitID, we can see that the code is " +
      "already there and say no.",
    verificationAnnouncementMore: "You can read all of it in the same place you verify.",
    verificationAnnouncementFine:
      "You're getting this email because your account on Theta isn't verified yet.",

    thetaVerifiedSubject: "You're now verified by Theta",
    thetaVerifiedHeading: "You're verified",
    thetaVerifiedBody:
      "We've confirmed who you are. You can now post, comment, react, send messages and join groups.",
    thetaVerifiedJoined: (groups) => `You're now a member of: ${groups}.`,
    thetaVerifiedRequested: (groups) => `Your request to join has been sent to: ${groups}.`,
    thetaVerifiedCreated: (groups) => `Your community has been created: ${groups}.`,
    thetaVerifiedCta: "Open Theta",

    accountCodeSubject: "Your code from Theta",
    accountCodeHeading: "Your code from Theta",
    accountCodeBody: "Use the code to confirm that it's you:",
    accountCodeLifetime: (minutes) =>
      `The code works for ${minutes} minutes and can only be used once.`,
    accountCodeFine: "If you didn't ask for the code yourself, ignore this email.",

    deletedSubject: "Your Theta account has been deleted",
    deletedHeading: "Your account has been deleted",
    deletedBody:
      "Your Theta account has been deleted. Your posts, comments and messages " +
      "have been replaced with \"deleted\", and your documents, events and files " +
      "have been removed. You can't sign in with the account again.",
    deletedNotYou: "If you didn't delete your account, write to support@theta.dk.",

    exportSubject: "Your data is ready to download",
    exportHeading: "Your data is ready",
    exportBody: (until) =>
      "Your data export from Theta is ready. Download it as a zip file from " +
      `Settings → Privacy (you'll need to be signed in). It's available until ${until}.`,
    exportCta: "Download your data",
    exportNotYou: "If you didn't request an export, write to support@theta.dk.",

    replyIntro: (recipient, admin) =>
      `Hi ${recipient}, ${admin} has replied to the feedback you sent to Theta.`,
    replyNote: (address) =>
      `You can reply directly to this email. Your reply goes to ${address}.`,
    replyOriginal: "Your original message:",
    replyHeading: "Reply to your feedback",
    replyNoName: "there",

    vouchSubject: (organisation) => `${organisation} has invited you to Theta`,
    vouchHeading: "You're invited to Theta",
    vouchBody: (organisation, voucher) =>
      voucher
        ? `${voucher} from ${organisation} has invited you and confirms who you are.`
        : `${organisation} has invited you and confirms who you are.`,
    vouchGroups: (groups) => `You will become a member of ${listIn("and")(groups)}.`,
    vouchScope:
      "The confirmation counts in the groups the organisation runs. To write elsewhere on Theta, you can verify with MitID.",
    vouchCta: "See the invitation",
    vouchFine: (days) => `The link works for ${days} days, and only once.`,
  },
  kl: {
    htmlLang: "kl",
    sentFromTheta: "E-mail una Theta-mit nassiunneqarpoq",
    changeEmailSettings: "E-mailinut inissiiffitit allanngortikkit",
    changeEmailSettingsText: (url) => `E-mailinut inissiiffitit allanngortikkit: ${url}`,
    buttonNotWorking: "Attataasaq atorsinnaanngila? Linki una assiliguk:",

    inviteSubject: (group) => `Uunga qaaqqusaavutit: ${group}`,
    inviteHeading: "Qaaqqusaavutit!",
    inviteBody: (group) =>
      `Eqimattamut uunga qaaqqusaavutit: ${group}. Ilaasortanngorniarlutit kontomik pilersitsigit.`,
    inviteCta: "Kontomik pilersitsigit",
    inviteExistingBody: (group) =>
      `${klCase(group, "-mi", "-imi")} eqimattamut qaaqqusaavutit. Thetami atuisoqareerpoq uuminnga e-mailimik atuisumik, taamaammat nutaamik pilersitsissanngilatit - pisarnittut iserit qaaqqusissullu akueralugu itigartilluguluunniit.`,
    inviteAlsoJoins: (groups) => `Aamma ${klCase(listIn("aamma")(groups), "-mut", "-imut")} ilaasortanngussaatit.`,
    inviteExistingCta: "Qaaqqusissut takuuk",

    linkActivationSubject: (group) => `Isissutissamik toqqaagit ilaasortanngorlutillu ${klCase(group, "-mi", "-imi")}`,
    linkActivationHeading: "Isissutissaq kisiat amigaataagaat",
    linkActivationBody: (group) =>
      `Theta-mi eqimattamut uunga ilaasortanngulerputit: ${group}. Isissutissamik toqqaagit, taava isissaatit.`,
    linkActivationCta: "Isissutissamik toqqaagit",
    linkActivationFine: (hours) =>
      `Linki nalunaaquttap akunnerini ${hours} atorsinnaavoq. Kontomik nammineq pilersitsisimanngikkuit e-mail una soqutigissanngilat.`,

    linkExistingSubject: (group) => `Ilaasortanngorit: ${group}`,
    linkExistingHeading: "Kontoqareerputit",
    linkExistingBody: (group) =>
      `Arlaata e-mailit atorlugu Theta-mi kontomik pilersitsiniarsimavoq, kontoqareerputilli. Iserlutit linki ataaniittoq maliguk ${klCase(group, "-milu", "-imilu")} ilaasortanngorlutit.`,
    linkExistingCta: "Ilaasortanngorit",
    linkExistingFine: "Illiunngiuguit iliuuseqartariaqanngilatit. Kontot allannguuteqanngilaq.",

    // Unreviewed Greenlandic drafts (OSO-1713, round 4): klPending, so readers get the Danish.
    // The name stays uninflected: the body receives it wrapped in <strong>.
    conversationLinkActivationSubject: (name) =>
      `Isissutissamik toqqaagit peqataalerlutillu: ${name ?? "eqimattami oqaloqatigiinneq"}`,
    conversationLinkActivationBody: (name) =>
      `Theta-mi ${name === null ? "eqimattami oqaloqatigiinnermut qaaqqusaavutit" : `oqaloqatigiinnermut uunga qaaqqusaavutit: ${name}`}. Kontot pilersinniarlugu isissutissamik toqqaagit.`,
    conversationLinkExistingSubject: (name) => `Peqataalerit: ${name ?? "eqimattami oqaloqatigiinneq"}`,
    conversationLinkExistingBody: (name) =>
      `Arlaata e-mailit atorlugu Theta-mi kontomik pilersitsiniarsimavoq, kontoqareerputilli. Iserlutit linki ataaniittoq maliguk ${name === null ? "eqimattami oqaloqatigiinnermut peqataalerniarlutit" : `oqaloqatigiinnermut uunga peqataalerniarlutit: ${name}`}.`,
    conversationLinkExistingCta: "Oqaloqatigiinnermut peqataagit",
    conversationLinkExistingFine: "Illiunngiuguit iliuuseqartariaqanngilatit. Kontot allannguuteqanngilaq.",

    // The name goes into a case ending only in the subject: the body receives
    // it wrapped in <strong>, where `klCase` would read the tag, not the name.
    personalLinkActivationSubject: (inviter) => `${klCase(inviter, "-p", "-ip")} Theta-mut qaaqquvaatit`,
    personalLinkActivationBody: () => "Theta-mut qaaqqusaavutit. Isissutissamik toqqaagit, taava isissaatit.",
    personalLinkExistingSubject: (inviter) => `${klCase(inviter, "-p", "-ip")} Theta-mut qaaqquvaatit`,
    personalLinkExistingBody: () =>
      "Arlaata e-mailit atorlugu Theta-mi kontomik pilersitsiniarsimavoq, kontoqareerputilli. Iserlutit linki ataaniittoq maliguk.",
    personalLinkExistingCta: "Qaaqqusissut takuuk",
    linkResumeBody: "Theta-mi kontomik pilersitsilerputit. Isissutissamik toqqaagit, taava isissaatit.",

    activationSubject: "Theta-mi kontot aallartiguk",
    activationHeading: "Kontot aallartiguk",
    activationBody: "Theta-mut tikilluarit. Kontot aallartinniarlugu e-mailit uppernarsaruk.",
    activationCta: "Konto aallartiguk",

    resetSubject: "Isissutissat atorunnaarsiguk",
    resetHeading: "Isissutissat atorunnaarsiguk",
    resetBody: (hours) =>
      "Theta-mi kontonnut isissutissap nutaanngortinnissaanik qinnuteqaammik pivugut. " +
      `Linki nalunaaquttap akunnerini ${hours}-ni atorsinnaavoq, ataasiaannarluni atugassaq.`,
    resetCta: "Isissutissamik nutaamik toqqaagit",
    resetFine:
      "Qinnuteqarsimanngikkuit e-mail una soqutigissanngilat. Isissutissat allanngunngilaq.",

    deletedSubject: "Theta-mi kontot peerneqarpoq",
    deletedHeading: "Kontot peerneqarpoq",
    deletedBody:
      "Theta-mi kontot peerneqarpoq. Allagarsiussatit, oqaaseqaatitit oqariartuutitillu " +
      "\"slettet\"-imik taarserneqarput, allagaatitit, pisussatullu nalunaarsukkatit filiutitillu " +
      "peerneqarput. Konto atorlugu iseqqissinnaanngilatit.",
    deletedNotYou: "Konto illit peersimanngikkukku support@theta.dk-mut allagit.",

    exportSubject: "Paasissutissaatitit aasinnaanngorpatit",
    exportHeading: "Paasissutissatitit piareerput",
    exportBody: (until) =>
      "Illit pillutit paasissutissat Thetamut nassiussatit piareerput. Zip-filitut Inissiiffiit → Namminermut paasissutissat " +
      `ataanni aassavatit, tassanilu isersimassaatit. ${until} tikillugu aallertoqarsinnaavoq.`,
    exportCta: "Paasissutissatitit aakkit",
    exportNotYou: "Paasissutissaatitit piniarsimanngikkukkit support@theta.dk-mut allagit.",

    replyIntro: (recipient, admin) =>
      `Aluu ${recipient}, ${klCase(admin, "-p", "-ip")} Thetamut isummersuutit akivaa.`,
    replyNote: (address) =>
      `E-mail una toqqaannartumik akisinnaavat. Akissutit ${klCase(address, "-mut", "-imut")} nassiunneqassaaq.`,
    replyOriginal: "Oqariartuutit siulleq:",
    replyHeading: "Isummersuutinnut akissut",
    replyNoName: "illit",
    loginSubject: "Theta-mut iserit",
    loginHeading: "Theta-mut iserit",
    // Unreviewed Greenlandic (2026-12-01, code-only login mail): built from the sign-up mail's lines.
    loginBody: "Iserfissanni quppernermi kodi allaguk:",
    loginLifetime: (minutes) => `Kodi ${klNum(minutes, "-mi", "-imi")} minuttini atuussinnaavoq ataasiaannartagaallunilu.`,
    loginFine:
      "Isernissamut qinnuteqarsimanngikkuit e-mail una soqutiginngiinnarsinnaavat. Kodeqanngitsut isersinnaanngillat.",

    // Unreviewed Greenlandic draft (2026-12-08): klPending shows the Danish.
    signupCodeSubject: (hour, minute) => `Theta-mut e-mailit uppernarsaruk (nal. ${hour}.${minute})`,
    signupCodeHeading: "E-mailit uppernarsaruk",
    signupCodeBody: "Theta-mi kontomik pilersitsiffinni quppernermi kodi allaguk:",
    // Unreviewed Greenlandic draft (OSO-1741, round 4): klPending shows the Danish.
    signupCodeNoReply: "E-mail una akissanngilat: kodi Theta-mi allaguk.",
    signupCodeLifetime: (minutes) => `Kodi ${klNum(minutes, "-mi", "-imi")} minuttini atuussinnaavoq ataasiaannartagaallunilu.`,
    // Unreviewed Greenlandic drafts (2026-12-08): klPending shows the Danish.
    signupCodeTrouble:
      "Kodi atorsinnaanngila? Theta-mut uterit 'Nassiuteqqiguk'-lu tooruk. E-mailinik arlalinnik tigusaqarsimaguit kodi e-mailimi nutaanerpaamiittoq atoruk.",
    signupCodeHelp: (address) => `Ikiorteqarusuppit? ${address}-mut allagit.`,
    signupCodeFine:
      "Theta-mi kontomik nammineq pilersitsisimanngikkuit e-mail una soqutiginngiinnarsinnaavat. Kodeqanngitsumik kontomik pilersitsisoqarsinnaanngilaq.",

    eventSignupSubject: (event) => `Nalunaarnerit ${klCase(event, "-mi", "-imi")} uppernarsaruk`,
    eventSignupHeading: "Nalunaarnerit uppernarsaruk",
    eventSignupNewBody: (event) =>
      `Pisussamut nalunaarnerit uppernarsarniarlugu ${klCase(event, "-mi", "-imi")} attataasaq tooruk. Taava Theta-mi kontot pilersinneqassaaq isertinneqassaatillu.`,
    eventSignupExistingBody: (event) =>
      `Pisussamut nalunaarnerit uppernarsarniarlugu attataasaq ${klCase(event, "-moortoq", "-imoortoq")} toorlugu uppernarsaagit. Thetami kontonnut isertitaassaatit.`,
    eventSignupCta: "Nalunaarneq uppernarsaruk",
    eventSignupNewFine: (hours) =>
      `Linki ${klNum(hours, "-mi", "-imi")} nalunaaquttap akunnerini atuutissaaq. Nammineq nalunaarsimanngikkuit e-maili unitsiinnassavat. Susoqarnavianngilaq.`,
    eventSignupExistingFine: (minutes) =>
      `Linki ${klNum(minutes, "-mi", "-imi")} minuttini atuuttarpoq ataasiaannartagaallunilu. Nammineerlutit nalunaarsimanngikkuit e-maili una unitsiinnariuk.`,

    // OSO-1499, drafted 2026-11-12, code lines OSO-1554; owed a review round.
    groupCreationSubject: (group) => `${klCase(group, "-mik", "-imik")} eqimattamik nutaamik pilersitsinerit uppernarsaruk`,
    groupCreationHeading: "Eqimattat nutaaq uppernarsaruk",
    groupCreationBody: (group) =>
      `Thetami eqimattamik uuminnga pilersitsiniarlutit kodi quppernermi allaguk: ${group}. Isissaatit kontoqanngikkuillu ilutigisaanik pilersitsissutissavatsigit.`,
    groupCreationCodeLifetime: (minutes) => `Kodi ${klNum(minutes, "-mi", "-imi")} minuttini atuuttarpoq.`,
    groupCreationOrLink: "Attaveqaat alla atorpiuk? Taava taarsiullugu attataasaq tooruk.",
    groupCreationOrLinkText: "Attaveqaat alla atorpiuk? Taava taarsiullugu linki tooruk:",
    groupCreationCta: "Eqimattaq pilersiguk",
    groupCreationFine: (days) =>
      `Linki ulluni ${days}-ni atorsinnaavoq. Kodi linkilu ataasiaannarlutik atugassaapput. Nammineq immersuisimanngikkuit e-mail una soqutiginngiinnarsinnaavat. Taava susoqassanngilaq.`,

    emailChangeSubject: "E-mailit nutaaq uppernarsaruk.",
    emailChangeHeading: "Kodit uppernarsaasussaq",
    emailChangeBody: (minutes) =>
      "E-mail-najukkat uunga taarserniarlugu kodi Theta-mi allaguk. " +
      `Minutsini ${minutes}-ni atorsinnaavoq, ataasiarlunilu kisimi atorneqarsinnaalluni.`,
    emailChangeFine:
      "Qinnuteqarsimanngikkuit e-mail una soqutiginnginnarsinnaavat. Kodi atorneqanngippat allannguuteqassanngilaq.",

    // English until translated: no guessed Greenlandic (klPending shows the Danish).
    twoStepEnabledSubject: "Two-step verification is on for your Theta account",
    twoStepEnabledBody:
      "From now on Theta asks for an extra step when you sign in. Keep your recovery codes somewhere safe.",
    twoStepDisabledSubject: "Two-step verification is off for your Theta account",
    twoStepDisabledBody: "Theta no longer asks for an extra step when you sign in.",
    twoStepFactorAddedSubject: "A new way to confirm it's you on Theta",
    twoStepFactorAddedBody: (name) => `${name} can now be used for two-step verification on your Theta account.`,
    twoStepFactorRemovedSubject: "A way to confirm it's you was removed on Theta",
    twoStepFactorRemovedBody: (name) =>
      `${name} can no longer be used for two-step verification on your Theta account.`,
    twoStepRecoveryCodeUsedSubject: "A recovery code was used on your Theta account",
    twoStepRecoveryCodeUsedBody: (left) =>
      `One of your recovery codes was just used on your Theta account. You have ${left} left.`,
    twoStepNotYou: "If this wasn't you, write to support@theta.dk.",
    twoStepResetMitidSubject: "Two-step verification was reset with MitID on your Theta account",
    twoStepResetMitidBody:
      "Your authenticator app and your recovery codes have been removed, and you have been signed out everywhere else. " +
      "You can turn two-step verification on again in Settings.",
    twoStepResetAdminSubject: "Theta has reset two-step verification on your Theta account",
    twoStepResetAdminBody:
      "Your authenticator app and your recovery codes have been removed, and you have been signed out everywhere. " +
      "Sign in again, and turn two-step verification on again in Settings.",
    twoStepStaffResetSubject: (name) => `Two-step verification was reset for ${name}`,
    twoStepStaffResetBody: (name, byAdmin) =>
      `${name} is Theta staff. Two-step verification on the account was just reset ${byAdmin ? "by an admin" : "with MitID"}. ` +
      "The account cannot use the staff tools until it is turned on again.",
    twoStepStaffResetFine: "If this looks wrong, see the account's security log under Administration.",
    // Not translated yet (OSO-1596): klPending, so readers get the Danish.
    accountSuspendedSubject: "Your account on Theta has been suspended",
    accountSuspendedHeading: "Your account has been suspended",
    accountSuspendedBody:
      "Theta's team has suspended your account. You have been signed out everywhere and cannot sign in " +
      "while the suspension lasts. What you have written and your groups are unchanged.",
    accountSuspendedUntil: (until) => `The suspension lasts until ${until}.`,
    accountSuspendedUntilLifted: "The suspension lasts until Theta's team lifts it.",
    accountSuspendedReply: "If you think this is a mistake, reply to this email.",
    contentRemovedSubject: (isComment) => (isComment ? "Theta-p oqaaseqaatit peerpaa" : "Theta-p allagarsiussat peerpaa"),
    contentRemovedHeading: (isComment, removal) =>
      `${isComment ? "Oqaaseqaatit" : "Allagarsiussat"} ${removal === "deleted" ? "peerneqarpoq" : "isertorneqarpoq"}`,
    contentRemovedBody: (isComment, removal, group) =>
      `${isComment ? "Oqaaseqaat" : "Allagarsiussaq"} ${group ? `${klCase(group, "-mi", "-imi")} ` : ""}allassimasat imarisami inatsisinik ` +
      `unioqqutitsinertut Theta-mut nalunaarutigineqarpoq. Theta-p sulisuisa misissoreerpaat ` +
      `${removal === "deleted" ? "peerlugulu" : "isertorlugulu"}, allanit takuneqarsinnaajunnaarlugu.`,
    contentRemovedCategory: (category) => `Peqqutaa: ${category}`,
    contentRemovedNote: (note) => `Theta-p oqaaseqaataa: ${note}`,
    contentRemovedExcerpt: "Peerneqartoq:",
    contentRemovedCta: "Aalajangiineq takuuk",
    contentRemovedReply: "Kukkunerusimappat e-mail una akiuk. Kia nalunaarutiginnissimanersoq oqaatigisanngisaannarparput.",

    emailChangedSubject: "E-mailit Thetap allanngortippaa.",
    emailChangedHeading: "E-mailit taarserneqarpoq.",
    emailChangedBody:
      "Thetami kontoppit emaili una atorunnaarpaa. Thetamit e-mailisiat " +
      "e-mailinnut nutaamut nassiunneqassapput.",
    emailChangedNotYou: "E-mailit illit allanngortissimanngikkukku support@theta.dk-mut allagit.",

    // Danish until the translator has a draft (klPending).
    nameChangedSubject: "Dit navn på Theta er ændret",
    nameChangedHeading: "Dit navn er ændret",
    nameChangedBody: (from, to) => `Dit navn på Theta er ændret fra ${from} til ${to}.`,
    nameChangedVerifiedOffBody: (to) => `Bekræftet navn er slået fra, og dit navn er nu ${to}.`,
    nameChangedNotYou:
      "Var det ikke dig? Så kan du fortryde ændringen. Så får du også dit navneskift tilbage.",
    nameChangedNotYouOff: "Var det ikke dig? Så kan du fortryde ændringen.",
    nameChangedCta: "Fortryd ændringen",
    nameChangedFine: "Linket virker i 30 dage, eller indtil du skifter navn igen.",

    staffDmReportSubject: "Theta-mut oqariartuummik nalunaarutiginninneq nutaaq",
    staffDmReportHeading: "Nalunaarutiginninneq utaqqivoq",
    staffDmReportBody: "Ilaasortamit nalunaarutigineqarpoq oqariartuut, inummit eqimattami peqatiginngisaanit nassiunneqarsimasoq. Nalunaarutiginninnerit taamaattut Thetamukartarput eqimattap aqutsisui taarserlugit.",
    staffDmReportCta: "Nalunaarutiginninnerit ammakkit",
    staffDmReportFine: "E-mail una pivat Theta-mi aqutsisuugavit.",

    // A first draft (2026-11-30) for the translator; Danish to readers until reviewed (klPending).
    verificationAnnouncementSubject: (date) =>
      `${klCase(date, "-mit", "-imit")} uppernarsarneqarsimasussaavutit Thetami peqataaniaruit`,
    verificationAnnouncementHeading: "Uppernarsaaneq piumasaqaataalissaaq",
    verificationAnnouncementBody: (date) =>
      `${klCase(date, "-mit", "-imit")} Thetami kinaaneri uppernarsarsimasussaapput tamarmik ilanngussamik, ` +
      "oqaaseqaammik, qisuariaammik oqariartuummillu allassagunik eqimattamilu ilaasortanngorlutik. Uppernarsarneqanngikkaluarlutit suli atuarsinnaavutit.",
    // Placeholders for the translator (OSO-1577): klPending, so readers get the Danish.
    verificationAnnouncementPassedSubject: "Theta-mi peqataaniaruit maanna uppernarsarneqarsimasariaqarputit",
    verificationAnnouncementPassedHeading: "Uppernarsaaneq maanna piumasaqaataavoq",
    verificationAnnouncementPassedBody: (date) =>
      `Ulloq ${date} aallarnerfigalugu Theta-mi kikkut tamarmik allagarsiussanik allanniarunik, oqaaseqarniarunik, ` +
      "qisuariarniarunik, oqariartuutinik nassiussiniarunik eqimattanulluunniit ilaasortanngorniarunik kinaassutsiminnik uppernarsaasimasariaqarput. Suli atuarsinnaavutit.",
    verificationAnnouncementPassedAdmins:
      "Eqimattamik aqutsisuuvit? Uppernarsarneqarnissavit tungaanut ilaasortanik akuersisinnaanngilatit, " +
      "imarisat peersinnaanngilatit eqimattallu inissiiffiinik allanngortitsisinnaanngilatit.",
    verificationAnnouncementHow: "MitID atorlugu minutti ataallugu sivisussuseqarpoq.",
    verificationAnnouncementCta: "Kinaassutsit MitID atorlugu uppernarsaruk",
    verificationAnnouncementFallback:
      "MitID-qanngilatit? Sumiiffinniit videokkut sivikitsumik naapikkumasinnaavatsigut takutillugulu " +
      "kinaassutsippit uppernarsaataa inuttut normortalik. Tassani aamma normup kodia utertinneqarsinnaanngitsoq kisiat toqqortarparput, " +
      "normutaviaanngitsoq.",
    verificationAnnouncementAdmins: (date) =>
      `Eqimattamik aqutsisuuvit? ${klCase(date, "-mit", "-imit")} ilaasortanik akuersisinnaanngilatit, peersisinnaanngilatit ` +
      "uppernarsarneqartinnallu imarisami eqimattamilu inissiiffissanik allanngortitsisinnaanak.",
    verificationAnnouncementWhyTitle: "Sooq uppernarsaaneq pisariaqarpa?",
    verificationAnnouncementWhy:
      "Theta tassaassaaq illuatungaani innuttaaqammik naapitsiffiusartussaq. Platformini allani " +
      "profilerpassuit salloqittaataapput, avissaartuutsitsiniarnermut, peqquserlunnermut imarisanillu ingasattajaartunik " +
      "siaruarterinermut atorneqartartut. Konto inuttaminut piviusumut ataatsimut atagaangat taamaaliornissaq ajornarnerujussuanngortarpoq " +
      "mattussaasorlu kontomik nutaamik pilersitsiinnarsinnaanngilaq.",
    verificationAnnouncementDataTitle: "Paasissutissat ilinnut tunngasut qanoq atortarpavut?",
    verificationAnnouncementData:
      "Uppernarsarneqarsimaneq isumaqanngilaq kinaanerit ilisimagipput. Nalunngiinnarparput peqataasutit. Atuiguit " +
      "MitID-mik atit, najukkat imaluunniit inuttut normut pissarsiarineq ajorparput. Normu nalaatsornikkut takkuttoq pisarparput " +
      "MitID-mut atasoq. Normu taanna toqqorneq ajorparput. Kodimut utertinneqarsinnaanngitsumut allanngortittarparput toqqorlugulu " +
      "kodi kisiat.",
    verificationAnnouncementHash:
      "Kodi utertinneqarsinnaanngitsoq (ilisarnarunnaarsagaq iml. hashing) kisitseriaasiuvoq " +
      "naqinnerit arlalippassuit atorlugit normumik allanngortitsisartoq. Normup taassuma kodi taanna tamatigut pilersittarpaa, " +
      "utimulli kodimit normumut kisinneqarsinnaanngitsoq. Kodi taamaallaat uunga atortarparput: MitID taannarpiaq atorlugu " +
      "konto uppernarsartinniarneqarpat takusinnaavarput kodi pigineqareersuusoq itigartitsillutalu.",
    verificationAnnouncementMore: "Tamaasa uppernarsaaffimmi atuarsinnaavatit.",
    verificationAnnouncementFine:
      "Emailimik pissarsivutit kontot Thetamit suli uppernarsarneqarsimanngimmat.",

    // A first draft (2026-11-30) for the translator; Danish to readers until reviewed (klPending).
    thetaVerifiedSubject: "Maanna Theta-mit uppernarsarneqarputit",
    thetaVerifiedHeading: "Uppernarsarneqarputit",
    thetaVerifiedBody:
      "Kinaanerit uppernarsarparput. Ilanngussassamik, oqaaseqaammik, qisuariaammik oqariartuutinillu maanna allassinnaavutit eqimattamut aamma ilaasortanngorsinnaavutit.",
    thetaVerifiedJoined: (groups) => `Maanna ukunani ilaasortaavutit: ${groups}.`,
    thetaVerifiedRequested: (groups) => `Ilaasortanngornissamut qinnuteqaatit uunga nassiunneqarpoq: ${groups}.`,
    thetaVerifiedCreated: (groups) => `${klCase(groups, "-mi", "-imi")} peqatigiinnerit pilersinneqarpoq.`,
    thetaVerifiedCta: "Theta ammaruk",

    accountCodeSubject: "Theta-mit kodit",
    accountCodeHeading: "Theta-mit kodit",
    accountCodeBody: "Kodi atorlugu illiunerit uppernarsaruk:",
    accountCodeLifetime: (minutes) =>
      `Kodi ${klNum(minutes, "-mi", "-imi")} minuttinik atuuttarpoq ataasiaannarlunilu atortagaalluni.`,
    accountCodeFine:
      "Nammineq kodimik qinnuteqarsimanngikkuit e-mail una soqutiginngiinnarsinnaavat.",
    // English until translated: no guessed Greenlandic (klPending shows the Danish).
    vouchSubject: (organisation) => `${organisation} has invited you to Theta`,
    vouchHeading: "You're invited to Theta",
    vouchBody: (organisation, voucher) =>
      voucher
        ? `${voucher} from ${organisation} has invited you and confirms who you are.`
        : `${organisation} has invited you and confirms who you are.`,
    vouchGroups: (groups) => `You will become a member of ${listIn("and")(groups)}.`,
    vouchScope:
      "The confirmation counts in the groups the organisation runs. To write elsewhere on Theta, you can verify with MitID.",
    vouchCta: "See the invitation",
    vouchFine: (days) => `The link works for ${days} days, and only once.`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "accountSuspendedBody", "accountSuspendedHeading", "accountSuspendedReply", "accountSuspendedSubject",
    "accountSuspendedUntil", "accountSuspendedUntilLifted",
    "conversationLinkActivationBody", "conversationLinkActivationSubject",
    "contentRemovedBody", "contentRemovedCategory", "contentRemovedCta", "contentRemovedExcerpt", "contentRemovedHeading", "contentRemovedNote", "contentRemovedReply", "contentRemovedSubject",
    "conversationLinkExistingBody", "conversationLinkExistingCta", "conversationLinkExistingFine",
    "conversationLinkExistingSubject", "loginBody", "loginFine",
    "twoStepDisabledBody", "twoStepDisabledSubject", "twoStepEnabledBody", "twoStepEnabledSubject",
    "twoStepFactorAddedBody", "twoStepFactorAddedSubject", "twoStepFactorRemovedBody",
    "twoStepFactorRemovedSubject", "twoStepNotYou", "twoStepRecoveryCodeUsedBody",
    "twoStepRecoveryCodeUsedSubject", "twoStepResetAdminBody", "twoStepResetAdminSubject",
    "twoStepResetMitidBody", "twoStepResetMitidSubject", "twoStepStaffResetBody", "twoStepStaffResetFine",
    "twoStepStaffResetSubject",
    "verificationAnnouncementPassedAdmins", "verificationAnnouncementPassedBody",
    "verificationAnnouncementPassedHeading", "verificationAnnouncementPassedSubject",
    "staffDmReportBody",
    "verificationAnnouncementHash",
    "verificationAnnouncementData",
    "verificationAnnouncementFallback",
    "groupCreationSubject",
    "groupCreationBody",
    "signupCodeNoReply",
    "signupCodeBody",
    "signupCodeSubject", "signupCodeTrouble", "signupCodeHelp",
    "nameChangedSubject", "nameChangedHeading", "nameChangedBody", "nameChangedVerifiedOffBody",
    "nameChangedNotYou", "nameChangedNotYouOff", "nameChangedCta", "nameChangedFine",
    "vouchSubject", "vouchHeading", "vouchBody", "vouchGroups", "vouchScope", "vouchCta", "vouchFine",
  ],
});
