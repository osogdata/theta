import { defineMessages, klCase } from "../core";

/** `/admin`: the site admin's dashboard. The feedback inbox is `adminFeedback`. */
export default defineMessages({
  da: {
    title: "Admin Dashboard",
    heading: "Dashboard",
    sectionHeading: "Administration",
    navDashboard: "Dashboard",
    navFeedbackLog: "Feedback log",
    navExperiments: "Eksperimenter",
    navReports: "Anmeldelser",
    waiting: (n: number) => `${n} venter`,
    reportsPageTitle: "Anmeldelser – Admin",
    reportsIntro: "Beskeder anmeldt af medlemmer, der ikke deler en gruppe med afsenderen.",
    strangersRevoked: "Må ikke skrive til fremmede",
    strangersRevokedHint: (name: string) =>
      `Slået til kan ${name} kun starte samtaler med folk, de deler en gruppe med.`,
    strangersRevokedFailed: "Det kunne ikke gemmes. Prøv igen.",
    strangersRevokedToggle: (on: boolean) => `Må ikke skrive til fremmede: ${on ? "Slå fra" : "Slå til"}`,
    experimentsPageTitle: "Eksperimenter – Admin",
    noAccess: "Ingen adgang",

    users: "Brugere",
    groups: "Grupper",
    posts: "Opslag",
    comments: "Kommentarer",
    events: "Begivenheder",
    memberships: "Medlemskaber",

    activity: "Aktivitet",
    lastDays: (days: number) => `Seneste ${days} dage`,
    newUsers: "Nye brugere",

    unknownUser: "Ukendt bruger",
    noData: "Ingen data",
    mostActiveGroups: "Mest aktive grupper",
    members: (n: number) => `${n} medlemmer`,
    groupPosts: (n: number) => `${n} opslag`,
    newGroups: "Nye grupper",

    experimentsTitle: "Eksperimenter pr. gruppe",
    experimentsIntro:
      "Slå en funktion under udvikling til for én gruppe ad gangen. Alt er slået fra som udgangspunkt.",
    groupRefLabel: "Gruppe (id eller slug)",
    groupRefPlaceholder: "fx 47670 eller min-gruppe",
    lookUp: "Slå op",
    loading: "Henter…",
    noSuchGroup: "Ingen gruppe med det id eller slug.",
    groupBots: "Gruppebots",
    groupBotsIntro:
      "Giver gruppens administrator adgang til at oprette en bot. Slår den fra, forsvinder bot-siden igen — botten og dens persona slettes ikke.",
    messengerImport: "Messenger-import",
    messengerImportIntro:
      "Lader gruppens administratorer hente en gruppechat fra Facebook Messenger ind i gruppens chat — én gang, mens chatten er tom. Slår den fra, forsvinder import-siden; chatten og det importerede bliver.",
    bobFeature: "Bob",
    bobFeatureIntro:
      "En lille fetaost, der bor nederst på gruppens kort. Slår den til, får gruppens administratorer en kontakt under Indstillinger; Bob viser sig først, når de tænder for ham.",
    turnOff: "Slå fra",
    turnOn: "Slå til",

    userExperimentsTitle: "Personer",
    userExperimentsIntro:
      "Slå én person op: hvem der inviterede dem, deres invitationslinks, og adgang til funktioner under udvikling, som de ser under Indstillinger → Eksperimentelt og selv slår til.",
    userRefLabel: "Person (e-mail eller id)",
    userRefPlaceholder: "fx navn@eksempel.dk eller 4711",
    noSuchUser: "Ingen person med den e-mail eller det id.",
    channelsFeature: "Kanal-visning",
    channelsFeatureIntro:
      "Grupperne som kanaler i en liste i venstre side, som i Slack, i stedet for det fælles feed. Kun på hjemmesiden.",
    newsFeature: "Nyheder-fanen",
    newsFeatureIntro:
      "En Nyheder-fane ved siden af personens feed, med lokale og landsdækkende nyheder, hvis de selv slår den til.",
    grant: "Giv adgang",
    revoke: "Fjern adgang",
    // OSO-454: the person's personal invitation links.
    experimentsHeading: "Eksperimenter",
    invitesHeading: "Invitationer",
    invitedBy: (name: string) => `Inviteret af ${name}`,
    notInvited: "Kom ikke via et personligt invitationslink",
    invitedCount: (n: number) => `Har inviteret ${n}`,
    canInvite: "Kan invitere",
    canInviteToggle: (on: boolean) => `Kan invitere: ${on ? "Slå fra" : "Slå til"}`,
    canInviteHint: "Slår du det fra, lukkes personens invitationslinks for altid, og de kan ikke lave nye.",
    reviewAccount: "App-review-konto",
    reviewAccountToggle: (on: boolean) => `App-review-konto: ${on ? "Slå fra" : "Slå til"}`,
    reviewAccountHint:
      "Kontoen App Store og Google Play tester med. Slået til bliver den i sine nuværende grupper: den kan ikke melde sig ind, ansøge, tage imod invitationer, tilmelde sig andres begivenheder, lave offentlige begivenheder, oprette grupper eller invitere.",
  },
  en: {
    title: "Admin dashboard",
    heading: "Dashboard",
    sectionHeading: "Administration",
    navDashboard: "Dashboard",
    navFeedbackLog: "Feedback log",
    navExperiments: "Experiments",
    navReports: "Reports",
    waiting: (n) => `${n} waiting`,
    reportsPageTitle: "Reports – Admin",
    reportsIntro: "Messages reported by members who share no group with the sender.",
    strangersRevoked: "May not write to strangers",
    strangersRevokedHint: (name) => `When on, ${name} can only start conversations with people they share a group with.`,
    strangersRevokedFailed: "Couldn't save that. Please try again.",
    strangersRevokedToggle: (on) => `May not write to strangers: ${on ? "Turn off" : "Turn on"}`,
    experimentsPageTitle: "Experiments – Admin",
    noAccess: "No access",

    users: "Users",
    groups: "Groups",
    posts: "Posts",
    comments: "Comments",
    events: "Events",
    memberships: "Memberships",

    activity: "Activity",
    lastDays: (days) => `Last ${days} days`,
    newUsers: "New users",

    unknownUser: "Unknown user",
    noData: "No data",
    mostActiveGroups: "Most active groups",
    members: (n) => (n === 1 ? "1 member" : `${n} members`),
    groupPosts: (n) => (n === 1 ? "1 post" : `${n} posts`),
    newGroups: "New groups",

    experimentsTitle: "Experiments per group",
    experimentsIntro:
      "Turn on a feature that's still being built for one group at a time. Everything is off by default.",
    groupRefLabel: "Group (id or slug)",
    groupRefPlaceholder: "e.g. 47670 or my-group",
    lookUp: "Look up",
    loading: "Loading…",
    noSuchGroup: "No group with that id or slug.",
    groupBots: "Group bots",
    groupBotsIntro:
      "Lets the group's admin create a bot. Turn it off and the bot page disappears again; the bot and its persona aren't deleted.",
    messengerImport: "Messenger import",
    messengerImportIntro:
      "Lets the group's admins bring a group chat from Facebook Messenger into the group's chat — once, while the chat is empty. Turn it off and the import page disappears; the chat and what was imported stay.",
    bobFeature: "Bob",
    bobFeatureIntro:
      "A little cube of feta who lives at the bottom of the group's card. Turn it on and the group's admins get a switch under Settings; Bob only shows once they switch him on.",
    turnOff: "Turn off",
    turnOn: "Turn on",

    userExperimentsTitle: "People",
    userExperimentsIntro:
      "Look one person up: who invited them, their invitation links, and access to features still being built, which they find under Settings → Experimental and turn on themselves.",
    userRefLabel: "Person (email or id)",
    userRefPlaceholder: "e.g. name@example.com or 4711",
    noSuchUser: "No one with that email or id.",
    channelsFeature: "Channel view",
    channelsFeatureIntro:
      "Groups as channels in a list on the left, as in Slack, instead of the shared feed. Website only.",
    newsFeature: "The News tab",
    newsFeatureIntro:
      "A News tab beside the person's feed, with local and national news, if they turn it on themselves.",
    grant: "Give access",
    revoke: "Remove access",
    experimentsHeading: "Experiments",
    invitesHeading: "Invitations",
    invitedBy: (name) => `Invited by ${name}`,
    notInvited: "Did not come through a personal invitation link",
    invitedCount: (n) => `Has invited ${n}`,
    canInvite: "Can invite",
    canInviteToggle: (on) => `Can invite: ${on ? "Turn off" : "Turn on"}`,
    canInviteHint: "Turning it off closes the person's invitation links for good, and they cannot make new ones.",
    reviewAccount: "App review account",
    reviewAccountToggle: (on) => `App review account: ${on ? "Turn off" : "Turn on"}`,
    reviewAccountHint:
      "The account the App Store and Google Play test with. On, it stays in the groups it is in: it cannot join, apply, accept invitations, sign up for other groups' events, make public events, create groups or invite.",
  },
  kl: {
    title: "Aqutsinermut qupperneq",
    heading: "Aqutsinermut qupperneq",
    sectionHeading: "Aqutsineq",
    navDashboard: "Aqutsinermut qupperneq",
    navFeedbackLog: "Isummersuutit",
    // Unreviewed Greenlandic (OSO-1031).
    navExperiments: "Misiliutit",
    navReports: "Nalunaarutit",
    waiting: (n) => `Utaqqisut ${n}`,
    reportsPageTitle: "Nalunaarutit – Admin",
    reportsIntro: "Oqariartuutit ilaasortanit nalunaarutigineqartut, nassiussisumik eqimattami peqateqanngitsunit.",
    strangersRevoked: "Ilisarisimanngisaminut allassanngilaq",
    strangersRevokedHint: (name) =>
      `Ikkussigukku ${name} inunnut eqimattami peqatiminut kisimi oqaloqatigiilersinnaavoq.`,
    strangersRevokedFailed: "Toqqorneqarsinnaanngilaq. Misileeqqigit.",
    strangersRevokedToggle: (on) => `Ilisarisimanngisaminut allassanngilaq: ${on ? "Qamikkiuk" : "Ikikkiuk"}`,
    experimentsPageTitle: "Misiliutit – Aqutsineq",
    noAccess: "Isersinnaatitaanngilatit",

    users: "Atuisut",
    groups: "Eqimattat",
    posts: "Allagarsiussat",
    comments: "Oqaaseqaatit",
    events: "Pisussat",
    memberships: "Ilaasortaanerit",

    activity: "Ingerlatat",
    lastDays: (days) => `Ullut ${days} kingulliit`,
    newUsers: "Atuisut nutaat",

    unknownUser: "Atuisoq ilisimaneqanngitsoq",
    noData: "Paasissutissaqanngilaq",
    mostActiveGroups: "Eqimattat ingerlatsinerpaat",
    members: (n) => (n === 1 ? "ilaasortaq 1" : `ilaasortat ${n}`),
    groupPosts: (n) => (n === 1 ? "allagarsiussaq 1" : `allagarsiussat ${n}`),
    newGroups: "Eqimattat nutaat",

    experimentsTitle: "Misiliutit eqimattanut ataasiakkaanut",
    experimentsIntro:
      "Periarfissaq suli ineriartortinneqartoq eqimattanut ataatsinut ikikkiuk. Aallaqqaataani tamarmik qaminneqarsimapput.",
    groupRefLabel: "Eqimattat (id imaluunniit slug)",
    groupRefPlaceholder: "ass. 47670 imaluunniit eqimattakka",
    lookUp: "Ujaruk",
    loading: "Utaqqilaarit…",
    noSuchGroup: "Id-mik slug-imilluunniit taassuminnga eqimattaqanngilaq.",
    groupBots: "Eqimattani bot-it",
    groupBotsIntro:
      "Eqimattat aqutsisuat bot-imik pilersitsisinnaalersippaa. Qamikkukku bot-ip quppernera tammaqqissaaq — bot personaalu peerneqassanngillat.",
    // Not yet translated (OSO-1016 experiment; review: OSO-1031, site admins only) — English until it is.
    messengerImport: "Messenger import",
    messengerImportIntro:
      "Lets the group's admins bring a group chat from Facebook Messenger into the group's chat — once, while the chat is empty. Turn it off and the import page disappears; the chat and what was imported stay.",
    bobFeature: "Bob",
    bobFeatureIntro:
      "A little cube of feta who lives at the bottom of the group's card. Turn it on and the group's admins get a switch under Settings; Bob only shows once they switch him on.",
    turnOff: "Qamikkiuk",
    turnOn: "Ikikkiuk",

    userExperimentsTitle: "Inuit",
    userExperimentsIntro:
      "Inuk ataaseq ujaruk: kia qaaqqusimaneraa, qaaqqusissutaasa linkii, periarfissallu suli ineriartortinneqartut, Inissiffissat → Misiliutit ataani takusinnaasai namminerlu ikissinnaasai.",
    userRefLabel: "Inuk (e-mail imaluunniit id)",
    userRefPlaceholder: "ass. ateq@assersuut.dk imaluunniit 4711",
    noSuchUser: "E-mailimik id-imilluunniit taassuminnga inoqanngilaq.",
    channelsFeature: "Kanalitut takutitsineq",
    channelsFeatureIntro:
      "Eqimattat kanalitut saamerlermi allattorsimaffimmi, Slack-itut, saqqaata ataatsimoortup taarsiullugu. Nittartakkami kisimi.",
    newsFeature: "Nutaarsiassat",
    newsFeatureIntro:
      "Inuup saqqaata saniani nutaarsiassanut immikkoortoq, najukkami nunamilu nutaarsiassat, namminerlu ikikkuniuk.",
    grant: "Ammaruk",
    revoke: "Matuuk",
    experimentsHeading: "Misiliutit",
    invitesHeading: "Qaaqqusissutit",
    invitedBy: (name) => `${klCase(name, "-p", "-ip")} qaaqquaa`,
    notInvited: "Qaaqqusissutikkut linkikkut iserneqanngilaq",
    invitedCount: (n) => `Qaaqqusisimavoq: ${n}`,
    canInvite: "Qaaqqusisinnaavoq",
    canInviteToggle: (on) => `Qaaqqusisinnaavoq: ${on ? "Qamikkiuk" : "Ikikkiuk"}`,
    canInviteHint: "Qamikkukku inuup qaaqqusissutaasa linkii atorunnaassapput, nutaanillu pilersitsisinnaajunnaassaaq.",
    reviewAccount: "App-review-kontoq",
    reviewAccountToggle: (on) => `App-review-kontoq: ${on ? "Qamikkiuk" : "Ikikkiuk"}`,
    reviewAccountHint:
      "Kontoq App Store aamma Google Play-p misiliutigisartagaat. Ikikkukku eqimattani maannakkut ilaaffigisamini kisimi atorneqarsinnaavoq.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["bobFeature", "bobFeatureIntro"],
});
