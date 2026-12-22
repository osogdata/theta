import { and, asc, desc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { dmRefusedSql, thetaVerifiedAtOf, USERS_ID, verificationMethodOf as verificationMethodOfSql, vouchedOnlySql, type VerificationMethod } from "../db/verified.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import { ancestorIds } from "../db/tree.ts";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  contacts,
  conversationParticipants,
  conversations,
  dmBlocks,
  memberships,
  userProfiles,
  users,
  verifiedNames,
  type ProfileLinkRow,
} from "../db/schema/index.ts";
import { conversationVisible, groupVisible } from "../db/visibility.ts";
import {
  type CursorPosition,
  packKey,
  timestampKey,
  unpackKey,
} from "../http/cursor.ts";
import { avatarObject } from "../http/serialize.ts";
import { escapeLike } from "../modules/discovery/tsquery.ts";
import { displayName } from "../modules/users/display-name.ts";
import type { UserSummary } from "../schemas/user.ts";
import type { DataContext } from "./context.ts";
import { PEOPLE_SEARCH_MIN_LENGTH } from "./discovery.ts";
import { peopleNameMatch, peopleNameTier, peopleTermLongEnough } from "../db/people-match.ts";
import { revokeAllSessions } from "./sessions.ts";
import { severOnBlock } from "./contacts.ts";
import type { Locale } from "../lib/i18n.ts";
import type { Appearance } from "../lib/theme.ts";
import type { WhoCanMessage } from "../lib/who-can-message.ts";

/**
 * Identity reads. See src/data/README.md — this file is the documented
 * exemption from the group-visibility predicate, because a user record is not
 * group content and login has to run before a viewer exists.
 */

/** `Appearance`: Udseende as the account keeps it (`lib/theme.ts`). */
export interface UserRecord extends Appearance {
  id: number;
  name: string | null;
  /** The stored halves `name` is generated from (OSO-430). */
  firstName: string | null;
  lastName: string | null;
  email: string;
  active: boolean;
  admin: boolean;
  moderator: boolean;
  avatarUploadId: number | null;
  suspendedTill: Date | null;
  /** The chosen UI language; `null` = never chosen (Danish). */
  locale: Locale | null;
  /** An organisation's account (drizzle/0216). */
  isOrganisation: boolean;
}

/** The password material, kept out of `UserRecord` so it is never serialized. */
export interface LoginCandidate extends UserRecord {
  passwordAlgorithm: "argon2id" | "pbkdf2_sha256" | null;
  passwordHash: string | null;
  legacyPasswordSalt: string | null;
  legacyPasswordIterations: number | null;
}

const publicColumns = {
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
};

/**
 * Find an account by the `login` field the sign-in form sends. It is an EMAIL
 * — the only credential there is (O-22) — matched case-insensitively against
 * the `users_email_key` index on `lower(email)`.
 */
export async function findLoginCandidate(
  ctx: DataContext,
  login: string,
): Promise<LoginCandidate | null> {
  const needle = login.trim().toLowerCase();
  if (needle === "") return null;

  const rows = await ctx.tx
    .select({
      ...publicColumns,
      passwordAlgorithm: users.passwordAlgorithm,
      passwordHash: users.passwordHash,
      legacyPasswordSalt: users.legacyPasswordSalt,
      legacyPasswordIterations: users.legacyPasswordIterations,
    })
    .from(users)
    .where(
      and(
        isNull(users.deletedAt),
        /**
         * EMAIL ONLY — ruling O-22.
         *
         * This used to be `usernameLower OR email`. `username` was an
         * opaque number nobody was ever shown (signup minted sixteen random
         * digits; migrated accounts carried the five-digit variant), so the
         * username arm was an authentication path that no legitimate user
         * could deliberately use and that no UI ever offered.
         *
         * It was reachable, though: anyone who learned a handle — from an old
         * `/profil/<username>` link, a scraped page, a leaked export — could
         * sign in with it as readily as with an email. Removing it cost
         * nothing a real person could notice and closed a credential surface
         * that existed only because Discourse put it there. The column itself
         * is gone as of drizzle/0023, so this arm cannot come back.
         */
        sql`lower(${users.email}) = ${needle}`,
      ),
    )
    .limit(1);

  // LEFT JOIN, so a user with no profile row reads as a user with an empty
  // one: every profile column here is nullable and comes back null. The
  // presence of the row is not observable from outside.
  return rows[0] ?? null;
}

export async function findUserById(
  ctx: DataContext,
  id: number,
): Promise<UserRecord | null> {
  const rows = await ctx.tx
    .select(publicColumns)
    .from(users)
    .where(and(eq(users.id, id), isNull(users.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/** `users.review_account` (drizzle/0112): the app-store review account. */
export async function isReviewAccount(ctx: DataContext, id: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ reviewAccount: users.reviewAccount })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return rows[0]?.reviewAccount ?? false;
}

/** "Må ikke skrive til fremmede" (OSO-1341): staff revoked their stranger DMs. */
export async function isDmStrangersRevoked(ctx: DataContext, id: number): Promise<boolean> {
  return (await dmStrangersRevokedAmong(ctx, [id])).has(id);
}

/** Which of these people staff revoked stranger DMs for, in one read. */
export async function dmStrangersRevokedAmong(ctx: DataContext, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await ctx.tx
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, [...new Set(ids)]), eq(users.dmStrangersRevoked, true)));
  return new Set(rows.map((r) => r.id));
}

export async function setDmStrangersRevoked(ctx: DataContext, id: number, revoked: boolean): Promise<void> {
  await ctx.tx.update(users).set({ dmStrangersRevoked: revoked }).where(eq(users.id, id));
}

/* suspension by Theta's staff: /admin/brugere */

/**
 * "UNTIL LIFTED" IS A DATE, NOT `'infinity'`. Every reader of `suspended_till`
 * asks `IS NULL OR < now()`, which a far-future date answers as `'infinity'`
 * would, but `UserRecord.suspendedTill` is a JS `Date`, and `'infinity'` would
 * arrive as an Invalid Date that throws the moment anything serializes it.
 */
export const SUSPENDED_UNTIL_LIFTED = new Date("9999-12-31T00:00:00Z");

/**
 * Suspend the account until `till`, and sign it out everywhere at once: the
 * sessions are revoked in this transaction and this pod's session cache
 * forgets them on commit. Sign-in already refuses a suspended account.
 */
export async function suspendAccount(ctx: DataContext, userId: number, till: Date): Promise<void> {
  await ctx.tx
    .update(users)
    .set({ suspendedAt: sql`now()`, suspendedTill: till })
    .where(eq(users.id, userId));
  await revokeAllSessions(ctx, userId);
}

/** Lift a suspension. The sessions it ended stay ended; the person signs in again. */
export async function liftSuspension(ctx: DataContext, userId: number): Promise<void> {
  await ctx.tx
    .update(users)
    .set({ suspendedAt: null, suspendedTill: null })
    .where(eq(users.id, userId));
  forgetSessionsOf(ctx.tx, userId);
}

/**
 * Who hears of a report to Theta's staff (`notifyStaffReport`): whoever may
 * work the queue, site admins and site moderators, and can sign in to do it.
 */
export async function siteStaffIds(ctx: DataContext): Promise<number[]> {
  const rows = await ctx.tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        or(eq(users.admin, true), eq(users.moderator, true)),
        eq(users.active, true),
        isNull(users.deletedAt),
        sql`(${users.suspendedTill} IS NULL OR ${users.suspendedTill} <= now())`,
      ),
    );
  return rows.map((r) => r.id);
}

/**
 * Every live site admin (`users.admin`, the `requireSiteAdmin` rule), for a
 * mail in their own language.
 */
export async function siteAdminContacts(
  ctx: DataContext,
): Promise<{ id: number; email: string; locale: Locale | null }[]> {
  return ctx.tx
    .select({ id: users.id, email: users.email, locale: users.locale })
    .from(users)
    .where(and(eq(users.admin, true), eq(users.active, true), isNull(users.deletedAt)));
}

/**
 * On also WITHDRAWS its pending applications: a moderator approving one filed
 * before the switch would let the account into a group outside its own.
 */
export async function setReviewAccount(ctx: DataContext, id: number, on: boolean): Promise<void> {
  await ctx.tx.update(users).set({ reviewAccount: on }).where(eq(users.id, id));
  // `verification` reads `review_account` (src/db/verified.ts).
  forgetSessionsOf(ctx.tx, id);
  if (on) {
    await ctx.tx
      .delete(memberships)
      .where(and(eq(memberships.userId, id), eq(memberships.status, "pending")));
  }
}

/**
 * An account by email, case-insensitively, for a site admin looking somebody
 * up (`GET /admin/users/lookup`). `findLoginCandidate` answers the same
 * question but carries the password material, which an admin screen has no
 * business holding.
 */
