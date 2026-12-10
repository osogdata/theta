import { isThetaError, type components, type EntityId, type Me, type Page } from "@theta/api-client";
import { thetaApi, dataOf, pageOf, unwrapV1 } from "./theta";
import type { QueryClient } from "@tanstack/react-query";
import { clearDrafts } from "@/lib/hooks/useDraft";
import { setVerificationRule } from "@/lib/verificationSheet";
import { forgetResume, noteOfferDue, pendingTwoStep, type TwoStepResume } from "@/lib/twoStep";
import { twoStepOffered } from "@/lib/api/twoStep";
import type { AssertionJSON, RequestOptionsJSON } from "@/lib/webauthn";

/**
 * Authentication on /api/v1 — spec §2.1. Three things died here and are not
 * coming back:
 *
 *  - The CSRF handshake. D6: `/api/v1` has no CSRF token. A mutation proves it
 *    came from our own code with `X-Theta-Client` plus an allow-listed `Origin`,
 *    both set by `createThetaClient`. `fetchCsrfToken`, `/session/csrf.json` and
 *    the retry-on-expired-token loop went with `lib/legacy-api.ts`, and
 *    `components/CsrfInit.tsx` with them.
 *
 *  - `submit()`, the 200-with-an-error-field flattener. The legacy auth
 *    endpoints each reported failure differently — login `200` with an `error`,
 *    password reset `200` with an `errors` array, activation `200` with
 *    `success: false` — so every caller read the body both ways. v1 has one
 *    error shape and a closed vocabulary of codes, so a failure is a
 *    `ThetaError` a screen narrows with `isThetaError(e, "invalidCredentials")`.
 *
 *  - Reading the session cookie. `_t` is HttpOnly; the JS layer cannot see it
 *    and must not try. "Am I signed in?" is `GET /me` answering with a document
 *    instead of `null`, which is why signed-out is `null` and never an error
 *    (§1.6).
 *
 * Anti-enumeration is a feature of this surface, not a vagueness to improve
 * away: a wrong password and an unknown address are the same `401
 * invalidCredentials` and the miss path runs a real argon2id verification
 * against a dummy hash so they take the same time; `POST /password-resets` is
 * always `202`; and an unknown, spent or expired reset/activation token is the
 * same `410`. A screen that told those apart would undo the property.
 */

type Schemas = components["schemas"];

type AuthenticatedSession = Schemas["AuthenticatedSession"];
type EventSignupSession = Schemas["EventSignupSession"];
type GroupCreationSession = Schemas["GroupCreationSession"];
export type GroupCreationPreview = Schemas["GroupCreationPreview"];
type Registration = Schemas["Registration"];
type RegistrationInput = Schemas["RegistrationBodyInput"];
type IdentityVerification = Schemas["IdentityVerification"];
type PublicInvite = Schemas["PublicInvite"];
/** One live login of mine — `GET /sessions`. Never carries a token or a hash. */
export type Session = Schemas["Session"];

/**
 * The signed-in user, or `null`.
 *
 * `GET /me` answers `{data: null}` when signed out (§1.6) — it is not a 403,
 * not a 404, and there is nothing to catch. The legacy version had to swallow
 * two statuses to say the same thing.
 */
export async function fetchMe(): Promise<Me | null> {
  const result = await thetaApi.me();
  // `unchanged` is only reachable when an `ifChanged` token was sent, and this
  // call sends none. The branch exists because the type is discriminated.
  return result.unchanged ? null : result.data;
}

/**
 * Sign in. Resolves to the full `Me` document — the first screen after login
 * needs no second call — and REJECTS with a `ThetaError` otherwise.
 *
 * `invalidCredentials` is deliberately the only failure a wrong login can
 * produce, for a known and an unknown account alike.
 */
export async function login(loginId: string, password: string): Promise<Me> {
  return signedIn(
    dataOf<AuthenticatedSession>(
      await thetaApi.http.POST("/sessions", {
        body: { login: loginId, password },
      }),
    ),
  );
}

/**
 * A PASSKEY FROM THE E-MAIL FIELD'S AUTOFILL (OSO-2224, spec D3): the
 * options name no account, so the device offers whatever passkey it holds for
 * this site. The sign-in is both factors at once, so the session is full.
 * Every failure is one `401 invalidCredentials`.
 */
