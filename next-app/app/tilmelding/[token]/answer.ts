/**
 * AN ANSWER THE TWO-STEP SCREEN BRINGS BACK (OSO-2225): a sign-up confirmed
 * from `/login/totrin` (the account has two-step) that became an attendance
 * request, or found open sign-up closed, comes back to its page to be said
 * there, with where to go on (`?til=`). Any other answer goes straight on.
 */
export const EVENT_ANSWER_PARAM = "svar";
export const EVENT_TO_PARAM = "til";

export type EventAnswer = { kind: "requested" | "closed"; to: string };
