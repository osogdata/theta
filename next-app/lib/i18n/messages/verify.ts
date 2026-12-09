import { defineMessages } from "../core";

/** `/verificer`: the MitID round trip. */
export default defineMessages({
  da: {
    title: "Verificering",
    verified: "Identitet verificeret",
    verifiedIntro: "Din identitet er nu bekræftet med MitID.",
    continue: "Fortsæt",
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
    takeoverMoving: "Flytter…",
    notConfirmed: "MitID-svaret kunne ikke bekræftes. Prøv igen.",
    signInFirst: "Du skal være logget ind for at verificere din identitet.",
    rateLimited: "For mange forsøg. Vent et øjeblik og prøv igen.",
    aborted: "Du afbrød verificeringen.",
    mitidUnavailable: "MitID kunne ikke indlæses. Vent et øjeblik og prøv igen.",
    unexpected: "Der opstod en uventet fejl. Prøv igen eller kontakt support.",
    failed: "Verificering mislykkedes",
    tryAgain: "Prøv igen",
    abort: "Afbryd",
    redirecting: "Viderestiller til MitID...",
  },
  en: {
    title: "Verification",
    verified: "Identity verified",
    verifiedIntro: "Your identity is now confirmed with MitID.",
    continue: "Continue",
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
    takeoverMoving: "Moving…",
    notConfirmed: "The answer from MitID couldn't be confirmed. Please try again.",
    signInFirst: "You need to sign in to verify your identity.",
    rateLimited: "Too many attempts. Wait a moment and try again.",
    aborted: "You cancelled the verification.",
    mitidUnavailable: "MitID couldn't be loaded. Wait a moment and try again.",
    unexpected: "An unexpected error occurred. Try again or contact support.",
    failed: "Verification failed",
    tryAgain: "Try again",
    abort: "Cancel",
    redirecting: "Redirecting to MitID…",
  },
  kl: {
    title: "Uppernarsaaneq",
    verified: "Kinaassuseq uppernarsarneqarpoq",
    verifiedIntro: "Kinaassutsit maanna MitID atorlugu uppernarsarneqarpoq.",
    continue: "Nangiguk",
    cprAlreadyBound: "MitID-kinaassuseq una konto alla uppernarsarniarlugu atorneqareerpoq.",
    takeoverTitle: "MitID-kinaassutsit atorneqareerpoq",
    takeoverBody: (email) => `MitID-kinaassuseq una konto alla uppernarsarniarlugu atorneqareerpoq: ${email}.`,
    takeoverConsequence:
      "Uppernarsaaneq kontomut maanna isersimaffigisannut nuussinnaavat. Taava konto alla uppernarsagaajunnaassaaq, tamannalu pillugu e-mailimik nassissavarput.",
    takeoverOtherAccount:
      "Konto alla illit pigaajuk, taannalu atorusunneruiuk? Anigit, taassumalu e-mail adressia atorlugu iserit, taava kodimik nassissavatsigit. Konto taanna uppernarsagaareerpoq.",
    takeoverOtherEmail:
      "Kontop matuma e-mail adressia taassuma pissappagu, konto una siullermik peeruk Inissiiffiit → Konto ataani. Peqqissimisoqarsinnaanngilaq. Tamatuma kingorna kontomut allamut iserit, tassanilu e-mail adressia taarseruk.",
    takeoverConfirm: "Uppernarsaaneq maanga nuuguk",
    takeoverMoving: "Nuunneqarpoq…",
    notConfirmed: "MitID-imit akissut uppernarsarneqarsinnaanngilaq. Misileeqqigit.",
    signInFirst: "Kinaassutsit uppernarsarniarlugu isersimassaatit.",
    rateLimited: "Misileraanerit amerlavallaarput. Sivikitsumik utaqqigit misileeqqillutillu.",
    aborted: "Uppernarsaaneq unitsippat.",
    mitidUnavailable: "MitID ammarneqarsinnaanngilaq. Sivikitsumik utaqqigit misileeqqillutillu.",
    unexpected: "Kukkuneq ilimaginngisaq pivoq. Misileeqqigit imaluunniit ikiuummut saaffiginnigit.",
    failed: "Uppernarsaaneq iluatsinngilaq",
    tryAgain: "Misileeqqigit",
    abort: "Unitsiguk",
    redirecting: "MitID-imut ingerlateqqinneqarputit...",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "takeoverBody", "takeoverConfirm", "takeoverConsequence", "takeoverOtherAccount",
    "takeoverOtherEmail", "takeoverMoving", "takeoverTitle",
  ],
});
