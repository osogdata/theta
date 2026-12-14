import { sql, type SQL } from "drizzle-orm";

/**
 * WHO IS VERIFIED (OSO-1577), as SQL, written ONCE.
 *
 * An account is verified when it has `user_profiles.verified_at` (MitID), a
 * live row in `theta_verifications` ("Verificeret af Theta"), or is a bot or
 * an app-store review account (`users.review_account`, drizzle/0112).
 * The session lookup, the `Me` document, the join holds and the announcement's
 * recipient list all read this expression (through
 * `src/data/identity-verification.ts`), so they cannot come to disagree about
 * who the rule binds. The one copy is the session lookup's
 * (`findSessionUser` in src/data/sessions.ts, a raw statement), held to this
 * one by `test/find-session-user.test.ts`.
 */

export type VerificationMethod = "mitid" | "theta" | "bot" | "organisation";

/**
 * `"users"."id"`, QUALIFIED. The two expressions below put the user id inside
 * a subquery over another table, and drizzle renders a column of a
 * single-table query bare (`"id"`), which in there would be the OTHER table's
 * id. So they take SQL, never a column; this is the one to pass from a query
 * over `users` (unaliased).
 */
export const USERS_ID: SQL = sql.raw('"users"."id"');

/** The live Theta grant's time for a user id column, or NULL: the wire's `thetaVerifiedAt`. */
export function thetaVerifiedAtOf(userId: SQL): SQL<Date | null> {
  return sql<Date | null>`(SELECT tv.granted_at FROM theta_verifications tv
                            WHERE tv.user_id = ${userId} AND tv.revoked_at IS NULL)`.mapWith(
    (v: string | Date | null) => (v == null ? null : new Date(v)),
  );
}

/**
 * THE RULE. MitID wins when both exist (it is what the badge then says). A
 * bot and an app-store review account are never asked to verify: neither is
 * a person with a CPR number. Both come out as `"bot"`, which the wire shows
 * as verified with no method, so no person badge.
 *
 * An ORGANISATION's account (drizzle/0210) comes out as `"bot"` too, but only
 * while `app_organisation_verified` holds: open, its owner a verified person
 * who is not deleted or suspended, and two-step set up. Its own badge is
 * `isOrganisation` and the profile's `organisation`, not a method.
 *
 * VOUCHED FOR BY AN ORGANISATION (drizzle/0211, OSO-2344): a live accepted
 * vouch from an organisation that is not closed is `"organisation"`, last, so
 * MitID and Theta win when present. It counts ONLY inside the groups a
 * vouching organisation runs: the write gate (`vouched` on `defineRoute`) and
 * drizzle/0211's triggers keep it there. The wire shows it as verified with no
 * method, as a bot, so an app that predates it treats the account as verified.
 */
export function verificationMethodOf(userId: SQL): SQL<VerificationMethod | null> {
  return sql<VerificationMethod | null>`(CASE
    WHEN EXISTS (SELECT 1 FROM user_profiles vp
                  WHERE vp.user_id = ${userId} AND vp.verified_at IS NOT NULL) THEN 'mitid'
    WHEN EXISTS (SELECT 1 FROM theta_verifications tv
                  WHERE tv.user_id = ${userId} AND tv.revoked_at IS NULL) THEN 'theta'
    WHEN (SELECT vu.is_bot OR vu.review_account FROM users vu WHERE vu.id = ${userId}) THEN 'bot'
    WHEN app_organisation_verified(${userId}) THEN 'bot'
    WHEN app_organisation_vouched(${userId}) THEN 'organisation'
    ELSE NULL END)`;
}
