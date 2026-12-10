import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { refuseHeldBack } from "./identity-verification.ts";
import { checkViolationConstraint, isUniqueViolation } from "../lib/pg-errors.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import {
  emailTokens,
  groupInviteLinkJoins,
  groupInviteLinks,
  groups,
  invites,
  memberships,
  posts,
  uploads,
  userProfiles,
  users,
  type ProfileLinkRow,
} from "../db/schema/index.ts";
import { type CursorPosition, timestampKey } from "../http/cursor.ts";
import { activeMembership, groupVisible, postReadable } from "../db/visibility.ts";
import type { DataContext } from "./context.ts";
import type { Privacy } from "./groups.ts";
import type { Locale } from "../lib/i18n.ts";
import type { Appearance } from "../lib/theme.ts";
import { nameChangeAvailableAt } from "../modules/auth/name-cooldown.ts";

/**
 * THE AUTH DOMAIN'S REPOSITORY — accounts, email tokens, invites, profiles,
 * MitID.
 *
 * Same three rules as every repository (src/data/README.md): `ctx` first,
 * content reads go through `src/db/visibility.ts`, invisible reads as absent.
 *
 * WHAT IS AND IS NOT EXEMPT HERE. `users`, `sessions` and `email_tokens` are
 * IDENTITY reads and carry no group predicate — README.md's documented
 * exemption, for the same reason: signup, activation and password reset all run
 * before there is a viewer. `user_profiles` joins the exemption for the same
 * reason a `users` row does — a profile is a person, not group content.
 *
 * Everything a profile REPORTS about groups is content and is filtered:
 * `listProfileGroups`, `countProfileGroups` and `recentActivity` all apply the
 * predicate, so a profile page never becomes a side channel that leaks which
 * private groups somebody is in. The old serializer hand-wrote that filter
 * (`user_profile_serializer.rb:81,114` — `privacy_level = 0 OR category_id IN
 * (...)`), which is precisely the per-call-site enforcement PR #107 was about.
 */

// Accounts

/**
 * Everything an account is created from — ruling O-22. There is no handle to
 * mint: `email` is the credential, the name halves are the label (OSO-430 —
 * `users.name` is GENERATED from them and cannot be written), and the id the
 * insert returns is the identifier.
 */
export interface NewUser {
  firstName: string | null;
  lastName: string | null;
  email: string;
  /**
   * `null` for an account that has no credential YET — the open-link signup
   * (OSO-409), where the password is chosen by whoever opens the mailed link
   * rather than by whoever filled in the public form. Such an account cannot
   * be signed into (`CAN_HOLD_A_SESSION` needs `active`, and there is nothing
   * to verify against either), which is the point.
   */
  passwordHash: string | null;
  active: boolean;
  /**
   * A group bot's account, not a person's — `db/schema/users.ts`. Defaults to
   * `false` so every existing caller (signup, invites, the open-link flow)
   * is unaffected; `modules/bots/lifecycle.ts#createGroupBot` is the one
   * caller that sets it.
   */
  isBot?: boolean;
  /**
   * Who brought the account in and through which personal link (OSO-454).
   * Set by that signup alone; every other caller leaves both unset.
   */
  invitedById?: number;
  inviteLinkId?: number;
}

export async function createUser(
  ctx: DataContext,
  input: NewUser,
): Promise<{ id: number }> {
  const rows = await ctx.tx
    .insert(users)
    .values({
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      // NOT "argon2id" unconditionally: an account with no hash has no
      // algorithm either, and a row claiming one it cannot honour is a lie
      // the login path would have to see through.
      passwordAlgorithm: input.passwordHash == null ? null : "argon2id",
      passwordHash: input.passwordHash,
      passwordChangedAt: input.passwordHash == null ? null : new Date(),
      active: input.active,
      isBot: input.isBot ?? false,
      invitedById: input.invitedById ?? null,
      inviteLinkId: input.inviteLinkId ?? null,
    })
    .returning({ id: users.id });

  const row = rows[0];
  if (!row) throw new Error("user insert returned no row");
  return row;
}

/**
 * Same insert as `createUser`, `ON CONFLICT DO NOTHING` rather than
 * throwing — for a caller whose email is DETERMINISTIC and whose conflict is
 * therefore an expected "lost the race", not an error. Doing this inside
 * `createUser` itself would change what an ordinary signup's colliding
 * address does; this is its own function so that stays untouched.
 * `modules/bots/lifecycle.ts#createGroupBot` is the one caller.
 *
 * `null` on conflict rather than throwing keeps this composable with the
 * caller's OWN transaction: an uncaught unique-violation would abort it (see
 * `data/auth.ts`'s own `isCprHashConflict` for the alternative and why it is
 * heavier machinery than this narrow case needs), and this caller still has
 * two more inserts to make in the SAME transaction after a "lost the race"
 * answer.
 */
export async function createUserIfEmailFree(
  ctx: DataContext,
  input: NewUser,
): Promise<{ id: number } | null> {
  const rows = await ctx.tx
    .insert(users)
    .values({
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      passwordAlgorithm: input.passwordHash == null ? null : "argon2id",
      passwordHash: input.passwordHash,
      passwordChangedAt: input.passwordHash == null ? null : new Date(),
      active: input.active,
      isBot: input.isBot ?? false,
      // The open sign-up begun from a personal link (2026-12-04).
      invitedById: input.invitedById ?? null,
      inviteLinkId: input.inviteLinkId ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });
  return rows[0] ?? null;
}

