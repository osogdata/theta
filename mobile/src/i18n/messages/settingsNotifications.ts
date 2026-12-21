import { defineMessages } from "../core";

type Category = "aktivitet" | "reaktioner" | "omtaler" | "beskeder" | "opslag" | "grupper" | "begivenheder" | "moderering" | "invitationer";
type Summary = "lydloes" | "mig" | "tilpasset";

/**
 * Indstillinger → Notifikationer (src/settings/NotificationSettings.tsx). `off`
 * … `preset` are also the row summaries src/settings/logic.ts writes
 * (`SummaryWords`).
 */
export default defineMessages({
  da: {
    title: "Notifikationer",
    pushOnPhone: "Push på denne telefon",
    pushOffFooter:
      "Appen er ikke tilmeldt push-notifikationer endnu. Tjek, at Theta må sende notifikationer i telefonens indstillinger, og åbn så appen igen.",
    pushOnFooter: "Du slår dem til og fra for Theta i telefonens indstillinger.",
    pushJustOnFooter: "Du får nu push-notifikationer. Vil du have færre e-mails, kan du slå dem fra under hver kategori nedenfor.",
    pushNotifications: "Push-notifikationer",
    on: "Til",
    turnOnPush: "Slå push til",
    openSettings: "Åbn indstillinger",
    loadFailed: "Indstillingerne kunne ikke hentes.",
    loading: "Henter indstillinger …",
    whatYouHear: "Hvad du får besked om",
    pushInactive: "Push er ikke aktivt på denne enhed, så dine push-valg gælder kun dine øvrige tilmeldte enheder.",
    category: (c: Category): string =>
      ({
        aktivitet: "Aktivitet på dine opslag",
        reaktioner: "Reaktioner",
        omtaler: "Omtaler",
        beskeder: "Beskeder",
        opslag: "Nyt indhold i dine grupper",
        grupper: "Grupper",
        begivenheder: "Begivenheder",
        moderering: "Moderering",
        invitationer: "Invitationer",
      })[c],
    /** Every category but Invitationer, whose words have their own key (`invitesHelp`). */
    categoryHelp: (c: Exclude<Category, "invitationer">): string =>
      ({
        aktivitet: "Svar og nye kommentarer",
        reaktioner: "Når nogen reagerer på dine opslag og kommentarer",
        omtaler: "Når nogen nævner dig",
        beskeder: "Nye private beskeder",
        opslag: "Nye opslag og kommentarer — vælg pr. gruppe med klokken i gruppens hoved",
        grupper: "Medlemskab og invitationer",
        begivenheder:
          "Ændringer og påmindelser for begivenheder. Nye begivenheder sender vi som udgangspunkt hverken push eller e-mail om — " +
          "de står i dine notifikationer og i det daglige overblik. Sætter du »Altid til« for en gruppe nedenfor, får du dem også der.",
        moderering: "Indrapporteringer og afviste opslag",
      })[c],
    /** Invitationer's own, so its reworded Greenlandic can wait in klPending alone (OSO-2341). */
    invitesHelp: "Kontaktanmodninger og nye kontakter, og når nogen kommer på Theta via dit link",
    pushFor: (category: string) => `Push for ${category.toLowerCase()}`,
    emailFor: (category: string) => `E-mail for ${category.toLowerCase()}`,
    /** OSO-1298: the bell and its badge. */
    inAppFor: (category: string) => `Klokken og tallet på den for ${category.toLowerCase()}`,
    /** OSO-1686: under a category's three switches, what each one is. */
    channelsNote: "Push er en besked på telefonens skærm, også når Theta ikke er åben. E-mail er en mail i din indbakke. I appen er klokken i Theta og tallet på den.",
    quietHours: "Stilletimer",
    quietFooter: "Ingen push-notifikationer i dette tidsrum",
    quietToggle: "Aktivér stilletimer",
    from: "Fra",
    to: "Til",
    digest: "Daglig opsummering",
    digestFooter: "En email med overblik over dagens aktivitet",
    digestToggle: "Modtag daglig opsummering",
    digestTime: "Tidspunkt",
    /** The title over the Stille timer and Daglig opsummering rows (OSO-1339). */
    quietAndDigest: "Stilletimer og daglig opsummering",
    /** Mail from us about Theta itself, opted into; the web's words. */
    newsHeading: "Nyheder om Theta",
    newsToggle: "Nyheder om Theta på email",
    newsHint:
      "Få en email, når vi lancerer nye versioner eller ændrer noget vigtigt i projektet. Højst et par gange om måneden. Du kan altid slå det fra igen.",
    /** The groups whose notifications differ from the rest (OSO-1339). */
    groups: "Grupper med egne indstillinger",
    groupsFooter: "Vil du ændre notifikationsindstillingerne for en enkelt gruppe?",
    unknownGroup: "Ukendt gruppe",
    remove: "Fjern",
    addGroup: "Tilføj gruppe",
    chooseGroup: "Vælg gruppe",
    noGroups: "Du er ikke medlem af nogen grupper endnu.",
    groupsLoadFailed: "Grupperne kunne ikke hentes.",
    groupsLoading: "Henter grupper …",

    off: "Fra",
    push: "Push",
    email: "E-mail",
    inApp: "I appen",
    and: "og",
    /** An hour of the day, `hh` zero-padded: "kl. 07:00". */
    hour: (hh: string) => `kl. ${hh}:00`,
    preset: (p: Summary): string => ({ mig: "Kun når det angår mig", lydloes: "Lydløs", tilpasset: "Tilpasset" })[p],
  },
  en: {
    title: "Notifications",
    pushOnPhone: "Push on this phone",
    pushOffFooter:
      "The app isn't signed up for push notifications yet. Check that Theta is allowed to send notifications in your phone's settings, then open the app again.",
    pushOnFooter: "You turn them on and off for Theta in your phone's settings.",
    pushJustOnFooter: "You'll now get push notifications. Want fewer emails? Turn them off under each category below.",
    pushNotifications: "Push notifications",
    on: "On",
    turnOnPush: "Turn on push",
    openSettings: "Open Settings",
    loadFailed: "Couldn't load the settings.",
    loading: "Loading settings…",
    whatYouHear: "What you're notified about",
    pushInactive: "Push isn't active on this device, so your push choices only apply to your other signed-up devices.",
    category: (c) =>
      ({
        aktivitet: "Activity on your posts",
        reaktioner: "Reactions",
        omtaler: "Mentions",
        beskeder: "Messages",
        opslag: "New content in your groups",
        grupper: "Groups",
        begivenheder: "Events",
        moderering: "Moderation",
        invitationer: "Invitations",
      })[c],
    categoryHelp: (c) =>
      ({
        aktivitet: "Replies and new comments",
        reaktioner: "When someone reacts to your posts and comments",
        omtaler: "When someone mentions you",
        beskeder: "New private messages",
        opslag: "New posts and comments — choose per group with the bell in the group header",
        grupper: "Membership and invitations",
        begivenheder:
          "Changes and reminders for events. By default we don't send push or email about new events — " +
          "they're in your notifications and in the daily summary. If you set “Always on” for a group below, you'll get them there too.",
        moderering: "Reports and rejected posts",
      })[c],
    invitesHelp: "Contact requests and new contacts, and when somebody joins Theta through your link",
    pushFor: (category) => `Push for ${category.toLowerCase()}`,
    emailFor: (category) => `Email for ${category.toLowerCase()}`,
    inAppFor: (category) => `The bell and its number for ${category.toLowerCase()}`,
    channelsNote: "Push is a message on your phone's screen, even when Theta isn't open. Email lands in your inbox. In the app is the bell in Theta and the number on it.",
    quietHours: "Quiet hours",
    quietFooter: "No push notifications during these hours",
    quietToggle: "Turn on quiet hours",
    from: "From",
    to: "To",
    digest: "Daily summary",
    digestFooter: "An email with an overview of the day's activity",
    digestToggle: "Get a daily summary",
    digestTime: "Time",
    quietAndDigest: "Quiet hours and daily summary",
    newsHeading: "News about Theta",
    newsToggle: "News about Theta by email",
    newsHint:
      "Get an email when we launch new versions or change something important in the project. At most a couple of times a month. You can always turn it off again.",
    groups: "Groups with their own settings",
    groupsFooter: "Want to change the notification settings for a single group?",
    unknownGroup: "Unknown group",
    remove: "Remove",
    addGroup: "Add group",
    chooseGroup: "Choose group",
    noGroups: "You're not a member of any groups yet.",
    groupsLoadFailed: "Couldn't load the groups.",
    groupsLoading: "Loading groups…",

    off: "Off",
    push: "Push",
    email: "Email",
    inApp: "In the app",
    and: "and",
    hour: (hh) => `${hh}:00`,
    preset: (p) => ({ mig: "Only when it concerns me", lydloes: "Muted", tilpasset: "Custom" })[p],
  },
  kl: {
    title: "Nalunaarutit",
    pushOnPhone: "Oqarasuaammi matumani push",
    pushOffFooter:
      "App push-nalunaarutinut suli nalunaarsorneqanngilaq. Theta oqarasuaatip inissiiffiini nalunaarutinik nassiussisinnaatitaanersoq misissoruk, app-ilu ammaqqiguk.",
    pushOnFooter: "Oqarasuaatip inissitsiterivissaani Thetamut ikittarlugillu qamittassavatit.",
    pushJustOnFooter: "Push-nalunaarutit maanna ikisimapput. Ikinnerusunik e-maileqarusukkuit, ataani qamissinnaavatit.",
    pushNotifications: "Push-nalunaarutit",
    on: "Ikisimasoq",
    turnOnPush: "Push ikiguk",
    openSettings: "Inissiiffiit ammakkit",
    loadFailed: "Inissiiffiit aaneqarsinnaanngillat.",
    loading: "Inissiiffiit aaneqarput …",
    whatYouHear: "Suna pillugu nalunaarfigineqassanersutit",
    pushInactive: "Push attavimmi uani ikeqqanngilaq, taamaattumik push-imi toqqakkatit attavinnut allanut ilanngussimasunut atuupput.",
    category: (c) =>
      ({
        aktivitet: "Allagarsiussanni pisut",
        reaktioner: "Qisuariarnerit",
        omtaler: "Taaneqarnerit",
        beskeder: "Oqariartuutit",
        opslag: "Eqimattami peqataaffigisanni pisoq nutaaq",
        grupper: "Eqimattat",
        begivenheder: "Pisussat",
        moderering: "Nakkutilliineq",
        invitationer: "Qaaqqusissutit",
      })[c],
    categoryHelp: (c) =>
      ({
        aktivitet: "Akissutit oqaaseqaatillu nutaat",
        reaktioner: "Allagarsiussatit oqaaseqaatitillu qisuariarfigineqaraangata",
        omtaler: "Taaneqaraangavit",
        beskeder: "Oqariartuutit matoqqasut nutaat",
        opslag: "Allagarsiussat oqaaseqaatillu nutaat — eqimattat qulaani sianeq atorlugu eqimattanut ataasiakkaanut toqqaagit",
        grupper: "Ilaasortaaneq qaaqqusissutillu",
        begivenheder:
          "Pisussanut allannguutit eqqaasitsissutillu. Pisussat nutaat pillugit nalinginnaasumik push-imik e-mailimilluunniit nassiussinngilagut — " +
          "nalunaarutinni ullullu tamaasa eqikkaanermi takuneqarsinnaapput. Eqimattanut ataani »Tamatigut ikeqqassaaq« toqqarukku, tassanilu pissavatit.",
        moderering: "Nalunaarutiginninnerit allagarsiussallu itigartinneqartut",
      })[c],
    // OSO-2341: unreviewed draft, in klPending (shown in Danish).
    invitesHelp: "Attavigisatut qinnuteqaatit, aamma linkitigut arlaat Theta-mut iserpat",
    pushFor: (category) => `Push: ${category.toLowerCase()}`,
    emailFor: (category) => `E-mail: ${category.toLowerCase()}`,
    // Unreviewed Greenlandic (2026-11-11, OSO-1298), docs/i18n/glossary-kl.md.
    inAppFor: (category) => `App-imi (sianeq kisitsisaalu): ${category.toLowerCase()}`,
    // OSO-1686: unreviewed Greenlandic draft (round 4), in klPending (shown in Danish).
    channelsNote: "Push tassaavoq oqarasuaatip isiginnaarutaani nalunaarut, aamma Theta ammanngikkaluartoq, takkuttartoq. E-mail tassaavoq maili tigooraavinniittoq. App-imi tassaavoq Thetami nalunaaqutaq kisitsisitaalu.",
    quietHours: "Akunnerit nipaatsut",
    quietFooter: "Piffissami matumani push-nalunaaruteqassanngilaq",
    quietToggle: "Akunnerit nipaatsut ikikkit",
    from: "-mit",
    to: "Naaffia",
    digest: "Ullormut eqikkaaneq",
    digestFooter: "E-mail ullup pisuinik tamakkiisumik takutitsisoq",
    digestToggle: "Ullormut eqikkaaneq pissarsiariuk",
    digestTime: "Piffissaq",
    quietAndDigest: "Akunnerit nipaallisimaarfiit ullormillu eqikkaaneq",
    newsHeading: "Theta pillugu nutaarsiassat",
    newsToggle: "Theta pillugu nutaarsiassat e-mailikkut",
    newsHint:
      "Nutartikkanik allannguutinilluunniit suliassamut pingaarutilinnik saqqummersitsigaangatta e-mailisisarit. Annerpaamik qaammammut marloriartarpoq. Qaqugukkulluunniit qamissinnaavat.",
    groups: "Eqimattat namminneq inissiiffeqartut",
    groupsFooter: "Eqimattami ataatsimi nalunaarutinut inissiiffiit allanngortinniarpigit?",
    unknownGroup: "Eqimattat ilisimaneqanngitsut",
    remove: "Peeruk",
    addGroup: "Eqimattaq ilannguguk",
    chooseGroup: "Eqimattat toqqakkit",
    noGroups: "Suli eqimattani ilaasortaanngilatit.",
    groupsLoadFailed: "Eqimattat aaneqarsinnaanngillat.",
    groupsLoading: "Eqimattat aaneqarput …",

    off: "Qamisimasoq",
    push: "Push",
    email: "E-mail",
    inApp: "App-imi",
    and: "aamma",
    hour: (hh) => `nal. ${hh}:00`,
    preset: (p) => ({ mig: "Taamaallaat uannut tunngagaangat", lydloes: "Nipaallisimaarneq", tilpasset: "Tulluarsagaq" })[p],
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "inAppFor",
    "channelsNote",
    "invitesHelp",
  ],
});