export async function passkeySignInOptions(): Promise<RequestOptionsJSON> {
  return dataOf<RequestOptionsJSON>(await thetaApi.http.POST("/sessions/passkey/options", {}));
}

export async function signInWithPasskey(credential: AssertionJSON): Promise<Me> {
  return signedIn(dataOf<AuthenticatedSession>(await thetaApi.http.POST("/sessions/passkey", { body: { credential } })));
}

/**
 * THE ACCOUNT HAS TWO-STEP (OSO-2225): the session is pending (D4) and `user`
 * is the identity alone, so instead of answering it, every sign-in here goes
 * to the two-step screen and never resolves (`pendingTwoStep`). `next` is
 * where to go once passed; left out, the page this is on (or, on a sign-in
 * page, its `?redirect=`). A full sign-in drops any redeem kept for another,
 * and notes whether to offer two-step on the page it goes to (decision 6).
 */
function signedIn(session: { user: Me; twoStepRequired?: boolean }, next?: string): Me | Promise<never> {
  if (session.twoStepRequired) return pendingTwoStep(next);
  forgetResume();
  noteOfferDue(twoStepOffered(session.user));
  return session.user;
}

/**
 * A REDEEM THAT ACTS ONLY ON A FULL SESSION (OSO-2223 review): for an account
 * with two-step the server signs in as pending, keeps the token or code, and
 * answers `403 twoStepRequired` (the transport leaves that answer to us).
 * The redeem is kept for the two-step screen to send again, then it goes
 * there, and this never resolves.
 */
async function redeeming<T>(resume: TwoStepResume, send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (err) {
    if (isThetaError(err, "twoStepRequired")) return pendingTwoStep(undefined, resume);
    throw err;
  }
}

/**
 * Sign out. REJECTS when the server did not confirm it (OSO-1616): the session
 * cookie is HttpOnly, so a request that never arrived leaves a live session
 * behind, and a caller that carried on to /login would tell the person they
 * had left a shared computer when they had not. The route is `204` even with
 * no session at all, so any failure here means "not confirmed". What this
 * browser holds is dropped either way.
 *
 * No id and no handle — the row this request authenticated with is the row
 * that is revoked, whichever carrier it arrived on.
 */
export async function logout(queryClient: QueryClient): Promise<void> {
  try {
    unwrapV1<null>(await thetaApi.http.DELETE("/sessions/current", {}));
  } finally {
    await clearLocalState(queryClient);
  }
}

/**
 * Everything this browser keeps that was the signed-in person's: the saved
 * drafts, the rule about mandatory verification (OSO-1577), the query cache
 * and the service worker's cached pages. One list, for signing out and for a
 * deleted account, so neither can forget a part of it.
 */
async function clearLocalState(queryClient: QueryClient): Promise<void> {
  clearDrafts();
  forgetResume();
  noteOfferDue(false);
  setVerificationRule(undefined);
  queryClient.clear();
  await discardCachedShells();
}

/**
 * Drop the service worker's cached HTML, because it is THIS reader's.
 *
 * `public/sw.js` stores navigation responses in `theta-shell-<build>`, and the
 * document Next server-renders is not a neutral frame: `lib/api/server-reads.ts`
 * seeds the group, the post and the profile into it, read with this reader's
 * forwarded `Cookie`. Cache Storage is scoped to the ORIGIN, not the session,
 * and ignores the `no-store` those responses carry — so without this the next
 * person to use the browser can be served the previous one's private group
 * post out of the cache, after the session that fetched it was revoked.
 *
 * `clearLocalState` clears the in-memory query cache beside it; this is the
 * copy on disk, which outlived it.
 *
 * Best-effort on purpose, and awaited rather than fired off: signing out must
 * not fail because storage did, but it also must not race the redirect that
 * follows it. Only the shell caches go — `theta-static-*` holds icons and
 * fonts, which belong to nobody.
 */
async function discardCachedShells(): Promise<void> {
  try {
    if (typeof caches === "undefined") return;
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith("theta-shell-"))
        .map((name) => caches.delete(name))
    );
  } catch {
    // No Cache Storage, or blocked site data. Nothing was cached either.
  }
}

