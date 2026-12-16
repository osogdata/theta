/**
 * THE WRITES A READ-ONLY ACCOUNT MAY STILL MAKE (OSO-1577): the server's own
 * list, `OPEN_TO_UNVERIFIED` in backend/test/verification-required.test.ts,
 * copied in its order. `node scripts/check-verification.cjs` fails when the
 * two differ, so a route the server opens or closes is opened or closed here.
 *
 * Fixture mode's gate reads it (src/profile/fixtures.ts `fixtureGate`), so the
 * fixture account is refused exactly what the real one is. The app's own gate
 * does not: a control knows whether it adds or takes back.
 *
 * No imports: the check script loads this file alone.
 */
export const OPEN_TO_UNVERIFIED: readonly string[] = [
  "POST /me/identity-verification",
  "POST /me/identity-verification/app-flow",
  "POST /me/identity-verification/app-flow/complete",
  "POST /me/verification-request",
  "POST /sessions",
  "DELETE /sessions/current",
  "DELETE /sessions/:id",
  "DELETE /sessions",
  "POST /me/two-step/totp",
  "POST /me/two-step/totp/confirm",
  "PATCH /me/two-step/factors/:id",
  "DELETE /me/two-step/factors/:id",
  "DELETE /me/two-step",
  "POST /me/two-step/recovery-codes",
  "POST /two-step/verify",
  "POST /me/two-step/passkeys/options",
  "POST /me/two-step/passkeys",
  "POST /me/two-step/activate",
  "POST /two-step/passkey-options",
  "POST /two-step/mitid-reset",
  "POST /two-step/mitid-reset/app-flow",
  "POST /two-step/mitid-reset/app-flow/complete",
  "POST /two-step/mitid-reset/start",
  "POST /sessions/passkey/options",
  "POST /sessions/passkey",
  "POST /password-resets",
  "POST /password-resets/redeem",
  "POST /login-codes",
  "POST /login-codes/redeem",
  "POST /login-links/redeem",
  "POST /name-changes/undo",
  "POST /registrations",
  "POST /registrations/activate",
  "POST /registrations/activation-status",
  "POST /registrations/activation-resend",
  "POST /invite-links/token/:token/registrations",
  "POST /conversation-invite-links/token/:token/registrations",
  "POST /personal-invite-links/token/:token/registrations",
  "POST /messenger-claims/:token/registrations",
  "POST /organisation-vouches/token/:token/registrations",
  "POST /organisation-vouches/token/:token/accept",
  "PATCH /me",
  "DELETE /me",
  "PUT /me/experiments/:feature",
  "POST /me/password",
  "POST /me/email-change",
  "POST /me/email-change/confirm",
  "POST /me/account-code",
  "POST /me/welcome/seen",
  // Nyheder fra Theta (OSO-2326): the reader's own switches and seen mark.
  "PUT /me/theta-news",
  "POST /theta-news/seen",
  "POST /me/data-exports",
  "PUT /me/group-order",
  "PUT /me/blocks/:userId",
  "DELETE /me/blocks/:userId",
  // Kontakter (OSO-2339): saying no, taking back and removing; never adding.
  "POST /me/contact-requests/:id/decline",
  "DELETE /me/contact-requests/:id",
  "DELETE /me/contacts/:userId",
  "DELETE /me/verifications/:slug",
  // A confirmed name turned off: taking your own back, as the server's list.
  "DELETE /me/verified-name",
  "DELETE /me/connected-apps/:slug",
  "POST /uploads",
  "PUT /news/prefs",
  "POST /posts/read",
  "POST /notifications/read",
  "POST /notifications/unread",
  "POST /notifications/delete",
  "PATCH /me/notification-preferences",
  "POST /me/notification-preferences/unsubscribe",
  "PUT /me/notification-preferences/groups/:ref",
  "DELETE /me/notification-preferences/groups/:ref",
  "POST /me/push-subscriptions",
  "DELETE /me/push-subscriptions/:id",
  "PATCH /email-preferences/:token",
  "POST /email-preferences/:token/unsubscribe",
  "PATCH /groups/:ref/membership",
  "POST /conversations/:id/read",
  "POST /conversations/:id/unread",
  "PATCH /conversations/:id/participation",
  "PUT /events/:id/mute",
  "DELETE /events/:id/mute",
  "PUT /posts/:id/mute",
  "DELETE /posts/:id/mute",
  "PUT /posts/:id/bookmark",
  "DELETE /posts/:id/bookmark",
  "PATCH /notifications/:id/mute-options",
  "DELETE /groups/:ref/membership",
  "DELETE /groups/:ref/follow",
  "POST /conversations/:id/leave",
  "POST /conversations/:id/decline",
  "POST /invites/token/:token/decline",
  "DELETE /events/:id/rsvp",
  "DELETE /events/:id/attendance-request",
  "DELETE /posts/:id",
  "DELETE /posts/:id/reaction",
  "DELETE /posts/:id/polls/:pollId/vote",
  "DELETE /messages/:id/reactions/:emoji",
  "DELETE /messages/:id",
  "DELETE /me/held-group-creations/:id",
  "DELETE /me/verification/held-conversation-joins/:conversationId",
  "POST /posts/:id/flags",
  "POST /posts/:id/reports",
  "POST /conversations/:id/reports",
  "POST /groups/:ref/reports",
  "POST /feedback",
  "POST /events/:id/signups",
  "POST /event-signups/redeem",
  "PUT /groups/:ref/membership",
  "POST /invite-links/token/:token/join",
  "POST /conversation-invite-links/token/:token/join",
  "POST /invites/token/:token/accept",
  "POST /group-creation-requests",
  "POST /group-creation-requests/preview",
  "POST /group-creation-requests/redeem",
  "POST /group-creation-requests/redeem-code",
  // Open sign-up (2026-11-27): nobody is signed in to verify yet.
  "POST /signup-requests",
  "POST /signup-requests/redeem-code",
  "PUT /admin/users/:id/theta-verification",
  "DELETE /admin/users/:id/theta-verification",
  "POST /admin/verification-requests/:id/dismiss",
  "POST /admin/verification/announcement",
];

/** On the list, but answered by keeping the join or the group for later (`403 joinHeld`, `403 groupCreationHeld`), not by doing it. */
export const HELD_NOT_DONE: readonly string[] = [
  "PUT /groups/:ref/membership",
  "POST /invite-links/token/:token/join",
  "POST /conversation-invite-links/token/:token/join",
  "POST /invites/token/:token/accept",
  "POST /group-creation-requests",
  "POST /group-creation-requests/preview",
  "POST /group-creation-requests/redeem",
  "POST /group-creation-requests/redeem-code",
];

const matchers = (keys: readonly string[]) =>
  keys.map((key) => {
    const [method, path] = key.split(" ");
    return { method, path: new RegExp(`^${path.replace(/:[A-Za-z]+/g, "[^/]+")}$`) };
  });
const open = matchers(OPEN_TO_UNVERIFIED);
const held = matchers(HELD_NOT_DONE);
const hit = (list: typeof open, method: string, path: string) => list.some((m) => m.method === method && m.path.test(path.split("?")[0]));

/** Whether the server lets an unverified account make this write once verification is required. Reads are always open. */
export const isOpenToUnverified = (method: string, path: string): boolean => method === "GET" || hit(open, method, path);

/** Whether the server answers this write by keeping it until the account is verified. */
export const isHeldNotDone = (method: string, path: string): boolean => hit(held, method, path);
