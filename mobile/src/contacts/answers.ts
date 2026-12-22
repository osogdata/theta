/**
 * The contact requests answered on a notification's row while the app runs
 * (src/contacts/RequestAnswer.tsx), by request id: a row the list recycles
 * comes back with its answer, and one gone (404) without its buttons. A
 * request has one recipient, so its id is the viewer's own; signing out
 * (`forgetEverything`) forgets them all for whoever signs in next.
 */
export type Answer = { kind: "contact" | "declined" | "gone"; at: number };

export const answers = new Map<number, Answer>();

/** Signed out (`forgetEverything`): the next person on this phone answered none of it. */
export function forgetRequestAnswers() {
  answers.clear();
}
