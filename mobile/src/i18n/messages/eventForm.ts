import { defineMessages } from "../core";

/**
 * The app's own words in the native event form (OSO-1268): the date and time
 * picker, which the web leaves to the browser's inputs, and the edit screen's
 * refusal. Everything else is the web's (next-app/lib/i18n/messages/cEvents,
 * eventOrganizers, eventFaq, eventAttendanceAdmin, cCalendar).
 */
export default defineMessages({
  da: {
    /** A date or time row with nothing picked yet. */
    choose: "Vælg",
    time: "Tidspunkt",
    hour: "Klokken",
    minute: "Minut",
    /** Takes the picked end away again: Slut is optional. */
    clear: "Ryd",
    done: "Færdig",
    cannotEdit: "Du kan ikke redigere denne begivenhed.",
    /** The web's `type="url"` field refuses such a link with the browser's own words; the app says it. */
    locationUrlInvalid: "Skriv et helt link, der starter med https://",
    /** A new event was made, but its invite list did not go through: the form has gone to the event. */
    listNotSaved: "Begivenheden er oprettet, men invitationslisten blev ikke gemt. Du kan tilføje den under Redigér begivenhed.",
  },
  en: {
    choose: "Choose",
    time: "Time",
    hour: "Hour",
    minute: "Minute",
    clear: "Clear",
    done: "Done",
    cannotEdit: "You can't edit this event.",
    locationUrlInvalid: "Enter a full link starting with https://",
    listNotSaved: "The event was created, but the invite list wasn't saved. You can add it under Edit event.",
  },
  kl: {
    choose: "Toqqaruk",
    time: "Piffissaq",
    hour: "Nalunaaqutaq",
    minute: "Minutti",
    clear: "Peeruk",
    done: "Naammassivoq",
    cannotEdit: "Pisussaq una aaqqissorsinnaanngilat.",
    locationUrlInvalid: "Linki tamakkiisoq https://-mik aallartittoq allaguk",
    listNotSaved: "Pisussaq pilersinneqarpoq, kisianni qaaqqusat allattorsimaffiat toqqorneqanngilaq. \"Pisussaq aaqqissoruk\"-mi ilanngussinnaavat.",
  },
});
