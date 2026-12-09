import { defineMessages } from "../core";

/** `MitidButton` and `MitidChoice`. MitID is a name, never translated. */
export default defineMessages({
  da: {
    verify: "Verificér",
    verifyWithName: "Verificér med navn",
    verifyWithoutName: "Verificér uden navn",
    withNameExplain:
      "Du bliver bekræftet som person, og bagefter vælger du, hvilke dele af dit navn fra MitID der vises. Andre ser et blåt flueben ved dit navn, og dit fulde navn står på din profil.",
    withoutNameExplain:
      "Du bliver bekræftet som person. Vi bruger ikke dit navn fra MitID, og du skriver selv dit navn. Du kan altid slå bekræftet navn til senere under Indstillinger.",
  },
  en: {
    verify: "Verify",
    verifyWithName: "Verify with name",
    verifyWithoutName: "Verify without name",
    withNameExplain:
      "You're confirmed as a person, and then you choose which parts of your name from MitID are shown. Others see a blue check by your name, and your full name is on your profile.",
    withoutNameExplain:
      "You're confirmed as a person. We don't use your name from MitID, and you write your name yourself. You can always turn on a confirmed name later under Settings.",
  },
  kl: {
    verify: "Uppernarsaagit",
    verifyWithName: "Verificér med navn",
    verifyWithoutName: "Verificér uden navn",
    withNameExplain:
      "Du bliver bekræftet som person, og bagefter vælger du, hvilke dele af dit navn fra MitID der vises. Andre ser et blåt flueben ved dit navn, og dit fulde navn står på din profil.",
    withoutNameExplain:
      "Du bliver bekræftet som person. Vi bruger ikke dit navn fra MitID, og du skriver selv dit navn. Du kan altid slå bekræftet navn til senere under Indstillinger.",
  },
  klPending: ["verifyWithName", "verifyWithoutName", "withNameExplain", "withoutNameExplain"],
});
