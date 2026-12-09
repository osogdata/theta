import { defineMessages } from "../core";

/**
 * Totrinsbekræftelse (OSO-2225): the two-step screen after signing in
 * (`/login/totrin`), the step-up sheet, the staff lock on /admin and the card
 * for admins of big groups. The words are the spec's (D1): Totrinsbekræftelse,
 * Adgangsnøgle, Godkendelsesapp, Reservekoder.
 *
 * Greenlandic is not written yet, and is never guessed: the `kl` side holds
 * the Danish, every key is in `klPending`, and the translator writes it.
 */
export default defineMessages({
  da: {
    pageTitle: "Totrinsbekræftelse – Log ind",
    heading: "Bekræft, at det er dig",
    codeIntro: "Skriv koden fra din godkendelsesapp.",
    codeLabel: "Kode fra godkendelsesappen",
    checking: "Tjekker…",
    useRecoveryCode: "Brug en reservekode",
    recoveryHeading: "Brug en reservekode",
    recoveryIntro:
      "Skriv en af de reservekoder, du gemte, da du slog totrinsbekræftelse til. Hver kode virker én gang.",
    recoveryLabel: "Reservekode",
    cantUse: "Kan du ikke bruge din adgangsnøgle eller app?",
    helpHeading: "Andre måder at komme ind på",
    helpIntro: "Har du gemt dine reservekoder, kan du bruge en af dem.",
    contactHeading: "Har du ingen af delene?",
    contactBody:
      "Så kan vi hjælpe dig i et kort videomøde, hvor du viser et billed-id. Skriv til os, så finder vi et tidspunkt.",
    contactUs: "Kontakt os",
    signOut: "Log ud",
    stepUpTitle: "Bekræft igen",
    stepUpIntro: "Det, du er ved at gøre, kræver, at du bekræfter med totrinsbekræftelse igen.",
    staffLockHeading: "Personaleværktøjerne er låst",
    staffLockEnrol: "Opsæt totrinsbekræftelse for at bruge personaleværktøjerne.",
    staffLockEnrolButton: "Opsæt totrinsbekræftelse",
    staffLockVerify: "Bekræft igen for at bruge personaleværktøjerne.",
    staffLockVerifyButton: "Bekræft",
    nudgeTitle: "Beskyt dit fællesskab med totrinsbekræftelse",
    nudgeBody:
      "Du er administrator i en stor gruppe. Med totrinsbekræftelse kan ingen logge ind som dig med din adgangskode eller en kode fra din mail alene.",
    nudgeAction: "Slå det til",
    nudgeHide: "Skjul forslaget om totrinsbekræftelse",
  },
  en: {
    pageTitle: "Two-step verification – Sign in",
    heading: "Confirm it's you",
    codeIntro: "Enter the code from your authenticator app.",
    codeLabel: "Code from the authenticator app",
    checking: "Checking…",
    useRecoveryCode: "Use a recovery code",
    recoveryHeading: "Use a recovery code",
    recoveryIntro:
      "Enter one of the recovery codes you saved when you turned on two-step verification. Each code works once.",
    recoveryLabel: "Recovery code",
    cantUse: "Can't use your passkey or app?",
    helpHeading: "Other ways in",
    helpIntro: "If you saved your recovery codes, you can use one of them.",
    contactHeading: "Have neither?",
    contactBody:
      "Then we can help you in a short video meeting where you show a photo ID. Write to us and we'll find a time.",
    contactUs: "Contact us",
    signOut: "Sign out",
    stepUpTitle: "Confirm again",
    stepUpIntro: "What you're about to do needs you to confirm with two-step verification again.",
    staffLockHeading: "The staff tools are locked",
    staffLockEnrol: "Set up two-step verification to use the staff tools.",
    staffLockEnrolButton: "Set up two-step verification",
    staffLockVerify: "Confirm again to use the staff tools.",
    staffLockVerifyButton: "Confirm",
    nudgeTitle: "Protect your community with two-step verification",
    nudgeBody:
      "You're an admin of a big group. With two-step verification, nobody can sign in as you with your password or a code from your email alone.",
    nudgeAction: "Turn it on",
    nudgeHide: "Hide the two-step verification suggestion",
  },
  kl: {
    pageTitle: "Totrinsbekræftelse – Log ind",
    heading: "Bekræft, at det er dig",
    codeIntro: "Skriv koden fra din godkendelsesapp.",
    codeLabel: "Kode fra godkendelsesappen",
    checking: "Tjekker…",
    useRecoveryCode: "Brug en reservekode",
    recoveryHeading: "Brug en reservekode",
    recoveryIntro:
      "Skriv en af de reservekoder, du gemte, da du slog totrinsbekræftelse til. Hver kode virker én gang.",
    recoveryLabel: "Reservekode",
    cantUse: "Kan du ikke bruge din adgangsnøgle eller app?",
    helpHeading: "Andre måder at komme ind på",
    helpIntro: "Har du gemt dine reservekoder, kan du bruge en af dem.",
    contactHeading: "Har du ingen af delene?",
    contactBody:
      "Så kan vi hjælpe dig i et kort videomøde, hvor du viser et billed-id. Skriv til os, så finder vi et tidspunkt.",
    contactUs: "Kontakt os",
    signOut: "Log ud",
    stepUpTitle: "Bekræft igen",
    stepUpIntro: "Det, du er ved at gøre, kræver, at du bekræfter med totrinsbekræftelse igen.",
    staffLockHeading: "Personaleværktøjerne er låst",
    staffLockEnrol: "Opsæt totrinsbekræftelse for at bruge personaleværktøjerne.",
    staffLockEnrolButton: "Opsæt totrinsbekræftelse",
    staffLockVerify: "Bekræft igen for at bruge personaleværktøjerne.",
    staffLockVerifyButton: "Bekræft",
    nudgeTitle: "Beskyt dit fællesskab med totrinsbekræftelse",
    nudgeBody:
      "Du er administrator i en stor gruppe. Med totrinsbekræftelse kan ingen logge ind som dig med din adgangskode eller en kode fra din mail alene.",
    nudgeAction: "Slå det til",
    nudgeHide: "Skjul forslaget om totrinsbekræftelse",
  },
  // Not translated yet (see the header): every key shows its Danish.
  klPending: [
    "pageTitle", "heading", "codeIntro", "codeLabel", "checking", "useRecoveryCode",
    "recoveryHeading", "recoveryIntro", "recoveryLabel", "cantUse", "helpHeading", "helpIntro",
    "contactHeading", "contactBody", "contactUs", "signOut", "stepUpTitle", "stepUpIntro",
    "staffLockHeading", "staffLockEnrol", "staffLockEnrolButton", "staffLockVerify",
    "staffLockVerifyButton", "nudgeTitle", "nudgeBody", "nudgeAction", "nudgeHide",
  ],
});