export async function findUserByEmail(
  ctx: DataContext,
  email: string,
): Promise<UserRecord | null> {
  const needle = email.trim().toLowerCase();
  if (needle === "") return null;
  const rows = await ctx.tx
    .select(publicColumns)
    .from(users)
    .where(and(sql`lower(${users.email}) = ${needle}`, isNull(users.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Promote a legacy PBKDF2 credential to argon2id after a successful login and
 * drop the legacy columns, so the account never takes the old path again.
 * The `users_password_algorithm_shape` CHECK constraint enforces that the
 * three legacy columns go together, which is why they are nulled in one write.
 */
export async function upgradePasswordHash(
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
    })
    .where(eq(users.id, userId));
}

export async function touchLastSeen(
  ctx: DataContext,
  userId: number,
): Promise<void> {
  await ctx.tx
    .update(users)
    .set({ lastSeenAt: new Date() })
    .where(eq(users.id, userId));
}

/**
 * IDENTITY, BATCHED — the ONE reader every other domain uses
 *
 * `UserRecord` above carries `email`, `admin`, `moderator` and `suspendedTill`.
 * None of them may ever reach a `UserSummary`, and the way they do is that four
 * domains each write their own "give me these users" helper and each one
 * `select()`s a column too many. Moderation wants `flaggedBy`/`reviewedBy`,
 * Notifications wants the actor avatar stack, DMs wants participants,
 * Discovery wants search hits — four helpers, four chances.
 *
 * So there is one, here, and it returns the WIRE SHAPE rather than a row: the
 * function's return type is `UserSummary`, so a column that is not on the
 * summary cannot be smuggled out through it even by a caller who wanted it.
 * `avatarObject` is called here for the same reason it is called in
 * `data/dms.ts` and `data/reactions.ts` — the avatar is derived from
 * `avatarUploadId` and the label, and deriving it in four serializers is how
 * three of them come to disagree about the sizes (§1.11).
 *
 * STATUS: A FORWARD CONTRACT, NOT AN INTEGRATION. Moderation, Notifications,
 * DMs and Discovery are all specified to read identity through this and none
 * of them exists yet — the four "callers" are a promise about the batches to
 * come, not something already wired up. `test/api-v1-users.test.ts` covers it
 * directly for that reason: four domains are about to build on a function that
 * would otherwise ship with no caller and no test.
 *
 * THERE IS NO HANDLE LEFT TO SELECT (O-22). `username` used to be read here
 * and never returned — `avatarObject` derived the letter avatar from it and
 * `?q=` searched it — and both of those now work off `name`, which is the only
 * label the row has.
 */
const summaryColumns = {
  id: users.id,
  name: users.name,
  avatarUploadId: users.avatarUploadId,
  isBot: users.isBot,
  nameVerified: users.nameVerified,
  isOrganisation: users.isOrganisation,
};

/** A row shaped exactly like the summary, before the avatar is built. */
interface SummaryRow {
  id: number;
  name: string | null;
  avatarUploadId: number | null;
  isBot: boolean;
  nameVerified: boolean;
  isOrganisation: boolean;
}

/**
 * Not exported: `test/chokepoint.test.ts` requires every exported function in
 * this layer to take a `DataContext` first — that is what makes "forgetting
 * the viewer" unrepresentable — and this one is a pure mapper with no viewer
 * to forget. A caller outside the repository that wants a summary asks
 * `userSummariesByIds` for it, which is the point of having one reader.
 */
function toUserSummary(row: SummaryRow): UserSummary {
  return {
    id: row.id,
    /**
     * `displayName`, NOT `row.name`. O-21 took `username` off the wire and
     * O-22 deleted the column, so a row whose `name` is NULL would leave the
     * client with no label for a person at all — see
     * src/modules/users/display-name.ts.
     */
    name: displayName(row),
    // The label, not the row: O-21 makes the letter avatar the first letter of
    // what the person is CALLED, where it used to be the first digit of an
    // opaque handle (every migrated account's letter avatar said "1").
    avatar: avatarObject({ name: displayName(row), avatarUploadId: row.avatarUploadId }),
    isBot: row.isBot,
    nameVerified: row.nameVerified,
    // Only when it is one: absent reads as a person, and every summary that predates it keeps its shape.
    ...(row.isOrganisation ? { isOrganisation: true } : {}),
  };
}

/**
 * `ids -> UserSummary`, in ONE query.
 *
 * Missing from the map means: no such user, or soft-deleted. A caller that
 * needs a placeholder decides what to render — this function does not invent
 * one, because "deleted account" and "anonymous author" are different facts
 * and only the caller knows which it is looking at.
 */
export async function userSummariesByIds(
  ctx: DataContext,
  ids: number[],
): Promise<Map<number, UserSummary>> {
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (unique.length === 0) return new Map();

  const rows = await ctx.tx
    .select(summaryColumns)
    .from(users)
    .where(and(inArray(users.id, unique), isNull(users.deletedAt)));

  return new Map(rows.map((row) => [row.id, toUserSummary(row)]));
}

/**
 * One user, as a summary.
 *
 * `findUserById` returns a `UserRecord` and is the LOGIN read; this is the
 * identity read. `GET /users/{id}/messaging`, `PUT /me/blocks/{userId}` and
 * `DELETE /me/blocks/{userId}` all address a person by id and none of them may
 * see an email address to do it.
 *
 * DELETED IS ABSENT; STAGED AND DEACTIVATED ARE NOT. DS13's "excluded from
 * search" is not an existence rule — a staged invite placeholder is not
 * suggestible (see `searchUsersPage`) but its id still resolves, which is what
 * an invite flow and a stored mention anchor need. Only `deleted_at` makes a
 * user unknowable.
 */
export async function findUserSummaryById(
  ctx: DataContext,
  id: number,
): Promise<UserSummary | null> {
  const rows = await ctx.tx
    .select(summaryColumns)
    .from(users)
    .where(and(eq(users.id, id), isNull(users.deletedAt)))
    .limit(1);
  const row = rows[0];
  return row ? toUserSummary(row) : null;
}

/**
 * THE PROFILE, READ WITHOUT WRITING
 *
 * The legacy profile read INNER JOINed `user_profiles`, so a user who had
 * never opened their settings had no row and no profile — which is why
 * `GET /theta/users/:username/profile` called `ensureProfile()` first.
 * §1.6: "There is no GET with side effects anywhere in the surface." So this
 * LEFT JOINs and defaults instead, and the row is materialised by the WRITE
 * paths (`PATCH /me`, MitID verification) that actually need one.
 *
 * `mitidCprHash` and `mitidUuid` are NEVER selected here. They are the salted
 * identity binding; `verifiedAt` is the only part of it that is public.
 */
export interface UserProfileRow {
  id: number;
  name: string | null;
  /** The stored halves `name` is generated from (OSO-430). */
  firstName: string | null;
  lastName: string | null;
  avatarUploadId: number | null;
  /**
   * THE ACCOUNT'S STATE, REPORTED RATHER THAN FILTERED ON.
   *
   * `staged` is an invite placeholder — a row created FROM SOMEBODY ELSE'S
   * invite, for an address that has never signed in. `active` is false for a
   * deactivated or never-confirmed account. Only `deleted_at` is filtered
   * here, because who may RESOLVE which kind of account is a route rule
   * (§1.4) and the callers want different answers: `GET /users/{id}`
   * refuses a staged placeholder outright and hides a deactivated account
   * from the anonymous existence check (OSO-695), an invitation refuses a
   * deactivated account too, while `buildMeProfile` is reading the viewer's
   * OWN row and must not be able to 404 it.
   */
  staged: boolean;
  active: boolean;
  createdAt: Date;
  bioText: string | null;
  coverImageId: number | null;
  baseLocation: string | null;
  /** `[]` for a user with no profile row yet, as the column's own default. */
  links: ProfileLinkRow[];
  mitIdVerifiedAt: Date | null;
  /** The live "Verificeret af Theta" grant's time (OSO-1577), or null. */
  thetaVerifiedAt: Date | null;
  isBot: boolean;
  nameVerified: boolean;
  /** The confirmed name's legal name and source (drizzle/0199), or nulls. */
  verifiedLegalName: string | null;
  verifiedNameSource: string | null;
  isOrganisation: boolean;
}

export async function findUserProfileById(
  ctx: DataContext,
  id: number,
): Promise<UserProfileRow | null> {
  const rows = await ctx.tx
    .select({
      id: users.id,
      name: users.name,
      firstName: users.firstName,
      lastName: users.lastName,
      avatarUploadId: users.avatarUploadId,
      staged: users.staged,
      active: users.active,
      createdAt: users.createdAt,
      bioText: userProfiles.bioText,
      coverImageId: userProfiles.coverImageId,
      baseLocation: userProfiles.baseLocation,
      links: userProfiles.links,
      mitIdVerifiedAt: userProfiles.verifiedAt,
      thetaVerifiedAt: thetaVerifiedAtOf(USERS_ID),
      isBot: users.isBot,
      nameVerified: users.nameVerified,
      verifiedLegalName: verifiedNames.legalName,
      verifiedNameSource: verifiedNames.source,
      isOrganisation: users.isOrganisation,
    })
    .from(users)
    .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
    .leftJoin(verifiedNames, eq(verifiedNames.userId, users.id))
    .where(and(eq(users.id, id), isNull(users.deletedAt)))
    .limit(1);

  const row = rows[0];
  return row ? { ...row, links: row.links ?? [] } : null;
}

/** "Hvem kan skrive til dig" for one person (OSO-1341, R13); `everyone`, the default, without a profile row. */
export async function findWhoCanMessage(ctx: DataContext, userId: number): Promise<WhoCanMessage> {
  const rows = await ctx.tx
    .select({ level: userProfiles.whoCanMessage })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  return rows[0]?.level ?? "everyone";
}

/**
 * What a 1:1 with somebody the viewer shares no group with turns on
 * (OSO-1341, `messagingVerdict`), in one read of the two rows:
 *
 *   subjectWritable           an account somebody can write to — not deleted,
 *                             deactivated or staged, and not a bot: what
 *                             `GET /users?messageableBy=me` and
 *                             `postParticipantIds` leave out. A group's bot
 *                             answers with its group's feed and members, so a
 *                             stranger must not reach one.
 *   subjectWhoCanMessage      the subject's "Hvem kan skrive til dig".
 *   isContact                 the two are contacts (Kontakter, OSO-2339).
 *   viewerIsReviewAccount /   the shared app-store login (drizzle/0112), which
 *   subjectIsReviewAccount    stays inside its own groups
 *                             (`modules/users/review-account.ts`), as the
 *                             sender and as the recipient.
 *   viewerStrangersRevoked    staff revoked the sender's stranger DMs ("Må
 *                             ikke skrive til fremmede", drizzle/0131).
 */
export async function findMessagingFacts(
  ctx: DataContext,
  viewerId: number,
  subjectId: number,
): Promise<MessagingFacts> {
  return (await messagingFactsFor(ctx, viewerId, [subjectId])).get(subjectId)!;
}

export interface MessagingFacts {
  subjectWritable: boolean;
  subjectWhoCanMessage: WhoCanMessage;
  isContact: boolean;
  viewerIsReviewAccount: boolean;
  subjectIsReviewAccount: boolean;
  viewerStrangersRevoked: boolean;
  /** The viewer or the subject is an organisation's account (drizzle/0216). */
  eitherIsOrganisation: boolean;
  /**
   * Either side's only verification is an organisation's vouch and the two
   * share no group a vouching organisation runs (`app_vouched_dm_refused`,
   * drizzle/0217): no direct message, either way.
   */
  vouchedApart: boolean;
  /**
   * The viewer or the subject is verified ONLY by an organisation's vouch
   * (`app_vouched_only`): their writes outside its groups are refused, so
   * neither can send or accept a contact request (Kontakter, OSO-2339).
   */
  eitherVouchedOnly: boolean;
}

/**
 * `findMessagingFacts` for a page of subjects in one read: an event's request
 * rows, whose "Skriv" follows the same verdict (OSO-1340). Every id asked for
 * is in the map; one with no row is not writable.
 */
export async function messagingFactsFor(
  ctx: DataContext,
  viewerId: number,
  subjectIds: readonly number[],
): Promise<Map<number, MessagingFacts>> {
  const rows = await ctx.tx
    .select({
      id: users.id,
      writable: sql<boolean>`(${users.deletedAt} IS NULL AND ${users.active} AND NOT ${users.staged} AND NOT ${users.isBot})`,
      isOrganisation: users.isOrganisation,
      reviewAccount: users.reviewAccount,
      dmStrangersRevoked: users.dmStrangersRevoked,
      whoCanMessage: userProfiles.whoCanMessage,
      isContact: contactOfSql(viewerId, sql`${users.id}`),
      vouchedApart: dmRefusedSql(sql`${viewerId}::bigint`, sql`${users.id}`),
      vouchedOnly: vouchedOnlySql(sql`${users.id}`),
    })
    .from(users)
    .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
    .where(inArray(users.id, [viewerId, ...subjectIds]));
  const viewer = rows.find((r) => r.id === viewerId);
  return new Map(
    subjectIds.map((subjectId) => {
      const subject = rows.find((r) => r.id === subjectId);
      return [
        subjectId,
        {
          subjectWritable: subject?.writable === true,
          subjectWhoCanMessage: subject?.whoCanMessage ?? "everyone",
          isContact: subject?.isContact === true,
          viewerIsReviewAccount: viewer?.reviewAccount === true,
          subjectIsReviewAccount: subject?.reviewAccount === true,
          // "Må ikke skrive til fremmede" (OSO-1341), the staff's switch.
          viewerStrangersRevoked: viewer?.dmStrangersRevoked === true,
          // Organisations take part in no direct conversation (drizzle/0216).
          eitherIsOrganisation: viewer?.isOrganisation === true || subject?.isOrganisation === true,
          vouchedApart: subject?.vouchedApart === true,
          eitherVouchedOnly: viewer?.vouchedOnly === true || subject?.vouchedOnly === true,
        },
      ];
    }),
  );
}

/**
 * RANKED USER SEARCH, CURSOR-PAGED — the ONE user search (§2.2 #121/#122/#101)
 *
 * Merges three legacy reads that disagreed with each other:
 *
 *   discovery.searchUsers                the header search and the mention picker
 *   discovery.listGroupMembersForMentions the preloaded roster (300-row cutoff)
 *   dms.searchRecipients                 the DM recipient picker
 *
 * None of the three was cursor-paged (D4). Two of the three violated DS13 —
 * `listGroupMembersForMentions` and `searchRecipients` filtered only
 * `deleted_at`, so both offered staged invite placeholders and deactivated
 * accounts. The filter here is DS13's, once: `active AND NOT staged AND
 * deleted_at IS NULL`. All three are deleted now: they matched
 * `users.username`, which O-22 dropped.
 *
 * The sort is (rank, lower(name), id), and that is why `packKey` exists.
 * `rank` is the relevance tier — a prefix hit on the display name beats a
 * substring hit anywhere; the legacy middle tier ranked a prefix hit on the
 * HANDLE and went with the column (O-22) — and it ties constantly, so the id
 * tiebreak alone is not the sort order and a keyset over
 * `rank` alone would repeat or skip whole tiers. `CursorPosition` carries ONE
 * text key, so the two leading components are packed into it with
 * `packKey`/`unpackKey` (src/http/cursor.ts) — the one convention, with the
 * separator escaped rather than assumed absent.
 *
 * The keyset predicate is a ROW-VALUE comparison, `(rank, lower(name), id) >
 * (…)`, which is the only form that is correct for a composite ascending sort;
 * an `OR`-chain of per-column comparisons is the version that silently drops a
 * row on a tie. The `rank` expression is inlined on BOTH sides because a
 * SELECT-list alias is not visible in WHERE.
 */
/**
 * THE SHARED-GROUP RULE, AS ONE PREDICATE — D11
 *
 * "May these two people write to each other" is asked in three places, and
 * before this it was answered by three different pieces of SQL:
 *
 *   `can.message` on `UserProfile`      via dmsRepo.sharedGroupsFor
 *   `GET /users/{id}/messaging`         via dmsRepo.sharedGroupsFor
 *   `GET /users?messageableBy=me`       an inline EXISTS, written here
 *
 * The inline one joined `memberships` alone and never touched `groups`, so it
 * omitted `groups.deleted_at IS NULL`. The consequence was exactly the dead
 * button D11 exists to forbid: after a group admin soft-deletes a group (the
 * membership rows are untouched and still `active`), the DM recipient picker
 * still OFFERED the person, while their own profile said `can.message: false`
 * and `GET /users/{id}/messaging` answered `no_shared_group`.
 *
 * So the rule is written once, here, and it is `sharedGroupsFor`'s WHERE
 * clause: an ACTIVE membership on both seats, a group that is not
 * soft-deleted, and `groupVisible` — which is redundant given an active
 * membership and applied anyway, so that a future tightening of the visibility
 * predicate reaches this read instead of quietly missing it.
 *
 * THE `groups` ALIAS IS `shared_g`, NOT `g`, DELIBERATELY. `groupVisible`
 * expands to `EXISTS (SELECT 1 FROM groups g WHERE g.id = <column> …)`; naming
 * the outer join `g` too would let the inner alias SHADOW it, turning the
 * inner predicate into `g.id = g.id` — always true, and silently.
 *
 * WRITTEN FOR A SEARCH THAT ASKS IT OF THOUSANDS. The viewer's side (their
 * live, visible groups) is read once, as an array, and each person costs one
 * index look at their own memberships in those groups. `OFFSET 0` keeps it
 * that probe: asked inside an `OR`, a `CASE` or a SELECT list, as every
 * caller does, Postgres may otherwise answer an `EXISTS` as a hashed set of
 * everybody in every group the viewer is in. It sizes that set by the
 * average group, which many small groups make tiny, so for a viewer in big
 * groups it guessed 14 rows and read 35,000 memberships, each through the
 * memberships RLS function, about 300 ms, and the people search built it
 * three times (filter, rank, output). A common first name took a second
 * against a copy at production's shape (100k accounts, groups of thousands)
 * and 15 ms on stage, whose groups are small; with this it is 50 to 200 ms
 * there. An `EXISTS` with an `OFFSET` cannot become that set (nor a
 * semi-join, which no caller's `OR` allows anyway).
 * `test/shares-group-plan.test.ts` holds it.
 *
 * EXPORTED so `dmsRepo.sharedGroupsFor` can be switched onto it as well and
 * the third copy disappears with it (that file belongs to the DM domain; the
 * diff is in the handover). It takes `ctx` first like every other export in
 * this layer — the viewer is read off it, so a caller cannot pass a different
 * one than the transaction is pinned to.
 */
export function sharesActiveGroupWith(
  ctx: DataContext,
  otherUserIdColumn: PgColumn | SQL,
): SQL {
  const viewer = ctx.viewer.id;
  // The anonymous viewer shares a group with nobody. `FALSE`, not an absent
  // condition: leaving the predicate off silently widens the set to everybody.
  if (viewer == null) return sql`false`;

  return sql`EXISTS (
    SELECT 1
      FROM memberships shared_peer
     WHERE shared_peer.user_id = ${otherUserIdColumn}
       AND shared_peer.status = 'active'
       AND shared_peer.group_id = ANY (ARRAY(
             SELECT shared_mine.group_id
               FROM memberships shared_mine
               JOIN groups shared_g ON shared_g.id = shared_mine.group_id
              WHERE shared_mine.user_id = ${viewer}
                AND shared_mine.status = 'active'
                AND shared_g.deleted_at IS NULL
                AND ${groupVisible(sql`shared_g.id`, viewer)}))
     -- A probe per person, never the set: see the note above.
     OFFSET 0
  )`;
}

/**
 * `sharesActiveGroupWith`'s rule as a SET: everybody with an active
 * membership in a live group the viewer is an active member of. The same
 * WHERE, uncorrelated, so a search can hash it instead of probing per row.
 */
function sharedGroupPeerIds(viewer: number): SQL {
  return sql`SELECT shared_peer.user_id
      FROM memberships shared_mine
      JOIN memberships shared_peer
        ON shared_peer.group_id = shared_mine.group_id AND shared_peer.status = 'active'
      JOIN groups shared_g ON shared_g.id = shared_mine.group_id
     WHERE shared_mine.user_id = ${viewer}
       AND shared_mine.status = 'active'
       AND shared_g.deleted_at IS NULL
       AND ${groupVisible(sql`shared_g.id`, viewer)}`;
}

/**
 * THE GROUPS THE VIEWER SHARES WITH EACH OF `userIds` — the first `named` of
 * them and how many there are in all, for the recipient picker's "Fælles: …"
 * line (OSO-1232). Absent from the map: shares none (or is the viewer).
 *
 * The same rule as `sharesActiveGroupWith` above, written as a join because it
 * has to return the groups rather than test for one: an ACTIVE membership on
 * both seats, a group not soft-deleted, `groupVisible` for the viewer. So
 * every group named is one the viewer is an active member of.
 *
 * ONE STATEMENT FOR THE WHOLE PAGE, and it stays small at any size: it starts
 * from the page's people (≤ 100) on `memberships(user_id)`, keeps the rows
 * whose group the viewer is in too, and cuts each person's list in SQL, so a
 * person in two hundred groups still sends `named` rows. Nothing is counted
 * per group.
 *
 * THE ORDER IS THE VIEWER'S OWN, the side menu's (`?sort=personal` in
 * `groups.ts`): their saved position, then favourites, then the order they
 * joined. It costs nothing (the viewer's own membership row is already in the
 * join), and the groups somebody keeps at the top of their menu are the ones
 * they would name a person by. Smallest-first was the alternative, and it
 * needs a live member count of every shared group on every keystroke.
 */
export async function sharedGroupsPreview(
  ctx: DataContext,
  userIds: number[],
  named: number,
): Promise<Map<number, { groups: { id: number; name: string }[]; total: number }>> {
  const viewer = ctx.viewer.id;
  const out = new Map<number, { groups: { id: number; name: string }[]; total: number }>();
  const others = [...new Set(userIds)].filter((id) => id !== viewer);
  if (viewer == null || others.length === 0) return out;

  const joinedMillis = sql`COALESCE(
    floor(extract(epoch FROM COALESCE(shared_mine.joined_at, shared_mine.created_at)) * 1000),
    0
  )::bigint`;
  const rows = (await ctx.tx.execute(sql`
    SELECT user_id, group_id, group_name, total
      FROM (
        SELECT shared_peer.user_id,
               shared_g.id AS group_id,
               shared_g.name AS group_name,
               count(*) OVER (PARTITION BY shared_peer.user_id) AS total,
               row_number() OVER (
                 PARTITION BY shared_peer.user_id
                 -- \`personalKey\` in groups.ts, term for term, and its \`id DESC\`
                 -- tiebreak: ties must name the groups the side menu puts first.
                 ORDER BY (CASE
                            WHEN shared_mine.menu_position IS NOT NULL
                              THEN 6000000000000000 - shared_mine.menu_position
                            WHEN shared_mine.is_favourite
                              THEN 4000000000000000 - ${joinedMillis}
                            ELSE 2000000000000000 - ${joinedMillis}
                          END)::bigint DESC,
                          shared_g.id DESC
               ) AS rank
          FROM memberships shared_peer
          JOIN memberships shared_mine
            ON shared_mine.group_id = shared_peer.group_id
           AND shared_mine.user_id = ${viewer}
           AND shared_mine.status = 'active'
          JOIN groups shared_g ON shared_g.id = shared_peer.group_id
         WHERE shared_peer.user_id IN (${sql.join(others.map((id) => sql`${id}`), sql`, `)})
           AND shared_peer.status = 'active'
           AND shared_g.deleted_at IS NULL
           AND ${groupVisible(sql`shared_g.id`, viewer)}
      ) shared
     WHERE rank <= ${named}
     ORDER BY user_id, rank
  `)) as unknown as Array<{
    user_id: string | number;
    group_id: string | number;
    group_name: string;
    total: string | number;
  }>;

  for (const row of rows) {
    const userId = Number(row.user_id);
    const entry = out.get(userId) ?? { groups: [], total: Number(row.total) };
    entry.groups.push({ id: Number(row.group_id), name: row.group_name });
    out.set(userId, entry);
  }
  return out;
}

export interface UserSearchPage {
  rows: (UserSummary & { isContact: boolean })[];
  hasMore: boolean;
  last: CursorPosition | null;
}

export interface UserSearchOptions {
  /** The single full-text filter (§1.4). Absent means "everybody in scope". */
  q?: string | undefined;
  /** Restrict to one group's ACTIVE members. The caller has already applied the content rule. */
  groupId?: number | undefined;
  /**
   * Leave out one group's memberships in these states (OSO-2343). The caller
   * has already applied the content rule and chosen the states.
   */
  notInGroup?: { groupId: number; statuses: readonly string[] } | undefined;
  /**
   * Only people an invite by name to this event would add (OSO-2342):
   * `namedInvitableSql`, and nobody already on its list. The caller has
   * already checked the viewer organizes the event.
   */
  invitableToEvent?: number | undefined;
  /**
   * Restrict to people the viewer may DM, not the viewer — `messagingVerdict`'s
   * rule (OSO-1576): those the viewer shares an active group with, and, once
   * something is TYPED, anybody else the verdict lets them write to
   * (`writableStranger`). Shared groups rank first.
   */
  messageableByViewer?: boolean | undefined;
  /**
   * With `messageableByViewer`: shared groups only, the rule before OSO-1341.
   * A group invitation by name (`POST /groups/{ref}/invites`'s `userId` arm)
   * still needs one, and its picker must not offer anybody it would refuse.
   */
  sharedGroupsOnly?: boolean | undefined;
  /**
   * With `messageableByViewer`: the viewer too, ranked like anyone else — a
   * note to yourself, offered by "Ny besked" only.
   */
  includeSelf?: boolean | undefined;
  limit: number;
  after: CursorPosition | null;
}

/**
 * MAY THE VIEWER WRITE TO THIS PERSON WITHOUT A SHARED GROUP — `messagingVerdict`'s
 * "no shared group" arms (`modules/users/capabilities.ts`), in SQL, for a whole
 * search at once (OSO-1576). The two MUST stay in step: a person offered here
 * and refused there is the dead button D11 forbids, and one refused here and
 * allowed there is somebody who cannot be found. `test/api-v1-users.test.ts`
 * compares them on the same fixtures.
 *
 *   subjectWritable          a bot is not (deleted/deactivated/staged are the
 *                            search's own DS13 filter already)
 *   review accounts          neither side the app-store login
 *   viewerStrangersRevoked   staff have not taken the sender's stranger DMs away
 *   subjectWhoCanMessage     the person takes messages from strangers (Alle),
 *                            or the viewer is a contact (Kontakter R13)
 *
 * `isContact` is the caller's own expression when it already has one (the
 * search's join), so the contacts are not probed twice.
 */
export function writableStranger(
  ctx: DataContext,
  userIdColumn: PgColumn | SQL,
  isContact: SQL = contactOfViewerSql(ctx, userIdColumn),
): SQL {
  const viewer = ctx.viewer.id;
  if (viewer == null) return sql`false`;
  return sql`(
    NOT ${users.isBot}
    AND NOT ${users.isOrganisation}
    AND NOT ${users.reviewAccount}
    -- A vouched-only account is nobody's stranger, but staff's (drizzle/0217).
    AND (NOT ${vouchedOnlySql(sql`${userIdColumn}`)} OR (SELECT app_vouched_dm_exempt(${viewer}::bigint)))
    AND (NOT (SELECT app_vouched_only(${viewer}::bigint)) OR ${users.admin})
    AND NOT EXISTS (
      SELECT 1 FROM users msg_viewer
       WHERE msg_viewer.id = ${viewer}
         AND (msg_viewer.review_account OR msg_viewer.dm_strangers_revoked OR msg_viewer.is_organisation)
    )
    AND (${isContact} OR NOT ${settingRefuses(userIdColumn, ["contacts_and_groups", "contacts"])})
  )`;
}

/**
 * MAY THE VIEWER START A CONVERSATION WITH THIS PERSON — `messagingVerdict` in
 * SQL, for the people picker and invites by name: through a shared group
 * (refused only by Kun kontakter, to a non-contact), or as `writableStranger`.
 * `sharesGroup` comes first: Postgres tries an `OR`'s arms left to right.
 */
export function messageableSql(
  ctx: DataContext,
  userIdColumn: PgColumn | SQL,
  sharesGroup: SQL,
  isContact: SQL = contactOfViewerSql(ctx, userIdColumn),
): SQL {
  return sql`((${sharesGroup} AND ${groupPeerWritable(userIdColumn, isContact)}) OR ${writableStranger(ctx, userIdColumn, isContact)})`;
}

/**
 * WHOM THIS EVENT'S INVITES BY NAME MAY REACH, decided ONCE per event
 * (OSO-2342): `app_event_invitable`'s rule (drizzle/0228), whose answer for
 * one event and one organizer is "anybody" or "the active members of these
 * groups", read in one statement so no search pays for it per person.
 * `null`: the viewer does not manage the event, and invites nobody.
 *
 *   anybody    a groupless event, or one a stranger could open through its
 *              groups (not members-only, or invite-only, which the invite
 *              opens): the function's first two arms, verbatim.
 *   groupIds   otherwise the event's live groups the viewer is an active
 *              member of: the function's third arm, less its `theirs` side,
 *              which `eventInvitableSql` asks as one set.
 *
 * Read under the viewer's RLS where the function reads past it, and with the
 * same answer, because the viewer manages the event: they see the event and
 * its `event_groups` rows, their own memberships, and every group they are an
 * active member of (`groups_select`'s only other refusals are a deleted group,
 * which the rule leaves out too, and the member-less event host group).
 */
export interface EventInviteGate {
  anybody: boolean;
  groupIds: number[];
}

export async function eventInviteGate(ctx: DataContext, eventId: number): Promise<EventInviteGate | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const [row] = await ctx.tx.execute<{ manages: boolean; anybody: boolean; group_ids: (string | number)[] }>(sql`
    SELECT app_can_manage_event(e.id) AS manages,
           (e.groupless OR ((NOT e.is_private OR e.invite_only)
                            AND app_user_sees_event_groups(e.id, NULL, false))) AS anybody,
           ARRAY(SELECT eg.group_id FROM event_groups eg
                   JOIN groups g ON g.id = eg.group_id AND g.deleted_at IS NULL
                   JOIN memberships mine ON mine.group_id = eg.group_id
                  WHERE eg.event_id = e.id
                    AND mine.user_id = ${viewer} AND mine.status = 'active') AS group_ids
      FROM events e
     WHERE e.id = ${eventId}`);
  if (row?.manages !== true) return null;
  return { anybody: row.anybody === true, groupIds: row.group_ids.map(Number) };
}

/**
 * `app_event_invitable` AND NOT `app_event_removed`, as a WHERE on `users`
 * for a gate read once (`eventInviteGate`): at most one uncorrelated set of
 * group members, and the event's removals as an anti-join, where the two
 * functions cost a call each per scanned person. The members' and removals'
 * RLS admit every row the functions read: an active member of the group, and
 * the event's organizer (`app_can_manage_event`), respectively.
 */
function eventInvitableSql(gate: EventInviteGate | null, eventId: number): SQL {
  if (gate == null || (!gate.anybody && gate.groupIds.length === 0)) return sql`false`;
  const notRemoved = sql`NOT EXISTS (
      SELECT 1 FROM event_removals er WHERE er.event_id = ${eventId} AND er.user_id = ${users.id})`;
  if (gate.anybody) return notRemoved;
  return sql`(${users.id} IN (
      SELECT theirs.user_id FROM memberships theirs
       WHERE theirs.group_id IN (${sql.join(gate.groupIds.map((id) => sql`${id}`), sql`, `)})
         AND theirs.status = 'active')
    AND ${notRemoved})`;
}

/**
 * WHO AN INVITE BY NAME TO THIS EVENT TAKES (OSO-2342, Kontakter D10), as a
 * WHERE on `users`: `addNamedInvitees`' rule, which says why each arm is
 * there. The people picker's `invitableToEvent` asks the same pieces, the
 * event's own through the same `eventInvitableSql`, so it offers nobody the
 * send would drop. No block is asked: a block must not change who lands on
 * the list, nor who the picker offers.
 */
export function namedInvitableSql(
  ctx: DataContext,
  eventId: number,
  gate: EventInviteGate | null,
  sharesGroup: SQL,
  isContact: SQL = contactOfViewerSql(ctx, users.id),
): SQL {
  const viewer = ctx.viewer.id;
  if (viewer == null) return sql`false`;
  return sql`(${users.id} <> ${viewer}
       AND ${users.active} AND NOT ${users.staged} AND ${users.deletedAt} IS NULL
       AND NOT ${users.isOrganisation}
       AND NOT ${dmRefusedSql(sql`${viewer}::bigint`, sql`${users.id}`)}
       AND ${messageableSql(ctx, users.id, sharesGroup, isContact)}
       AND ${eventInvitableSql(gate, eventId)})`;
}

/** Somebody the viewer shares a group with: refused only by "Kun kontakter", to a non-contact (Kontakter R13). */
function groupPeerWritable(userIdColumn: PgColumn | SQL, isContact: SQL): SQL {
  return sql`(${isContact} OR NOT ${settingRefuses(userIdColumn, ["contacts"])})`;
}

/** The person chose one of these levels of "Hvem kan skrive til dig" (no profile row: Alle). */
function settingRefuses(userIdColumn: PgColumn | SQL, levels: WhoCanMessage[]): SQL {
  return sql`EXISTS (
      SELECT 1 FROM user_profiles msg_profile
       WHERE msg_profile.user_id = ${userIdColumn}
         AND msg_profile.who_can_message IN (${sql.join(levels.map((l) => sql`${l}`), sql`, `)})
    )`;
}

/** Is this person one of the viewer's contacts? The `contacts` row's order: lower id first (drizzle/0227). */
export function contactOfViewerSql(ctx: DataContext, userIdColumn: PgColumn | SQL): SQL<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return sql<boolean>`false`;
  return contactOfSql(viewer, userIdColumn);
}

