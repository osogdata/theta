import { defineMessages } from "../core";

/**
 * "NYHEDER FRA THETA" (OSO-2326): the team's articles at `/om/nyheder`, the
 * slim card at the top of the feed, the member's two switches and the site
 * admins' composer. The posts themselves are content and stay as written (Danish).
 * Copy shared with the app: keep the two in step (CONVENTIONS "Copy stays in
 * step").
 */
export default defineMessages({
  da: {
    /** The page's title, the card's tab and the settings section. */
    title: "Nyheder fra Theta",
    description: "Nyt fra holdet, der bygger Theta.",
    intro: "Nyt fra holdet, der bygger Theta.",
    /** Beside the author's name on a post. */
    badge: "Theta",
    badgeHint: "Skrevet af holdet bag Theta",
    /** The link at the bottom of the blog, to the changelog. */
    allChanges: "Alle ændringer",
    empty: "Der er ingen nyheder endnu.",
    loadFailed: "Nyhederne kunne ikke hentes. Prøv igen om lidt.",
    showMore: "Vis flere nyheder",
    /** A scheduled post, in a site admin's list. */
    scheduledFor: (when: string) => `Planlagt til ${when}`,
    notFound: "Nyheden findes ikke.",

    /** The slim card at the top of the feed: "Nyt fra Theta: <overskrift> →". */
    slimLabel: "Nyt fra Theta:",
    /** The card's ×, for a screen reader. */
    closeCard: (headline: string) => `Luk kortet om «${headline}»`,

    // The member's two switches, here and in Indstillinger › Notifikationer.
    pushSwitch: "Notifikationer om nyheder",
    feedSwitch: "Vis i mit feed",
    switchFailed: "Det blev ikke gemt. Prøv igen.",

    /**
     * Push is on, but this browser cannot show it (refused, or iPhone Safari
     * outside the home screen). Followed by the notifications page's own "how".
     */
    browserCantShow: "Denne browser kan ikke vise notifikationer.",

    // The site admins' composer (D3, D5, D13).
    composerHeading: "Skriv en nyhed",
    headline: "Overskrift",
    /** Under the headline field: how many of the 80 characters are used. */
    headlineCount: (used: number, max: number) => `${used} af ${max} tegn`,
    body: "Tekst",
    when: "Hvornår",
    publishNow: "Udgiv nu",
    publishLater: "Vælg et tidspunkt",
    time: "Tidspunkt",
    preview: "Forhåndsvisning",
    publish: "Udgiv",
    headlineMissing: "Skriv en overskrift.",
    headlineTooLong: (max: number) => `Overskriften må højst være ${max} tegn.`,
    bodyMissing: "Skriv en tekst, eller vælg et billede.",
    timeMissing: "Vælg et tidspunkt.",
    timePast: "Vælg et tidspunkt, der ikke er gået.",
    uploading: "Vent, til billederne er lagt op.",
    confirmTitle: "Udgiv nyheden?",
    confirmNow: (n: string) =>
      `Den kommer øverst i alles feed og sendes som notifikation til ${n}.`,
    confirmLater: (when: string, n: string) =>
      `Den udgives ${when} og sendes til dem, der har notifikationer om nyheder slået til på det tidspunkt. I dag er det ${n}.`,
    confirmLabel: (n: string) => `Udgiv og send til ${n}`,
    audienceLoading: "Tæller modtagere …",
    publishFailed: "Nyheden blev ikke udgivet. Prøv igen.",
    published: "Nyheden er udgivet.",
    scheduled: (when: string) => `Nyheden er planlagt til ${when}.`,

    // Managing an article (D13): headline and time, text and pictures, delete.
    edit: "Overskrift og tid",
    editLabel: (headline: string) => `Overskrift og tid for nyheden «${headline}»`,
    editBody: "Tekst og billeder",
    editBodyLabel: (headline: string) => `Tekst og billeder i nyheden «${headline}»`,
    delete: "Slet",
    deleteLabel: (headline: string) => `Slet nyheden «${headline}»`,
    editTitle: "Ret nyheden",
    save: "Gem",
    saveFailed: "Ændringen blev ikke gemt. Prøv igen.",
    deleteTitle: "Slet nyheden?",
    deleteBody:
      "Den forsvinder fra siden og fra alles feed. Er den planlagt, bliver den ikke sendt.",
    deleteFailed: "Nyheden blev ikke slettet. Prøv igen.",
  },
  en: {
    title: "News from Theta",
    description: "News from the team building Theta.",
    intro: "News from the team building Theta.",
    badge: "Theta",
    badgeHint: "Written by the team behind Theta",
    allChanges: "All changes",
    empty: "There is no news yet.",
    loadFailed: "The news could not be loaded. Try again in a moment.",
    showMore: "Show more news",
    scheduledFor: (when) => `Scheduled for ${when}`,
    notFound: "This news post does not exist.",

    slimLabel: "News from Theta:",
    closeCard: (headline) => `Close the card about “${headline}”`,

    pushSwitch: "News notifications",
    feedSwitch: "Show in my feed",
    switchFailed: "It was not saved. Try again.",

    browserCantShow: "This browser can't show notifications.",

    composerHeading: "Write a news post",
    headline: "Headline",
    headlineCount: (used, max) => `${used} of ${max} characters`,
    body: "Text",
    when: "When",
    publishNow: "Publish now",
    publishLater: "Choose a time",
    time: "Time",
    preview: "Preview",
    publish: "Publish",
    headlineMissing: "Write a headline.",
    headlineTooLong: (max) => `The headline can be at most ${max} characters.`,
    bodyMissing: "Write some text, or choose a picture.",
    timeMissing: "Choose a time.",
    timePast: "Choose a time that has not passed.",
    uploading: "Wait until the pictures are uploaded.",
    confirmTitle: "Publish the news post?",
    confirmNow: (n) =>
      `It goes to the top of everyone's feed and is sent as a notification to ${n}.`,
    confirmLater: (when, n) =>
      `It is published ${when} and sent to those who have news notifications on by then. Today that is ${n}.`,
    confirmLabel: (n) => `Publish and send to ${n}`,
    audienceLoading: "Counting recipients …",
    publishFailed: "The news post was not published. Try again.",
    published: "The news post is published.",
    scheduled: (when) => `The news post is scheduled for ${when}.`,

    edit: "Headline and time",
    editLabel: (headline) => `Headline and time of the news post “${headline}”`,
    editBody: "Text and pictures",
    editBodyLabel: (headline) => `Text and pictures of the news post “${headline}”`,
    delete: "Delete",
    deleteLabel: (headline) => `Delete the news post “${headline}”`,
    editTitle: "Edit the news post",
    save: "Save",
    saveFailed: "The change was not saved. Try again.",
    deleteTitle: "Delete the news post?",
    deleteBody:
      "It disappears from this page and from everyone's feed. If it is scheduled, it is not sent.",
    deleteFailed: "The news post was not deleted. Try again.",
  },
  kl: {
    title: "Theta-mit nutaarsiassat",
    description: "Theta-mik sanaartortunit nutaarsiassat.",
    intro: "Theta-mik sanaartortunit nutaarsiassat.",
    badge: "Theta",
    badgeHint: "Theta-mik sanaartortunit allanneqarpoq",
    allChanges: "Allannguutit tamarmik",
    empty: "Suli nutaarsiassaqanngilaq.",
    loadFailed: "Nutaarsiassat aallerneqarsinnaanngillat. Qaangiuttoqaqqaarluni misileqqiguk.",
    showMore: "Nutaarsiassat amerlanerusut takutikkit",
    scheduledFor: (when) => `${when} saqqummersussatut pilersaarutaavoq`,
    notFound: "Nutaarsiassaq peqanngilaq.",

    slimLabel: "Theta-mit nutaaq:",
    closeCard: (headline) => `«${headline}» pillugu assersuut matuguk`,

    pushSwitch: "Nutaarsiassanut nalunaarutit",
    feedSwitch: "Feed-inni takutikkit",
    switchFailed: "Toqqorneqanngilaq. Misileqqiguk.",

    browserCantShow: "Browserip matuma nalunaarutit takutissinnaanngilai.",

    composerHeading: "Nutaarsiassamik allagit",
    headline: "Qulequtaq",
    headlineCount: (used, max) => `Naqinnerit ${max}-it ilaanni ${used}`,
    body: "Allagaq",
    when: "Qaqugu",
    publishNow: "Maanna saqqummersiguk",
    publishLater: "Piffissaq toqqaruk",
    time: "Piffissaq",
    preview: "Siumoortumik takuneqarnera",
    publish: "Saqqummersiguk",
    headlineMissing: "Qulequtamik allagit.",
    headlineTooLong: (max) => `Qulequtaq naqinnernik ${max}-init amerlanerusinnaanngilaq.`,
    bodyMissing: "Allagaqarit, imaluunniit assimik toqqaagit.",
    timeMissing: "Piffissaq toqqaruk.",
    timePast: "Piffissaq suli qaangiunngitsoq toqqaruk.",
    uploading: "Assit ikineqarnissaannut utaqqigit.",
    confirmTitle: "Nutaarsiassaq saqqummersissaviuk?",
    confirmNow: (n) =>
      `Tamanit feed-ianni qulliuussaaq, ${n}-inullu nalunaarutitut nassiunneqassalluni.`,
    confirmLater: (when, n) =>
      `${when} saqqummersinneqassaaq, piffissamilu tassani nutaarsiassanut nalunaarutinik ikkussisimasunut nassiunneqassalluni. Ullumi ${n}-iupput.`,
    confirmLabel: (n) => `Saqqummersiguk ${n}-inullu nassiutiguk`,
    audienceLoading: "Tigusisussat kisinneqarput …",
    publishFailed: "Nutaarsiassaq saqqummersinneqanngilaq. Misileqqiguk.",
    published: "Nutaarsiassaq saqqummersinneqarpoq.",
    scheduled: (when) => `Nutaarsiassaq ${when} saqqummersussatut pilersaarutaavoq.`,

    edit: "Qulequtaq piffissarlu",
    editLabel: (headline) => `Qulequtaq piffissarlu: «${headline}»`,
    editBody: "Allagaq assillu",
    editBodyLabel: (headline) => `Nutaarsiassami «${headline}» allagaq assillu`,
    delete: "Peeruk",
    deleteLabel: (headline) => `Nutaarsiassaq «${headline}» peeruk`,
    editTitle: "Nutaarsiassaq aaqqissuuguk",
    save: "Toqqoruk",
    saveFailed: "Allannguut toqqorneqanngilaq. Misileqqiguk.",
    deleteTitle: "Nutaarsiassaq peerniarpiuk?",
    deleteBody:
      "Quppernermit tamanillu feed-iannit peerneqassaaq. Pilersaarutaappat nassiunneqassanngilaq.",
    deleteFailed: "Nutaarsiassaq peerneqanngilaq. Misileqqiguk.",
  },
  // OSO-2326: every Greenlandic line here is a draft for the translator (OSO-1646).
  klPending: [
    "title", "description", "intro", "badgeHint", "allChanges", "empty", "loadFailed", "showMore",
    "scheduledFor", "notFound", "slimLabel", "closeCard", "pushSwitch", "feedSwitch",
    "switchFailed", "browserCantShow", "composerHeading", "headline", "headlineCount", "body",
    "when", "publishNow", "publishLater", "time", "preview", "publish", "headlineMissing",
    "headlineTooLong", "bodyMissing", "timeMissing", "timePast", "uploading", "confirmTitle",
    "confirmNow", "confirmLater", "confirmLabel", "audienceLoading", "publishFailed", "published",
    "scheduled", "edit", "editLabel", "editBody", "editBodyLabel", "delete", "deleteLabel",
    "editTitle", "save", "saveFailed", "deleteTitle", "deleteBody", "deleteFailed",
  ],
});