/** My live logins, newest first (Aktive sessioner, D11). Cursor-paged. */
export async function listSessions(cursor?: string | null): Promise<Page<Session>> {
  return pageOf<Session>(
    await thetaApi.http.GET("/sessions", {
      params: { query: cursor ? { cursor } : {} },
    }),
  );
}

/**
 * Sign one of them out. Idempotent; one that is not mine is a `404`, as one
 * that never existed (session ids are walkable). Mine on THIS device is
 * simply a logout: the server clears the cookie.
 */
export async function revokeSession(id: Session["id"] | number): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.DELETE("/sessions/{id}", {
      params: { path: { id: Number(id) } },
    }),
  );
}

/** "Log ud alle andre steder" (OSO-2223): every session but this one. */
export async function revokeOtherSessions(): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/sessions", { params: { query: { scope: "others" } } }));
}

/**
 * Ask for a reset link.
 *
 * ALWAYS `202`, whatever the address was. The screen says "if the account
 * exists we have sent a link", which is the literal truth and the only thing
 * that can be said without turning this into an enumeration oracle on a route
 * that needs no authentication.
 */
export async function requestPasswordReset(loginId: string): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.POST("/password-resets", { body: { login: loginId } }),
  );
}

/**
 * Ask for a login code (OSO-866): one mail with a 6-digit code. Always `202`,
 * like a password reset — the answer never says whether the address has an
 * account.
 */
export async function requestLoginCode(email: string): Promise<void> {
  unwrapV1<null>(await thetaApi.http.POST("/login-codes", { body: { email } }));
}

/**
 * Sign in with the code from the mail. Every refusal — wrong code, spent,
 * expired, unknown address, too many tries today — is one `401
 * invalidCredentials`, on purpose.
 */
export async function redeemLoginCode(email: string, code: string): Promise<Me> {
  return signedIn(
    dataOf<AuthenticatedSession>(await thetaApi.http.POST("/login-codes/redeem", { body: { email, code } })),
  );
}

/**
 * Confirm an event sign-up from its mail (OSO-785): activates a new account
 * or signs an existing one in, and answers the event. `outcome` says how that went
 * (`closed`: open sign-up was switched off meanwhile, nothing recorded) and
 * `redirect` where to land. Sent only on a press: a page that redeemed on load
 * would spend the link for the mail scanner that opened it first.
 */
export async function redeemEventSignup(
  token: string,
): Promise<{ user: Me; outcome: EventSignupSession["outcome"]; redirect: string; requestPending: boolean }> {
  const session = await redeeming({ kind: "eventSignup", token }, async () =>
    dataOf<EventSignupSession>(await thetaApi.http.POST("/event-signups/redeem", { body: { token } })),
  );
  const { outcome, redirect, requestPending } = session;
  const user = await signedIn(session);
  // `requestPending` (invite-only, 2026-10-30): the address was not on the
  // list, so the sign-up became an attendance request.
  return { user, outcome, redirect, requestPending: requestPending === true };
}

/**
 * The group a launch page confirm link will create (OSO-1502), WITHOUT
 * spending it: for the page the mail's button opens. The token in the body,
 * as on the redeem. Spent, expired and unknown are `410`.
 */
export async function previewGroupCreation(token: string): Promise<GroupCreationPreview> {
  return dataOf<GroupCreationPreview>(
    await thetaApi.http.POST("/group-creation-requests/preview", { body: { token } }),
  );
}

/**
 * Confirm a group made on the launch page (OSO-1500) by its mailed link:
 * activates a new account or signs an existing one in and creates the group.
 * `redirect` is its share view, `/grupper/<id>/inviter` (OSO-1555). Sent only
 * on a press, as `redeemEventSignup` is. Spent, expired and unknown are one
 * `410`.
 */
export async function redeemGroupCreation(token: string): Promise<{ user: Me; redirect: string }> {
  const session = await redeeming({ kind: "groupCreation", token }, async () =>
    dataOf<GroupCreationSession>(await thetaApi.http.POST("/group-creation-requests/redeem", { body: { token } })),
  );
  return { user: await signedIn(session), redirect: session.redirect };
}

/**
 * The same by the mailed CODE, typed into the launch page (OSO-1554). Every
 * refusal (wrong, expired, spent, too many) is one `401 invalidCredentials`.
 */