/** Case-insensitive, matching the `users_email_key` index on `lower(email)`. */
export async function findUserByEmail(
  ctx: DataContext,
  email: string,
): Promise<{ id: number; email: string; active: boolean; locale: Locale | null } | null> {
  const needle = email.trim().toLowerCase();
  if (needle === "") return null;

  const rows = await ctx.tx
    .select({
      id: users.id,
      email: users.email,
      active: users.active,
      locale: users.locale,
    })
    .from(users)
    .where(and(isNull(users.deletedAt), sql`lower(${users.email}) = ${needle}`))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The halves are NULLABLE and `null` is a real value: it means "not given",
 * the generated `users.name` collapses to NULL when both are, and
 * `displayName()` then renders `Bruger {id}` — there is no handle left to
 * fall back to (O-22). `PATCH /me {firstName: null, lastName: null}` is how a
 * person removes theirs (§1.7 — `null` clears). Each half is written only
 * when the caller sent it, so the two stay independently patchable.
 *
 * ONE CHANGE IN 30 DAYS (drizzle/0193). Changing a name the account already
 * had stamps `name_changed_at`, and another change before the wait is over
 * writes nothing and answers when it may: `{ availableAt }`. Naming an
 * unnamed account, or sending the name it already has, is not a change.
 * While a confirmed name is on, free text is refused: `{ verifiedNameOn }`.
 *
 * A change that stamps the wait answers `previous`: the name and the stamp
 * before it, which the caller mails as the change's "Fortryd" link
 * (`modules/users/name-undo.ts`, drizzle/0197).
 */
export async function setUserName(
  ctx: DataContext,
  userId: number,
  parts: { firstName?: string | null | undefined; lastName?: string | null | undefined },
  now: Date = new Date(),
  options: { allowWhileVerified?: boolean } = {},
): Promise<{ changed: boolean; previous?: PreviousName } | { availableAt: Date } | { verifiedNameOn: true }> {
  const [current] = await ctx.tx
    .select({
      firstName: users.firstName,
      lastName: users.lastName,
      nameChangedAt: users.nameChangedAt,
      nameVerified: users.nameVerified,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  if (!current) return { changed: false };
  const patch: { firstName?: string | null; lastName?: string | null } = {};
  // Compared as a reader sees them: a stored half with a stray space, or "",
  // is the same name, and re-saving it must not spend the month's change.
  const same = (a: string | null | undefined, b: string | null) => (a?.trim() || null) === (b?.trim() || null);
  if (parts.firstName !== undefined && !same(parts.firstName, current.firstName)) patch.firstName = parts.firstName;
  if (parts.lastName !== undefined && !same(parts.lastName, current.lastName)) patch.lastName = parts.lastName;
  if (Object.keys(patch).length === 0) return { changed: false };
  // A confirmed name (drizzle/0196) is changed by picking other words of the
  // legal name, never by free text: `verified-names.ts` passes the option.
  if (current.nameVerified && !options.allowWhileVerified) return { verifiedNameOn: true };

  const hadName = current.firstName != null || current.lastName != null;
  if (hadName) {
    const availableAt = nameChangeAvailableAt(current.nameChangedAt, now);
    if (availableAt) return { availableAt };
  }
  await ctx.tx
    .update(users)
    .set({ ...patch, ...(hadName ? { nameChangedAt: now } : {}) })
    .where(eq(users.id, userId));
  forgetSessionsOf(ctx.tx, userId);
  if (!hadName) return { changed: true };
  return {
    changed: true,
    previous: { firstName: current.firstName, lastName: current.lastName, nameChangedAt: current.nameChangedAt },
  };
}

/** A shown name and the wait as they were before a change: what its undo puts back. */
export interface PreviousName {
  firstName: string | null;
  lastName: string | null;
  nameChangedAt: Date | null;
}

/** `nameChangeAvailableAt` for this account, read from its row. */
export async function nameChangeAvailableAtOf(ctx: DataContext, userId: number): Promise<Date | null> {
  const [row] = await ctx.tx
    .select({ at: users.nameChangedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return nameChangeAvailableAt(row?.at ?? null);
}

/**
 * A name proved at activation, for an account that has none (OSO-785): the
 * name a sign-up form was given rides on its mail's token and lands here when
 * the address is proved. An account that already has a name keeps it — a
 * later form, filled in by whoever, does not rename it.
 */
export async function setUserNameIfUnnamed(
  ctx: DataContext,
  userId: number,
  name: { firstName: string; lastName: string | null },
): Promise<void> {
  await ctx.tx
    .update(users)
    .set(name)
    .where(and(eq(users.id, userId), isNull(users.firstName), isNull(users.lastName)));
  forgetSessionsOf(ctx.tx, userId);
}

/** The UI language (`PATCH /me`); `null` clears the choice. */
export async function setUserLocale(
  ctx: DataContext,
  userId: number,
  locale: Locale | null,
): Promise<void> {
  await ctx.tx.update(users).set({ locale }).where(eq(users.id, userId));
  forgetSessionsOf(ctx.tx, userId);
}

/**
 * Udseende (`PATCH /me`): the fields given; `null` clears a choice, and an
 * `undefined` one is left as it is (Drizzle drops it from the `SET`).
 */
export async function setUserAppearance(
  ctx: DataContext,
  userId: number,
  appearance: { [K in keyof Appearance]?: Appearance[K] | undefined },
): Promise<void> {
  await ctx.tx.update(users).set(appearance).where(eq(users.id, userId));
  forgetSessionsOf(ctx.tx, userId);
}

/**
 * The new address of a confirmed email change (OSO-902). FALSE when another
 * account holds it: `users_email_key` on `lower(email)` is the check, so two
 * changes racing for one address cannot both land. The violation aborts the
 * transaction; the caller throws, and the rollback leaves the code unspent.
 */
export async function setUserEmail(
  ctx: DataContext,
  userId: number,
  email: string,
): Promise<boolean> {
  try {
    await ctx.tx.update(users).set({ email }).where(eq(users.id, userId));
    forgetSessionsOf(ctx.tx, userId);
    return true;
  } catch (error) {
    if (isUniqueViolation(error, "users_email_key")) return false;
    throw error;
  }
}

/** Email confirmed: the account may now sign in. */
/**
 * Activate the account. TRUE only for the call that turned it from inactive to
 * active: the `active = false` is inside the UPDATE, so of two concurrent
 * activations (two live signup tokens, after a resend) exactly one sees its
 * row — which is what lets the inviter be told once (OSO-454).
 */
export async function activateUser(
  ctx: DataContext,
  userId: number,
): Promise<boolean> {
  const flipped = await ctx.tx
    .update(users)
    .set({ active: true, staged: false })
    .where(and(eq(users.id, userId), eq(users.active, false)))
    .returning({ id: users.id });
  if (flipped.length > 0) return true;
  // Already active: only the staged flag can still be left over.
  await ctx.tx.update(users).set({ staged: false }).where(eq(users.id, userId));
  return false;
}

/**
 * OSO-1353: e-mail invitations sent to this address before it had an account
 * now name the account and give it an `invited` membership, so the group page
 * says "Inviteret" and lets them straight in. Called once the address is
 * proven by a mail click (an activation, a reset, an event sign-up link),
 * never on a signup by invite token: the admin who typed the address can
 * read that token, so it proves nothing about the address. Not into a
 * members-only sub-group: a new account is no member of its parent, and the
 * guard (drizzle/0135) would refuse the row. Those still open by token.
 */
export async function claimEmailInvites(ctx: DataContext, userId: number): Promise<void> {
  const claimed = (await ctx.tx.execute(sql`
    UPDATE invites i SET user_id = ${userId}
     WHERE i.user_id IS NULL AND i.accepted_at IS NULL AND i.declined_at IS NULL
       AND lower(i.email) = (SELECT lower(u.email) FROM users u WHERE u.id = ${userId})
       AND EXISTS (SELECT 1 FROM groups g WHERE g.id = i.group_id
                     AND (g.parent_id IS NULL OR g.audience <> 'members_only'))
    RETURNING i.group_id
  `)) as unknown as Array<{ group_id: string | number }>;
  for (const { group_id } of claimed) {
    /**
     * A savepoint per row, not `ON CONFLICT DO NOTHING`: that needs the
     * SELECT policy, which an anonymous signup transaction does not pass.
     * A row already there (an open-link signup's, an old membership) wins.
     */
    try {
      await ctx.tx.transaction((tx) =>
        tx.insert(memberships).values({
          userId,
          groupId: Number(group_id),
          status: "invited",
          role: "member",
        }),
      );
    } catch (error) {
      if (!isUniqueViolation(error, "memberships_user_id_group_id_key")) throw error;
    }
  }
}

/**
 * Set a new argon2id password and drop the legacy PBKDF2 columns in the same
 * write, so a reset account can never take the old verification path again.
 * The `users_password_algorithm_shape` CHECK is what makes that one statement
 * rather than two.
 */
export async function setPassword(
  ctx: DataContext,
  userId: number,
  argon2Hash: string,
): Promise<void> {
  await ctx.tx
    .update(users)
    .set({
      passwordAlgorithm: "argon2id",
      passwordHash: argon2Hash,
      legacyPasswordSalt: null,
      legacyPasswordIterations: null,
      passwordChangedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

// Email tokens — activation, password reset and login codes

export type EmailTokenScope = "signup" | "password_reset" | "email_change" | "login" | "account_proof" | "name_undo";

export interface EmailTokenRow {
  id: number;
  userId: number;
  email: string;
  scope: EmailTokenScope;
  confirmedAt: Date | null;
  expiresAt: Date;
  /** An event sign-up's 'login' link's landing path (OSO-785, OSO-1056); null otherwise. */
  redirect: string | null;
  /**
   * The event sign-up this mail confirms (OSO-785): the event, the sign-up
   * group the form offered and the box was left ticked for, and the name the
   * form was given (written to a new account at the click).
   */
  eventId: number | null;
  joinGroupId: number | null;
  firstName: string | null;
  lastName: string | null;
  /** An invite-only event's request note, used if the click lands as a request. */
  eventNote: string | null;
  /** A 'name_undo' token's wait to put back (drizzle/0197); `firstName`/`lastName` are the name. */
  prevNameChangedAt: Date | null;
}

export async function createEmailToken(
  ctx: DataContext,
  input: {
    userId: number;
    email: string;
    tokenHash: string;
    scope: EmailTokenScope;
    expiresAt: Date;
    /** Only a 'login' token carries a code as well as a link. */
    codeHash?: string;
    /** And a landing path (OSO-1056). */
    redirect?: string | null;
    /** An event sign-up waiting on this mail (OSO-785). */
    eventId?: number | null;
    joinGroupId?: number | null;
    firstName?: string | null;
    lastName?: string | null;
    eventNote?: string | null;
    /** A name change's undo (drizzle/0197). */
    prevNameChangedAt?: Date | null;
  },
): Promise<number> {
  const rows = await ctx.tx
    .insert(emailTokens)
    .values(input)
    .returning({ id: emailTokens.id });
  const id = rows[0]?.id;
  if (id == null) throw new Error("email token insert returned no row");
  return id;
}

/**
 * A token is spendable iff it exists in the right scope, has not been confirmed
 * and has not expired. All three in one predicate so no caller can check two of
 * the three — which is how a single-use token becomes reusable.
 */
export async function findSpendableEmailToken(
  ctx: DataContext,
  tokenHash: string,
  scope: EmailTokenScope,
): Promise<EmailTokenRow | null> {
  const rows = await ctx.tx
    .select({
      id: emailTokens.id,
      userId: emailTokens.userId,
      email: emailTokens.email,
      scope: emailTokens.scope,
      confirmedAt: emailTokens.confirmedAt,
      expiresAt: emailTokens.expiresAt,
      redirect: emailTokens.redirect,
      eventId: emailTokens.eventId,
      joinGroupId: emailTokens.joinGroupId,
      firstName: emailTokens.firstName,
      lastName: emailTokens.lastName,
      eventNote: emailTokens.eventNote,
      prevNameChangedAt: emailTokens.prevNameChangedAt,
    })
    .from(emailTokens)
    .where(
      and(
        eq(emailTokens.tokenHash, tokenHash),
        eq(emailTokens.scope, scope),
        isNull(emailTokens.confirmedAt),
        sql`${emailTokens.expiresAt} > now()`,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Spend the token. The `confirmed_at IS NULL` in the WHERE is the single-use
 * guarantee: two concurrent requests race on the same row and exactly one of
 * them updates it.
 */
export async function confirmEmailToken(
  ctx: DataContext,
  id: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(emailTokens)
    .set({ confirmedAt: new Date() })
    .where(and(eq(emailTokens.id, id), isNull(emailTokens.confirmedAt)))
    .returning({ id: emailTokens.id });
  return rows.length > 0;
}

/**
 * Give a confirmed token back, in the transaction that confirmed it: an event
 * sign-up's link redeemed by a two-step account that has not passed its
 * second factor yet (OSO-2223), which sends it again once it has.
 */
export async function unconfirmEmailToken(ctx: DataContext, id: number): Promise<void> {
  await ctx.tx.update(emailTokens).set({ confirmedAt: null }).where(eq(emailTokens.id, id));
}

/**
 * Invalidate an account's outstanding `signup` links for ONE event's sign-up
 * (OSO-785): "Send igen" mails a new one, and the newest mail is the one that
 * works. A `signup` token minted by anything else is left alone.
 */
export async function expireEventSignupTokens(
  ctx: DataContext,
  userId: number,
  eventId: number,
): Promise<void> {
  await ctx.tx
    .update(emailTokens)
    .set({ confirmedAt: new Date() })
    .where(
      and(
        eq(emailTokens.userId, userId),
        eq(emailTokens.scope, "signup"),
        eq(emailTokens.eventId, eventId),
        isNull(emailTokens.confirmedAt),
      ),
    );
}

/**
 * A `signup` link as the activation page asks about it (OSO-1237): spent or
 * not, expired or not — everything `findSpendableEmailToken` refuses to tell
 * apart — with the state of the account it would activate. Null for an unknown
 * token, another scope's, or a deleted account's.
 */
export async function findSignupLink(
  ctx: DataContext,
  tokenHash: string,
): Promise<{
  userId: number;
  email: string;
  eventId: number | null;
  firstName: string | null;
  lastName: string | null;
  spent: boolean;
  expired: boolean;
  accountActive: boolean;
  locale: Locale | null;
} | null> {
  const rows = await ctx.tx
    .select({
      userId: emailTokens.userId,
      email: emailTokens.email,
      eventId: emailTokens.eventId,
      firstName: emailTokens.firstName,
      lastName: emailTokens.lastName,
      spent: sql<boolean>`${emailTokens.confirmedAt} IS NOT NULL`,
      // The database's clock, as `findSpendableEmailToken` reads it.
      expired: sql<boolean>`${emailTokens.expiresAt} <= now()`,
      accountActive: users.active,
      locale: users.locale,
    })
    .from(emailTokens)
    .innerJoin(users, eq(users.id, emailTokens.userId))
    .where(
      and(
        eq(emailTokens.tokenHash, tokenHash),
        eq(emailTokens.scope, "signup"),
        isNull(users.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Put an account's live activation links out of time — not an event sign-up's
 * (those are `expireEventSignupTokens`'s). "Send et nyt link" (OSO-1237): the
 * newest mail is the one that works, as for an event's "Send igen".
 *
 * EXPIRED RATHER THAN SPENT, which is the difference from that function: a
 * superseded link opened later must read "udløbet" and offer a new one, not
 * "Du har allerede en konto" to somebody who has none yet.
 */
export async function expireSignupLinks(ctx: DataContext, userId: number): Promise<void> {
  /**
   * THE ACCOUNT ROW IS LOCKED FIRST, for the rest of the caller's transaction:
   * expiring the live links and minting the next one is a read-then-write
   * over a SET of rows no constraint can hold to one. Two presses at once
   * would each expire what they saw and each mint, leaving two live links.
   * Locked, the second waits, and its UPDATE then sees — and expires — the
   * first one's link.
   */
  await ctx.tx.execute(sql`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`);
  await ctx.tx
    .update(emailTokens)
    .set({ expiresAt: sql`now()` })
    .where(
      and(
        eq(emailTokens.userId, userId),
        eq(emailTokens.scope, "signup"),
        isNull(emailTokens.eventId),
        isNull(emailTokens.confirmedAt),
        sql`${emailTokens.expiresAt} > now()`,
      ),
    );
}

/**
 * Spend EVERY outstanding token the account has, whatever its scope (OSO-1616):
 * what a password reset and a password change do. Each scope either signs in
 * (`login`, `signup`, `password_reset`) or authorises an act on the account
 * (`email_change`, `account_proof`), and a person rotating the password is
 * shutting out whoever holds one. No scope list, so a scope added later is
 * covered without anybody remembering this function.
 *
 * `signup` is included on purpose: `POST /registrations/activate` and
 * `POST /event-signups/redeem` answer a session for a spendable one, on an
 * account that is already active too. The cost is that an event sign-up still
 * waiting in such a mail is lost and has to be made again.
 */
export async function expireAllEmailTokens(ctx: DataContext, userId: number): Promise<void> {
  await ctx.tx
    .update(emailTokens)
    .set({ confirmedAt: new Date() })
    .where(and(eq(emailTokens.userId, userId), isNull(emailTokens.confirmedAt)));
}

/** Invalidate every outstanding token in ONE scope: asking for a new mail spends the previous one. */
export async function expireEmailTokens(
  ctx: DataContext,
  userId: number,
  scope: EmailTokenScope,
): Promise<void> {
  await ctx.tx
    .update(emailTokens)
    .set({ confirmedAt: new Date() })
    .where(
      and(
        eq(emailTokens.userId, userId),
        eq(emailTokens.scope, scope),
        isNull(emailTokens.confirmedAt),
      ),
    );
}

/**
 * The account's live login code, LOCKED for the rest of the transaction.
 *
 * The lock is what makes "five wrong codes spend it" a cap: without it, fifty
 * concurrent guesses all read the row as unspent before any of them counted a
 * failure, and a right guess among them would still sign in. With it they
 * queue, and each one sees the count the one before it left.
 *
 * The newest row only. Asking for a new code expires the older ones, so there
 * is one — unless two requests raced, and then the older of the two is simply
 * not the one the mail on top of the inbox shows.
 */
export async function lockLiveLoginCode(
  ctx: DataContext,
  userId: number,
  /** 'email_change' (OSO-902) and 'account_proof' (OSO-1081) reuse the same code, cap and lock. */
  scope: EmailTokenScope = "login",
): Promise<{ id: number; email: string; codeHash: string | null; failedAttempts: number } | null> {
  const rows = await ctx.tx
    .select({
      id: emailTokens.id,
      email: emailTokens.email,
      codeHash: emailTokens.codeHash,
      failedAttempts: emailTokens.failedAttempts,
    })
    .from(emailTokens)
    .where(
      and(
        eq(emailTokens.userId, userId),
        eq(emailTokens.scope, scope),
        isNull(emailTokens.confirmedAt),
        sql`${emailTokens.expiresAt} > now()`,
      ),
    )
    .orderBy(desc(emailTokens.id))
    .limit(1)
    .for("update");
  return rows[0] ?? null;
}

/**
 * Wrong codes tried against the account's login rows made since `since` —
 * the daily cap. Spent and expired rows count too; that is the point.
 */
export async function wrongLoginCodesSince(
  ctx: DataContext,
  userId: number,
  since: Date,
  scope: EmailTokenScope = "login",
): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`coalesce(sum(${emailTokens.failedAttempts}), 0)::int` })
    .from(emailTokens)
    .where(
      and(
        eq(emailTokens.userId, userId),
        eq(emailTokens.scope, scope),
        gt(emailTokens.createdAt, since),
      ),
    );
  return rows[0]?.n ?? 0;
}

/** Count one wrong code against the row, and spend it on the `spendAt`th. */
export async function recordWrongLoginCode(
  ctx: DataContext,
  id: number,
  spendAt: number,
): Promise<void> {
  await ctx.tx
    .update(emailTokens)
    .set({
      failedAttempts: sql`${emailTokens.failedAttempts} + 1`,
      confirmedAt: sql`CASE WHEN ${emailTokens.failedAttempts} + 1 >= ${spendAt}
                            THEN now() ELSE ${emailTokens.confirmedAt} END`,
    })
    .where(eq(emailTokens.id, id));
}

/**
 * Delete up to `limit` tokens that were spent or ran out before `cutoff`.
 * `confirmed_at` is "used" for both kinds of spending — confirming the link,
 * and `expireEmailTokens` invalidating it. The row holds the address the link
 * went to, which is why it is on `runPurgeExpiredDataJob`'s list at all.
 */
export async function deleteSpentEmailTokensForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const batch = ctx.tx
    .select({ id: emailTokens.id })
    .from(emailTokens)
    .where(or(lt(emailTokens.confirmedAt, cutoff), lt(emailTokens.expiresAt, cutoff)))
    .limit(limit);
  const rows = await ctx.tx
    .delete(emailTokens)
    .where(inArray(emailTokens.id, batch))
    .returning({ id: emailTokens.id });
  return rows.length;
}

// Memberships — the few writes and checks the auth domain owns

export type MembershipStatus =
  | "active"
  | "pending"
  | "banned"
  | "invited"
  | "expelled";

export async function findMembership(
  ctx: DataContext,
  userId: number,
  groupId: number,
): Promise<{ id: number; status: MembershipStatus; role: string } | null> {
  const rows = await ctx.tx
    .select({
      id: memberships.id,
      status: memberships.status,
      role: memberships.role,
    })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.groupId, groupId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function createMembership(
  ctx: DataContext,
  input: {
    userId: number;
    groupId: number;
    status: MembershipStatus;
    role?: "member" | "moderator" | "admin";
    joinedAt?: Date | null;
    /** OSO-1495: a parent row written by a sub-group's invitation. */
    viaGroupId?: number;
    invitedById?: number | null;
  },
): Promise<void> {
  // OSO-1577: the backstop. An `invited` placeholder grants nothing and is not a membership.
  if (input.status === "active" || input.status === "pending") await refuseHeldBack(ctx, input.userId);
  await ctx.tx.insert(memberships).values({
    userId: input.userId,
    groupId: input.groupId,
    status: input.status,
    role: input.role ?? "member",
    joinedAt: input.joinedAt ?? null,
    ...(input.viaGroupId != null ? { viaGroupId: input.viaGroupId, invitedById: input.invitedById ?? null } : {}),
  });
}

/**
 * Re-invite somebody who was expelled: their row becomes `invited` again.
 *
 * `expelled` is the one prior status an invitation may overwrite. A BAN may
 * not — the invite route refuses that case before it gets here — and the
 * `status IN ('expelled')` in the WHERE is what makes "may not" true of the
 * statement rather than only of the caller.
 */
export async function reinviteExpelledMembership(
  ctx: DataContext,
  userId: number,
  groupId: number,
): Promise<void> {
  await ctx.tx
    .update(memberships)
    .set({ status: "invited", role: "member", joinedAt: null })
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.groupId, groupId),
        eq(memberships.status, "expelled"),
      ),
    );
}

/** Invite accepted: `invited` becomes `active`. Returns false if there was none. */
export async function activateInvitedMembership(
  ctx: DataContext,
  userId: number,
  groupId: number,
): Promise<boolean> {
  await refuseHeldBack(ctx, userId); // OSO-1577: the backstop
  const rows = await ctx.tx
    .update(memberships)
    .set({ status: "active", joinedAt: new Date() })
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.groupId, groupId),
        eq(memberships.status, "invited"),
      ),
    )
    .returning({ id: memberships.id });
  return rows.length > 0;
}

/**
 * Make an existing non-active membership active. Used by invite acceptance
 * when the row is `pending` (they had already applied) rather than `invited`.
 * `banned`/`expelled` are NOT reachable here — the route refuses those before
 * calling, because an invitation must not undo a ban.
 */
export async function activateMembership(
  ctx: DataContext,
  userId: number,
  groupId: number,
  /** OSO-1495: a parent row activated by a sub-group's invitation. */
  via?: { viaGroupId: number; invitedById: number | null },
): Promise<void> {
  await refuseHeldBack(ctx, userId); // OSO-1577: the backstop
  await ctx.tx
    .update(memberships)
    .set({ status: "active", joinedAt: new Date(), ...(via ?? {}) })
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.groupId, groupId),
        sql`${memberships.status} IN ('invited', 'pending')`,
      ),
    );
}

/** Invite declined: the placeholder membership goes away entirely. */
export async function deleteInvitedMembership(
  ctx: DataContext,
  userId: number,
  groupId: number,
): Promise<void> {
  await ctx.tx
    .delete(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.groupId, groupId),
        eq(memberships.status, "invited"),
      ),
    );
}

// Invites

export interface InviteRow {
  id: number;
  groupId: number;
  groupName: string;
  groupSlug: string;
  email: string;
  userId: number | null;
  invitedById: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * IS THERE A PENDING INVITATION FOR THIS ADDRESS IN THIS GROUP? For the
 * duplicate refusal when inviting. Through `app_pending_invite_exists`
 * (drizzle/0177), because a member who may invite reads only the invitations
 * they sent, and the refusal has to know about everybody's.
 */
export async function pendingInviteExists(
  ctx: DataContext,
  groupId: number,
  email: string,
): Promise<boolean> {
  const rows = await ctx.tx.execute<{ exists: boolean }>(
    sql`SELECT app_pending_invite_exists(${groupId}, ${email}) AS exists`,
  );
  return rows[0]?.exists === true;
}

/**
 * HOW MANY INVITATIONS HAS THIS PERSON SENT SINCE `since`? For the limit on
 * inviters who are not admins (drizzle/0177): every member of a public group
 * may now send invitation mail, so one account must not send thousands.
 */
export async function countInvitesSentSince(ctx: DataContext, inviterId: number, since: Date): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(invites)
    .where(and(eq(invites.invitedById, inviterId), gt(invites.createdAt, since)));
  return rows[0]?.n ?? 0;
}

/**
 * Resolve an invite token to its invite AND its group, for a caller who may be
 * anonymous and is by definition not a member yet.
 *
 * This is the ONE read in the auth domain that goes through a SECURITY DEFINER
 * function (`app_invite_by_token_hash`, drizzle/0002_auth_invite_lookup.sql).
 * The reason is written out in full there: an invitation into a SECRET group
 * has to resolve for someone RLS is correctly hiding that group from, and the
 * token is the capability that entitles them. It is keyed on the token hash and
 * nothing else, so it cannot enumerate groups, and it returns nothing once the
 * invite is spent.
 */
export async function findPendingInviteByTokenHash(
  ctx: DataContext,
  tokenHash: string,
): Promise<InviteRow | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT invite_id, group_id, group_name, group_slug, email, user_id,
           invited_by_id, created_at, updated_at
    FROM app_invite_by_token_hash(${tokenHash})
  `)) as unknown as Array<{
    invite_id: string | number;
    group_id: string | number;
    group_name: string;
    group_slug: string;
    email: string;
    user_id: string | number | null;
    invited_by_id: string | number | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>;

  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.invite_id),
    groupId: Number(row.group_id),
    groupName: row.group_name,
    groupSlug: row.group_slug,
    email: row.email,
    userId: row.user_id == null ? null : Number(row.user_id),
    invitedById: row.invited_by_id == null ? null : Number(row.invited_by_id),
    // `ctx.tx.execute` is a raw query, so postgres.js hands timestamps back as
    // strings rather than the Dates a typed drizzle select produces. Coerced
    // here so callers never have to know which kind of query produced the row.
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export interface PendingInvite {
  id: number;
  email: string;
  userId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function findPendingInviteByEmail(
  ctx: DataContext,
  groupId: number,
  email: string,
): Promise<PendingInvite | null> {
  const rows = await ctx.tx
    .select({
      id: invites.id,
      email: invites.email,
      userId: invites.userId,
      createdAt: invites.createdAt,
      updatedAt: invites.updatedAt,
    })
    .from(invites)
    .where(
      and(
        eq(invites.groupId, groupId),
        sql`lower(${invites.email}) = ${email.toLowerCase()}`,
        isNull(invites.acceptedAt),
        isNull(invites.declinedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * OSO-1353: the viewer's pending invitation into the group, bound to their
 * ACCOUNT (an invitation to an existing account, or one `claimEmailInvites`
 * bound after a mail proved the address). Never matched by address: an
 * invite-token signup holds an address nobody proved.
 */
export async function findPendingInviteForUser(
  ctx: DataContext,
  groupId: number,
  userId: number,
): Promise<{ id: number; invitedById: number | null } | null> {
  const rows = await ctx.tx
    .select({ id: invites.id, invitedById: invites.invitedById })
    .from(invites)
    .where(
      and(
        eq(invites.groupId, groupId),
        eq(invites.userId, userId),
        isNull(invites.acceptedAt),
        isNull(invites.declinedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Create the row, then stamp its token hash.
 *
 * TWO STATEMENTS, ONE TRANSACTION, ON PURPOSE. The token is derived from the
 * invite's own id (see src/modules/auth/invite-token.ts), so the id has to
 * exist before the hash can be computed. `token_hash` is NOT NULL, so the row
 * is inserted with a placeholder that is overwritten in the same transaction —
 * it is never visible to anybody, and its uniqueness comes from the same
 * derivation, so two concurrent inserts cannot collide on it.
 */
export async function createInvite(
  ctx: DataContext,
  input: {
    groupId: number;
    invitedById: number;
    email: string;
    userId: number | null;
    placeholderHash: string;
  },
): Promise<{ id: number; createdAt: Date }> {
  const rows = await ctx.tx
    .insert(invites)
    .values({
      groupId: input.groupId,
      invitedById: input.invitedById,
      email: input.email,
      userId: input.userId,
      tokenHash: input.placeholderHash,
    })
    .returning({ id: invites.id, createdAt: invites.createdAt });

  const row = rows[0];
  if (!row) throw new Error("invite insert returned no row");
  return row;
}

export async function setInviteTokenHash(
  ctx: DataContext,
  inviteId: number,
  tokenHash: string,
): Promise<void> {
  await ctx.tx
    .update(invites)
    .set({ tokenHash })
    .where(eq(invites.id, inviteId));
}

/**
 * Spend the invite. `user_id` is stamped with whoever accepted it — for an
 * invitation to an address with no account yet, that is the account signup just
 * created, and it is the only record of which invitation produced which user.
 */
export async function setInviteAccepted(
  ctx: DataContext,
  inviteId: number,
  userId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(invites)
    .set({ acceptedAt: new Date(), userId })
    .where(and(eq(invites.id, inviteId), isNull(invites.acceptedAt)))
    .returning({ id: invites.id });
  return rows.length > 0;
}

/**
 * The invitee says no from inside Theta (OSO-1505): every open invitation of
 * theirs to the group is declined, as the e-mail link's decline does.
 */
export async function declinePendingInvitesForUser(
  ctx: DataContext,
  groupId: number,
  userId: number,
): Promise<void> {
  await ctx.tx
    .update(invites)
    .set({ declinedAt: new Date() })
    .where(
      and(
        eq(invites.groupId, groupId),
        eq(invites.userId, userId),
        isNull(invites.acceptedAt),
        isNull(invites.declinedAt),
      ),
    );
}

/** Bump `updated_at`. That column IS the resend rate limiter — see the route. */
export async function touchInvite(
  ctx: DataContext,
  inviteId: number,
): Promise<void> {
  await ctx.tx
    .update(invites)
    .set({ updatedAt: new Date() })
    .where(eq(invites.id, inviteId));
}

// Profiles

/**
 * A profile row is created on demand, exactly as
 * `profiles_controller.rb#show`'s `find_or_create_by!` did — a user who has
 * never opened their settings still has a profile page.
 *
 * `ON CONFLICT DO NOTHING` rather than SELECT-then-INSERT: two tabs opening the
 * same profile at once would otherwise race on `user_profiles_user_id_key`.
 */
export async function ensureProfile(
  ctx: DataContext,
  userId: number,
): Promise<void> {
  await ctx.tx.insert(userProfiles).values({ userId }).onConflictDoNothing();
}

export interface ProfilePatch {
  bioText?: string | null;
  coverImageId?: number | null;
  baseLocation?: string | null;
  links?: ProfileLinkRow[];
  dmSharedGroupsOnly?: boolean;
}

/**
 * Apply a profile patch, refusing cover images the user does not own.
 *
 * Returns false when `coverImageId` names an upload the user did not create,
 * so the route can answer 422 rather than storing the reference. Mirrors
 * `uploads.setAvatar`, which reports a bad id the same way.
 */
export async function updateProfile(
  ctx: DataContext,
  userId: number,
  patch: ProfilePatch,
): Promise<boolean> {
  if (Object.keys(patch).length === 0) return true;
  // A reference is a grant. `user_profiles.cover_image_id` carries no predicate
  // in the media tier query -- anything a profile points at reads as PUBLIC --
  // so accepting an arbitrary id here would let any account promote any upload
  // (a DM attachment, a secret group's photo) to world-readable by naming it.
  // Ids are sequential, so that is a walk of the id space, not a guess.
  // Same rule as `documents.findOwnUpload` and Discourse's own
  // `Upload.find_by!(id:, user_id: current_user.id)`: you may only reference
  // what you uploaded.
  if (patch.coverImageId != null) {
    const owned = await ctx.tx
      .select({ id: uploads.id })
      .from(uploads)
      .where(and(eq(uploads.id, patch.coverImageId), eq(uploads.userId, userId)))
      .limit(1);
    if (owned.length === 0) return false;
  }
  await ctx.tx
    .update(userProfiles)
    .set(patch)
    .where(eq(userProfiles.userId, userId));
  return true;
}

export interface ProfileGroup {
  id: number;
  name: string;
  role: "member" | "moderator" | "admin";
  coverImageId: number | null;
}

/** The "shared" half of `listProfileGroups`: the viewer is an active member of the row's group too. */
function viewerIsActiveMember(ctx: DataContext) {
  return ctx.viewer.id == null ? sql`false` : activeMembership(memberships.groupId, ctx.viewer.id);
}

/**
 * The groups shown on a profile: the ones the subject and the VIEWER are both
 * active members of ("Fælles grupper", OSO-1302).
 *
 * Shared only, not every group the viewer may see. The profile once listed all
 * of the subject's visible groups, public ones included, and that list was
 * taken off the page as a way to look people up; a group both are in tells the
 * viewer nothing its member list did not. The rule is `sharedGroupsFor`'s (the
 * DM gate and the picker's "Fælles: …"), so the three cannot disagree.
 */
export async function listProfileGroups(
  ctx: DataContext,
  userId: number,
  /**
   * AN EXPLICIT BOUND, because the caller embeds this as a FROZEN ARRAY (D9)
   * rather than paging it. Without one, `UserProfile.groups` grows with the
   * subject's memberships and the profile document has no ceiling — D4's
   * objection to an unpaginated collection, arriving through the back door of
   * an embedded one. `/api/v1` passes `PROFILE_GROUP_LIMIT + 1` and reports
   * `hasMoreGroups` from the overflow row; the legacy `/theta/*` caller passes
   * nothing and keeps its old unbounded behaviour until §4.1 step 4 deletes
   * it.
   */
  limit?: number,
): Promise<ProfileGroup[]> {
  const query = ctx.tx
    .select({
      id: groups.id,
      name: groups.name,
      role: memberships.role,
      coverImageId: groups.coverImageId,
    })
    .from(memberships)
    .innerJoin(groups, eq(groups.id, memberships.groupId))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
        isNull(groups.deletedAt),
        groupVisible(groups.id, ctx.viewer.id),
        viewerIsActiveMember(ctx),
      ),
    )
    .orderBy(groups.name);
  return limit === undefined ? query : query.limit(limit);
}

