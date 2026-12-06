import { defineMessages } from "../core";

/**
 * "Suspendér konto" (OSO-1596): Theta's staff suspend a person's whole
 * account, from a reported group's admins on /admin/reports and from the
 * person card. Not a group's own suspension (OSO-1105, `suspension.ts`).
 */
export default defineMessages({
  da: {
    groupAdmins: "Gruppens administratorer",
    suspend: "Suspendér konto",
    suspendFor: (name: string) => `Suspendér konto for ${name}`,
    lift: "Ophæv suspendering",
    liftFor: (name: string) => `Ophæv suspendering for ${name}`,
    suspended: "Suspenderet",
    suspendTitle: (name: string) => `Suspendér kontoen for ${name}?`,
    suspendBody:
      "Personen bliver logget ud overalt og kan ikke logge ind, før suspenderingen er ophævet. " +
      "Indhold, grupper og roller bliver, som de er. Personen får en mail om det.",
    liftTitle: (name: string) => `Ophæv suspenderingen af ${name}?`,
    liftBody: "Personen kan logge ind igen.",
    working: "Et øjeblik…",
    failed: "Det lykkedes ikke. Prøv igen.",
  },
  en: {
    groupAdmins: "The group's admins",
    suspend: "Suspend account",
    suspendFor: (name) => `Suspend account for ${name}`,
    lift: "Lift suspension",
    liftFor: (name) => `Lift suspension for ${name}`,
    suspended: "Suspended",
    suspendTitle: (name) => `Suspend the account for ${name}?`,
    suspendBody:
      "They are signed out everywhere and cannot sign in until the suspension is lifted. " +
      "Content, groups and roles stay as they are. They get an email about it.",
    liftTitle: (name) => `Lift the suspension of ${name}?`,
    liftBody: "They can sign in again.",
    working: "One moment…",
    failed: "That didn't work. Try again.",
  },
  // A staff tool: English until translated, no guessed Greenlandic.
  kl: {
    groupAdmins: "The group's admins",
    suspend: "Suspend account",
    suspendFor: (name) => `Suspend account for ${name}`,
    lift: "Lift suspension",
    liftFor: (name) => `Lift suspension for ${name}`,
    suspended: "Suspended",
    suspendTitle: (name) => `Suspend the account for ${name}?`,
    suspendBody:
      "They are signed out everywhere and cannot sign in until the suspension is lifted. " +
      "Content, groups and roles stay as they are. They get an email about it.",
    liftTitle: (name) => `Lift the suspension of ${name}?`,
    liftBody: "They can sign in again.",
    working: "One moment…",
    failed: "That didn't work. Try again.",
  },
});
