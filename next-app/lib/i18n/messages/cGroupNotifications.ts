import { defineMessages } from "../core";

/** `GroupNotificationBell` and `GroupNotificationSettings`. */
export default defineMessages({
  da: {
    whenQuestion: "Hvornår vil du have Theta-notifikationer?",
    togglePostsLabel: "Ved alle nye opslag",
    togglePostsHint: "Når nogen skriver et nyt opslag",
    toggleCommentsLabel: "Ved alle nye kommentarer",
    toggleCommentsHint: "Når nogen kommenterer et opslag eller svarer på en kommentar",
    toggleEventsLabel: "Ved alle nye begivenheder",
    toggleEventsHint: "Når nogen opretter en begivenhed",
    toggleAboutMeLabel: "Når det angår mig",
    toggleAboutMeHint: "Når nogen omtaler dig, svarer dig eller reagerer på det, du skriver",
    mutedStatus: "Gruppen er lydløs. Du får ingen notifikationer herfra.",

    digestQuestion: "Skal gruppen med i den daglige email?",
    toggleDigestLabel: "Ja, inkludér nyheder fra gruppen i min daglige email",

    feedQuestion: "Skal gruppen med i dit feed?",
    toggleFeedLabel: "Ja, vis opslag fra gruppen i mit feed",
    feedNotSaved: "Det blev ikke gemt. Prøv igen.",

    summaryMuted: "Lydløs",
    summaryMe: "Kun når det angår mig",
    summaryCustom: "Tilpasset",

    fromTheGroup: "Notifikationer fra gruppen",
    fromTheGroupWithSummary: (summary: string) => `Notifikationer fra gruppen: ${summary}`,
    reset: "Nulstil",
    loadingSettings: "Henter indstillinger …",
  },
  en: {
    whenQuestion: "When do you want Theta notifications?",
    togglePostsLabel: "For every new post",
    togglePostsHint: "When someone writes a new post",
    toggleCommentsLabel: "For every new comment",
    toggleCommentsHint: "When someone comments on a post or replies to a comment",
    toggleEventsLabel: "For every new event",
    toggleEventsHint: "When someone creates an event",
    toggleAboutMeLabel: "When it concerns me",
    toggleAboutMeHint: "When someone mentions you, replies to you or reacts to what you write",
    mutedStatus: "The group is muted. You get no notifications from it.",

    digestQuestion: "Should the group be in your daily email?",
    toggleDigestLabel: "Yes, include news from the group in my daily email",

    feedQuestion: "Should the group be in your feed?",
    toggleFeedLabel: "Yes, show posts from the group in my feed",
    feedNotSaved: "That was not saved. Please try again.",

    summaryMuted: "Muted",
    summaryMe: "Only when it concerns me",
    summaryCustom: "Custom",

    fromTheGroup: "Notifications from the group",
    fromTheGroupWithSummary: (summary) => `Notifications from the group: ${summary}`,
    reset: "Reset",
    loadingSettings: "Loading settings …",
  },
  kl: {
    whenQuestion: "Qaqugukkut Theta-mit nalunaarfigineqarusuppit?",
    togglePostsLabel: "Allagarsiussat nutaat tamaasa",
    togglePostsHint: "Allagarsiussamik nutaamik allattoqaraangat",
    toggleCommentsLabel: "Oqaaseqaatini nutaani tamani",
    toggleCommentsHint: "Allagarsiussamut oqaaseqartoqaraangat imaluunniit oqaaseqaammut akisisoqaraangat",
    toggleEventsLabel: "Pisussat nutaat tamaasa",
    toggleEventsHint: "Pisussamik pilersitsisoqaraangat",
    toggleAboutMeLabel: "Uannut tunngagaangat",
    toggleAboutMeHint: "Taaneqaraangavit, akineqaraangavit allakkannulluunniit qisuariartoqaraangat",
    mutedStatus: "Eqimattaq nipaqanngilaq. Maanngaanit nalunaarfigineqassanngilatit.",

    digestQuestion: "Eqimattat ullormut e-mail-imut ilanngunneqassappat?",
    toggleDigestLabel: "Aap, eqimattamit nutaarsiassat ullormut e-mailisiannut ilanngutikkit",

    feedQuestion: "Eqimattat allagarsiussanut takusannut ilanngunneqassappat?",
    toggleFeedLabel: "Aap, eqimattamit allagarsiussat allagarsiussani takusakkanni takutikkit",
    feedNotSaved: "Toqqorneqanngilaq. Misileeqqigit.",

    summaryMuted: "Nipaqanngitsoq",
    summaryMe: "Taamaallaat uannut tunngappat",
    summaryCustom: "Tulluarsagaq",

    fromTheGroup: "Eqimattanit nalunaarutit",
    fromTheGroupWithSummary: (summary) => `Eqimattanit nalunaarutit: ${summary}`,
    reset: "Aallaqqaataaneeruk",
    loadingSettings: "Inissiiffiit aaneqarput …",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["feedQuestion", "toggleFeedLabel", "feedNotSaved"],
});
