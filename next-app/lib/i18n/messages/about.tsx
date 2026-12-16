import type { ReactNode } from "react";
import { defineMessages } from "../core";
import {
  tallySentence,
  type Category,
  type CategoryCounts,
} from "../../changelogCategories";

const TALLY_WORD_EN: Record<Category, string> = {
  tilfoejet: "added",
  aendret: "changed",
  fikset: "fixed",
};
/** kl `unknown`, which `builtAt` turns into its own sentence ("Ilisimaneqanngitsumik sanaaq"). */
const KL_UNKNOWN = "ilisimaneqanngitsoq";

/**
 * `/om` (the platform, the project, getting the app, the versions and where to
 * get help; OSO-1684), `/om/nyheder/changelog` (the changelog, "Alle
 * ændringer" since the blog took `/om/nyheder`, OSO-2326) and the root share
 * image's tagline. The changelog LINES are content and stay Danish; the FAQ
 * has its own module, `aboutFaq`.
 */
export default defineMessages({
  da: {
    tagline: "Find dit fællesskab",

    /** The tab title, as the page's heading (OSO-1339). */
    title: "Om Theta",
    description:
      "Hvad Theta er, hvem der står bag, og svar på de spørgsmål, vi oftest får.",
    heading: "Om Theta",

    platformHeading: "Theta-platformen",
    lastUpdated: (when: string) => `Senest opdateret ${when}`,
    platformMission:
      "Theta er en non-profit og demokratisk ejet platform for digitale fællesskaber og offentlig debat: et sted uden falske profiler og afhængighedsskabende algoritmer. Vi håber, at Theta på sigt kan erstatte big techs platforme som det primære sted for danskerne at organisere sig.",
    /** What Theta holds, as sentences after the mission. */
    platformFeatures:
      "På Theta mødes vi i grupper, der kan være offentlige, private eller hemmelige, og deler opslag, kommentarer og dokumenter. Vi opretter begivenheder og mødes uden for skærmen, og vi skriver private beskeder til hinanden. Dit feed holder dig opdateret om dine grupper, uden at forsøge at fastholde dig, og verificeringen af profilerne på Theta sikrer dig, at det er rigtige mennesker, du interagerer med.",
    beta: "Theta er ikke færdig. Det, du ser her, er den første version. Vi kalder den Theta Beta. Nu skal vi udvikle den videre sammen med fonde, foreninger, digitale frivillige og alle jer, der bruger platformen.",
    guideLink: "Brugervejledning: Sådan kommer du i gang",
    /** The blog, "Nyheder fra Theta" (OSO-2326). */
    newsLink: "Læs nyheder fra holdet bag Theta",
    privacyLink: "Læs om, hvordan vi håndterer dine data",
    termsLink: "Læs vilkårene for brug",
    accessibilityLink: "Følg vores arbejde med tilgængelighed",

    projectHeading: "Theta-projektet",
    projectOwners:
      "Theta ejes af Foreningen Theta, hvor Røde Kors, Red Barnet og DGI sidder i bestyrelsen. Ejerkredsen skal vokse til mindst 50 organisationer i 2028.",
    projectStart:
      "Projektet er sat i gang af Os & Data, som leder og udvikler Theta i de første år, sammen med CAISA, Det Nationale Center for AI i Samfundet ved Københavns Universitet. Danske fonde betaler for første fase, fra december 2026 til december 2028.",
    linkDescription: "Læs projektbeskrivelsen",
    linkTeam: "Se holdet bag Theta",
    linkSupport: "Se hvem der bakker op",
    linkInterop: "Læs om interoperabilitet",

    faqHeading: "Ofte stillede spørgsmål",
    faqIntro:
      "Her får du svar på det meste: hvem der står bag, hvordan det bliver finansieret, hvad vi gør med dine data, og hvordan teknikken hænger sammen.",
    /** The topics' list, for a screen reader. */
    faqTopics: "Emner",
    /** On a phone, after a topic's name. */
    questionCount: (n: number) => `${n} spørgsmål`,

    appHeading: "Hent appen",
    appButton: "Sådan henter du Theta-appen",

    versionHeading: "Version",
    versionWeb: "Web",
    /** The server's (backend's) build. */
    versionServer: "Server",
    versionIphone: "iPhone",
    versionAndroid: "Android",
    /** Only in the app: the build this phone runs. */
    yourApp: "Din app",
    updated: (when: string) => `opdateret ${when}`,
    whatsNew: "Se Thetas nyeste ændringer",

    helpHeading: "Brug for hjælp?",
    /** `bulb` is the header's feedback icon, drawn in the sentence. */
    helpBulb: (bulb: ReactNode): ReactNode => (
      <>
        Er der noget, der ikke virker? Tryk på lampen {bulb} øverst til højre,
        og skriv, hvad der gik galt. Så lander det direkte hos holdet, der
        bygger Theta.
      </>
    ),
    /** The help box's four ways in, each a bold label before its address. */
    mailUs: "Send os en mail:",
    getStarted: "Kom i gang:",
    guideShort: "Brugervejledning",
    askUsers: "Spørg brugerne:",
    press: "Presse:",

    /** The changelog's title (OSO-2326: "Nyheder fra Theta" is the blog's now). */
    news: "Alle ændringer",
    newsDescription: "Hvad der er lavet om på Theta, dag for dag.",
    newsIntro: "Seneste ændringer på platformen",
    /** Shown on the English page only: the lines below it are not translated. */
    changelogInDanish: "",
    dayHeading: (day: number, month: string, year: number) =>
      `${day}. ${month} ${year}`,
    category: (c: Category) =>
      ({ tilfoejet: "Tilføjet", aendret: "Ændret", fikset: "Fikset" })[c],
    /** "3 ting tilføjet, 2 ting ændret og 4 ting fikset" */
    tally: (counts: CategoryCounts) => tallySentence(counts),
    /** Folds open every day older than the newest few. */
    showOlder: (days: number) =>
      `Vis ældre ændringer (${days} ${days === 1 ? "dag" : "dage"})`,
    hideOlder: "Skjul ældre ændringer",
    unknown: "ukendt",
    builtAt: (when: string) => `Bygget ${when}`,
  },
  en: {
    tagline: "Find your community",

    title: "About Theta",
    description:
      "What Theta is, who is behind it, and answers to the questions we are asked most.",
    heading: "About Theta",

    platformHeading: "The Theta platform",
    lastUpdated: (when: string) => `Last updated ${when}`,
    platformMission:
      "Theta is a non-profit, democratically owned platform for digital communities and public debate: a place without fake profiles and addictive algorithms. We hope that in time Theta can replace big tech’s platforms as the main place for Danes to organise.",
    platformFeatures:
      "On Theta we meet in groups, which can be public, private or secret, and share posts, comments and documents. We create events and meet away from the screen, and we send each other private messages. Your feed keeps you up to date on your groups without profiting off your attention, and profile verification assures you that everyone on Theta is human.",
    beta: "Theta isn’t finished. What you see here is the first version. We call it Theta Beta. Now we will continue the development along with foundations, associations, digital volunteers and all of you using the platform.",
    guideLink: "User guide: Getting started",
    newsLink: "Read news from the team behind Theta",
    privacyLink: "See how we handle your data",
    termsLink: "Read the terms of use (Danish)",
    accessibilityLink: "Follow our work on accessibility",

    projectHeading: "The Theta project",
    projectOwners:
      "Theta is owned by Foreningen Theta (the Theta Association), whose board includes the Danish Red Cross, Save the Children Denmark and DGI. The circle of owners is set to grow to at least 50 organisations in 2028.",
    projectStart:
      "The project was started by Os & Data, which leads and develops Theta in its first years, in association with CAISA, the National Centre for Artificial Intelligence in Society at the University of Copenhagen. Danish foundations fund the first phase, from December 2026 to December 2028.",
    linkDescription: "Read the project description (Danish)",
    linkTeam: "See the team behind Theta (Danish)",
    linkSupport: "See the list of supporters (Danish)",
    linkInterop: "Read about interoperability (Danish)",

    faqHeading: "Frequently asked questions",
    /** Empty: the English page goes straight from the heading to the topics. */
    faqIntro: "",
    faqTopics: "Topics",
    questionCount: (n) => `${n} ${n === 1 ? "question" : "questions"}`,

    appHeading: "Get the app",
    appButton: "How to get the Theta app",

    versionHeading: "Version",
    versionWeb: "Web",
    versionServer: "Server",
    versionIphone: "iPhone",
    versionAndroid: "Android",
    yourApp: "Your app",
    updated: (when) => `updated ${when}`,
    whatsNew: "See Theta’s latest changes",

    helpHeading: "Need help?",
    helpBulb: (bulb) => (
      <>
        Is something not working? Tap the lamp {bulb} in the top right and tell
        us what went wrong. It goes straight to the team building Theta.
      </>
    ),
    mailUs: "Send us an email:",
    getStarted: "Get started:",
    guideShort: "User guide",
    askUsers: "Ask the users:",
    press: "Press:",

    news: "All changes",
    newsDescription: "What has changed on Theta, day by day.",
    newsIntro: "Latest changes to the platform",
    changelogInDanish: "The changelog is written in Danish.",
    dayHeading: (day, month, year) => `${day} ${month} ${year}`,
    category: (c) =>
      ({ tilfoejet: "Added", aendret: "Changed", fikset: "Fixed" })[c],
    tally: (counts) => {
      const parts = (Object.keys(TALLY_WORD_EN) as Category[])
        .filter((c) => counts[c] > 0)
        .map((c) => `${counts[c]} ${TALLY_WORD_EN[c]}`);
      if (parts.length <= 1) return parts[0] ?? "";
      return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
    },
    showOlder: (days) =>
      `Show older changes (${days} ${days === 1 ? "day" : "days"})`,
    hideOlder: "Hide older changes",
    unknown: "unknown",
    builtAt: (when) => `Built ${when}`,
  },
  kl: {
    tagline: "Peqataaffigerusutat nassaariuk",

    title: "Theta pillugu",
    // Unreviewed Greenlandic (2026-12-04, OSO-1684): every key from here down to
    // `press` is a new text for the rebuilt page, drafted from existing kl wording.
    description:
      "Theta suua, kikkut tunuaniinnersut, apeqqutinullu akulikinnerpaamik apeqqutigineqartartunut akissutit.",
    heading: "Theta pillugu",

    platformHeading: "Theta-platformi",
    lastUpdated: (when: string) => `Kingullermik nutarterneqarpoq ${when}`,
    platformMission:
      "Theta tassaavoq platformi iluanaarniutaanngitsoq demokratiskiusumillu pigineqartoq, peqatigiinnernut digitaliusunut tamanullu ammasumik oqallinnermut atugassaq: sumiiffik profilinik salloqittaatinik algoritminillu atuivallaalersitsisunik peqanngitsoq. Neriuppugut Theta piffissap ingerlanerani big tech-ip platformiinut taartaasinnaassasoq, danskit aaqqissuuffigisartagaattut pingaarnertut.",
    platformFeatures:
      "Theta-mi eqimattani naapittarpugut, tamanut ammasuusinnaasuni, matoqqasuusinnaasuni toqqortaasinnaasuniluunniit, allagarsiussanillu, oqaaseqaatinik allakkianillu siammarterisarluta. Pisussanik pilersitsisarpugut isiginnaarutillu avataani naapittarluta, oqariartuutinillu matoqqasunik imminnut allaffigeqatigiittarpugut. Saqqaata eqimattatit pillugit malinnaatittarpaatit, tigummiinnarniarnak, Theta-milu profilit uppernarsarneqartarnerisa qulakkeerpaa inuit piviusut attaveqarfigigitit.",
    beta: "Theta suli naammassinngilaq. Maani takusat tassaavoq versioni siulleq. Theta Beta-mik taasarparput. Maanna aningaasaateqarfiit, peqatigiiffiit, digitalikkut kajumissutsiminnik sulisut ilissilu platformimik atuisut tamassi peqatigalusi ineriartorteqqissavarput.",
    guideLink: "Atuisunut ilitsersuut: Aallartinneq",
    newsLink: "Theta-mik sanaartortunit nutaarsiassat atuakkit",
    privacyLink: "Paasissutissatit qanoq suliarisarnerivut atuaruk",
    termsLink: "Atuinermut piumasaqaatit atuakkit (qallunaatut)",
    accessibilityLink: "Tikinneqarsinnaassutsimik suliarput malinnaaffigiuk",

    projectHeading: "Theta-suliniut",
    projectOwners:
      "Theta Foreningen Theta-mit pigineqarpoq, tassanilu Røde Kors, Red Barnet aamma DGI siulersuisuni ilaasortaapput. Piginnittut 2028-mi minnerpaamik kattuffinnut 50-inut amerlisinneqassapput.",
    projectStart:
      "Suliniut Os & Data-mit aallartinneqarpoq, taassumalu ukiuni siullerni Theta aqullugulu ineriartortippaa, CAISA, Det Nationale Center for AI i Samfundet, Københavns Universitet-imiittoq, peqatigalugu. Danmarkimi aningaasaateqarfiit immikkoortoq siulleq, decembari 2026-imit decembari 2028-mut, akilerpaat.",
    linkDescription: "Suliniutip nassuiaataa atuaruk (qallunaatut)",
    linkTeam: "Theta-p tunuani sulisut takukkit (qallunaatut)",
    linkSupport: "Kikkut tapersersuinersut takuuk (qallunaatut)",
    linkInterop: "Interoperabilitet pillugu atuarnerugit (qallunaatut)",

    faqHeading: "Apeqqutit akulikitsumik apeqqutigineqartartut",
    faqIntro:
      "Maani apeqqutit amerlanerpaat akissutissarsisinnaavatit: kikkut tunuaniinnersut, qanoq aningaasalersorneqarnersoq, paasissutissatit qanoq suliarisarnerivut, teknikkilu qanoq ataqatigiinnersoq.",
    faqTopics: "Sammisat",
    questionCount: (n) => (n === 1 ? "apeqqut 1" : `apeqqutit ${n}`),

    appHeading: "App aajuk",
    appButton: "Theta-app ima aasinnaavat",

    versionHeading: "Versioni",
    versionWeb: "Web",
    versionServer: "Server",
    versionIphone: "iPhone",
    versionAndroid: "Android",
    yourApp: "App-it",
    updated: (when) => `${when} nutarterneqarpoq`,
    whatsNew: "Theta-p allannguutai kingulliit takukkit",

    helpHeading: "Ikiortissarsiorpit?",
    helpBulb: (bulb) => (
      <>
        Arlaannik atorsinnaanngitsoqarpa? Qulleq {bulb} qulaani talerpiup
        tungaaniittoq tooruk, sunalu ajutoorsimanersoq allallugu. Taava
        Theta-mik sanasunut toqqaannartumik apuutissaaq.
      </>
    ),
    mailUs: "E-mailikkut allaffigitigut:",
    getStarted: "Aallartigit:",
    guideShort: "Atuisunut ilitsersuut",
    askUsers: "Atuisut aperikkit:",
    press: "Tusagassiuutit:",

    news: "Allannguutit tamarmik",
    newsDescription: "Theta-mi suut allanngortinneqarsimanersut, ullormiit ullormut.",
    newsIntro: "Allannguutit kingulliit",
    changelogInDanish: "Allannguutit qallunaatut allassimapput.",
    dayHeading: (day, month, year) => `${day}. ${month} ${year}`,
    category: (c) =>
      ({
        tilfoejet: "Ilanngussat",
        aendret: "Allanngortitat",
        fikset: "Aaqqitat",
      })[c],
    tally: (counts) => {
      const word: Record<Category, [string, string]> = {
        tilfoejet: ["ilanngussaq", "ilanngussat"],
        aendret: ["allanngortitaq", "allanngortitat"],
        fikset: ["aaqqitaq", "aaqqitat"],
      };
      const parts = (Object.keys(word) as Category[])
        .filter((c) => counts[c] > 0)
        .map((c) => `${word[c][counts[c] === 1 ? 0 : 1]} ${counts[c]}`);
      if (parts.length <= 1) return parts[0] ?? "";
      return `${parts.slice(0, -1).join(", ")} aamma ${parts[parts.length - 1]}`;
    },
    showOlder: (days) =>
      `Allannguutit pisoqaanerusut takukkit (${days === 1 ? "ulloq 1" : `ullut ${days}`})`,
    hideOlder: "Allannguutit pisoqaanerit toqqukkit",
    unknown: KL_UNKNOWN,
    builtAt: (when) =>
      when === KL_UNKNOWN
        ? "Ilisimaneqanngitsumik sanaaq"
        : `${when} sananeqarpoq`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "description",
    "platformHeading",
    "lastUpdated",
    "platformMission",
    "platformFeatures",
    "beta",
    "guideLink",
    "newsLink",
    "getStarted",
    "guideShort",
    "privacyLink",
    "termsLink",
    "accessibilityLink",
    "projectHeading",
    "projectOwners",
    "projectStart",
    "linkDescription",
    "linkTeam",
    "linkSupport",
    "linkInterop",
    "faqHeading",
    "faqIntro",
    "faqTopics",
    "questionCount",
    "appHeading",
    "appButton",
    "versionHeading",
    "versionWeb",
    "versionServer",
    "versionIphone",
    "versionAndroid",
    "yourApp",
    "updated",
    "whatsNew",
    "helpHeading",
    "helpBulb",
    "mailUs",
    "askUsers",
    "press",
    "newsDescription",
    "news",
  ],
});