/**
 * The subject's membership in ONE group — the role badge and "member here
 * since" on the hover card, keyed on the `?category_id=` the card was opened
 * from. Null when the viewer may not see that group's membership at all.
 *
 * IT RETURNS THE GROUP, TOO, AND THAT IS THE POINT OF THE JOIN.
 *
 * The serializer used to take the membership's ROLE from here and the group's
 * `id/slug/name` from the profile's embedded group array — an array capped at
 * `PROFILE_GROUP_LIMIT`. For a subject with more visible groups than the cap,
 * the group the card was opened from was simply not in it, so a real, visible
 * membership was reported as `membershipInGroup: null`, which per that field's
 * own contract means "not a member / not visible". The row that proves the
 * membership is the row that names the group; selecting both here is what
 * makes the two impossible to disagree.
 */
export async function findProfileGroupMembership(
  ctx: DataContext,
  userId: number,
  groupId: number,
): Promise<{
  role: string;
  joinedAt: Date | null;
  createdAt: Date;
  group: { id: number; name: string };
} | null> {
  const rows = await ctx.tx
    .select({
      role: memberships.role,
      joinedAt: memberships.joinedAt,
      createdAt: memberships.createdAt,
      groupId: groups.id,
      groupName: groups.name,
    })
    .from(memberships)
    .innerJoin(groups, eq(groups.id, memberships.groupId))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.groupId, groupId),
        eq(memberships.status, "active"),
        isNull(groups.deletedAt),
        groupVisible(groups.id, ctx.viewer.id),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    role: row.role,
    joinedAt: row.joinedAt,
    createdAt: row.createdAt,
    group: { id: row.groupId, name: row.groupName },
  };
}

