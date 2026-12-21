/**
 * PAGES THAT STAND ALONE (OSO-785): no site header, no side menu, no MitID or
 * install banner — a page meant to be passed on to people who have never seen
 * Theta, and read as that one thing. Today the public sign-up page of an
 * event, `/begivenheder/{id}/tilmeld`, and a connected app's consent page,
 * `/forbind/{uid}` — a stop on the way from that app back to it, where the
 * header's links and the MitID banner would only be ways to lose the sign-in.
 * The launch page, `/opret-faellesskab`, and the page its confirm mail
 * links to (OSO-1500) are two more: a QR code at an event opens the first in
 * a phone's browser, for people who have no Theta yet.
 * The header, the banners, the channel shell and the events layout ask this
 * rather than each spelling the path.
 */
export function isStandalonePage(pathname: string): boolean {
  return (
    /^\/begivenheder\/[^/]+\/tilmeld\/?$/.test(pathname) ||
    /^\/forbind\/[^/]+\/?$/.test(pathname) ||
    /^\/opret-faellesskab(\/bekraeft\/[^/]+)?\/?$/.test(pathname)
  );
}

/**
 * THE SIGN-IN PAGES: the login and its steps, an old mail link's page, an
 * account's activation and a new password. Nothing that belongs to a
 * signed-in visit is drawn over them (the notifications prompt, the designer,
 * 2026-11-27) — someone signed in can still land on one, from an old tab or a
 * mail, or for the moment between a sign-in and the page it leads to.
 */
const SIGN_IN_PATHS = ["/login", "/adgang", "/u/activate-account", "/u/password-reset"];

export function isSignInPage(pathname: string): boolean {
  return SIGN_IN_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** The public sign-up page of an event. */
export const eventSignupPagePath = (eventId: number) => `/begivenheder/${eventId}/tilmeld`;

/**
 * What an event's "Del" shares: with open sign-up, the sign-up page, but only
 * until the event is over (its end, or its start when it has none). After
 * that nobody is sent a link to sign up for something that has happened.
 */
export function eventSharePath(
  event: { id: number; openSignup?: boolean; startsAt: string; endsAt?: string | null },
  now = Date.now(),
): string {
  return event.openSignup && !eventIsOver(event, now) ? eventSignupPagePath(event.id) : `/begivenheder/${event.id}`;
}

/** Whether an event has happened: its end, or its start when it has none, is past. */
export function eventIsOver(event: { startsAt: string; endsAt?: string | null }, now = Date.now()): boolean {
  return new Date(event.endsAt ?? event.startsAt).getTime() <= now;
}

/** The launch page (OSO-1500): create a group and invite people in one go. */
export const LAUNCH_CREATE_PATH = "/opret-faellesskab";