function contactOfSql(viewerId: number, userIdColumn: PgColumn | SQL): SQL<boolean> {
  return sql<boolean>`EXISTS (
      SELECT 1 FROM contacts msg_c
       WHERE msg_c.user_a_id = least(${viewerId}::bigint, ${userIdColumn})
         AND msg_c.user_b_id = greatest(${viewerId}::bigint, ${userIdColumn})
    )`;
}

export async function searchUsersPage(
  ctx: DataContext,
  opts: UserSearchOptions,
): Promise<UserSearchPage> {
  const viewer = ctx.viewer.id;
  const term = (opts.q ?? "").trim();

  /**
   * STRANGERS ONLY FOR A TYPED NAME (OSO-1576). Without a term the list is the
   * people one shares a group with, as before: the picker is a way to find a
   * person by name, not a way to browse everybody on Theta. A name is two
   * letters or more, as in `GET /search`: one letter lists shared groups only.
   */
  const strangers =
    opts.messageableByViewer === true &&
    !opts.sharedGroupsOnly &&
    peopleTermLongEnough(term, PEOPLE_SEARCH_MIN_LENGTH) &&
    viewer != null;
  const sharesGroup = sharesActiveGroupWith(ctx, users.id);

  /**
   * THE VIEWER'S CONTACTS (OSO-2339, D9), as a JOIN on their own handful of
   * rows (`contacts_pkey` / `contacts_user_b_id_idx`), not a probe per
   * scanned user: the planner hashes the small side. Their own relation, so
   * `isContact` on each row tells nobody anything about anybody else.
   */
  const mine =
    viewer == null
      ? null
      : ctx.tx
          .select({
            contactId: sql<number>`CASE WHEN ${contacts.userAId} = ${viewer} THEN ${contacts.userBId} ELSE ${contacts.userAId} END`.as(
              "contact_id",
            ),
          })
          .from(contacts)
          .where(or(eq(contacts.userAId, viewer), eq(contacts.userBId, viewer)))
          .as("my_contacts");
  const isContact: SQL<boolean> = mine ? sql<boolean>`(${mine.contactId} IS NOT NULL)` : sql<boolean>`false`;

  /**
   * The relevance tier, from `search_controller.rb:98-101` minus its handle
   * arm (O-22). With no `?q=` every row is tier 0 and the sort collapses to
   * `lower(name), id`, which is the roster order the mention preload wants.
   */
  const nameRankExpr: SQL<number> =
    term === ""
      // `0::int` AND NOT `0`. A bare integer constant in `ORDER BY` is a
      // POSITIONAL reference in Postgres, so `ORDER BY 0` is the error
      // "ORDER BY position 0 is not in select list" rather than a constant
      // sort key. The cast makes it an expression, which is what it has to be.
      ? sql<number>`0::int`
      /**
         * NAME ONLY — ruling O-22: a handle nobody is shown cannot help a
         * person find anybody. Word by word since OSO-2363 (`peopleNameTier`):
         * the name starting with what was typed, then its first word, then any
         * of its words. A picker shows 8 or 20, and "an" is Anna and Zita
         * Andersen before it is anybody else.
         */
      : peopleNameTier(users.nameFold, term);
  /**
   * CONTACTS FIRST, in every people picker (OSO-2339, D9): 0-2 contacts, then
   * 3-5 shared groups (and the viewer), then 6-8 the rest. Without strangers
   * everybody who is not a contact shares a group, so the probe is skipped.
   */
  const rankExpr: SQL<number> = !opts.messageableByViewer
    // A group's members by name (@-tagging, OSO-2363): your contacts among them first, as in
    // every list of people. Not the unsorted listing, which `lower(name)` alone can walk.
    ? term === ""
      ? nameRankExpr
      : sql<number>`((CASE WHEN ${isContact} THEN 0 ELSE 3 END) + ${nameRankExpr})`
    : strangers
      ? sql<number>`((CASE WHEN ${isContact} THEN 0 WHEN ${users.id} = ${viewer} OR ${sharesGroup} THEN 3 ELSE 6 END) + ${nameRankExpr})`
      : sql<number>`((CASE WHEN ${isContact} THEN 0 ELSE 3 END) + ${nameRankExpr})`;

  const conditions: SQL[] = [
    isNull(users.deletedAt)!,
    // DS13, in one place. `active` excludes an account that never confirmed
    // its address or was deactivated; `staged` excludes an invite placeholder
    // that has never signed in. Neither is a person who can be reached.
    eq(users.active, true)!,
    eq(users.staged, false)!,
  ];

  if (term !== "") {
    // O-22: `name` is the only thing a searcher can have seen. Every word is
    // the start of a word of it (OSO-2363), so two letters among strangers
    // are the start of a name, as in `GET /search`, with no rule of their own.
    conditions.push(peopleNameMatch(users.nameFold, term));
  }

  if (opts.groupId !== undefined) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.user_id = ${users.id}
        AND m.group_id = ${opts.groupId}
        AND m.status = 'active'
    )`);
  }

  if (opts.notInGroup !== undefined && opts.notInGroup.statuses.length > 0) {
    const states = sql.join(opts.notInGroup.statuses.map((st) => sql`${st}`), sql`, `);
    conditions.push(sql`NOT EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.user_id = ${users.id}
        AND m.group_id = ${opts.notInGroup.groupId}
        AND m.status::text IN (${states})
    )`);
  }

  if (opts.invitableToEvent !== undefined) {
    const gate = await eventInviteGate(ctx, opts.invitableToEvent);
    /**
     * `messageableBy=me` already holds the send's person rule: DS13, no
     * organisation, no vouch apart, and `messageableSql` (its `reachable`
     * below, which keeps the Kun kontakter arms under `sharedGroupsOnly`
     * too when an event asks). Only the viewer and the event's own rule are
     * left. Any other scope gets the whole rule.
     */
    conditions.push(
      opts.messageableByViewer && viewer != null
        ? and(ne(users.id, viewer), eventInvitableSql(gate, opts.invitableToEvent))!
        : namedInvitableSql(ctx, opts.invitableToEvent, gate, sharesGroup, isContact),
    );
    // On the list already: a re-invite adds nobody. Taken back is off it.
    conditions.push(sql`NOT EXISTS (
      SELECT 1 FROM event_invitees ei
      WHERE ei.event_id = ${opts.invitableToEvent}
        AND ei.user_id = ${users.id}
        AND ei.withdrawn_at IS NULL
    )`);
  }

  if (opts.messageableByViewer) {
    // Anonymous can message nobody, so the scope is empty rather than
    // unfiltered — the alternative silently widens the picker to everybody.
    if (viewer == null) return { rows: [], hasMore: false, last: null };
    // NO STAFF EXEMPTION, deliberately — the same rule `dms.searchRecipients`
    // states: an admin is bound by the rule like anyone else (OSO-357). THE
    // ONE PREDICATE, not a second copy of it: see the note on
    // `sharesActiveGroupWith` for what the second copy got wrong — and
    // `writableStranger` for the rest of `messagingVerdict` (OSO-1576).
    /**
     * OSO-2339 (D9): contacts too. The group invitation takes any contact; a
     * message only one it may be written to, `messagingVerdict`'s stranger
     * arm. Without a term the scope is ONE uncorrelated set, contacts plus
     * shared-group peers, which the planner hashes once: an `OR` of the two
     * per-row probes cost 3-4x at 100k accounts.
     */
    const candidates = sql`${users.id} IN (
      SELECT CASE WHEN c.user_a_id = ${viewer} THEN c.user_b_id ELSE c.user_a_id END
        FROM contacts c WHERE c.user_a_id = ${viewer} OR c.user_b_id = ${viewer}
      UNION
      ${sharedGroupPeerIds(viewer)})`;
    // The OR's ORDER MATTERS: Postgres tries its arms left to right. A
    // non-contact is in `candidates` only as a group peer, so `NOT isContact`
    // settles it; a contact tries `writableStranger` next, and `sharesGroup`
    // last, which would otherwise build a second hashed copy of the peers
    // `candidates` already has (~8 ms, its RLS check run again).
    //
    // "Hvem kan skrive til dig" (Kontakter R13): a group peer who is no
    // contact passes unless they chose Kun kontakter; a contact passes either
    // as `writableStranger` (which lets a contact past the restricted levels)
    // or through a shared group. Inside `candidates` these arms are
    // `messageableSql` exactly, which an event invite (`invitableToEvent`)
    // asks under `sharedGroupsOnly` as well.
    const reachable = strangers
      ? messageableSql(ctx, users.id, sharesGroup, isContact)
      : opts.sharedGroupsOnly && opts.invitableToEvent === undefined
        ? candidates
        : and(
            candidates,
            or(
              sql`(NOT ${isContact} AND ${groupPeerWritable(users.id, isContact)})`,
              writableStranger(ctx, users.id, isContact),
              and(isContact, sharesGroup),
            ),
          )!;
    // Organisations take part in no direct conversation, either side (drizzle/0216).
    conditions.push(sql`NOT ${users.isOrganisation}`);
    // An organisation's vouch: only people in a group it runs, either side (drizzle/0217).
    conditions.push(sql`NOT ${dmRefusedSql(sql`${viewer}::bigint`, sql`${users.id}`)}`);
    conditions.push(
      opts.includeSelf
        // Yourself whether or not you are in any group: the rule protects a
        // recipient, and a note to yourself has none (`messagingVerdict`).
        ? or(eq(users.id, viewer), reachable)!
        : and(ne(users.id, viewer), reachable)!,
    );
  }

  if (opts.after) {
    const [rankKey, nameKey] = unpackKey(opts.after.key, 2);
    conditions.push(
      sql`(${rankExpr}, lower(coalesce(${users.name}, '')), ${users.id}) > (${Number(rankKey) || 0}::int, ${nameKey ?? ""}::text, ${opts.after.id}::bigint)`,
    );
  }

  // `limit + 1` is how `hasMore` is answered without a second COUNT (§1.3).
  const fetch = opts.limit + 1;
  const query = ctx.tx
    .select({
      ...summaryColumns,
      isContact,
      rank: rankExpr.as("theta_rank"),
      // The keyset's second component. `coalesce` because `users.name` is
      // nullable and a NULL sort key cannot be compared or packed (O-22).
      nameLower: sql<string>`lower(coalesce(${users.name}, ''))`,
    })
    .from(users)
    .$dynamic();
  const rows = await (mine ? query.leftJoin(mine, eq(mine.contactId, users.id)) : query)
    .where(and(...conditions))
    .orderBy(rankExpr, sql`lower(coalesce(${users.name}, ''))`, asc(users.id))
    .limit(fetch);

  const hasMore = rows.length >= fetch;
  const page = rows.slice(0, opts.limit);
  const lastRow = page[page.length - 1];

  return {
    rows: page.map((row) => ({ ...toUserSummary(row), isContact: row.isContact === true })),
    hasMore,
    last:
      lastRow == null
        ? null
        : {
            unpinned: true,
            key: packKey([Number(lastRow.rank), lastRow.nameLower]),
            id: lastRow.id,
          },
  };
}

/**
 * BLOCKS — `dm_blocks` has exactly two writers and they are both here (R3)
 *
 * `dms.addBlock` is `onConflictDoNothing` returning void, so a caller cannot
 * tell a fresh block from a repeat; `dms.listBlockedUsers` returns every row
 * with no cursor and never returns `created_at`, which is both the keyset
 * column and a rendered field. Both are left alone — the DM domain and this
 * one are built concurrently — and the write path lives here instead, so
 * `POST /conversations/{id}/reports {block: true}` and
 * `PUT /me/blocks/{userId}` cannot leave different state (§2.10 #97/#98).
 */
export interface BlockRow {
  /** The `dm_blocks` row id — the cursor tiebreak, not a public identifier. */
  blockId: number;
  user: UserSummary;
  createdAt: Date;
}

export interface BlocksPage {
  rows: BlockRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * The viewer's blocks, newest first — the legacy order, now paged (D4).
 *
 * A blocked account that has since been DELETED is dropped, exactly as every
 * other identity read in this file drops it. The block row survives (the
 * unique key is on ids, not on the join) and `DELETE /me/blocks/{userId}`
 * still removes it, so nothing becomes unremovable — it simply stops being
 * rendered as a person.
 */
export async function listBlocksPage(
  ctx: DataContext,
  opts: { limit: number; after: CursorPosition | null },
): Promise<BlocksPage> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return { rows: [], hasMore: false, last: null };

  const conditions: SQL[] = [
    eq(dmBlocks.userId, viewer)!,
    isNull(users.deletedAt)!,
  ];
  if (opts.after) {
    // DESC on both columns, so the keyset is `<`. One row-value comparison,
    // for the same reason the search above uses one.
    conditions.push(
      sql`(${dmBlocks.createdAt}, ${dmBlocks.id}) < (${opts.after.key}::timestamptz, ${opts.after.id}::bigint)`,
    );
  }

  const fetch = opts.limit + 1;
  const rows = await ctx.tx
    .select({
      blockId: dmBlocks.id,
      createdAt: dmBlocks.createdAt,
      /**
       * THE SORT KEY, AS TEXT, AT THE COLUMN'S PRECISION.
       *
       * `dm_blocks.created_at` is `timestamptz` — Postgres stores
       * MICROSECONDS — and Drizzle's query builder maps it to a JS `Date`,
       * which is milliseconds. A keyset bound rendered from that `Date`
       * truncates, and `(created_at, id) < ('…123Z', id)` is FALSE for a
       * sibling row at `…123400`: that row is then returned by no page at
       * all. `created_at` above is what gets RENDERED; this is what gets
       * PAGED, and `timestampKey` is the chokepoint that makes passing the
       * `Date` here loud instead of silent (src/http/cursor.ts).
       *
       * Blocks are the collection where the tie is not hypothetical: the DM
       * report dialog and the profile menu both write through `putBlock`, and
       * a backfill writing several rows under one `now()` gives them all the
       * same microsecond, let alone the same millisecond.
       */
      createdAtKey: sql<string>`${dmBlocks.createdAt}::text`,
      ...summaryColumns,
    })
    .from(dmBlocks)
    .innerJoin(users, eq(users.id, dmBlocks.blockedUserId))
    .where(and(...conditions))
    .orderBy(desc(dmBlocks.createdAt), desc(dmBlocks.id))
    .limit(fetch);

  const hasMore = rows.length >= fetch;
  const page = rows.slice(0, opts.limit);
  const lastRow = page[page.length - 1];

  return {
    rows: page.map((row) => ({
      blockId: row.blockId,
      createdAt: row.createdAt,
      user: toUserSummary(row),
    })),
    hasMore,
    last:
      lastRow == null
        ? null
        : {
            unpinned: true,
            key: timestampKey(lastRow.createdAtKey),
            id: lastRow.blockId,
          },
  };
}

/** Is `blockedUserId` currently blocked by `userId`? Drives `can.unblock`. */
export async function findBlock(
  ctx: DataContext,
  userId: number,
  blockedUserId: number,
): Promise<{ blockId: number; createdAt: Date } | null> {
  const rows = await ctx.tx
    .select({ blockId: dmBlocks.id, createdAt: dmBlocks.createdAt })
    .from(dmBlocks)
    .where(
      and(eq(dmBlocks.userId, userId), eq(dmBlocks.blockedUserId, blockedUserId)),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Block somebody, idempotently, and SAY whether the row is new.
 *
 * §2.2 #98 writes "200/201", so the route needs to know. `RETURNING` on an
 * `ON CONFLICT DO NOTHING` gives back nothing when the row already existed,
 * which is the fact itself — the follow-up SELECT runs only on the repeat.
 *
 * SELF IS REFUSED HERE TOO. The route answers 422 before calling this, because
 * that is where a Danish message belongs; this guard exists so that a future
 * caller which forgets cannot make `dm_blocks_not_self` raise and turn a
 * user error into a 500.
 */
export async function putBlock(
  ctx: DataContext,
  userId: number,
  blockedUserId: number,
): Promise<{ created: boolean; blockId: number; createdAt: Date }> {
  if (userId === blockedUserId) {
    throw new Error("putBlock: a user cannot block themselves");
  }

  const inserted = await ctx.tx
    .insert(dmBlocks)
    .values({ userId, blockedUserId })
    .onConflictDoNothing({ target: [dmBlocks.userId, dmBlocks.blockedUserId] })
    .returning({ blockId: dmBlocks.id, createdAt: dmBlocks.createdAt });
  // Kontakter (OSO-2339, D7): a block ends the contact and the requests, silently.
  await severOnBlock(ctx, userId, blockedUserId);

  const fresh = inserted[0];
  if (fresh) return { created: true, ...fresh };

  const existing = await findBlock(ctx, userId, blockedUserId);
  if (!existing) {
    // The conflict target matched and the row is gone: a concurrent unblock.
    // Retrying once is wrong (it would resurrect a block the user just
    // removed); reporting it as "not created" is honest.
    throw new Error("putBlock: block row vanished between insert and read");
  }
  return { created: false, ...existing };
}

/**
 * Unblock. `true` when a row was actually removed, which is what `can.unblock`
 * promised — the route answers 204 either way (§2.2 #100: idempotent).
 *
 * ASYMMETRY KEPT ON PURPOSE (data/dms.ts:379): unblocking does NOT undo a
 * decline. Conversations declined while the block was up stay gone.
 */
export async function removeBlock(
  ctx: DataContext,
  userId: number,
  blockedUserId: number,
): Promise<boolean> {
  const removed = await ctx.tx
    .delete(dmBlocks)
    .where(
      and(eq(dmBlocks.userId, userId), eq(dmBlocks.blockedUserId, blockedUserId)),
    )
    .returning({ id: dmBlocks.id });
  return removed.length > 0;
}

/**
 * EVERY live 1:1 thread between the viewer and `targetId`.
 *
 * `dms.findDirectConversationId` returns only the NEWEST one, which is right
 * for "open the conversation with this person" and wrong for blocking:
 * `PUT /me/blocks/{userId}` has no conversation in its URL and must decline
 * all of them, or a user with two threads keeps one visible after blocking —
 * and the same act performed through `POST /conversations/{id}/reports
 * {block: true}` would leave different state.
 *
 * Every seat counted, left ones too, and two of them, and NOT A GROUP
 * conversation (`is_group`, OSO-1713: a named group of two is no 1:1, and
 * declining it would take the blocker out of a group chat and stop their
 * invite link): the same definition of "a 1:1" that `findDirectConversationId`
 * uses. The viewer's own seat is live
 * — a declined thread is already gone and is not re-declined.
 */
export async function listDirectConversationIdsWith(
  ctx: DataContext,
  targetId: number,
): Promise<number[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null || viewer === targetId) return [];

  const rows = await ctx.tx
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(
      conversationParticipants,
      and(
        eq(conversationParticipants.conversationId, conversations.id),
        eq(conversationParticipants.userId, viewer),
      ),
    )
    .where(
      and(
        inArray(conversationParticipants.state, ["pending", "accepted"]),
        conversationVisible(conversations.id, viewer),
        // A two-member group's chat is not the pair's DM (OSO-1017): blocking
        // one of them must not decline the group's chat for the other.
        isNull(conversations.groupId),
        eq(conversations.isGroup, false),
        // The other one may have LEFT it: it is still their 1:1, and they can
        // come back to it (`rejoinConversation`), so the block reaches it too.
        sql`EXISTS (
          SELECT 1 FROM conversation_participants other
          WHERE other.conversation_id = ${conversations.id}
            AND other.user_id = ${targetId}
        )`,
        sql`(
          SELECT count(*) FROM conversation_participants seat
          WHERE seat.conversation_id = ${conversations.id}
        ) = 2`,
      ),
    );

  return rows.map((r) => r.id);
}

/* account deletion — OSO-692 */

export interface AccountDeletionPreview {
  posts: number;
  messages: number;
  documents: number;
  events: number;
  /**
   * Groups the account is the only admin of. `DELETE /me` deletes them with
   * the account once the member has confirmed them; unconfirmed, they refuse it.
   */
  soleAdminGroups: { id: number; name: string }[];
  /** The account is the platform's last `users.admin` — also blocks it. */
  lastSiteAdmin: boolean;
}

/**
 * What `DELETE /me` would take, and what stops it.
 *
 * THE COUNTS RUN UNDER RLS, so they are what the account can still see: a
 * post in a group it has left is deleted (`app_delete_account` is SECURITY
 * DEFINER) but not counted here. The dialog is a warning about what the
 * member will recognise, not an inventory.
 *
 * THE SOLE-ADMIN RULE IS THE LAST-ADMIN GUARD'S (G11, `DELETE
 * /groups/{ref}/membership`), for every group at once: the membership cascade
 * would bypass that guard, so the route asks it here first. Another active
 * admin of the group keeps it administrable, and so does an admin of its
 * parent group — the `parentAdmin` arm of the same guard, asked about somebody
 * OTHER than this account, since it is leaving the parent too. The admins
 * are read past RLS (`app_group_admin_ids`), because a sole-admin group is
 * DELETED with the account: a private parent whose members this account
 * cannot see must not read as having no other admin. Only the yes/no leaves
 * the query; no admin is ever named.
 */
export async function accountDeletionPreview(
  ctx: DataContext,
  userId: number,
): Promise<AccountDeletionPreview> {
  const counts = await ctx.tx.execute<{
    posts: number;
    messages: number;
    documents: number;
    events: number;
    last_site_admin: boolean;
  }>(sql`
    WITH kept_events AS (
      -- app_delete_account's predicate (0122): an event a live group
      -- organizes outlives its creator, and so do its feed cards.
      SELECT e.id FROM events e
       WHERE e.author_id = ${userId}
         AND EXISTS (SELECT 1 FROM groups hg
                      WHERE hg.id = e.host_group_id AND hg.deleted_at IS NULL))
    SELECT
      (SELECT count(*)::int FROM posts
        WHERE author_id = ${userId} AND deleted_at IS NULL
          AND (event_id IS NULL OR event_id NOT IN (SELECT id FROM kept_events))) AS posts,
      (SELECT count(*)::int FROM messages
        WHERE author_id = ${userId} AND deleted_at IS NULL
          AND kind = 'regular') AS messages,
      -- app_delete_account's predicate (0109): their filings, and their files
      -- somebody else filed.
      (SELECT count(*)::int FROM documents
        WHERE uploaded_by_id = ${userId}
           OR upload_id IN (SELECT id FROM uploads WHERE user_id = ${userId})) AS documents,
      (SELECT count(*)::int FROM events
        WHERE author_id = ${userId} AND deleted_at IS NULL
          AND id NOT IN (SELECT id FROM kept_events)) AS events,
      EXISTS (SELECT 1 FROM users WHERE id = ${userId} AND admin)
        AND NOT EXISTS (
          SELECT 1 FROM users
           WHERE admin AND active AND deleted_at IS NULL AND id <> ${userId}
        ) AS last_site_admin`);
  const row = [...counts][0]!;

  const groupRows = await ctx.tx.execute<{ id: number; name: string }>(sql`
    SELECT g.id, g.name
      FROM memberships m
      JOIN groups g ON g.id = m.group_id
     WHERE m.user_id = ${userId}
       AND m.role = 'admin' AND m.status = 'active'
       AND g.deleted_at IS NULL
       AND NOT EXISTS (
         -- OSO-1375 (D6): another admin of the group or of ANY ancestor, asked
         -- REGARDLESS OF THE VIEWER (app_group_admin_ids, drizzle/0013): the
         -- answer decides which groups are deleted, and memberships_select
         -- hides a private parent's admins from somebody who is not in it.
         SELECT 1
           FROM (SELECT g.id AS id UNION ALL SELECT a.id FROM ${ancestorIds(sql`g.id`)} a(id)) chain,
                LATERAL app_group_admin_ids(chain.id) AS admin_id
          WHERE admin_id <> ${userId})
     ORDER BY lower(g.name), g.id`);

  return {
    posts: row.posts,
    messages: row.messages,
    documents: row.documents,
    events: row.events,
    soleAdminGroups: [...groupRows].map((g) => ({ id: Number(g.id), name: g.name })),
    lastSiteAdmin: row.last_site_admin,
  };
}

/**
 * Of the groups `DELETE /me` is about to delete with the account, those with
 * a live sub-group that is NOT itself going. Each one refuses the deletion:
 * `groups.parent_id` is `ON DELETE SET NULL`, so deleting the parent would
 * turn its sub-groups into top-level groups — another admin's group, or a
 * `members_only` one, suddenly open to everybody. `DELETE /groups/{ref}`
 * refuses a group with sub-groups for the same reason.
 */
export async function groupsWithSurvivingSubGroups(
  ctx: DataContext,
  groupIds: readonly number[],
): Promise<{ id: number; name: string }[]> {
  if (groupIds.length === 0) return [];
  const ids = sql.join(groupIds.map((id) => sql`${id}`), sql`, `);
  const rows = await ctx.tx.execute<{ id: number; name: string }>(sql`
    SELECT p.id, p.name
      FROM groups p
     WHERE p.id IN (${ids})
       AND EXISTS (
         SELECT 1 FROM groups c
          WHERE c.parent_id = p.id AND c.deleted_at IS NULL
            AND c.id NOT IN (${ids}))
     ORDER BY lower(p.name), p.id`);
  return [...rows].map((g) => ({ id: Number(g.id), name: g.name }));
}

/**
 * Serialise account deletions against each other. Two co-admins deleting
 * their accounts at the same instant would each see the other as the
 * remaining admin and strand the group; this makes the second wait, then see
 * the truth. Deletions are rare enough that one global lock costs nothing.
 * Call it FIRST, before `accountDeletionPreview` decides. It serialises
 * deletions against EACH OTHER only — leaving a group or being demoted does
 * not take it, a race accepted at this scale.
 */
export async function lockAccountDeletions(ctx: DataContext): Promise<void> {
  await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('account_deletion'))`);
}

