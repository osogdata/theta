import type { components } from "@theta/api-client";
import { defineMessages, klCase } from "../core";

/** The tuneable factors `/meta` publishes (`policy.groupRank.weights`), one name each. */
export type GroupRankWeight = keyof components["schemas"]["GroupRankPolicy"]["weights"];

const WEIGHTS_DA: Record<GroupRankWeight, string> = {
  sizeWeight: "Vægt for antal medlemmer",
  activePeopleWeight: "Vægt for folk, der har skrevet",
  joinsWeight: "Vægt for nye medlemmer",
  windowDays: "Dage, der tælles med for aktivitet og nye medlemmer",
  dormantDays: "Dage uden opslag og kommentarer, før en gruppe regnes for stille",
  dormantMultiplier: "Gange med for en stille gruppe",
  subgroupMultiplier: "Gange med for en undergruppe",
  nearPostnummer: "Tillæg for samme postnummer",
  nearKommune: "Tillæg for samme kommune",
  nearRegion: "Tillæg for samme region",
  peopleYouKnowWeight: "Vægt for folk, du kender",
  knownGroupMaxMembers: "Største gruppe, hvor man regnes for at kende hinanden",
};

const WEIGHTS_EN: Record<GroupRankWeight, string> = {
  sizeWeight: "Weight for the number of members",
  activePeopleWeight: "Weight for people who have posted",
  joinsWeight: "Weight for new members",
  windowDays: "Days counted for activity and new members",
  dormantDays: "Days without posts or comments before a group counts as quiet",
  dormantMultiplier: "Multiplier for a quiet group",
  subgroupMultiplier: "Multiplier for a subgroup",
  nearPostnummer: "Bonus for the same postcode",
  nearKommune: "Bonus for the same municipality",
  nearRegion: "Bonus for the same region",
  peopleYouKnowWeight: "Weight for people you know",
  knownGroupMaxMembers: "Largest group where people count as knowing each other",
};

// Unreviewed Greenlandic (2026-11-05, OSO-1430): drafted from the glossary's
// terms (eqimattaq/eqimattat, ilaasortat, allagarsiussat, oqaaseqaatit,
// postnormu, kommuuni, nunap immikkoortua), for the next oversaet round.
const WEIGHTS_KL: Record<GroupRankWeight, string> = {
  sizeWeight: "Ilaasortat amerlassusiisa oqimaassusaat",
  activePeopleWeight: "Allattut oqimaassusaat",
  joinsWeight: "Ilaasortat nutaat oqimaassusaat",
  windowDays: "Ullut peqataaneq ilaasortallu nutaat naatsorsorneqartut",
  dormantDays: "Ullut allagarsiussaqanngitsut oqaaseqaateqanngitsullu, eqimattaq nipaatsutut naatsorsorneqalertinnagu",
  dormantMultiplier: "Eqimattamut nipaatsumut amerlisaat",
  subgroupMultiplier: "Eqimattap ataaniittumut amerlisaat",
  nearPostnummer: "Allakkeriviup normuata assigiinneranut ilassut",
  nearKommune: "Kommunip assigiinneranut ilassut",
  nearRegion: "Nunap immikkoortuata assigiinneranut ilassut",
  peopleYouKnowWeight: "Ilisarisimasatit oqimaassusaat",
  knownGroupMaxMembers: "Eqimattaq anginerpaaq, ilaasortat imminnut ilisarisimasutut naatsorsorneqarfiat",
};

/**
 * A factor's name, or `undefined` for one the server added after this was
 * written: the page shows its key under the name either way, so it is never blank.
 */
const nameOf = (names: Record<GroupRankWeight, string>, key: string): string | undefined =>
  names[key as GroupRankWeight] as string | undefined;

/**
 * "SÅDAN VIRKER ANBEFALET" (`/om/anbefalet`, OSO-1430): what lifts a group in
 * Udforsk grupper's default order and what lowers it, in plain words, then
 * the formula and its current numbers. Every number is an argument, read
 * from `/meta`; the formula is written here, in the reader's language, from
 * the weights, rather than shown as the server's English string.
 */