export async function redeemGroupCreationCode(email: string, code: string): Promise<{ user: Me; redirect: string }> {
  const session = await redeeming({ kind: "groupCreationCode", email, code }, async () =>
    dataOf<GroupCreationSession>(await thetaApi.http.POST("/group-creation-requests/redeem-code", { body: { email, code } })),
  );
  return { user: await signedIn(session), redirect: session.redirect };
}

export type NameUndone = Schemas["NameUndone"];

/**
 * Undo a name change by its mailed link (backend drizzle/0197): the previous
 * name and the 30-day wait come back, and every session of the account is
 * signed out. Sent only on a press, as `redeemEventSignup` is. Spent, expired
 * and unknown are one `410`. If this browser held one of those sessions,
 * what it kept goes too, as on signing out.
 */
export async function undoNameChange(token: string, queryClient: QueryClient): Promise<NameUndone> {
  const done = dataOf<NameUndone>(await thetaApi.http.POST("/name-changes/undo", { body: { token } }));
  if ((await fetchMe().catch(() => null)) === null) await clearLocalState(queryClient);
  return done;
}

/**
 * Redeem a reset link. The token travels in the BODY, never the path — a token
 * in a URL is a token in every access log, proxy cache and `Referer` on the
 * way here.
 *
 * Answers a signed-in session, so the screen lands on the feed rather than on
 * a login wall, and revokes every OTHER session: a reset is what somebody does
 * when they think they are compromised.
 */
export async function redeemPasswordReset(
  token: string,
  password: string,
): Promise<Me> {
  // With two-step, on to the feed once passed: never back to the spent link.
  return signedIn(
    dataOf<AuthenticatedSession>(
      await thetaApi.http.POST("/password-resets/redeem", {
        body: { token, password },
      }),
    ),
    "/feed",
  );
}

/**
 * PROOF THAT IT IS THE OWNER, not just a cookie (OSO-1081): the current
 * password, or for an account with none (`Me.hasPassword` false) the code
 * `requestAccountCode` mailed to its own address. One code buys one act.
 */
export type AccountProof = { currentPassword: string } | { emailCode: string };

/**
 * Change my password, or choose a first one with a code. Without the proof a
 * stolen cookie is a stolen account in one request.
 *
 * A wrong proof is a field-level `422 validationFailed`, NOT a 401 — a 401
 * here would read as "your session died" and sign the user out for a typo.
 * Every other session is revoked; this one survives.
 */
export async function changePassword(proof: AccountProof, newPassword: string): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.POST("/me/password", { body: { ...proof, newPassword } }),
  );
}

/**
 * Change my address (OSO-902): with the owner's proof (OSO-1081), a code goes
 * to the NEW address, and nothing changes until `confirmEmailChange` sends it
 * back. A wrong proof or code is a field-level 422; an address another
 * account holds is a 409 from the confirm.
 */
export async function requestEmailChange(email: string, proof: AccountProof): Promise<void> {
  unwrapV1<null>(await thetaApi.http.POST("/me/email-change", { body: { email, ...proof } }));
}

export async function confirmEmailChange(code: string): Promise<Me> {
  return dataOf<Me>(await thetaApi.http.POST("/me/email-change/confirm", { body: { code } }));
}

/** What deleting my account would take, and what stops it — OSO-692. */
export type AccountDeletionPreview = Schemas["AccountDeletionPreview"];

export async function fetchAccountDeletionPreview(): Promise<AccountDeletionPreview> {
  return dataOf<AccountDeletionPreview>(
    await thetaApi.http.GET("/me/deletion-preview", {}),
  );
}

export type DataExport = Schemas["DataExport"];
/** Which files go into an export (OSO-814). */
export type DataExportInclude = Required<NonNullable<NonNullable<Schemas["CreateDataExportBodyInput"]>["include"]>>;

/** My recent "Download dine data" exports, newest first (OSO-693). */
export async function fetchDataExports(): Promise<DataExport[]> {
  return dataOf<DataExport[]>(await thetaApi.http.GET("/me/data-exports", {}));
}

/**
 * Ask for an export, with the files the member chose (OSO-814). The build runs
 * in the background and the member gets a mail when it is ready; `409` while
 * an earlier one is still being built.
 */
