import type { ReactNode } from "react";
import { defineMessages } from "../core";

/** `/indstillinger/privatliv`. */
export default defineMessages({
  da: {
    title: "Privatliv – Indstillinger",
    heading: "Privatliv",
    /** `link` renders the privacy-policy link around its text. */
    intro: (link: (text: string) => ReactNode): ReactNode => (
      <>Læs hvordan vi behandler dine oplysninger i {link("Thetas privatlivspolitik")}.</>
    ),
    dataHeading: "Dine data",
  },
  en: {
    title: "Privacy – Settings",
    heading: "Privacy",
    intro: (link) => <>Read how we handle your information in {link("Theta's privacy policy")}.</>,
    dataHeading: "Your data",
  },
  kl: {
    title: "Namminermut tunngasut – Inissiiffiit",
    heading: "Namminermut tunngasut",
    intro: (link) => (
      <>Paasissutissat ilinnut tunngasut qanoq suliarisarnerivut {link("Theta-p namminermut paasissutissat pillugit politikkiani")} atuakkit.</>
    ),
    dataHeading: "Paasissutissaatitit",
  },
});