export default defineMessages({
  da: {
    title: "Sådan virker Anbefalet",
    intro:
      "Anbefalet er den rækkefølge, grupperne står i, når du åbner Udforsk grupper. Den skal hjælpe dig med at finde grupper, hvor der sker noget. Den gætter ikke på, hvad du interesserer dig for. Den ser på, hvor mange der er med og skriver, om gruppen er tæt på dig, og om folk, du kender, er med.",
    liftsHeading: "Det får en gruppe til at stå højere",
    liftActive: (days: string) =>
      `Mange forskellige mennesker har skrevet opslag eller kommentarer i den de seneste ${days} dage. Det er antallet af mennesker, der tæller, ikke hvor meget én person skriver.`,
    liftJoins: (days: string) => `Den har fået nye medlemmer de seneste ${days} dage.`,
    liftNear:
      "Den hører til tæt på dig: i dit postnummer, din kommune eller din region. Det regnes ud fra det område, du har valgt på din profil.",
    liftKnown: (max: string) =>
      `Folk, du kender, er med i den. Det er folk, du deler en gruppe med, som har under ${max} medlemmer. Det tæller kun i offentlige grupper, så ingen kan regne ud, hvem der er med i en privat gruppe.`,
    lowersHeading: "Det får en gruppe til at stå lavere",
    lowerFew: "Den har meget få medlemmer.",
    lowerSubgroup: "Den er en undergruppe af en gruppe, du ikke selv er medlem af.",
    lowerDormant: (days: string) => `Ingen har skrevet et opslag eller en kommentar i den i ${days} dage.`,
    goodToKnowHeading: "Godt at vide",
    neverHidden: "Ingen gruppe bliver skjult. Anbefalet bestemmer kun rækkefølgen.",
    privateSame:
      "En privat gruppe får point for medlemmer, aktivitet og nærhed på samme måde som en offentlig. Kun folk, du kender, tæller ikke med i private grupper.",
    ownLast: "Dine egne grupper står til sidst, så du først ser dem, du ikke kender endnu.",
    search:
      "Når du søger, står de grupper først, hvis navn begynder med det, du skrev. Så kommer dem, hvor et ord i navnet begynder med det, eller hvor det står et andet sted i navnet. Til sidst kommer dem, hvor det kun står i beskrivelsen eller stedet. Inden for hver af de tre bestemmer pointene rækkefølgen. Dine egne grupper står stadig til sidst, også når du søger.",
    signedOut: "Er du ikke logget ind, tæller kun det, der handler om selve gruppen.",
    formulaSummary: "Se formlen",
    formulaGroupHeading: "Gruppens point",
    formulaYouHeading: "Gruppens plads på din liste",
    formulaWhere: "Tegnene betyder",
    condDormant: "hvis stille",
    condSubgroup: "hvis undergruppe",
    condPostnummer: "samme postnummer",
    condKommune: "samme kommune",
    condRegion: "samme region",
    condOtherwise: "ellers",
    legendP: "gruppens point",
    legendS: "gruppens plads på din liste",
    legendM: "antal medlemmer",
    legendA: (days: string) =>
      `antal forskellige folk, der har skrevet et opslag eller en kommentar de seneste ${days} dage`,
    legendJ: (days: string) => `antal nye medlemmer de seneste ${days} dage`,
    legendK: (max: string) =>
      `antal folk, du kender, i gruppen: folk, du deler en gruppe under ${max} medlemmer med. Altid 0 i en privat gruppe`,
    legendDormant: (days: string) => `»Stille« betyder, at ingen har skrevet et opslag eller en kommentar i ${days} dage.`,
    legendSubgroup: "»Undergruppe« betyder en undergruppe af en gruppe, du ikke er medlem af.",
    formulaLog:
      "log₂(1 + antal) vokser langsomt: 1 giver 1, 3 giver 2, 7 giver 3 og 15 giver 4. Hver fordobling giver ét point mere, så en meget stor gruppe ikke skubber alle andre væk.",
    formulaEnd: "Flest point står først.",
    factorsHeading: "Tallene i formlen",
    factorsIntro: "Tallene kan justeres. Her er dem, der gælder lige nu.",
    factor: "Hvad",
    value: "Værdi",
    weight: (key: string) => nameOf(WEIGHTS_DA, key),
    loadFailed: "Siden kunne ikke indlæses.",
  },
  en: {
    title: "How Recommended works",
    intro:
      "Recommended is the order the groups are in when you open Explore groups. It is there to help you find groups where things are happening. It does not guess what you are interested in. It looks at how many people are in a group and take part, whether it is near you, and whether people you know are in it.",
    liftsHeading: "What moves a group up",
    liftActive: (days) =>
      `Many different people have posted or commented in it in the last ${days} days. It is the number of people that counts, not how much one person writes.`,
    liftJoins: (days) => `It has gained new members in the last ${days} days.`,
    liftNear:
      "It belongs near you: in your postcode, your municipality or your region. This is worked out from the area you chose on your profile.",
    liftKnown: (max) =>
      `People you know are in it. They are people you share a group of fewer than ${max} members with. This only counts for public groups, so nobody can work out who is in a private group.`,
    lowersHeading: "What moves a group down",
    lowerFew: "It has very few members.",
    lowerSubgroup: "It is a subgroup of a group you are not a member of.",
    lowerDormant: (days) => `Nobody has written a post or a comment in it for ${days} days.`,
    goodToKnowHeading: "Good to know",
    neverHidden: "No group is ever hidden. Recommended only decides the order.",
    privateSame:
      "A private group gets points for members, activity and nearness the same way as a public one. Only people you know do not count in private groups.",
    ownLast: "Your own groups come last, so you first see the ones you do not know yet.",
    search:
      "When you search, the groups whose name starts with what you typed come first. Then come those where a word in the name starts with it, or where it is elsewhere in the name. Last come those where it is only in the description or place. Within each of the three, the points decide the order. Your own groups still come last, also when you search.",
    signedOut: "If you are not signed in, only what is about the group itself counts.",
    formulaSummary: "See the formula",
    formulaGroupHeading: "The group's points",
    formulaYouHeading: "The group's place on your list",
    formulaWhere: "What the letters mean",
    condDormant: "if quiet",
    condSubgroup: "if subgroup",
    condPostnummer: "same postcode",
    condKommune: "same municipality",
    condRegion: "same region",
    condOtherwise: "otherwise",
    legendP: "the group's points",
    legendS: "the group's place on your list",
    legendM: "number of members",
    legendA: (days) => `number of different people who wrote a post or a comment in the last ${days} days`,
    legendJ: (days) => `number of new members in the last ${days} days`,
    legendK: (max) =>
      `number of people you know in the group: people you share a group of under ${max} members with. Always 0 in a private group`,
    legendDormant: (days) => `"Quiet" means nobody has written a post or a comment for ${days} days.`,
    legendSubgroup: '"Subgroup" means a subgroup of a group you are not a member of.',
    formulaLog:
      "log₂(1 + number) grows slowly: 1 gives 1, 3 gives 2, 7 gives 3 and 15 gives 4. Each doubling gives one point more, so a very large group does not push every other group away.",
    formulaEnd: "Most points come first.",
    factorsHeading: "The numbers in the formula",
    factorsIntro: "The numbers can be adjusted. These are the ones in use right now.",
    factor: "What",
    value: "Value",
    weight: (key) => nameOf(WEIGHTS_EN, key),
    loadFailed: "The page could not be loaded.",
  },
  // Unreviewed Greenlandic (2026-11-05, OSO-1430), short on purpose: for the
  // next oversaet.theta.dk round.
  kl: {
    title: "Inassut ima atorneqartarpoq",
    intro:
      "Eqimattat tulleriiaartut inissisimaffiat inassutaasoq Eqimattat misissugassat ammaraanni takuneqartussaavoq. Taanna iluaqutigalugu eqimattat pisoqarfiusut nassaarisinnaavatit. Sunik soqutigisaqarnersutit eqqoriaaneq ajorpoq. Qimerloortarpai peqataasut amerlassusaat allaaseralugulu eqimattat ilinnut qanittumiinnersut kiisalu inunnik peqataasunik ilisarisimasaqarnersutit.",
    liftsHeading: "Eqimattap qulaatungaaniinneranut pissutaasoq",
    liftActive: (days) =>
      `Inuit amerlasuut ullut kingulliit ${klCase(days, "-mi", "-imi")} allagarsiussanik oqaaseqaatinilluunniit allattarput. Inuit amerlassusaat pingaarneruvoq, inuup ataatsip allattagaanut sanilliullugu.`,
    liftJoins: (days) => `Ullut ${days} kingulliit ilaasortanik nutaanik pissarsivoq.`,
    liftNear: "Ilinnut qanittumiippoq: allakkeriviup normunnut, kommuninnut imaluunniit nunap immikkoortuani najugaqarfinnut. Profilinni sumiiffiit malillugu toqqagaavoq.",
    liftKnown: (max) =>
      `Ilisarisimasatit ilaasortaapput. Taakku tassaapput inuit eqimattami ${max} inorlugit ilaasortalimmi peqatigisatit. Eqimattani tamanut ammasuni taamaallaat peqataasunik kisitsisoqartarpoq, taamaammat eqimattami matoqqasumi kikkut ilaasortaanersut paasineqarsinnaanngilaq.`,
    lowersHeading: "Eqimattamik ammut nusutsisartut",
    lowerFew: "Ilaasortai ikittuinnaapput.",
    lowerSubgroup: "Eqimattap ataaniittuuvoq, eqimattami ilaasortaaffiginngisanni.",
    lowerDormant: (days) => `Ulluni ${klCase(days, "-ni", "-ini")} allagarsiussaqarnanilu oqaaseqaateqanngilaq.`,
    goodToKnowHeading: "Qujanarpoq paasillugu",
    neverHidden: "Eqimattat isertuunneqanngillat. Inassutip tulleriissaarineq kisiat aalajangersartarpaa.",
    privateSame: "Eqimattaq matoqqasoq ilaasortanut, sammisanut qanissutsimullu pointinik pissarsisarpoq, soorlu eqimattaq tamanut ammasoq. Taamaallaat ilisarisimasatit eqimattani matoqqasuni pointinik pilersitsineq ajorput.",
    ownLast: "Eqimattat peqataaffigisatit kingullerpaajupput, taamaammat suli ilisarisimalinngisatit siulliullugit takussavatit.",
    search:
      "Ujaasigaangavit eqimattat allatappit aallartissutaannik taaguutillit siulliullutik saqqummertarput. Tulliullutik saqqummertarput taaguummi oqaatsimik aallartissutillit imaluunniit taaguutip ilaaniittortallit. Kingulliullutik saqqummertarput taamaallaat nassuiaammiittut imaluunniit inissisimaffimmiittut. Taakkunani pingasuni tamani pointit tulleriinnernut aalajangiisuusarput. Eqimattat peqataaffigisatit kingulliullutik saqqummertarput, aamma ujarlernerni.",
    signedOut: "Isersimanngikkuit eqimattamut imminermut tunngasut taamaallaat naatsorsuutaasinnaapput.",
    formulaSummary: "Naatsorsueriaaseq takuuk",
    formulaGroupHeading: "Eqimattap pointii",
    formulaYouHeading: "Eqimattap allattorsimaffinni inissisimaffia",
    formulaWhere: "Naqinnerit isumaat",
    condDormant: "nipaallisimappat",
    condSubgroup: "eqimattap ataaniittuuppat",
    condPostnummer: "assinganik allakkerisarfiup normulik",
    condKommune: "assigiimmik kommuneqarfilik",
    condRegion: "assinganik nunap immikkoortulik",
    condOtherwise: "taamaanngippat",
    legendP: "eqimattap pointii",
    legendS: "eqimattap allattorsimaffinni inissisimaffia",
    legendM: "ilaasortat amerlassusaat",
    legendA: (days) => `ullut ${days} kingulliit allagarsiussanik oqaaseqaatinilluunniit allattut amerlassusaat`,
    legendJ: (days) => `ullut ${days} kingulliit ilaasortat nutaat amerlassusaat`,
    legendK: (max) =>
      `eqimattami ilisarisimasappit amerlassusaat: inuit eqimattami ${max} inorlugit ilaasortallip ataani peqatigisatit. Tamatigut 0-iuvoq eqimattami matoqqasumi`,
    legendDormant: (days) =>
      `»Nipaatsoq« isumaqarpoq ulluni ${days} ilanngussamik oqaaseqaammilluunniit allattoqarsimannginnera.`,
    legendSubgroup: "»Eqimattap ataaniittoq« isumaqarpoq eqimattap ilaasortaaffiginngisavit ataaniittoq.",
    formulaLog: "log₂(1 + amerlassusii) annertusiartorusaarpoq: 1 1-imik, 3 2-mik, 7 3-mik, aamma 15 4-mik pilersitsipput. Marloriaatinngortut pointimik ataatsimik amerlisarput, eqimattat angivallaalerlutik allanik tamanik ajattaannginniassammata.",
    formulaEnd: "Pointit amerlanerpaat siulliupput.",
    factorsHeading: "Naatsorsuummi kisitsisit",
    factorsIntro: "Kisitsisit allanngortinneqarsinnaapput. Uku massakkut atuupput.",
    factor: "Suna",
    value: "Nalinga",
    weight: (key) => nameOf(WEIGHTS_KL, key),
    loadFailed: "Qupperneq aaneqarsinnaanngilaq.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "weight", "privateSame",
    "liftKnown",
  ],
});
