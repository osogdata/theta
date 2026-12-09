import type { components } from "@theta/api-client";
import { defineMessages } from "../core";

export type IllegalContentCategory = components["schemas"]["IllegalContentCategory"];

/** The categories in the form's order, as the web's `ILLEGAL_CONTENT_CATEGORIES`. */
export const ILLEGAL_CONTENT_CATEGORIES: readonly IllegalContentCategory[] = [
  "threats",
  "hate_speech",
  "child_sexual_material",
  "intimate_images",
  "fraud",
  "other",
];

const CATEGORY_DA: Record<IllegalContentCategory, string> = {
  threats: "Trusler eller vold",
  hate_speech: "Hadtale",
  child_sexual_material: "Seksuelt materiale med børn",
  intimate_images: "Deling af intime billeder uden samtykke",
  fraud: "Svindel",
  other: "Andet ulovligt",
};
const CATEGORY_EN: Record<IllegalContentCategory, string> = {
  threats: "Threats or violence",
  hate_speech: "Hate speech",
  child_sexual_material: "Sexual material involving children",
  intimate_images: "Sharing intimate images without consent",
  fraud: "Fraud",
  other: "Other illegal content",
};

const en = {
  routeLegend: "What is the report about?",
  routeRules: "Breaks the group's rules",
  routeRulesHint: "Goes to the group's admins.",
  routeRulesHintDm: "Goes to the admins of a group you share.",
  routeIllegal: "Illegal content",
  routeIllegalHint: "Goes to Theta. The group's admins won't be told.",
  categoryLegend: "What kind of illegal content?",
  category: (category: IllegalContentCategory) => CATEGORY_EN[category],
  more: "Tell us more (optional)",
  moreRequired: "Say briefly what is illegal",
  thanks: "Thanks for your report",
  receipt: "Theta's team will look at it. The group's admins won't be told.",
  already: "You've already reported this to Theta. The team is looking at it.",
  failed: "The report wasn't sent. Please try again.",
  introDm: "The report goes to Theta. Theta's staff can see the messages from this person in this conversation.",
  onlyIllegal: "The report goes to Theta, as illegal content. The group's admins won't be told.",
  dmReportedAdmins: "You've already reported this person to a group's admins. You can still report illegal content to Theta.",
  dmReportedStaff: "You've already reported this person to Theta. You can still report illegal content.",
  dmReportedIllegal: "You've already reported illegal content from this person to Theta.",
};

/**
 * "ULOVLIGT INDHOLD" (OSO-1594): the Anmeld page's first choice, between the
 * group's admins and Theta, the six categories and the receipt. The web's
 * `illegalReport` messages, word for word.
 */
export default defineMessages({
  da: {
    routeLegend: "Hvad handler anmeldelsen om?",
    routeRules: "Bryder gruppens regler",
    routeRulesHint: "Går til gruppens administratorer.",
    routeRulesHintDm: "Går til administratorerne i en gruppe, I deler.",
    routeIllegal: "Ulovligt indhold",
    routeIllegalHint: "Går til Theta. Gruppens administratorer får det ikke at vide.",
    categoryLegend: "Hvilken slags ulovligt indhold?",
    category: (category: IllegalContentCategory) => CATEGORY_DA[category],
    more: "Fortæl gerne mere (valgfrit)",
    moreRequired: "Skriv kort, hvad der er ulovligt",
    thanks: "Tak for din anmeldelse",
    receipt: "Thetas team kigger på den. Gruppens administratorer får det ikke at vide.",
    already: "Du har allerede anmeldt det her til Theta. Teamet kigger på det.",
    failed: "Anmeldelsen blev ikke sendt. Prøv igen.",
    /** Under the choice, a person reported as illegal content where a group is shared. */
    introDm: "Anmeldelsen går til Theta. Thetas medarbejdere kan se beskederne fra personen i denne samtale.",
    /** Over the categories when Theta's is the only route open: a moderator, a non-member, a rule report already filed. */
    onlyIllegal: "Anmeldelsen går til Theta som ulovligt indhold. Gruppens administratorer får det ikke at vide.",
    /** A person in a conversation: one of the two reports is filed, and the other is the form. */
    dmReportedAdmins: "Du har allerede anmeldt personen til en gruppes administratorer. Du kan stadig anmelde ulovligt indhold til Theta.",
    dmReportedStaff: "Du har allerede anmeldt personen til Theta. Du kan stadig anmelde ulovligt indhold.",
    dmReportedIllegal: "Du har allerede anmeldt ulovligt indhold fra personen til Theta.",
  },
  en,
  // A first draft (2026-11-30) for the translator; Danish to readers until she has reviewed it.
  kl: {
    routeLegend: "Nalunaarutiginninneq sumut tunngava?",
    routeRules: "Eqimattap malittarisassaanik unioqqutitsivoq",
    routeRulesHint: "Eqimattap aqutsisuinut ingerlavoq.",
    routeRulesHintDm: "Eqimattami marluullusi ilaasortaaffigisassinni aqutsisunut ingerlavoq.",
    routeIllegal: "Imarisaq inatsisinik unioqqutitsisoq",
    routeIllegalHint: "Theta-mut ingerlavoq. Eqimattap aqutsisui ilisimatinneqassanngillat.",
    categoryLegend: "Imarisami inatsisinik unioqqutitsineq qanoq ittoq?",
    category: (category: IllegalContentCategory) =>
      ({
        threats: "Sioorasaarineq iml. nakuuserneq",
        hate_speech: "Uumissuilluni oqalunneq",
        child_sexual_material: "Meeqqanik kinguaassiutitigut kannguttaatsuliornermut tunngasut",
        intimate_images: "Akuerineqarnani assinik qaninngoornermut tunngasunik siammarterineq",
        fraud: "Peqquserlunneq",
        other: "Inerteqqutaasut allat",
      })[category],
    more: "Annertunerusumik oqaluttuarit (piumagaanni)",
    moreRequired: "Qanoq inatsisinik unioqqutitsinersoq naatsumik allaguk",
    thanks: "Nalunaarutiginninninnut qujanaq",
    receipt: "Theta-p sulisuisa misissussavaat. Eqimattap aqutsisui ilisimatinneqassanngillat.",
    already: "Una Theta-mut nalunaarutigereerpat. Sulisut misissorpaat.",
    failed: "Nalunaarutiginninneq nassiunneqanngilaq. Misileeqqigit.",
    introDm: "Nalunaarutiginninneq Theta-mut ingerlavoq. Theta-p sulisuisa inuup oqaloqatigiinnermi matumani oqariartuutai takusinnaavaat.",
    onlyIllegal: "Imarisap inatsisinik unioqqutitsineranik nalunaarutiginninneq Theta-mut ingerlavoq. Eqimattap aqutsisui ilisimatinneqassanngillat.",
    dmReportedAdmins: "Inuk eqimattap aqutsisuinut nalunaarutigereerpat. Imarisami inatsisinik unioqqutitsineq suli Theta-mut nalunaarutigisinnaavat.",
    dmReportedStaff: "Inuk Theta-mut nalunaarutigereerpat. Imarisaq inatsisinik unioqqutitsisoq suli nalunaarutigisinnaavat.",
    dmReportedIllegal: "Inuup taassuma imarisani inatsisinik unioqqutitsinera Thetamut nalunaarutigereerpat.",
  },
  klPending: [
    "category",
  ],
});