/**
 * How many groups `listProfileGroups` WOULD have returned, unbounded.
 *
 * The same predicate, deliberately (both active members, a live group,
 * `groupVisible`), because a count that is filtered differently from the list
 * it labels is worse than no count. `UserProfile.groups` is capped at
 * `PROFILE_GROUP_LIMIT`, so `groups.length` is not the number a profile header
 * wants; `hasMoreGroups` alone can only render "25+".
 */
export async function countProfileGroups(
  ctx: DataContext,
  userId: number,
): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(memberships)
    .innerJoin(groups, eq(groups.id, memberships.groupId))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
        isNull(groups.deletedAt),
        groupVisible(groups.id, ctx.viewer.id),
        viewerIsActiveMember(ctx),
      ),
    );
  return rows[0]?.n ?? 0;
}

/**
 * The parent-group affiliation chip for a profile opened from group
 * `groupId`: set when that group HAS a parent and the subject actively admins
 * the parent (`lib/theta/affiliations.rb#for_user_in_category`).
 */
export async function findAffiliation(
  ctx: DataContext,
  userId: number,
  groupId: number,
): Promise<{ id: number; name: string } | null> {
  // OSO-1375: the NEAREST ancestor the person actively admins (D6), as
  // `content.ts#affiliationsFor` names it.
  const rows = await ctx.tx
    .select({ id: groups.id, name: groups.name })
    .from(groups)
    .innerJoin(sql`app_group_ancestors(${groupId}) anc`, sql`anc.group_id = ${groups.id}`)
    .where(
      and(
        isNull(groups.deletedAt),
        sql`EXISTS (SELECT 1 FROM memberships m
                   WHERE m.group_id = ${groups.id} AND m.user_id = ${userId}
                     AND m.status = 'active' AND m.role = 'admin')`,
        groupVisible(groups.id, ctx.viewer.id),
      ),
    )
    .orderBy(sql`anc.distance`)
    .limit(1);
  return rows[0] ?? null;
}

