import type { SearchFailure } from "../../dm/PeoplePicker";
import { defineMessages } from "../core";

/** Why a people search failed (OSO-1172) — Ny samtale, Tilføj deltagere, admin Invitationer. */
export default defineMessages({
  da: {
    failed: (why: SearchFailure): string =>
      ({
        spent: "Du har søgt efter mange personer i dag. Prøv igen i morgen.",
        offline: "Ingen internetforbindelse",
        theta: "Der er en fejl på Theta, beklager. Prøv venligst igen senere.",
        noAccess: "Du har ikke længere adgang til gruppen.",
        signedOut: "Du er logget ud af Theta",
      })[why],
  },
  en: {
    failed: (why) =>
      ({
        spent: "You have searched for a lot of people today. Try again tomorrow.",
        offline: "No internet connection",
        theta: "Something went wrong on Theta, sorry. Please try again later.",
        noAccess: "You no longer have access to the group.",
        signedOut: "You're signed out of Theta",
      })[why],
  },
  kl: {
    failed: (why) =>
      ({
        // Greenlandic not yet written: shown in Danish.
        spent: "Du har søgt efter mange personer i dag. Prøv igen i morgen.",
        offline: "Internettimut attaveqanngilaq",
        theta: "Kukkuneq Thetameersuuvoq, ajuusaarpugullu. Kingusinnerusukkut misileeqqikkina.",
        noAccess: "Eqimattamut isersinnaajunnaarputit.",
        signedOut: "Thetamit anivutit",
      })[why],
  },
});
