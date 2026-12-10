import { appUrl } from "../mail/templates.ts";

/**
 * The three links an auth email points at, in ONE place so a path change
 * cannot half-happen. Two of them are also used outside email: the invite list
 * endpoint returns `invite_url` for the admin page's "copy link" button
 * (`app/grupper/[slug]/admin/invitationer/page.tsx:87`), which is why these
 * live here and not inside a template.
 *
 * `appUrl()` is the one place the frontend origin is read. This file used to
 * reach for the auth domain's own accessor while notification mail resolved
 * the same links through the notifications domain's — two accessors, and for a
 * while two variables.
 *
 * (This file is what is left of `src/modules/auth/mail.ts`, which also carried
 * a second, unconnected mail stack. That part is deleted; see
 * `src/modules/mail/transport.ts`.)
 */

/**
 * Where an invited NEW user goes: the invitation's own page, since open
 * sign-up (2026-12-02) — the group, who invited them, and "Ny på Theta?
 * Opret konto", which opens the sign-up form pre-filled by the token
 * (`/login/opret-konto?invite=`). It used to be that form directly, so the
 * invitee never saw what they were invited to.
 */
export function signupInviteUrl(token: string): string {
  return appUrl(`/invitationer/${token}`);
}

/** Where an invited EXISTING user goes: accept/decline. */
export function existingUserInviteUrl(token: string): string {
  return appUrl(`/invitationer/${token}`);
}

/**
 * Where an OPEN group invitation link points. One page, two states: a signed-in
 * reader is offered "bliv medlem", an anonymous one gets the signup form —
 * which is why this is not `/login/opret-konto?invite=`, the way an emailed
 * invitation to a NEW address is.
 */
export function groupInviteLinkUrl(token: string): string {
  return appUrl(`/invitationer/link/${token}`);
}

/**
 * Where a member's PERSONAL invitation link points (OSO-454): who invited you,
 * the groups they recommend, and the signup form — or, signed in, the
 * recommendations alone. Under `/invitationer/` because the app opens that
 * prefix in a WebView, so the same page serves a reader inside the app.
 */
export function personalInviteLinkUrl(token: string): string {
  return appUrl(`/invitationer/personlig/${token}`);
}

/**
 * Where a group conversation's invite link points (OSO-1713): the chat's
 * name, who invites, and "Gå med i samtalen" or the signup form.
 */
export function conversationInviteLinkUrl(token: string): string {
  return appUrl(`/invitationer/samtale/${token}`);
}

/** A Messenger import's claim link for one name (OSO-1021). */
export function messengerClaimUrl(token: string): string {
  return appUrl(`/invitationer/messenger/${token}`);
}

/**
 * Where the OPEN-LINK signup's mail points: the page that sets the password
 * and activates in one submit. NOT `/u/activate-account/<token>`, which
 * activates on load and would leave a credential-less account with no way to
 * ever sign in — the whole reason that flow takes no password up front.
 *
 * It lives under `/login/` because that prefix is already public in the
 * middleware and because it is the same act as the page beside it: finishing
 * an account somebody started.
 */
export function groupLinkSignupUrl(token: string): string {
  return appUrl(`/login/opret-konto/${token}`);
}

/**
 * Where an event sign-up mail goes (OSO-785), for a new account and an
 * existing one alike: a page with the event and a "Bekræft tilmelding"
 * button — scanner-safe: a mail scanner opening the link spends nothing. NOT
 * under a prefix the app claims (`/begivenheder`, `/invitationer`): a new
 * account's link activates an account the app has never seen, so this always
 * opens in the browser. `?begivenhed=` lets the
 * page show which event without looking the token up — the id is the public
 * event's own.
 */
export function eventSignupUrl(token: string, eventId: number): string {
  return appUrl(`/tilmelding/${token}?begivenhed=${eventId}`);
}

export function passwordResetUrl(token: string): string {
  return appUrl(`/u/password-reset/${token}`);
}

/** Where an emailed activation link goes. */
export function activationUrl(token: string): string {
  return appUrl(`/u/activate-account/${token}`);
}

/**
 * Where the launch page's confirm mail goes (OSO-1499): a page with one
 * "Opret gruppen" button, scanner-safe like `/tilmelding`, and not under a
 * prefix the app claims, so it opens in the browser.
 */
export function groupCreationConfirmUrl(token: string): string {
  return appUrl(`/opret-faellesskab/bekraeft/${token}`);
}

/**
 * Where a name change's mail goes (drizzle/0197): a page with one "Fortryd
 * ændringen" button, scanner-safe like `/tilmelding`. Not under a prefix the
 * app claims, so it opens in the browser.
 */
export function nameUndoUrl(token: string): string {
  return appUrl(`/navn/fortryd/${token}`);
}
