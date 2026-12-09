import { defineMessages } from "../core";

/** `GroupPicker`: choosing groups from a list (OSO-1488). */
export default defineMessages({
  da: {
    remove: (name: string) => `Fjern ${name}`,
    suggestions: "Forslag",
    noneFound: "Ingen grupper fundet",
    maxReached: (max: number) => `Du kan højst vælge ${max} grupper.`,
  },
  en: {
    remove: (name) => `Remove ${name}`,
    suggestions: "Suggestions",
    noneFound: "No groups found",
    maxReached: (max) => `You can choose at most ${max} groups.`,
  },
  // Unreviewed (OSO-1488): remove and suggestions as dmsCompose says them.
  kl: {
    remove: (name) => `${name} peeruk`,
    suggestions: "Siunnersuutit",
    noneFound: "Eqimattat nassaarineqanngillat",
    maxReached: (max) => `Eqimattat annerpaamik ${max} toqqarsinnaavatit.`,
  },
});