export async function requestDataExport(include: DataExportInclude): Promise<DataExport> {
  return dataOf<DataExport>(await thetaApi.http.POST("/me/data-exports", { body: { include } }));
}

/**
 * Where a ready export downloads from. A plain link, not a fetch: the browser
 * saves the attachment itself, and the session cookie is what authorizes it.
 */
export const dataExportDownloadUrl = (id: number) => `/api/v1/me/data-exports/${id}/download`;

/**
 * Delete my account — immediately, with no undo (OSO-692). The same proof as
 * `changePassword`, and the same field-level `422` for a wrong one.
 * `deleteGroupIds` confirms that the groups the caller is the only admin of go
 * with the account; one it leaves out is a `409` naming it. On success the session is
 * gone server-side and the cookie cleared, so this also drops what the
 * browser kept, as signing out does.
 */
export async function deleteAccount(
  body: AccountProof & { deleteGroupIds?: EntityId<"group">[] },
  queryClient: QueryClient,
): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/me", { body }));
  await clearLocalState(queryClient);
}

/**
 * Mail the proof code to my own address (OSO-1081), for an account with no
 * password: 15 minutes, and asking again expires the previous one. A 409 for
 * an account with a password, which proves itself with that.
 */
export async function requestAccountCode(): Promise<void> {
  unwrapV1<null>(await thetaApi.http.POST("/me/account-code", {}));
}

/**
 * Create an account WITH AN INVITATION (`POST /registrations`). Without one,
 * the open sign-up is `requestSignup` and `redeemSignupCode`.
 *
 * Every refusal — no token, unknown token, spent token, a token issued to
 * another address — is the same `403` with the same sentence, and the password
 * is hashed before any of them is evaluated so they take the same time.
 */
/**
 * OPEN SIGN-UP, step one: the form's name, address and password. Always 202
 * — the same for every address — and a code is mailed. Answers this
 * browser's key, which the code is spent with (`redeemSignupCode`); no
 * account exists until then.
 */
export async function requestSignup(input: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  /** "Jeg er fyldt 18 år", ticked: the form refuses to submit without it. */
  confirmedAdult: true;
  /** The key an earlier 202 gave this browser: its earlier codes keep working, and the same key comes back. */
  request?: string;
}): Promise<string> {
  return dataOf<{ request: string }>(await thetaApi.http.POST("/signup-requests", { body: input })).request;
}

/**
 * Open sign-up, step two: the code from the mail. Makes the account (or signs
 * an existing one in) and answers the session. Every refusal is one `401
 * invalidCredentials`, on purpose; its `fields[0].code` says why (`wrong`,
 * `expired`, `replaced`, `tooManyTries`).
 */
/** `personalLink`: the friend's personal invitation link the sign-up began from, which records who invited. */
export async function redeemSignupCode(email: string, code: string, request: string, personalLink?: string): Promise<Me> {
  return signedIn(
    dataOf<AuthenticatedSession>(
      await thetaApi.http.POST("/signup-requests/redeem-code", {
        body: { email, code, request, ...(personalLink ? { personalLink } : {}) },
      }),
    ),
  );
}

export async function register(input: RegistrationInput): Promise<Registration> {
  return dataOf<Registration>(
    await thetaApi.http.POST("/registrations", { body: input }),
  );
}

/**
 * Confirm an activation link and sign in. Unknown/spent/expired are one `410`.
 * `password` is for an account created without one (an open-link signup,
 * OSO-409) — the server ignores it for any other.
 */
export async function activateAccount(token: string, password?: string, next = "/feed"): Promise<Me> {
  // `next`: where the page goes after, so two-step goes on there and never back to the spent link.
  return signedIn(
    dataOf<AuthenticatedSession>(
      await thetaApi.http.POST("/registrations/activate", {
        body: password === undefined ? { token } : { token, password },
      }),
    ),
    next,
  );
}

export type ActivationStatus = Schemas["ActivationStatus"]["status"];

/**
 * What an activation link is before anybody types a password (OSO-1237). It
 * spends nothing. Throws `410 gone` for a link the server does not know.
 */
export async function activationStatus(token: string): Promise<ActivationStatus> {
  return dataOf<Schemas["ActivationStatus"]>(
    await thetaApi.http.POST("/registrations/activation-status", { body: { token } }),
  ).status;
}

