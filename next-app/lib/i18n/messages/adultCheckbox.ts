import { defineMessages } from "../core";

/**
 * "Jeg er fyldt 18 år" on every form that makes an account: Theta is for
 * adults (vilkår for brug). MitID's birthdate is the proof, at verification;
 * this is the person's own word at the door. The app says the same.
 */
export default defineMessages({
  da: {
    label: "Jeg er fyldt 18 år",
    help: "Theta er kun for voksne.",
    missing: "Sæt kryds, hvis du er fyldt 18 år.",
  },
  en: {
    label: "I am 18 or older",
    help: "Theta is for adults only.",
    missing: "Tick the box if you are 18 or older.",
  },
  kl: {
    label: "Jeg er fyldt 18 år",
    help: "Theta er kun for voksne.",
    missing: "Sæt kryds, hvis du er fyldt 18 år.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["label", "help", "missing"],
});
