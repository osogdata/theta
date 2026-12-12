import { EventSignupConfirm } from "./EventSignupConfirm";
import { safeRedirect } from "@/app/login/redirect";
import type { EventAnswer } from "./answer";

/**
 * WHERE AN EVENT SIGN-UP MAIL LANDS (OSO-785), for a new account and an
 * existing one alike. Not under a prefix the app claims: a signed-in app drops
 * a login link unredeemed, and a new account is one the app has never seen.
 * `?begivenhed=` is the public event's id, so the page can say which event
 * without looking the token up. `?svar=` and `?til=`: the answer of a
 * sign-up confirmed from the two-step screen (`./answer.ts`).
 */
export default async function EventSignupConfirmPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ begivenhed?: string | string[]; svar?: string | string[]; til?: string | string[] }>;
}) {
  const [{ token }, { begivenhed, svar, til }] = await Promise.all([params, searchParams]);
  const eventId = typeof begivenhed === "string" && /^\d+$/.test(begivenhed) ? Number(begivenhed) : null;
  const to = safeRedirect(typeof til === "string" ? til : null);
  const answered: EventAnswer | null =
    svar === "anmodning" ? { kind: "requested", to } : svar === "lukket" ? { kind: "closed", to } : null;
  return <EventSignupConfirm token={token} eventId={eventId} answered={answered} />;
}