/**
 * `topic_count` / `comment_count` — the subject's posts and comments, counted
 * over what the VIEWER may see.
 *
 * The old serializer counted every post in the database regardless of privacy
 * (`user_profile_serializer.rb:93,101`), so a stranger's profile leaked how
 * much somebody had written in groups the stranger cannot see. Same predicate
 * as the feed here, so the numbers are of the same rows the viewer could go and
 * read.
 *
 * `postReadable`, NOT `postVisible`: BOTH counters are an oracle, and the
 * group half alone is not the rule for a post whose container is an event.
 * A PRIVATE event hosted by a PUBLIC group is admitted by `groupVisible` over
 * the denormalised `group_id` and refused by `eventVisible`, so this
 * published, to an ANONYMOUS caller walking the id space, a per-person count
 * of activity inside a container every `/events/*` route answers 404 for —
 * while `routes/v1/users.ts` documented the opposite. See the header on
 * `postContainerVisible` in src/db/visibility.ts; the `/posts/*` readers took
 * the identical one-line swap.
 */
export async function countProfilePosts(
  ctx: DataContext,
  userId: number,
): Promise<{ topics: number; comments: number }> {
  const rows = await ctx.tx
    .select({
      topics: sql<number>`count(*) FILTER (WHERE ${posts.parentId} IS NULL)::int`,
      comments: sql<number>`count(*) FILTER (WHERE ${posts.parentId} IS NOT NULL)::int`,
    })
    .from(posts)
    .where(
      and(
        eq(posts.authorId, userId),
        isNull(posts.deletedAt),
        isNull(posts.hiddenAt),
        eq(posts.isAnonymous, false),
        postReadable(
          posts.groupId,
          posts.containerType,
          posts.containerId,
          ctx.viewer.id,
        ),
      ),
    );
  return rows[0] ?? { topics: 0, comments: 0 };
}

// MitID

/**
 * Which account, if any, this verified identity is already bound to.
 *
 * One query, not the plugin's two (`mitid_controller.rb:20,24` asked "is it
 * mine" and then "is it somebody else's"). The caller compares the id it gets
 * back with its own, which cannot drift out of step the way two predicates can.
 */
