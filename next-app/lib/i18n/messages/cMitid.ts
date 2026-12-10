import { defineMessages } from "../core";

/**
 * `MitidButton` and `MitidChoice`. MitID is a name, never translated. The two
 * preview names are an example, the same for everyone: the choice is made
 * before MitID has told us anything, so it never shows the member's own.
 */
export default defineMessages({
  da: {
    verify: "Verificér",
    verifyWithName: "Verificér med navn",
    verifyWithoutName: "Verificér uden navn",
    choiceIntro: "Begge veje bekræfter, at du er en rigtig person med én konto. Forskellen er dit navn.",
    withNameTitle: "Med navn",
    withoutNameTitle: "Uden navn",
    previewLabel: "Sådan ser andre det, for eksempel:",
    previewWithName: "Anna Holm",
    previewWithoutName: "Anna H.",
    withNameExplain:
      "Du vælger, hvilke dele af dit navn fra MitID der vises, og andre ser et blåt flueben ved det. Dit fulde navn står på din profil.",
    withoutNameExplain:
      "Vi bruger ikke dit navn fra MitID. Du skriver selv dit navn og kan slå bekræftet navn til senere.",
    nicknameNote:
      "Har du brug for et andet navn end det i MitID, fx af hensyn til din sikkerhed eller fordi du er i transition? Senere kan du få bekræftet et kaldenavn på en anden måde.",
  },
  en: {
    verify: "Verify",
    verifyWithName: "Verify with name",
    verifyWithoutName: "Verify without name",
    choiceIntro: "Both ways confirm that you're a real person with one account. The difference is your name.",
    withNameTitle: "With name",
    withoutNameTitle: "Without name",
    previewLabel: "How others see it, for example:",
    previewWithName: "Anna Holm",
    previewWithoutName: "Anna H.",
    withNameExplain:
      "You choose which parts of your name from MitID are shown, and others see a blue check by it. Your full name is on your profile.",
    withoutNameExplain:
      "We don't use your name from MitID. You write your own name and can turn on confirmed name later.",
    nicknameNote:
      "Need a name other than the one in MitID, for example for your safety or because you're transitioning? Later you'll be able to get a chosen name confirmed another way.",
  },
  kl: {
    verify: "Uppernarsaagit",
    verifyWithName: "Verificér med navn",
    verifyWithoutName: "Verificér uden navn",
    choiceIntro: "Begge veje bekræfter, at du er en rigtig person med én konto. Forskellen er dit navn.",
    withNameTitle: "Med navn",
    withoutNameTitle: "Uden navn",
    previewLabel: "Sådan ser andre det, for eksempel:",
    previewWithName: "Anna Holm",
    previewWithoutName: "Anna H.",
    withNameExplain:
      "Du vælger, hvilke dele af dit navn fra MitID der vises, og andre ser et blåt flueben ved det. Dit fulde navn står på din profil.",
    withoutNameExplain:
      "Vi bruger ikke dit navn fra MitID. Du skriver selv dit navn og kan slå bekræftet navn til senere.",
    nicknameNote:
      "Har du brug for et andet navn end det i MitID, fx af hensyn til din sikkerhed eller fordi du er i transition? Senere kan du få bekræftet et kaldenavn på en anden måde.",
  },
  klPending: [
    "verifyWithName",
    "verifyWithoutName",
    "choiceIntro",
    "withNameTitle",
    "withoutNameTitle",
    "previewLabel",
    "withNameExplain",
    "withoutNameExplain",
    "nicknameNote",
  ],
});