/**
 * Delete an account, in this transaction. `app_delete_account` (drizzle/0060;
 * crypto-shredding since 0093) says everything it does, and refuses any id but
 * the transaction's own viewer, unless that viewer is a platform admin and the
 * account is not one (drizzle/0187, `DELETE /admin/users/{id}`).
 */
export async function deleteAccount(ctx: DataContext, userId: number): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_delete_account(${userId})`);
  forgetSessionsOf(ctx.tx, userId);
}

/** How an account is verified, or null (src/db/verified.ts), read for any account. */
export async function verificationMethodOf(ctx: DataContext, userId: number): Promise<VerificationMethod | null> {
  const rows = await ctx.tx
    .select({ method: verificationMethodOfSql(sql`${userId}::bigint`) })
    .from(sql`(SELECT 1) AS one`);
  return rows[0]?.method ?? null;
}

/**
 * Verified organisations whose name contains `term` (drizzle/0216), for a
 * group admin's invitation. Ids, best match first; summaries come from
 * `userSummariesByIds`.
 */
export async function searchVerifiedOrganisationIds(ctx: DataContext, term: string, limit: number): Promise<number[]> {
  const pattern = `%${escapeLike(term)}%`;
  const rows = await ctx.tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.isOrganisation, true),
        isNull(users.deletedAt),
        sql`${users.name} ILIKE ${pattern}`,
        sql`app_organisation_verified(${users.id})`,
      ),
    )
    .orderBy(sql`position(lower(${term}) in lower(${users.name}))`, users.name)
    .limit(limit);
  return rows.map((r) => r.id);
}

