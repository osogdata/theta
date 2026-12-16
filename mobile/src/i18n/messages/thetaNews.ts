import { defineMessages } from "../core";

/**
 * NYHEDER FRA THETA (OSO-2326), the app's words: the index screen, the slim
 * card at the top of the feed and the two switches (there and in
 * Indstillinger › Notifikationer). The web's Danish, word for word.
 */
export default defineMessages({
  da: {
    /** The index's title, and the switches' heading in Notifikationer. */
    title: "Nyheder fra Theta",
    /** Beside the author's name on an article's card. */
    badge: "Theta",
    /** The feed's slim card, before the headline. */
    cardLead: "Nyt fra Theta:",
    /** The slim card's ×. */
    closeCard: "Luk nyheden",
    /** Said when the card goes with its ×. */
    closed: "Nyheden er lukket",
    pushSwitch: "Notifikationer om nyheder",
    /** Push is on, but this phone does not let Theta show notifications. */
    pushBlocked: "Telefonen viser ikke notifikationer fra Theta. Slå dem til i telefonens indstillinger.",
    feedSwitch: "Vis i mit feed",
    /** The link to the changelog at the bottom of the index, and that page's title. */
    allChanges: "Alle ændringer",
    empty: "Der er ingen nyheder endnu.",
    /** An article's card to a screen reader: headline, author, date. */
    articleLabel: (headline: string, author: string, date: string) => `${headline}. Af ${author}, Theta, ${date}`,
  },
  en: {
    title: "News from Theta",
    badge: "Theta",
    cardLead: "News from Theta:",
    closeCard: "Close the news",
    closed: "The news is closed",
    pushSwitch: "News notifications",
    pushBlocked: "This phone does not show notifications from Theta. Turn them on in the phone's settings.",
    feedSwitch: "Show in my feed",
    allChanges: "All changes",
    empty: "There is no news yet.",
    articleLabel: (headline, author, date) => `${headline}. By ${author}, Theta, ${date}`,
  },
  kl: {
    // Drafts, not yet reviewed (klPending): readers see the Danish.
    title: "Theta-mit nutaarsiassat",
    badge: "Theta",
    cardLead: "Theta-mit nutaaq:",
    closeCard: "Nutaarsiassaq matuguk",
    closed: "Nutaarsiassaq matuvoq",
    pushSwitch: "Nutaarsiassanik nalunaarutit",
    pushBlocked: "Oqarasuaatit Theta-mit nalunaarutinik takutitsinngilaq. Oqarasuaatit inissiisarfiini ikkussikkit.",
    feedSwitch: "Feedimni takutiguk",
    allChanges: "Allannguutit tamarmik",
    empty: "Suli nutaarsiassaqanngilaq.",
    articleLabel: (headline, author, date) => `${headline}. ${author}, Theta, ${date}`,
  },
  klPending: ["title", "cardLead", "closeCard", "closed", "pushSwitch", "pushBlocked", "feedSwitch", "allChanges", "empty", "articleLabel"],
});
