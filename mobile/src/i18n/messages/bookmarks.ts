import { defineMessages } from "../core";

/** Gemte opslag: the reader's own saved posts, the screen and its row on your profile. The web's `/gemte`. */
export default defineMessages({
  da: {
    title: "Gemte opslag",
    empty: "Du har ikke gemt nogen opslag endnu. Vælg ⋯ på et opslag og så Gem opslag.",
  },
  en: {
    title: "Saved posts",
    empty: "You have not saved any posts yet. Choose ⋯ on a post and then Save post.",
  },
  kl: {
    // Unreviewed Greenlandic (2026-12-12).
    title: "Allagarsiussat toqqorsimasat",
    empty: "Suli allagarsiussanik toqqorsisimanngilatit. Allagarsiussami ⋯ toqqaruk, tassanngaanniillu Allagarsiussaq toqqoruk.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "empty", "title",
  ],
});
