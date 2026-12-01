import { defineMessages } from "@/lib/i18n/core";

/**
 * Bob, the group's feta (the `bob` group experiment). Bob himself says
 * nothing; this is the text around him. The Greenlandic is Danish until it
 * has been reviewed: this is an experiment in a handful of groups.
 */
const da = {
  handleLabel: "Bob, gruppens fetaost. Tryk for at puffe til ham, eller træk ham rundt.",
  menuLabel: "Bob",
  tuck: "Læg Bob i seng",
  wake: "Væk Bob",
  snore: "zzz",
  settingsHeading: "Eksperimenter",
  settingLabel: "Bob",
  settingHelp:
    "En lille fetaost, der bor nederst på gruppens kort. Alle, der kan se gruppen, kan puffe til ham og flytte ham rundt.",
  settingFailed: "Bob kunne ikke slås til eller fra. Prøv igen.",
};

export default defineMessages({
  da,
  en: {
    handleLabel: "Bob, the group's feta cheese. Press to poke him, or drag him around.",
    menuLabel: "Bob",
    tuck: "Put Bob to bed",
    wake: "Wake Bob",
    snore: "zzz",
    settingsHeading: "Experiments",
    settingLabel: "Bob",
    settingHelp:
      "A little cube of feta who lives at the bottom of the group's card. Everyone who can see the group can poke him and move him around.",
    settingFailed: "Bob could not be switched on or off. Try again.",
  },
  // Greenlandic not yet written: shown in Danish until it is reviewed (OSO-1646).
  kl: da,
  klPending: Object.keys(da) as (keyof typeof da)[],
});
