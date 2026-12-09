import { defineMessages } from "../core";

/**
 * MitID in the app's auth session (src/settings/mitid.ts, OSO-846): the
 * refusals, in the web's words and keys (next-app/lib/i18n/messages/verify.ts),
 * plus what only the app meets. The success toast is profile.ts `mitidVerified`.
 */
export default defineMessages({
  da: {
    failed: "Verificering mislykkedes",
    cprAlreadyBound: "Denne MitID-identitet er allerede brugt til at verificere en anden konto.",
    takeoverTitle: "Dit MitID er allerede brugt",
    takeoverBody: (email: string) => `Dit MitID verificerer allerede en anden konto: ${email}.`,
    takeoverConsequence:
      "Du kan flytte verificeringen til den konto, du er logget ind på nu. Den anden konto er så ikke længere verificeret, og vi sender den en mail om det.",
    takeoverOtherAccount:
      "Er den anden konto din, og vil du hellere bruge den? Log ud, og log ind med dens e-mailadresse, så sender vi dig en kode. Den konto er allerede verificeret.",
    takeoverOtherEmail:
      "Skal den have denne kontos e-mailadresse, så slet først denne konto under Indstillinger → Konto. Det kan ikke fortrydes. Log derefter ind på den anden konto, og skift e-mailadresse samme sted.",
    takeoverConfirm: "Flyt verificeringen hertil",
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
    cprAlreadyBound: "This MitID identity has already been used to verify another account.",
    takeoverTitle: "Your MitID is already in use",
    takeoverBody: (email) => `Your MitID already verifies another account: ${email}.`,
    takeoverConsequence:
      "You can move the verification to the account you are signed in to now. The other account is then no longer verified, and we email it about that.",
    takeoverOtherAccount:
      "Is the other account yours, and would you rather use it? Sign out, then sign in with its email address and we'll send you a code. That account is already verified.",
    takeoverOtherEmail:
      "To give it this account's email address, first delete this account under Settings → Account. This can't be undone. Then sign in to the other account and change its email address in the same place.",
    takeoverConfirm: "Move the verification here",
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
    cprAlreadyBound: "MitID-kinaassuseq una konto alla uppernarsarniarlugu atorneqareerpoq.",
    takeoverTitle: "MitID-it atorneqareerpoq",
    takeoverBody: (email) => `MitID-kinaassuseq una konto alla uppernarsarniarlugu atorneqareerpoq: ${email}.`,
    takeoverConsequence:
      "Uppernarsaaneq kontomut maanna isersimaffigisannut nuussinnaavat. Taava konto alla uppernarsagaajunnaassaaq, tamannalu pillugu e-mailimik nassinneqassaaq.",
    takeoverOtherAccount:
      "Konto alla illit pigaajuk, taannalu atorusunneruiuk? Anigit, taavalu taassuma e-mailia atorlugu iserit, kodimillu nassissavatsigit. Konto taanna uppernarsarneqareerpoq.",
    takeoverOtherEmail:
      "Kontop uuma e-mailia pissappagu, konto una Inissiiffiit → Konto ataani peeqqaaruk. Tamanna utertinneqarsinnaanngilaq. Tamatuma kingorna kontomut allamut iserit, tassanilu e-mailia taarseruk.",
    takeoverConfirm: "Uppernarsaaneq maanga nuuguk",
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
    "startOver", "stillOpenBody", "stillOpenTitle", "takeoverBody", "takeoverConfirm",
    "takeoverConsequence", "takeoverOtherAccount", "takeoverOtherEmail", "takeoverTitle",
    "troubleBody", "troubleTitle",
  ],
});