/** The identity hash this account is verified with, or `null`. */
export async function mitidCprHashOf(ctx: DataContext, userId: number): Promise<string | null> {
  const rows = await ctx.tx
    .select({ hash: userProfiles.mitidCprHash })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  return rows[0]?.hash ?? null;
}

export async function findUserIdByCprHash(
  ctx: DataContext,
  cprHash: string,
): Promise<number | null> {
  const rows = await ctx.tx
    .select({ userId: userProfiles.userId })
    .from(userProfiles)
    .where(eq(userProfiles.mitidCprHash, cprHash))
    .limit(1);
  return rows[0]?.userId ?? null;
}

/**
 * The MitID identity hash on the account itself, or null when it has none.
 * The two-step reset (OSO-2224) compares a fresh MitID with THIS and nothing
 * else: no other account is looked up.
 */
export async function ownCprHash(ctx: DataContext, userId: number): Promise<string | null> {
  const rows = await ctx.tx
    .select({ cprHash: userProfiles.mitidCprHash })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  return rows[0]?.cprHash ?? null;
}

/**
 * The account a MitID identity verifies, as the takeover reads it (OSO-1606):
 * where to write to it, and whether its verification may be moved at all.
 * NOT MOVABLE from a suspended account: "one person, one account" means a
 * person Theta has shut out cannot carry their verification to a fresh one.
 * `null` for a deleted account.
 */
export async function findMitidHolder(
  ctx: DataContext,
  userId: number,
): Promise<{ email: string; locale: Locale | null; movable: boolean } | null> {
  const rows = await ctx.tx
    .select({
      email: users.email,
      locale: users.locale,
      movable: sql<boolean>`(${users.suspendedTill} IS NULL OR ${users.suspendedTill} < now())`,
    })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * AN UPSERT, AND IT HAS TO BE.
 *
 * This used to be a bare UPDATE on `user_profiles WHERE user_id = …`, which
 * silently updates ZERO rows for a user who has no profile row. That was
 * survivable only because the legacy profile GET called `ensureProfile()`
 * first, so opening anybody's profile page materialised it. `/api/v1`'s
 * `usersRepo.findUserProfileById` LEFT JOINs and defaults instead — §1.6:
 * "there is no GET with side effects anywhere in the surface" — so profile
 * rows stop being created on read, and a bare UPDATE here would make MitID
 * verification a no-op for every account that never edited its profile.
 *
 * `ON CONFLICT (user_id)` rather than `ensureProfile()`-then-UPDATE: two tabs
 * finishing the same MitID flow would otherwise race on
 * `user_profiles_user_id_key`.
 */
/**
 * ONE VERIFIED IDENTITY MAY BACK ONLY ONE ACCOUNT, AND THE INDEX IS WHAT SAYS
 * SO — not the read above the write.
 *
 * `POST /me/identity-verification` asks `findUserIdByCprHash` first, so the
 * ordinary case is a clean `409 cprAlreadyBound` with a sentence. That check
 * is an AFFORDANCE, not the invariant: two MitID flows finishing at the same
 * instant both read "nobody holds it" and both write, and only
 * `user_profiles_mitid_cpr_hash_key` stops the second. Without this class the
 * loser of that race gets a 500 — one identity, two accounts, avoided by an
 * unhandled driver error, which is exactly the "read-then-insert where a
 * constraint belongs" shape the port has shipped before.
 *
 * The pg specifics stay in this layer; the route maps the class to the same
 * problem code its own pre-check produces.
 */
export class CprAlreadyBoundError extends Error {
  constructor() {
    super("cpr hash already bound to another account");
    this.name = "CprAlreadyBoundError";
  }
}

const CPR_HASH_INDEX = "user_profiles_mitid_cpr_hash_key";

/**
 * The identity moved to another account less than 30 days ago, and the
 * trigger on `user_profiles` (drizzle/0194) refused the bind. The routes'
 * pre-check gives the same refusal in the ordinary case; this is the race it
 * cannot see, where the other move committed between the check and the write.
 */
export class MitidMoveCooldownError extends Error {
  constructor() {
    super("mitid moved to another account less than 30 days ago");
    this.name = "MitidMoveCooldownError";
  }
}

/**
 * THE CHAIN IS WALKED, not just the top error, because who wraps a driver
 * error is a fact about a dependency version rather than about this code:
 * drizzle re-throws the `postgres.js` error verbatim today and wraps it in a
 * `DrizzleQueryError` in other versions. A check that reads only the outer
 * object would go quietly false on an upgrade — and "quietly false" here means
 * a 500 and a lost race instead of a 409.
 *
 * The CONSTRAINT NAME is matched as well as the code, so an unrelated unique
 * violation on `user_profiles` (the `user_id` key) is not reported as a bound
 * CPR — the upsert already handles that one, and mislabelling it would tell a
 * user their identity belongs to somebody else when it does not.
 */
function isCprHashConflict(error: unknown): boolean {
  return isUniqueViolation(error, CPR_HASH_INDEX);
}

export async function setMitidVerification(
  ctx: DataContext,
  userId: number,
  input: { cprHash: string },
): Promise<Date> {
  const verification = {
    verifiedAt: new Date(),
    mitidCprHash: input.cprHash,
    // The MitID number in the clear is not kept; an older row's is erased when it verifies again.
    mitidUuid: null,
  };
  try {
    await ctx.tx
      .insert(userProfiles)
      .values({ userId, ...verification })
      .onConflictDoUpdate({
        target: userProfiles.userId,
        set: verification,
      });
  } catch (error) {
    // Thrown from INSIDE the caller's transaction, which therefore rolls back
    // — the losing writer leaves nothing behind.
    if (isCprHashConflict(error)) throw new CprAlreadyBoundError();
    if (checkViolationConstraint(error) === "mitid_move_cooldown") throw new MitidMoveCooldownError();
    throw error;
  }
  forgetSessionsOf(ctx.tx, userId);
  /**
   * RETURNS THE TIMESTAMP IT WROTE, so `POST /me/identity-verification` can
   * answer with it instead of reading the profile back. The alternative — a
   * second SELECT — is a read that can disagree with the write when two tabs
   * finish the flow at once, and it is the same value either way.
   */
  return verification.verifiedAt;
}

/**
 * UNBIND THE IDENTITY AGAIN — `DELETE /me/identity-verification` (OSO-566).
 *
 * A plain UPDATE and not the upsert above, because there is nothing to create:
 * an account with no profile row has no verification to clear, and inserting
 * an empty profile to say so would be a write with no reader.
 *
 * ALL THREE COLUMNS GO AT ONCE. `mitid_cpr_hash` is the one that matters —
 * while it is set, `user_profiles_mitid_cpr_hash_key` keeps that identity
 * bound to THIS account, so leaving it behind would mean the person had
 * "removed" their verification and still could not verify anywhere else.
 * `verified_at` alone is what the badge reads, and clearing only it would
 * leave a silently unusable identity behind it.
 *
 * THE PREDICATE NARROWS TO A ROW THAT ACTUALLY HOLDS SOMETHING, so an
 * unverified account writes nothing at all rather than re-writing three nulls
 * over three nulls. The route answers 204 either way — removing what is not
 * there is precisely what the caller asked for.
 */
export async function clearMitidVerification(
  ctx: DataContext,
  userId: number,
): Promise<void> {
  await ctx.tx
    .update(userProfiles)
    .set({ verifiedAt: null, mitidCprHash: null, mitidUuid: null })
    .where(
      and(
        eq(userProfiles.userId, userId),
        sql`(${userProfiles.verifiedAt} IS NOT NULL OR ${userProfiles.mitidCprHash} IS NOT NULL)`,
      ),
    );
  forgetSessionsOf(ctx.tx, userId);
}

// /api/v1 — INVITES (spec §2.5)

/**
 * ONE PENDING INVITE, ADDRESSED BY ITS ID ALONE.
 *
 * The v1 invite verbs are `/invites/{id}/…`, not `/groups/{ref}/invites/{id}`,
 * because an invitation is a thing an admin holds a link to rather than a
 * sub-resource of a group they are already inside. The legacy lookup this
 * replaced required `(groupId, inviteId)` and therefore could not answer them:
 * the handler has to resolve the invite FIRST and then load the group's access
 * row from what it found (which is what decides 404 vs 204).
 *
 * `groupId` is returned for exactly that, and the READ IS STILL POLICED: the
 * `invites_all` policy (drizzle/0006) admits only the invited party, the
 * group's admins and staff, so a signed-in stranger guessing an id gets
 * nothing at all — which the route answers 404, byte-identical to an id that
 * never existed.
 */
export interface InviteDetail {
  id: number;
  groupId: number;
  email: string;
  userId: number | null;
  invitedById: number | null;
  createdAt: Date;
  updatedAt: Date;
  /** The key id `token_hash` was written under — "copy link" re-derives with it (src/crypto/keys.ts). */
  tokenKeyId: string;
}

export async function findInviteById(
  ctx: DataContext,
  inviteId: number,
): Promise<InviteDetail | null> {
  const rows = await ctx.tx
    .select({
      id: invites.id,
      groupId: invites.groupId,
      email: invites.email,
      userId: invites.userId,
      invitedById: invites.invitedById,
      createdAt: invites.createdAt,
      updatedAt: invites.updatedAt,
      tokenKeyId: sql<string>`split_part(${invites.tokenHash}, '.', 1)`,
    })
    .from(invites)
    .where(
      and(
        eq(invites.id, inviteId),
        isNull(invites.acceptedAt),
        isNull(invites.declinedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The group's pending invitations, cursor-paged on `(created_at DESC, id DESC)`.
 *
 * The legacy reader it replaced was unbounded and uncursored — every pending
 * invitation in one response — and §1.3 has no exceptions. Newest first, as
 * the admin screen has always shown them.
 *
 * The sort key is `::text` for the reason in src/http/cursor.ts: a `Date`
 * bound drops microseconds, and a batch of invitations sent from one form
 * submission shares a millisecond.
 */
/** A listed invitation. `PendingInvite` plus who sent it, for the admin list. */
export interface ListedInvite extends PendingInvite {
  invitedById: number | null;
}

export interface InvitePage {
  rows: ListedInvite[];
  hasMore: boolean;
  last: CursorPosition | null;
}

export async function listInvitesPage(
  ctx: DataContext,
  groupId: number,
  input: { limit: number; after: CursorPosition | null },
): Promise<InvitePage> {
  const conditions = [
    eq(invites.groupId, groupId),
    isNull(invites.acceptedAt),
    isNull(invites.declinedAt),
  ];
  if (input.after) {
    conditions.push(
      sql`(${invites.createdAt}, ${invites.id}) < (${input.after.key}::timestamptz, ${input.after.id})`,
    );
  }

  const rows = (await ctx.tx
    .select({
      id: invites.id,
      email: invites.email,
      userId: invites.userId,
      invitedById: invites.invitedById,
      createdAt: invites.createdAt,
      updatedAt: invites.updatedAt,
      sortKey: sql<string>`${invites.createdAt}::text`,
    })
    .from(invites)
    .where(and(...conditions))
    .orderBy(desc(invites.createdAt), desc(invites.id))
    .limit(input.limit + 1)) as Array<ListedInvite & { sortKey: string }>;

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const tail = page.at(-1);

  return {
    rows: page as ListedInvite[],
    hasMore,
    last: tail
      ? { unpinned: true, key: timestampKey(tail.sortKey), id: tail.id }
      : null,
  };
}

/**
 * REVOKE an invitation: the row goes away entirely.
 *
 * Not `declined_at` — a decline is a statement by the INVITEE and is part of
 * the record; a revocation is the inviter changing their mind, and leaving a
 * "declined" row behind would say the invitee refused something they were
 * never asked. The `invited` membership row the invitation created is dropped
 * by the caller through `deleteInvitedMembership`, in the same transaction,
 * because otherwise the invitee keeps a row that `can.join` reads.
 *
 * False when RLS refused or the row was already gone — the route answers 404.
 */
export async function deleteInvite(
  ctx: DataContext,
  inviteId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .delete(invites)
    .where(eq(invites.id, inviteId))
    .returning({ id: invites.id });
  return rows.length > 0;
}

/**
 * DECLINE, in ONE statement, for a caller who may be ANONYMOUS.
 *
 * A decline is two writes — `invites.declined_at`, and the placeholder
 * `invited` membership the invitation created — and §2.5 gives the operation
 * to anon/user. `invites_all` admits an anonymous caller (the
 * signup-through-invite flow runs with no viewer); `memberships_delete`
 * correctly does not, so the membership row survived an anonymous decline and
 * the invitee kept a row `can.join` reads.
 *
 * `app_decline_invite_by_token_hash` (drizzle/0017) is the capability, keyed on
 * the token hash and nothing else — the same shape 0002's read takes, for the
 * same reason. The full rationale, including the three alternatives that are
 * worse, is written out in the migration.
 *
 * `null` = no live invitation for this token (unknown, or already spent); the
 * route then distinguishes 404 from 410 through `findInviteStateByTokenHash`.
 */
export async function declineInviteByTokenHash(
  ctx: DataContext,
  tokenHash: string,
): Promise<InviteRow & { declinedAt: Date } | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT r_invite_id, r_group_id, r_group_name, r_group_slug, r_email,
           r_user_id, r_created_at, r_declined_at
    FROM app_decline_invite_by_token_hash(${tokenHash})
  `)) as unknown as Array<{
    r_invite_id: string | number;
    r_group_id: string | number;
    r_group_name: string;
    r_group_slug: string;
    r_email: string;
    r_user_id: string | number | null;
    r_created_at: Date | string;
    r_declined_at: Date | string;
  }>;

  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.r_invite_id),
    groupId: Number(row.r_group_id),
    groupName: row.r_group_name,
    groupSlug: row.r_group_slug,
    email: row.r_email,
    userId: row.r_user_id == null ? null : Number(row.r_user_id),
    invitedById: null,
    createdAt: new Date(row.r_created_at),
    updatedAt: new Date(row.r_created_at),
    declinedAt: new Date(row.r_declined_at),
  };
}

/**
 * IS THIS TOKEN SPENT, OR DID IT NEVER EXIST? — §1.5's 410 vs 404.
 *
 * `app_invite_by_token_hash` (drizzle/0002) deliberately returns NOTHING once
 * an invitation is accepted or declined, so the two cases are indistinguishable
 * through it. `app_invite_state_by_token_hash` (drizzle/0017) is the second,
 * even narrower SECURITY DEFINER function beside it: keyed on the token hash,
 * returning THREE TIMESTAMPS AND NO GROUP COLUMNS. A spent token therefore
 * buys its holder the sentence "this invitation has already been used" and not
 * one byte about the group it was for.
 *
 * Called only when the live lookup returned nothing.
 */
export interface InviteTokenState {
  id: number;
  acceptedAt: Date | null;
  declinedAt: Date | null;
  createdAt: Date;
}

export async function findInviteStateByTokenHash(
  ctx: DataContext,
  tokenHash: string,
): Promise<InviteTokenState | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT invite_id, accepted_at, declined_at, created_at
    FROM app_invite_state_by_token_hash(${tokenHash})
  `)) as unknown as Array<{
    invite_id: string | number;
    accepted_at: Date | string | null;
    declined_at: Date | string | null;
    created_at: Date | string;
  }>;

  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.invite_id),
    acceptedAt: row.accepted_at == null ? null : new Date(row.accepted_at),
    declinedAt: row.declined_at == null ? null : new Date(row.declined_at),
    createdAt: new Date(row.created_at),
  };
}

