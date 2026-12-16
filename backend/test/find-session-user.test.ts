import { and, eq, gt, isNull } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { hashToken, mintToken } from "../src/auth/tokens.ts";
import { ANONYMOUS, withData, type DataContext } from "../src/data/context.ts";
import { sessionsRepo } from "../src/data/index.ts";
import { CAN_HOLD_A_SESSION } from "../src/data/sessions.ts";
import { sessions, users } from "../src/db/schema/index.ts";
import { USERS_ID, verificationMethodOf } from "../src/db/verified.ts";
import { admin, closeFactories, createUser } from "./factories.ts";
import { createUpload } from "./groups-factories.ts";

/**
 * `findSessionUser` became a raw postgres.js statement (src/data/sessions.ts)
 * and spells `CAN_HOLD_A_SESSION` and `verificationMethodOf` a second time.
 * This holds it to the drizzle query it replaced, below verbatim, case by case:
 * the same rows found, the same rows refused, the same values in the same JS
 * types (`toStrictEqual`: a Date is a Date, an id a number).
 */
async function drizzleFindSessionUser(ctx: DataContext, tokenHash: string) {
  const rows = await ctx.tx
    .select({
      sessionId: sessions.id,
      sessionLastSeenAt: sessions.lastSeenAt,
      userLastSeenAt: users.lastSeenAt,
      verification: verificationMethodOf(USERS_ID),
      id: users.id,
      name: users.name,
      firstName: users.firstName,
      lastName: users.lastName,
      email: users.email,
      active: users.active,
      admin: users.admin,
      moderator: users.moderator,
      avatarUploadId: users.avatarUploadId,
      suspendedTill: users.suspendedTill,
      locale: users.locale,
      theme: users.theme,
      textSize: users.textSize,
      boldText: users.boldText,
      highContrast: users.highContrast,
      isOrganisation: users.isOrganisation,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
        CAN_HOLD_A_SESSION,
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  const { sessionId, sessionLastSeenAt, userLastSeenAt, verification, ...user } = row;
  return { sessionId, sessionLastSeenAt, userLastSeenAt, verification, user };
}

/** A session row for `userId`; `expires` and `revoked` are SQL intervals from now. */
async function session(
  userId: number,
  opts: { expires?: string; revoked?: boolean; lastSeen?: boolean } = {},
): Promise<string> {
  const hash = hashToken(mintToken());
  await admin`
    INSERT INTO sessions (user_id, token_hash, expires_at, revoked_at, last_seen_at)
    VALUES (${userId}, ${hash}, now() + ${opts.expires ?? "1 day"}::interval,
            ${opts.revoked ? admin`now()` : null},
            ${opts.lastSeen ? admin`now() - interval '3 minutes'` : null})`;
  return hash;
}

async function both(hash: string) {
  return withData(ANONYMOUS, async (ctx) => ({
    raw: await sessionsRepo.findSessionUser(ctx, hash),
    drizzle: await drizzleFindSessionUser(ctx, hash),
  }));
}

/** Found by both, identical but for `sessionExpiresAt`, which only the raw one selects. */
async function expectSame(hash: string) {
  const { raw, drizzle } = await both(hash);
  expect(drizzle).not.toBeNull();
  expect(raw).not.toBeNull();
  // `twoStepAt` / `twoStepEnrolled` (OSO-2223) are new, so the old query has neither.
  const { sessionExpiresAt, twoStepAt, twoStepEnrolled, appSession, ...rest } = raw!;
  expect(rest).toStrictEqual(drizzle);
  const [two] = await admin<{ at: Date | null; enrolled: boolean; app: boolean }[]>`
    SELECT s.two_step_at AS at,
           EXISTS (SELECT 1 FROM two_step_factors f WHERE f.user_id = s.user_id) AS enrolled,
           s.app_session AS app
      FROM sessions s WHERE s.token_hash = ${hash}`;
  expect(twoStepAt).toStrictEqual(two!.at);
  expect(twoStepEnrolled).toBe(two!.enrolled);
  expect(appSession).toBe(two!.app);
  const [row] = await admin<{ expires: Date }[]>`
    SELECT expires_at AS expires FROM sessions WHERE token_hash = ${hash}`;
  expect(sessionExpiresAt).toStrictEqual(row!.expires);
  return raw!;
}

async function expectRefused(hash: string) {
  const { raw, drizzle } = await both(hash);
  expect(drizzle).toBeNull();
  expect(raw).toBeNull();
}

afterAll(async () => {
  await closeFactories();
});

describe("findSessionUser, raw, against the drizzle query it replaced", () => {
  it("answers a plain live session alike, nulls and all", async () => {
    const user = await createUser({ name: "Plain Person" });
    const found = await expectSame(await session(user.id));
    expect(found.user.id).toBe(user.id);
    expect(found.verification).toBeNull();
    expect(found.sessionLastSeenAt).toBeNull();
    expect(typeof found.sessionId).toBe("number");
  });

  it("answers every column alike when every column is set", async () => {
    const user = await createUser({ name: "Full Set Person", admin: true });
    const upload = await createUpload();
    await admin`
      UPDATE users SET moderator = true, avatar_upload_id = ${upload}, locale = 'en',
                       theme = 'dark', text_size = 'large', bold_text = true,
                       high_contrast = false, last_seen_at = now() - interval '2 minutes',
                       suspended_till = now() - interval '1 day'
       WHERE id = ${user.id}`;
    const found = await expectSame(await session(user.id, { lastSeen: true }));
    expect(found.user.avatarUploadId).toBe(upload);
    expect(found.user.suspendedTill).toBeInstanceOf(Date);
    expect(found.sessionLastSeenAt).toBeInstanceOf(Date);
    expect(found.userLastSeenAt).toBeInstanceOf(Date);
  });

  it("reads two-step through the definer, which the anonymous lookup needs (OSO-2223)", async () => {
    const user = await createUser();
    const hash = await session(user.id);
    expect((await expectSame(hash)).twoStepEnrolled).toBe(false);
    await admin`
      INSERT INTO two_step_factors (user_id, kind, name, secret_ciphertext)
      VALUES (${user.id}, 'totp', 'App', 'local:v1:x')`;
    const pending = await expectSame(hash);
    expect(pending.twoStepEnrolled).toBe(true);
    expect(pending.twoStepAt).toBeNull();
    await admin`UPDATE sessions SET two_step_at = now() WHERE token_hash = ${hash}`;
    expect((await expectSame(hash)).twoStepAt).toBeInstanceOf(Date);
  });

  it("refuses an unknown token, an expired session and a revoked one alike", async () => {
    const user = await createUser();
    await expectRefused(hashToken(mintToken()));
    await expectRefused(await session(user.id, { expires: "-1 second" }));
    await expectRefused(await session(user.id, { revoked: true }));
  });

  it("refuses a soft-deleted account and a suspended one alike", async () => {
    const deleted = await createUser({ deletedAt: new Date() });
    await expectRefused(await session(deleted.id));
    const suspended = await createUser();
    await admin`UPDATE users SET suspended_till = now() + interval '1 day' WHERE id = ${suspended.id}`;
    await expectRefused(await session(suspended.id));
  });

  it("names each verification method alike", async () => {
    const granter = await createUser();
    const expectMethod = async (userId: number, method: string | null) => {
      expect((await expectSame(await session(userId))).verification).toBe(method);
    };

    const mitid = await createUser();
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${mitid.id}, now())`;
    await expectMethod(mitid.id, "mitid");

    const theta = await createUser();
    await admin`INSERT INTO theta_verifications (user_id, granted_by_id, note) VALUES (${theta.id}, ${granter.id}, 'met')`;
    await expectMethod(theta.id, "theta");

    const both = await createUser();
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${both.id}, now())`;
    await admin`INSERT INTO theta_verifications (user_id, granted_by_id, note) VALUES (${both.id}, ${granter.id}, 'met')`;
    await expectMethod(both.id, "mitid");

    const revoked = await createUser();
    await admin`INSERT INTO theta_verifications (user_id, granted_by_id, note, revoked_at)
                VALUES (${revoked.id}, ${granter.id}, 'met', now())`;
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${revoked.id}, NULL)`;
    await expectMethod(revoked.id, null);

    const bot = await createUser({ isBot: true });
    await expectMethod(bot.id, "bot");

    const reviewer = await createUser();
    await admin`UPDATE users SET review_account = true WHERE id = ${reviewer.id}`;
    await expectMethod(reviewer.id, "bot");

    // Vouched for by an open, verified organisation (drizzle/0217):
    // `'organisation'`, under MitID; closed or unverified, nothing.
    const orgAccount = await createUser();
    await admin`UPDATE users SET is_organisation = true WHERE id = ${orgAccount.id}`;
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${granter.id}, now())`;
    await admin`
      INSERT INTO two_step_factors (user_id, kind, name, secret_ciphertext)
      VALUES (${orgAccount.id}, 'totp', 'App', 'local:v1:unused')`;
    const [org] = await admin<{ id: string }[]>`
      INSERT INTO organisations (user_id, official_name, method, owner_id, verified_by_id, verified_at)
      VALUES (${orgAccount.id}, 'Klubben', 'theta', ${granter.id}, ${granter.id}, now()) RETURNING id`;
    const vouched = await createUser();
    await admin`
      INSERT INTO organisation_vouches (organisation_id, user_id, email, vouched_name, adult_confirmed_at, group_ids, token_hash, expires_at, accepted_at)
      VALUES (${org!.id}, ${vouched.id}, 'v@example.test', 'V', now(), '{}', ${"vouch-" + vouched.id}, now() + interval '30 days', now())`;
    await expectMethod(vouched.id, "organisation");
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${vouched.id}, now())`;
    await expectMethod(vouched.id, "mitid");
    await admin`UPDATE user_profiles SET verified_at = NULL WHERE user_id = ${vouched.id}`;
    await admin`UPDATE user_profiles SET verified_at = NULL WHERE user_id = ${granter.id}`;
    await expectMethod(vouched.id, null);
    await admin`UPDATE user_profiles SET verified_at = now() WHERE user_id = ${granter.id}`;
    await expectMethod(vouched.id, "organisation");
    await admin`UPDATE organisations SET closed_at = now() WHERE id = ${org!.id}`;
    await expectMethod(vouched.id, null);
  });
});
