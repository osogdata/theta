import { defineMessages } from "../core";

/**
 * NYHEDER FRA THETA (OSO-2326), the app's words: the blog's screen, its card
 * in the feed with the push question, the two switches (there and in
 * Indstillinger › Notifikationer) and the post's own marks. The web's Danish,
 * word for word.
 */
export default defineMessages({
  da: {
    /** The blog's title, and the tab over its posts' cards. */
    title: "Nyheder fra Theta",
    /** Beside the author's name on a post. */
    badge: "Theta",
    pushQuestion: "Få en notifikation, når vi skriver nyt?",
    yes: "Ja tak",
    no: "Nej tak",
    /** Said when the question goes, so a screen reader hears the answer took. */
    pushOn: "Notifikation ved nyt er slået til",
    pushOff: "Notifikation ved nyt er slået fra",
    pushSwitch: "Notifikation ved nyt",
    /** Push is on, but this phone does not let Theta show notifications. */
    pushBlocked: "Telefonen viser ikke notifikationer fra Theta. Slå dem til i telefonens indstillinger.",
    ok: "OK",
    feedSwitch: "Vis i mit feed",
    /** The link to the changelog at the bottom of the blog, and that page's title. */
    allChanges: "Alle ændringer",
    commentsClosed: "Der er lukket for kommentarer",
    empty: "Der er ingen nyheder endnu.",
    /** A site admin's post that is not out yet. */
    scheduled: (when: string) => `Planlagt til ${when}`,
  },
  en: {
    title: "News from Theta",
    badge: "Theta",
    pushQuestion: "Get a notification when we post something new?",
    yes: "Yes please",
    no: "No thanks",
    pushOn: "Notifications for new posts are on",
    pushOff: "Notifications for new posts are off",
    pushSwitch: "Notify me of new posts",
    pushBlocked: "This phone does not show notifications from Theta. Turn them on in the phone's settings.",
    ok: "OK",
    feedSwitch: "Show in my feed",
    allChanges: "All changes",
    commentsClosed: "Comments are closed",
    empty: "There is no news yet.",
    scheduled: (when) => `Scheduled for ${when}`,
  },
  kl: {
    // Drafts, not yet reviewed (klPending): readers see the Danish.
    title: "Theta-mit nutaarsiassat",
    badge: "Theta",
    pushQuestion: "Nutaamik allaguttami nalunaarfigineqarusuppit?",
    yes: "Aap, qujanaq",
    no: "Naamik, qujanaq",
    pushOn: "Nutaamik nalunaarut ikkussaavoq",
    pushOff: "Nutaamik nalunaarut ikkussaanngilaq",
    pushSwitch: "Nutaamik nalunaarut",
    pushBlocked: "Oqarasuaatit Theta-mit nalunaarutinik takutitsinngilaq. Oqarasuaatit inissiisarfiini ikkussikkit.",
    ok: "OK",
    feedSwitch: "Feedimni takutiguk",
    allChanges: "Allannguutit tamarmik",
    commentsClosed: "Oqaaseqaatit matoqqapput",
    empty: "Suli nutaarsiassaqanngilaq.",
    scheduled: (when) => `Pilersaarutaavoq ${when}`,
  },
  klPending: ["title", "pushQuestion", "yes", "no", "pushOn", "pushOff", "pushSwitch", "pushBlocked", "feedSwitch", "allChanges", "commentsClosed", "empty", "scheduled"],
});
