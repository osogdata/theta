import { defineMessages } from "../core";

/**
 * A group's share view, `/grupper/<slug>/inviter` (OSO-1555), and the
 * "Inviter folk" card on the group page that opens it. Where the launch page
 * lands every new group. The Greenlandic is a draft for the next review
 * round.
 */
export default defineMessages({
  da: {
    title: "Inviter folk",
    why: "En gruppe kommer i gang, når de første 3-5 er med.",
    share: "Del linket",
    linkLabel: "Gruppens link",
    copy: "Kopiér",
    copied: "Kopieret!",
    copyFailed: "Det kunne ikke kopieres. Markér teksten, og kopiér den selv.",
    fetchingLink: "Henter linket…",
    linkFailed: "Linket kunne ikke hentes.",
    retry: "Prøv igen",
    noLink: "Gruppen har ikke noget invitationslink lige nu.",
    makeLink: "Lav et link",
    textLabel: "En tekst, du kan sende med",
    /**
     * THE TEXT FROM THE OLD INVITATION MAIL, in full (Niels, 2026-11-19): it
     * says why Theta and not just "here is a link". Now it ends with the link
     * and is signed with the creator's first name.
     */
    draft: (group: string, url: string, name: string) =>
      `Hej med jer!\n\nSkal vi ikke få vores data og fællesskaber ud af big techs klør? Jeg har oprettet "${group}" på Theta, det nye danske sociale medie.\n\nTheta er non-profit og bygges af kooperativet Os & Data. Det hostes hos DTU Computerome i Danmark, finansieres af danske fonde og ejes demokratisk af danske civilsamfundsorganisationer.\n\nPå Theta kan vi lave grupper og begivenheder og skrive sammen, ligesom på Facebook, Messenger, WhatsApp eller Signal. Så kan vi få alle med.\n\nKom med her: ${url}\n\n${name}`.trimEnd(),
    qr: "Vis QR-kode",
    tipsTitle: "Sådan får du dem med",
    tip1Title: "Del det, hvor I allerede er",
    tip1: "Læg linket i den Messenger-, WhatsApp- eller sms-gruppe, I bruger i forvejen. Så ser alle det på én gang.",
    tip2Title: "Skriv et par ord selv",
    tip2: "Fortæl kort, hvorfor du har lavet gruppen. En hilsen fra dig virker bedre end et link alene.",
    tip3Title: "Start med én",
    tip3: "Send det først til én, du ved siger ja. Så er der nogen at møde, når de næste kommer.",
    goToGroup: "Gå til gruppen",
    onlyAdmins: "Det er kun gruppens administratorer, der kan dele gruppens link herfra.",

    // The card on the group page
    cardBody: "En gruppe kommer i gang, når de første 3-5 er med. Del gruppens link med dem.",
    cardHide: "Skjul",
  },
  en: {
    title: "Invite people",
    why: "A group gets going once the first 3-5 people are in.",
    share: "Share the link",
    linkLabel: "The group's link",
    copy: "Copy",
    copied: "Copied!",
    copyFailed: "It couldn't be copied. Select the text and copy it yourself.",
    fetchingLink: "Fetching the link…",
    linkFailed: "The link couldn't be fetched.",
    retry: "Try again",
    noLink: "The group has no invite link right now.",
    makeLink: "Make a link",
    textLabel: "A message to send with it",
    draft: (group, url, name) =>
      `Hi everyone!\n\nShall we get our data and our communities out of big tech's claws? I've created "${group}" on Theta, the new Danish social network.\n\nTheta is non-profit and built by the cooperative Os & Data. It's hosted at DTU Computerome in Denmark, funded by Danish foundations and democratically owned by Danish civil society organisations.\n\nOn Theta we can make groups and events and talk to each other, just like on Facebook, Messenger, WhatsApp or Signal. That way we can bring everyone along.\n\nJoin here: ${url}\n\n${name}`.trimEnd(),
    qr: "Show QR code",
    tipsTitle: "How to get them in",
    tip1Title: "Share it where you already are",
    tip1: "Post the link in the Messenger, WhatsApp or text group you already use. That way everyone sees it at once.",
    tip2Title: "Add a few words of your own",
    tip2: "Say briefly why you made the group. A hello from you works better than a link on its own.",
    tip3Title: "Start with one person",
    tip3: "Send it first to someone you know will say yes. Then there's someone to meet when the next ones arrive.",
    goToGroup: "Go to the group",
    onlyAdmins: "Only the group's admins can share its link from here.",

    cardBody: "A group gets going once the first 3-5 people are in. Share the group's link with them.",
    cardHide: "Hide",
  },
  kl: {
    title: "Inuit qaaqqukkit",
    why: "Eqimattaq aallartittarpoq siullit 3-5-it peqataappata.",
    share: "Linki siammarteruk",
    linkLabel: "Eqimattap linkia",
    copy: "Kopeeruk",
    copied: "Kopeerneqarpoq!",
    copyFailed: "Kopeerneqarsinnaanngilaq. Nalunaaqutsiguk namminerlu kopeeruk.",
    fetchingLink: "Linki aaneqarpoq…",
    linkFailed: "Linki aaneqarsinnaanngilaq.",
    retry: "Misileeqqigit",
    noLink: "Eqimattaq massakkut qaaqqusissummik linkeqanngilaq.",
    makeLink: "Linkiliorit",
    textLabel: "Allagaq ilanngullugu nassiussinnaasat",
    draft: (group, url, name) =>
      `Inuulluaqqusivunga!\n\nPaasissutissavut ataqatigiissutivullu big tech-ip kukiinit peersinnaanngilagut? "${group}" Theta-mi pilersippara, Danmarkimi inunnut attaveqaatit nutaat.\n\nTheta iluanaarniutaanngilaq, suleqatigiiffimmillu Os & Data-mit sanaajuvoq. DTU Computerome-mi toqqorneqarpoq, Danmarkimi aningaasaateqarfinnit aningaasalersorneqarpoq, Danmarkimilu innuttaasut kattuffiinit oqartussaaqataanikkut pigineqarluni.\n\nTheta-mi eqimattanik pisussanillu pilersitsisinnaavugut allaqatigiissinnaallutalu, soorlu Facebook-imi, Messenger-imi, WhatsApp-imi Signal-imiluunniit. Taamaalilluta tamatta peqataasinnaavugut.\n\nUani peqataagit: ${url}\n\n${name}`.trimEnd(),
    qr: "QR-kodi takuuk",
    tipsTitle: "Qanoq peqataatissinnaavatit",
    tip1Title: "Sumiikkussi siammarteruk",
    tip1: "Linki Messenger-imi, WhatsApp-imi sms-imiluunniit eqimattassinni ikkuguk. Taava tamarmik ataatsikkut takussavaat.",
    tip2Title: "Oqaatsinik ilanngussigit",
    tip2: "Sooq eqimattamik pilersitsisimanerlutit naatsumik oqaluttuarit. Illit inuulluaqqusinerit linkimiit kisimiittumiit pitsaanerusarpoq.",
    tip3Title: "Ataatsimik aallartigit",
    tip3: "Siullermik ataatsimut nassiuguk, aap oqassasoq ilisimasannut. Taava tullii takkukkunik naapitassaqassapput.",
    goToGroup: "Eqimattamut ingerlagit",
    onlyAdmins: "Eqimattap aqutsisui kisimik linki maannga siammartersinnaavaat.",

    cardBody: "Eqimattaq aallartittarpoq siullit 3-5-it peqataappata. Eqimattap linkia siammarteruk.",
    cardHide: "Toqqoruk",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "cardBody", "cardHide", "copied", "copy", "copyFailed", "draft", "fetchingLink", "goToGroup",
    "linkFailed", "linkLabel", "makeLink", "noLink", "onlyAdmins", "qr", "share", "textLabel",
    "tip1", "tip1Title", "tip2", "tip2Title", "tip3", "tip3Title", "tipsTitle", "title", "why",
  ],
});