/**
 * Mail a new activation link to where the expired one went (OSO-1237). `next`
 * is the old link's `?next=`; the server carries a same-site path onto the new one.
 */
export async function resendActivation(token: string, next?: string): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.POST("/registrations/activation-resend", { body: next ? { token, next } : { token } }),
  );
}

/**
 * Bind a MitID identity to my account.
 *
 * THE FIELD IS `idToken` AND THE ROUTE IS `POST /me/identity-verification` —
 * the broker's RS256 id token, verified here against its JWKS with the
 * algorithm taken from OUR list and never from the token. The CPR is never
 * stored: what is stored is an HMAC of `sub`.
 *
 * `409 cprAlreadyBound` means the identity backs somebody else's account.
 * Re-verifying an identity already bound to YOU succeeds, so a phone retrying
 * a request it never saw the answer to is not told it failed.
 */
export async function verifyIdentity(idToken: string, withName = false): Promise<IdentityVerification> {
  // "Verificér med navn": the same MitID also offers the legal name for the pick (`nameOffer`).
  return dataOf<IdentityVerification>(
    await thetaApi.http.POST("/me/identity-verification", { body: withName ? { idToken, withName } : { idToken } }),
  );
}

/**
 * Move a MitID verification here from the account that has it (OSO-1606).
 * `token` is the `takeover.token` a `409 cprAlreadyBound` carried; it is good
 * for ten minutes and for this account only. The other account is mailed.
 */
export async function takeOverIdentityVerification(token: string): Promise<IdentityVerification> {
  return dataOf<IdentityVerification>(
    await thetaApi.http.POST("/me/identity-verification/takeover", { body: { token } }),
  );
}

/**
 * Unbind it again — OSO-566.
 *
 * Clears the badge AND releases the identity, so the same MitID can be
 * verified afterwards, here or on another account. Own profile only; there is
 * no admin variant. Idempotent: an account that was never verified gets the
 * same 204.
 */
export async function removeIdentityVerification(): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/me/identity-verification", {}));
}

/**
 * What an invitation is for, before there is an account to check it against.
 *
 * The group's name and slug and the address it was sent to — nothing else. A
 * SPENT invitation is `410` and an unknown token `404`; the signup screen
 * renders both as "ugyldig eller allerede brugt", which is all either one is
 * allowed to say.
 */
export async function fetchInvite(token: string): Promise<PublicInvite> {
  return dataOf<PublicInvite>(
    await thetaApi.http.GET("/invites/token/{token}", {
      params: { path: { token } },
    }),
  );
}

/**
 * THE LAST COMPAT MAPPING IN THIS DOMAIN — AND IT IS SCHEDULED FOR DELETION
 *
 * `useCurrentUser()` is read by twenty-odd components spread across all four
 * domains, and this batch may only edit its own. So `toCurrentUser` still
 * answers the legacy shape, built from `Me`, and the screens THIS batch owns
 * read `Me` through `useMe()` instead.
 *
 * Two fields are lies of omission and are called out because a reader must not
 * take either at face value:
 *
 *  - `username` IS GONE FROM THE WIRE (rulings O-21/O-22). People are
 *    id-addressed. What is here is the id as a string, so the `name ||
 *    username` fallbacks in unmigrated components still render SOMETHING
 *    rather than an empty label. It is not a handle, it cannot be resolved,
 *    and no new code may read it.
 *  - `avatar_template` no longer contains `{size}`. It is `avatar.medium`, a
 *    finished URL; the surviving `.replace("{size}", …)` calls are no-ops that
 *    happen to leave a correct URL behind.
 *
 * `handoffs` names every remaining reader.
 */
export interface CurrentUser {
  id: number;
  /** NOT a handle. See above — the id as a string, for `name || username`. */
  username: string;
  name: string;
  /** A finished URL, not a template. See above. */
  avatar_template: string;
  admin?: boolean;
}

export function toCurrentUser(me: Me): CurrentUser {
  return {
    id: me.id,
    username: String(me.id),
    name: me.name ?? "",
    avatar_template: me.avatar.medium,
    // The server's own predicate, not a role the client re-derives (D11).
    admin: me.can.administerSite,
  };
}