/**
 * A SPENT invitation's group, for a viewer who is an ACTIVE member of it
 * (OSO-1211) — so following your own used link again lands you in the group
 * instead of on "already used".
 *
 * An ordinary RLS read, NOT a SECURITY DEFINER function: `invites_all` lets a
 * signed-in viewer see the row only as its invitee (by account or address) or
 * as the group's admin, and the join then also demands an active membership.
 * Anybody else gets `null` and the route's 410 that says nothing about the
 * group, exactly as before. Callers pass a signed-in viewer only: an anonymous
 * context passes `invites_all` for every row, and the membership join is then
 * the only thing standing between it and the answer.
 */
export async function findSpentInviteGroupForMember(
  ctx: DataContext,
  tokenHash: string,
  viewerId: number,
): Promise<{ groupId: number; groupName: string; createdAt: Date; declinedAt: Date | null } | null> {
  const rows = await ctx.tx
    .select({
      groupId: groups.id,
      groupName: groups.name,
      createdAt: invites.createdAt,
      declinedAt: invites.declinedAt,
    })
    .from(invites)
    .innerJoin(groups, eq(groups.id, invites.groupId))
    .innerJoin(
      memberships,
      and(
        eq(memberships.groupId, invites.groupId),
        eq(memberships.userId, viewerId),
        eq(memberships.status, "active"),
      ),
    )
    .where(
      and(
        eq(invites.tokenHash, tokenHash),
        or(isNotNull(invites.acceptedAt), isNotNull(invites.declinedAt)),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/* The open invitation link (OSO-409) */

export interface GroupInviteLinkRow {
  id: number;
  groupId: number;
  createdById: number | null;
  createdAt: Date;
  joinCount: number;
}

/**
 * The group's live link, or null. NO TOKEN AND NO HASH IN THE SHAPE — the URL
 * is minted on demand by `POST /invite-links/{id}/link`, the same way an
 * invitation's is, so a credential never rides on a read (A9).
 */
export async function findLiveGroupInviteLink(
  ctx: DataContext,
  groupId: number,
): Promise<GroupInviteLinkRow | null> {
  const rows = await ctx.tx
    .select({
      id: groupInviteLinks.id,
      groupId: groupInviteLinks.groupId,
      createdById: groupInviteLinks.createdById,
      createdAt: groupInviteLinks.createdAt,
      /**
       * ACTIVATED PEOPLE, NOT FORM SUBMISSIONS. The join row is written inside
       * the anonymous signup transaction, before the address is proven, so a
       * bare count would report every abandoned form as somebody the link
       * "brought in" — which is the one number on that screen an admin reads
       * as reach. Somebody who joined and later LEFT still counts: they are
       * still somebody the link brought in, which is why this counts the
       * person and not their membership.
       */
      /**
       * THE OUTER COLUMN IS SPELLED OUT, AND IT HAS TO BE.
       * `${groupInviteLinks.id}` renders as the BARE `"id"`, so the moment
       * this subquery joined `users` — which has an `id` — the reference bound
       * to `u.id` instead of the link's, the predicate became
       * `j.link_id = u.id`, and the count was silently zero for every link.
       * Nothing errors: it is a valid correlated query about the wrong thing.
       */
      joinCount: sql<number>`(
        SELECT count(*) FROM group_invite_link_joins j
          JOIN users u ON u.id = j.user_id
         WHERE j.link_id = group_invite_links.id AND u.active
      )`,
    })
    .from(groupInviteLinks)
    .where(
      and(eq(groupInviteLinks.groupId, groupId), isNull(groupInviteLinks.revokedAt)),
    )
    .limit(1);

  const row = rows[0];
  return row ? { ...row, joinCount: Number(row.joinCount) } : null;
}

/**
 * The stored `token_hash` of one invite / invite link — only for "copy link"
 * and "resend" to check that re-deriving the token still matches the row
 * (`liveInviteToken`, `liveLinkToken`). Never serialize it.
 */
export async function inviteTokenHash(ctx: DataContext, inviteId: number): Promise<string | null> {
  const rows = await ctx.tx
    .select({ tokenHash: invites.tokenHash })
    .from(invites)
    .where(eq(invites.id, inviteId))
    .limit(1);
  return rows[0]?.tokenHash ?? null;
}

export async function groupInviteLinkTokenHash(
  ctx: DataContext,
  linkId: number,
): Promise<string | null> {
  const rows = await ctx.tx
    .select({ tokenHash: groupInviteLinks.tokenHash })
    .from(groupInviteLinks)
    .where(eq(groupInviteLinks.id, linkId))
    .limit(1);
  return rows[0]?.tokenHash ?? null;
}

/** The link by id, live or revoked — the admin routes' lookup. */
export async function findGroupInviteLinkById(
  ctx: DataContext,
  linkId: number,
): Promise<{ id: number; groupId: number; revokedAt: Date | null; tokenKeyId: string } | null> {
  const rows = await ctx.tx
    .select({
      id: groupInviteLinks.id,
      groupId: groupInviteLinks.groupId,
      revokedAt: groupInviteLinks.revokedAt,
      tokenKeyId: sql<string>`split_part(${groupInviteLinks.tokenHash}, '.', 1)`,
    })
    .from(groupInviteLinks)
    .where(eq(groupInviteLinks.id, linkId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Insert the row, so the id exists to derive the token from — the same two-
 * statement dance `createInvite` does, and for the same reason (`token_hash`
 * is NOT NULL and the token is a function of the id).
 *
 * A UNIQUE VIOLATION HERE IS NOT AN ERROR, it is the answer: two admins tapped
 * "Opret link" at once and `group_invite_links_one_live_idx` picked a winner.
 * The caller re-reads and returns the live link.
 */
export async function createGroupInviteLink(
  ctx: DataContext,
  input: { groupId: number; createdById: number; placeholderHash: string },
): Promise<{ id: number; createdAt: Date } | null> {
  const rows = await ctx.tx
    .insert(groupInviteLinks)
    .values({
      groupId: input.groupId,
      createdById: input.createdById,
      tokenHash: input.placeholderHash,
    })
    .onConflictDoNothing()
    .returning({ id: groupInviteLinks.id, createdAt: groupInviteLinks.createdAt });
  return rows[0] ?? null;
}

export async function setGroupInviteLinkTokenHash(
  ctx: DataContext,
  linkId: number,
  tokenHash: string,
): Promise<void> {
  await ctx.tx
    .update(groupInviteLinks)
    .set({ tokenHash })
    .where(eq(groupInviteLinks.id, linkId));
}

/**
 * Revoke it. The `revoked_at IS NULL` in the WHERE is what makes a double-tap
 * answer honestly: the second call revokes nothing and says so.
 */
export async function revokeGroupInviteLink(
  ctx: DataContext,
  linkId: number,
  revokedById: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(groupInviteLinks)
    .set({ revokedAt: new Date(), revokedById })
    .where(and(eq(groupInviteLinks.id, linkId), isNull(groupInviteLinks.revokedAt)))
    .returning({ id: groupInviteLinks.id });
  return rows.length > 0;
}

export interface GroupInviteLinkTarget {
  linkId: number;
  groupId: number;
  groupName: string;
  groupSlug: string;
}

/**
 * The link a token names, through the SECURITY DEFINER capability
 * (`app_group_invite_link_by_token_hash`, drizzle/0027) rather than the table.
 *
 * IT HAS TO BE THE FUNCTION. The reader may be anonymous, may be signed in as
 * somebody with no relationship to the group, and the group may be SECRET —
 * all three are the ordinary case for a link posted in a group chat or on social media. A
 * revoked link resolves to nothing here, which is the whole of revocation.
 */
export async function findGroupInviteLinkByTokenHash(
  ctx: DataContext,
  tokenHash: string,
): Promise<GroupInviteLinkTarget | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT link_id, group_id, group_name, group_slug
    FROM app_group_invite_link_by_token_hash(${tokenHash})
  `)) as unknown as Array<{
    link_id: string | number;
    group_id: string | number;
    group_name: string;
    group_slug: string;
  }>;

  const row = rows[0];
  if (!row) return null;
  return {
    linkId: Number(row.link_id),
    groupId: Number(row.group_id),
    groupName: row.group_name,
    groupSlug: row.group_slug,
  };
}

/** OSO-1495: who made the live link behind a token, or null. */
export async function groupInviteLinkCreatorByTokenHash(ctx: DataContext, tokenHash: string): Promise<number | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT app_group_invite_link_creator_by_token_hash(${tokenHash}) AS id
  `)) as unknown as Array<{ id: string | number | null }>;
  const id = rows[0]?.id;
  return id == null ? null : Number(id);
}

/**
 * OSO-1556: the group's privacy level and cover behind a live link, for its
 * link preview. Through the definer (drizzle/0151) for the reason
 * `findGroupInviteLinkByTokenHash` gives: the reader may be anybody.
 */
export async function groupInviteLinkPreviewByTokenHash(
  ctx: DataContext,
  tokenHash: string,
): Promise<{ privacyLevel: Privacy; coverImageId: number | null } | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT privacy_level, cover_image_id
    FROM app_group_invite_link_preview_by_token_hash(${tokenHash})
  `)) as unknown as Array<{ privacy_level: Privacy; cover_image_id: string | number | null }>;
  const row = rows[0];
  if (!row) return null;
  return {
    privacyLevel: row.privacy_level,
    coverImageId: row.cover_image_id == null ? null : Number(row.cover_image_id),
  };
}

/**
 * The cover behind a live personal invitation, for its page: the open link's
 * `groupInviteLinkPreviewByTokenHash`, through a definer (drizzle/0176) for
 * the same reason — the reader may be signed out, and the group Skjult.
 */
export async function invitePreviewByTokenHash(
  ctx: DataContext,
  tokenHash: string,
): Promise<{ coverImageId: number | null } | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT cover_image_id FROM app_invite_preview_by_token_hash(${tokenHash})
  `)) as unknown as Array<{ cover_image_id: string | number | null }>;
  const row = rows[0];
  if (!row) return null;
  return { coverImageId: row.cover_image_id == null ? null : Number(row.cover_image_id) };
}

