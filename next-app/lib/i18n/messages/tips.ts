import { defineMessages } from "../core";

/**
 * THE TIPS IN THE FEED'S RIGHT-HAND COLUMN (OSO-1428): the "Tips" chip of the
 * card beside the feed (`components/FeedAside.tsx`, `lib/tips.ts` picks the
 * day's).
 *
 * TO ADD A TIP, add a line to `da.tips` and the same tip, in the same place,
 * to `en.tips`. One or two short sentences about something Theta really does
 * today, in plain words, with no em-dash. The card shows one tip a day, the
 * same for everybody, and "Næste tip" pages on from there through the list.
 * The lists must be equally long: a test checks it.
 *
 * NO GREENLANDIC YET: the Greenlandic side is the Danish list, as channel
 * mode's is (`messages.test.ts` reads `kl === da` as that opt-out). The tips
 * will grow by hand, and a Greenlandic translation wants a reviewer
 * (docs/i18n/glossary-kl.md), not a draft.
 */
const da = {
  // A function, because a message is a string or a function, not a list.
  tips: (): readonly string[] => [
    "Under Indstillinger, Udseende kan du gøre teksten større eller mindre, slå Ekstra tydelig tekst til eller vælge Høj kontrast.",
    "Klokken øverst på en gruppes side bestemmer, hvornår du får notifikationer fra gruppen: ved alle nye opslag, kun når det angår dig, eller slet ikke.",
    "Skriv @ og et navn for at nævne nogen i et opslag eller en kommentar. Så får de besked.",
    "Marker en tekst og tryk Ctrl+B for fed eller Ctrl+I for kursiv. Ctrl+K gør teksten til et link. På en Mac er det Cmd.",
    "Du kan sætte et billede direkte ind i et opslag, en kommentar eller en besked med Ctrl+V.",
    "Begynder du på et opslag og går fra siden, ligger teksten der stadig, når du kommer tilbage.",
    "Øverst i dit feed vælger du, om du vil se de seneste opslag eller de seneste kommentarer først.",
    "I en gruppe, du er medlem af, kan du søge kun i gruppens egne opslag og begivenheder.",
    "Hold musen over et navn, så ser du personens profilkort.",
    "På Notifikationer og Beskeder viser Ulæste det, du ikke har læst endnu.",
    "Vil du gemme noter til dig selv? Søg på dit eget navn under Ny besked. Kun du kan se den samtale.",
    "Under Indstillinger, Privatliv bestemmer du, hvem der kan skrive til dig: alle, dine kontakter og folk, du deler en gruppe med, eller kun dine kontakter.",
    "Under Indstillinger, Privatliv kan du bestille en zip-fil med alt det, Theta har om dig.",
    "En begivenhed kan komme med i din egen kalender: brug Tilføj til kalender på begivenhedens side.",
    "Er du administrator eller moderator i en gruppe, kan du skrive @alle i et opslag og give hele gruppen besked.",
    "Dobbelttryk på et opslag, en kommentar eller en besked på telefonen, så giver du det et hjerte.",
  ],
};

export default defineMessages({
  da,
  en: {
    tips: () => [
      "Under Settings, Appearance you can make the text larger or smaller, turn on Extra clear text or choose High contrast.",
      "The bell at the top of a group's page decides when the group notifies you: on every new post, only when it concerns you, or not at all.",
      "Type @ and a name to mention someone in a post or a comment. They get a notification.",
      "Select some text and press Ctrl+B for bold or Ctrl+I for italics. Ctrl+K turns the text into a link. On a Mac it is Cmd.",
      "You can paste a picture straight into a post, a comment or a message with Ctrl+V.",
      "Start a post and leave the page, and the text is still there when you come back.",
      "At the top of your feed you choose whether to see the latest posts or the latest comments first.",
      "In a group you are a member of, you can search just the group's own posts and events.",
      "Hover over a name to see the person's profile card.",
      "On Notifications and Messages, Unread shows what you have not read yet.",
      "Want to keep notes for yourself? Search for your own name under New message. Only you can see that conversation.",
      "Under Settings, Privacy you decide who can message you: everybody, your contacts and people you share a group with, or only your contacts.",
      "Under Settings, Privacy you can order a zip file with everything Theta has about you.",
      "An event can go into your own calendar: use Add to calendar on the event's page.",
      "If you are an admin or moderator in a group, you can write @alle in a post to notify the whole group.",
      "Double-tap a post, a comment or a message on your phone to give it a heart.",
    ],
  },
  // NO GREENLANDIC YET, as the header says.
  kl: da,
});
