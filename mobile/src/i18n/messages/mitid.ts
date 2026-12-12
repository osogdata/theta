import { defineMessages } from "../core";

/**
 * MitID in the app's auth session (src/settings/mitid.ts, OSO-846): the
 * refusals, in the web's words and keys (next-app/lib/i18n/messages/verify.ts),
 * plus what only the app meets. The success toast is profile.ts `mitidVerified`.
 */
export default defineMessages({
  da: {
    failed: "Verificering mislykkedes",
    cprAlreadyBound:
      "Dit MitID er allerede knyttet til en anden konto på Theta. Log ind på den konto i stedet. Har du brug for at flytte det, så skriv til support@theta.dk.",
    notConfirmed: "MitID-svaret kunne ikke bekræftes. Prøv igen.",
    signInFirst: "Du skal være logget ind for at verificere din identitet.",
    rateLimited: "For mange forsøg. Vent et øjeblik og prøv igen.",
    unexpected: "Der opstod en uventet fejl. Prøv igen eller kontakt support.",
    offline: "Tjek din internetforbindelse og prøv igen.",
    windowFailed: "MitID-vinduet kunne ikke åbnes. Prøv igen.",
    mitidUnavailable: "MitID kunne ikke indlæses. Vent et øjeblik og prøv igen.",
    flowExpired: "MitID-forløbet er udløbet. Prøv igen.",
    // Android: Theta came back in front with the MitID tab still open behind it (mitid.ts `promptStillOpen`).
    stillOpenTitle: "MitID er ikke gjort færdig",
    stillOpenBody:
      "MitID-vinduet blev lukket, før du var færdig, så du må starte forfra. Når du har godkendt i MitID-appen, så vent, til du bliver sendt tilbage. Åbner du selv Theta, lukker MitID-vinduet.",
    startOver: "Start forfra",
    // Next to the MitID buttons until the Android fix is in the store build (MitidTrouble.tsx).
    troubleTitle: "Driller MitID?",
    troubleBody:
      "Vi oplever desværre, at MitID ikke virker for visse brugere gennem appen. Vi er i gang med at fikse det, og i mellemtiden kan du verificere din bruger i en browser på din computer på https://app.theta.dk/",
  },
  en: {
    failed: "Verification failed",
    cprAlreadyBound:
      "Your MitID is already linked to another account on Theta. Sign in to that account instead. If you need to move it, write to support@theta.dk.",
    notConfirmed: "The answer from MitID couldn't be confirmed. Please try again.",
    signInFirst: "You need to sign in to verify your identity.",
    rateLimited: "Too many attempts. Wait a moment and try again.",
    unexpected: "An unexpected error occurred. Try again or contact support.",
    offline: "Check your internet connection and try again.",
    windowFailed: "The MitID window couldn't be opened. Please try again.",
    mitidUnavailable: "MitID couldn't be loaded. Wait a moment and try again.",
    flowExpired: "Your MitID session has expired. Please try again.",
    stillOpenTitle: "MitID isn't finished",
    stillOpenBody:
      "The MitID window closed before you were done, so you need to start over. After approving in the MitID app, wait until you are sent back. If you open Theta yourself, the MitID window closes.",
    startOver: "Start over",
    troubleTitle: "Trouble with MitID?",
    troubleBody:
      "Unfortunately, MitID doesn't work in the app for some members. We're fixing it; meanwhile you can verify your account in a browser on your computer at https://app.theta.dk/",
  },
  kl: {
    failed: "Uppernarsaaneq iluatsinngilaq",
    cprAlreadyBound:
      "Dit MitID er allerede knyttet til en anden konto på Theta. Log ind på den konto i stedet. Har du brug for at flytte det, så skriv til support@theta.dk.",
    notConfirmed: "MitID-imit akissut uppernarsarneqarsinnaanngilaq. Misileeqqigit.",
    signInFirst: "Kinaassutsit uppernarsarniarlugu isersimassaatit.",
    rateLimited: "Misileraanerit amerlavallaarput. Sivikitsumik utaqqigit misileeqqillutillu.",
    unexpected: "Kukkuneq ilimaginngisaq pivoq. Misileeqqigit imaluunniit ikiuummut saaffiginnigit.",
    offline: "Internettimut attaveqarnerit misissoruk, taava misileeqqigit.",
    windowFailed: "MitID-ip igalaasaa ammarneqarsinnaanngilaq. Misileeqqigit.",
    mitidUnavailable: "MitID ammarneqarsinnaanngilaq. Sivikitsumik utaqqigit misileeqqillutillu.",
    flowExpired: "Misileeqqigit.",
    // Unreviewed Greenlandic drafts (round 4): Greenlandic readers see the Danish (`klPending`).
    stillOpenTitle: "MitID naammassineqanngilaq",
    stillOpenBody:
      "MitID-appimi akuersereerpit? Taava MitID-ip igalaasaanut uterit: appit ammasut takussutissiaat ammaruk, browserillu igalaasaa MitID-talik toqqaruk. Taamaanngippat aallarteqqissinnaavutit.",
    startOver: "Aallarteqqigit",
    troubleTitle: "MitID iluatsinngila?",
    troubleBody:
      "Ajoraluartumik atuisut ilaannut MitID appikkut atorsinnaanngilaq. Aaqqinniarlugu suliaraarput, taamaalinerani computerinni browserimi kontot uppernarsarsinnaavat uani: https://app.theta.dk/",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "cprAlreadyBound", "startOver", "stillOpenBody", "stillOpenTitle",
    "troubleBody", "troubleTitle",
  ],
});