/** Record that this person came in through this link. Idempotent. */
export async function recordGroupInviteLinkJoin(
  ctx: DataContext,
  linkId: number,
  userId: number,
): Promise<void> {
  await ctx.tx
    .insert(groupInviteLinkJoins)
    .values({ linkId, userId })
    .onConflictDoNothing();
}

/**
 * Turn the `invited` memberships an OPEN LINK signup left behind into real
 * ones. Called by activation, and by nothing else.
 *
 * THROUGH A SECURITY DEFINER FUNCTION (drizzle/0027), and it has to be:
 * activation runs with NO VIEWER, `memberships_select` has no anonymous arm,
 * and Postgres applies the SELECT policy to the rows an `UPDATE … WHERE`
 * reads — so the same statement inline matched zero rows and said nothing.
 * The migration carries the argument, and the same one `0017` carries for the
 * anonymous decline path.
 *
 * SCOPED TO THE LINKS THIS PERSON ACTUALLY FOLLOWED, not to every `invited`
 * row they hold. The difference matters: a person may also have been invited
 * BY EMAIL into other groups and never answered, and activating their account
 * must not silently walk them into those. The EXISTS clause is what says
 * "this group is one they asked to join".
 */
/**
 * OSO-1495: before `activateLinkInvitedMemberships`, join the parents each
 * followed link's members-only sub-group requires (`app_join_link_parent_chains`,
 * drizzle/0146). Returns the parent rows made active, for the notifications
 * sent after commit.
 */
export async function joinLinkParentChains(
  ctx: DataContext,
  userId: number,
): Promise<Array<{ parentGroupId: number; subGroupId: number }>> {
  await refuseHeldBack(ctx, userId); // OSO-1577: the backstop
  const rows = (await ctx.tx.execute(
    sql`SELECT parent_id, via_id FROM app_join_link_parent_chains(${userId})`,
  )) as unknown as Array<{ parent_id: string | number; via_id: string | number }>;
  return [...rows].map((r) => ({ parentGroupId: Number(r.parent_id), subGroupId: Number(r.via_id) }));
}

export async function activateLinkInvitedMemberships(
  ctx: DataContext,
  userId: number,
): Promise<void> {
  await refuseHeldBack(ctx, userId); // OSO-1577: the backstop
  await ctx.tx.execute(
    sql`SELECT app_activate_link_invited_memberships(${userId})`,
  );
}

/**
 * Does this account have a credential at all?
 *
 * Asked by activation, which must refuse to finish an account nobody can then
 * sign into (`POST /registrations/activate`), and by `Me.hasPassword`, which
 * tells the settings screens whether to ask for the current password or offer
 * to choose one (OSO-1081).
 */
export async function hasPassword(
  ctx: DataContext,
  userId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.passwordHash != null;
}
