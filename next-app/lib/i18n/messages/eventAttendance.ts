import { defineMessages } from "../core";

/**
 * Invite-only events ("Efter invitation", 2026-10-30), the attendee's side:
 * the badge, the request with its note, the pending and declined states, the
 * signed-out sign-up's note and the confirm page's "request sent". The
 * editors' side (the list, the requests tab) is `eventAttendanceAdmin`.
 *
 * The decision is always the ORGANISERS' ("arrangørerne"), never an editor
 * by name (spec, "Deciding").
 */
export default defineMessages({
  da: {
    /** The badge on the event page and the event cards. */
    inviteOnly: "Efter invitation",
    /** The listed viewer's hint beside the ordinary RSVP button. */
    youAreInvited: "Du er inviteret",

    requestToAttend: "Anmod om at deltage",
    requestDialogTitle: "Anmod om at deltage",
    requestDialogIntro:
      "Begivenheden er efter invitation. Arrangørerne får din anmodning og svarer dig, så snart de kan.",
    noteLabel: "Besked til arrangørerne (valgfri)",
    /** The note's label when the organisers asked a question (OSO-1340): their words, still optional. */
    questionLabel: (question: string) => `${question} (valgfri)`,
    /** The counter under the note: "12/500". */
    noteCount: (used: number, max: number) => `${used}/${max}`,
    /** Read with the note field: how long it may be. */
    noteLimit: (max: number) => `Højst ${max} tegn.`,
    sendRequest: "Send anmodning",
    sending: "Sender…",
    cancel: "Annullér",

    pendingHeading: "Din anmodning afventer arrangørernes svar",
    yourNote: "Din besked",
    withdrawRequest: "Træk anmodning tilbage",
    /** Under a pending request: the list matches the e-mail you are signed in with, and nothing else. */
    otherEmailHint:
      "Er du inviteret på en anden e-mailadresse end den, du er logget ind med? Så kan Theta ikke se invitationen. Vent på arrangørernes svar, eller kontakt dem direkte.",
    withdrawing: "Trækker tilbage…",
    requestWithdrawn: "Din anmodning er trukket tilbage.",

    declinedHeading: "Din anmodning blev afvist",
    messageFromOrganisers: "Besked fra arrangørerne",

    /** 409 on a request: the server knows something the page did not (declined meanwhile, or on the list). */
    requestConflict: "Det kunne ikke lade sig gøre. Siden er opdateret, så du kan se, hvor du står.",
    /** 403 approvalRequired on a plain RSVP: the page's offer was stale. */
    approvalRequired: "Begivenheden er efter invitation. Du kan anmode om at deltage.",
    somethingWentWrong: "Noget gik galt. Prøv igen.",

    /** Attendee tabs on an invite-only event, for a viewer who may only see the counts. */
    attendeesForInvited: "Kun arrangørerne og dem, der deltager, kan se, hvem der kommer.",

    /** The signed-out sign-up form on an invite-only event. */
    signupInviteOnlyIntro:
      "Begivenheden er efter invitation. Står din e-mail ikke på invitationslisten, bliver din tilmelding en anmodning, som arrangørerne skal godkende.",

    /** The confirm page (`/tilmelding/{token}`) when the redeem became a request. */
    requestSentHeading: "Din anmodning er sendt",
    requestSentBody:
      "Begivenheden er efter invitation, og den e-mail, du tilmeldte dig med, står ikke på listen. Er du inviteret på en anden adresse, så vent på arrangørernes svar, eller kontakt dem direkte. Du kan se din anmodning på begivenhedens side.",
    toEvent: "Gå til begivenheden",
  },
  en: {
    inviteOnly: "By invitation",
    youAreInvited: "You're invited",

    requestToAttend: "Request to attend",
    requestDialogTitle: "Request to attend",
    requestDialogIntro:
      "This event is by invitation. The organisers get your request and will answer you as soon as they can.",
    noteLabel: "Message to the organisers (optional)",
    questionLabel: (question) => `${question} (optional)`,
    noteCount: (used, max) => `${used}/${max}`,
    noteLimit: (max) => `At most ${max} characters.`,
    sendRequest: "Send request",
    sending: "Sending…",
    cancel: "Cancel",

    pendingHeading: "Your request is waiting for the organisers' answer",
    yourNote: "Your message",
    withdrawRequest: "Withdraw request",
    otherEmailHint:
      "Invited at a different email address than the one you're signed in with? Then Theta can't see the invitation. Wait for the organisers' answer, or contact them directly.",
    withdrawing: "Withdrawing…",
    requestWithdrawn: "Your request has been withdrawn.",

    declinedHeading: "Your request was declined",
    messageFromOrganisers: "Message from the organisers",

    requestConflict: "That didn't work. The page has been updated so you can see where you stand.",
    approvalRequired: "This event is by invitation. You can request to attend.",
    somethingWentWrong: "Something went wrong. Try again.",

    attendeesForInvited: "Only the organisers and the people attending can see who's coming.",

    signupInviteOnlyIntro:
      "This event is by invitation. If your email isn't on the invitation list, your sign-up becomes a request that the organisers have to approve.",

    requestSentHeading: "Your request has been sent",
    requestSentBody:
      "This event is by invitation, and the email you signed up with isn't on the list. If you were invited at a different address, wait for the organisers' answer or contact them directly. You can see your request on the event's page.",
    toEvent: "Go to the event",
  },
  kl: {
    inviteOnly: "Qaaqqusissummik",
    youAreInvited: "Qaaqqusaavutit",

    requestToAttend: "Peqataanissamut qinnuteqarit",
    requestDialogTitle: "Peqataanissamut qinnuteqarit",
    requestDialogIntro:
      "Pisussami qaaqqusat peqataassapput. Aaqqissuussisut qinnuteqaatit tigussavaat piaartumillu akiumaarlutit.",
    noteLabel: "Aaqqissuussisunut allagaaraq (pisariaqanngitsoq)",
    questionLabel: (question) => `${question} (pisariaqanngitsoq)`,
    noteCount: (used, max) => `${used}/${max}`,
    noteLimit: (max) => `Annerpaamik naqinnerit ${max}.`,
    sendRequest: "Qinnuteqaat nassiuguk",
    sending: "Nassiunneqarpoq…",
    cancel: "Unitsiguk",

    pendingHeading: "Qinnuteqaatinni utaqqisaapput aaqqissuisut akissuteqarnissaat",
    yourNote: "Allagaaqqat",
    withdrawRequest: "Qinnuteqaat tunuartiguk",
    otherEmailHint:
      "E-maili alla isersimaffiginngisat atorlugu qaaqqusaavit? Taamaappat Thetap qaaqqusissut takusinnaanngilaa. Aaqqissuussisut akissutaat utaqqiuk iml. toqqarlugit attavigikkit.",
    withdrawing: "Tunuartinneqarpoq…",
    requestWithdrawn: "Qinnuteqaatit tunuartinneqarpoq.",

    declinedHeading: "Qinnuteqaatit itigartinneqarpoq",
    messageFromOrganisers: "Aaqqissuussisunit allagaaraq",

    requestConflict: "Iluatsinngilaq. Qupperneq nutarterneqarpoq, qanoq inissisimanerit takusinnaaqqullugu.",
    approvalRequired: "Pisussamut qaaqqusat peqataasinnaapput. Peqataarusullutit qinnuteqarsinnaavutit.",
    somethingWentWrong: "Ajutoorpoq. Misileeqqigit.",

    attendeesForInvited: "Aaqqissuussisut peqataasullu kisimik takusinnaavaat kikkut peqataanersut.",

    signupInviteOnlyIntro:
      "Pisussamut qaaqqusaasut peqataassapput. E-mailit qaaqqusaasut allattorsimaffianniinngippat peqataaniarlutit nalunaarnerit qinnuteqaatinngussaaq, aaqqissuussisunit akuerineqartussaq.",

    requestSentHeading: "Qinnuteqaatit nassiunneqarpoq",
    requestSentBody:
      "Pisussamut qaaqqusaasut peqataassapput, e-mailikkullu nalunaarsimanerit allattorsimaffimmi ilaanngilaq. E-maili alla atorlugu qaaqqusaasimaguit aaqqissuisunit akissutisinissat utaqqiuk iml. toqqarlugit attavigikkit. Qinnuteqaatit pisussap quppernerani takusinnaavat.",
    toEvent: "Pisussaq naniuk",
  },
});
