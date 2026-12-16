import { defineMessages } from "../core";

/** `/verificer`: the MitID round trip. */
export default defineMessages({
  da: {
    title: "Verificering",
    verified: "Identitet verificeret",
    verifiedIntro: "Din identitet er nu bekræftet med MitID.",
    continue: "Fortsæt",
    cprAlreadyBound:
      "Dit MitID er allerede knyttet til en anden konto på Theta. Log ind på den konto i stedet. Har du brug for at flytte det, så skriv til support@theta.dk.",
    notConfirmed: "MitID-svaret kunne ikke bekræftes. Prøv igen.",
    signInFirst: "Du skal være logget ind for at verificere din identitet.",
    rateLimited: "For mange forsøg. Vent et øjeblik og prøv igen.",
    aborted: "Du afbrød verificeringen.",
    mitidUnavailable: "MitID kunne ikke indlæses. Vent et øjeblik og prøv igen.",
    noStorage: (host: string) =>
      `Din browser blokerer de data, som MitID-login har brug for. Tillad cookies og webstedsdata for ${host} i browserens indstillinger, eller brug en anden browser, og prøv igen.`,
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
    cprAlreadyBound:
      "Your MitID is already linked to another account on Theta. Sign in to that account instead. If you need to move it, write to support@theta.dk.",
    notConfirmed: "The answer from MitID couldn't be confirmed. Please try again.",
    signInFirst: "You need to sign in to verify your identity.",
    rateLimited: "Too many attempts. Wait a moment and try again.",
    aborted: "You cancelled the verification.",
    mitidUnavailable: "MitID couldn't be loaded. Wait a moment and try again.",
    noStorage: (host: string) =>
      `Your browser blocks the data that signing in with MitID needs. Allow cookies and site data for ${host} in your browser's settings, or use another browser, and try again.`,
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
    cprAlreadyBound:
      "Dit MitID er allerede knyttet til en anden konto på Theta. Log ind på den konto i stedet. Har du brug for at flytte det, så skriv til support@theta.dk.",
    notConfirmed: "MitID-imit akissut uppernarsarneqarsinnaanngilaq. Misileeqqigit.",
    signInFirst: "Kinaassutsit uppernarsarniarlugu isersimassaatit.",
    rateLimited: "Misileraanerit amerlavallaarput. Sivikitsumik utaqqigit misileeqqillutillu.",
    aborted: "Uppernarsaaneq unitsippat.",
    mitidUnavailable: "MitID ammarneqarsinnaanngilaq. Sivikitsumik utaqqigit misileeqqillutillu.",
    noStorage: (host: string) =>
      `Din browser blokerer de data, som MitID-login har brug for. Tillad cookies og webstedsdata for ${host} i browserens indstillinger, eller brug en anden browser, og prøv igen.`,
    unexpected: "Kukkuneq ilimaginngisaq pivoq. Misileeqqigit imaluunniit ikiuummut saaffiginnigit.",
    failed: "Uppernarsaaneq iluatsinngilaq",
    tryAgain: "Misileeqqigit",
    abort: "Unitsiguk",
    redirecting: "MitID-imut ingerlateqqinneqarputit...",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["cprAlreadyBound", "noStorage"],
});
