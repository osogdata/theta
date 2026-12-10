import { defineMessages } from "../core";

/**
 * "Fortryd navneskift" (`/navn/fortryd/<token>`): the page a name change's
 * mail links to, whose button puts the previous name and the 30-day wait
 * back (backend drizzle/0197). "For mange forsøg" and "Noget gik galt" are
 * `auth`'s.
 */
export default defineMessages({
  da: {
    title: "Fortryd navneskift",
    intro:
      "Var det ikke dig, der skiftede dit navn? Så kan du sætte det gamle navn tilbage her. Det tæller ikke med i de 30 dage, før du kan skifte navn igen.",
    undo: "Fortryd ændringen",
    undoing: "Fortryder …",
    doneHeading: "Dit navn er sat tilbage",
    doneName: (name: string) => `Dit navn er nu ${name}.`,
    signedOut: "Du er logget ud på alle enheder for en sikkerheds skyld.",
    verifiedNameOff:
      "Det blå flueben kan slås til igen med MitID under Indstillinger › Verificering. Det tæller ikke som et navneskift.",
    linkGone: "Linket er brugt eller udløbet.",
    logIn: "Log ind",
  },
  en: {
    title: "Undo name change",
    intro:
      "Wasn't it you who changed your name? Then you can put the old name back here. It doesn't count towards the 30 days before you can change your name again.",
    undo: "Undo the change",
    undoing: "Undoing …",
    doneHeading: "Your name has been put back",
    doneName: (name) => `Your name is now ${name}.`,
    signedOut: "You have been signed out on all devices, to be safe.",
    verifiedNameOff:
      "The blue check can be turned on again with MitID under Settings › Verification. It doesn't count as a name change.",
    linkGone: "The link has been used or has expired.",
    logIn: "Log in",
  },
  kl: {
    // Danish until the translator has a draft (klPending).
    title: "Fortryd navneskift",
    intro:
      "Var det ikke dig, der skiftede dit navn? Så kan du sætte det gamle navn tilbage her. Det tæller ikke med i de 30 dage, før du kan skifte navn igen.",
    undo: "Fortryd ændringen",
    undoing: "Fortryder …",
    doneHeading: "Dit navn er sat tilbage",
    doneName: (name) => `Dit navn er nu ${name}.`,
    signedOut: "Du er logget ud på alle enheder for en sikkerheds skyld.",
    verifiedNameOff:
      "Det blå flueben kan slås til igen med MitID under Indstillinger › Verificering. Det tæller ikke som et navneskift.",
    linkGone: "Linket er brugt eller udløbet.",
    logIn: "Log ind",
  },
  klPending: [
    "title", "intro", "undo", "undoing", "doneHeading", "doneName", "signedOut", "verifiedNameOff", "linkGone", "logIn",
  ],
});
