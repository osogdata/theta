import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { createdAtOnly, fk, pk, publicPk, timestamps, ts } from "./_shared.ts";
import {
  emailTokenScope,
  feedbackStatus,
  passwordAlgorithm,
  pushPlatform,
} from "./enums.ts";
import { events } from "./events.ts";
import { groups } from "./groups.ts";
import { uploads } from "./uploads.ts";
import type { Locale } from "../../lib/i18n.ts";
import type { TextSize, Theme } from "../../lib/theme.ts";
import type { WhoCanMessage } from "../../lib/who-can-message.ts";

/** One link on a profile as stored (OSO-1290): an http(s) address and an optional title. */
export type ProfileLinkRow = { url: string; label: string | null };

/**
 * An account. This replaces Discourse core's `users` + `user_emails` +
 * `user_passwords` + `user_avatars`, which were four tables describing one
 * thing.
 *
 * Identity, in full — ruling O-22. `id` (sequential bigint) is THE identifier,
 * on the wire and in every path; `name` is the only human label;
 * `email` is the only login credential. Nothing else. There is no handle, no
 * slug and no second id: `username` / `username_lower` and their unique index
 * were dropped in drizzle/0023, so a `@handle` resolves to nobody and a handle
 * search matches nothing.
 *
 * Passwords: `password_hash` is an argon2id PHC string for every account
 * created or logged-in-since the port. Discourse's scheme was
 * PBKDF2-HMAC-SHA256 with a per-user hex salt and an iteration count that
 * changed over the years, so the three legacy columns are carried verbatim and
 * `password_algorithm` says which pair to verify against. On a successful
 * pbkdf2_sha256 login the plaintext is rehashed to argon2id in the same
 * request, the legacy columns are nulled, and the account never uses the old
 * path again. Nothing else in the system may read the legacy columns.
 */
export const users = pgTable(
  "users",
  {
    id: publicPk("users"),

    /**
     * The name, in the two halves people actually have (OSO-430): no split of
     * a display string can tell a double first name ("Anne Kathrine" Jensen)
     * from a mellemnavn (Anne "Kathrine Jensen"), so the halves are stored as
     * the person typed them. Free text, NULLABLE — `null` is "not given".
     * `PATCH /me` and signup are the only writers.
     */
    firstName: text("first_name"),
    lastName: text("last_name"),

    /**
     * The only human label there is — free text, NOT unique, and NULLABLE in
     * the migrated corpus. Because two people may legitimately carry the same
     * one it can never be an identifier, which is why
     * `modules/users/display-name.ts` renders `Bruger {id}` when it is empty.
     * GENERATED from the two halves above (drizzle/0026), so every reader —
     * summaries, the mention picker's lower(name) index, DM labels — keeps a
     * single spelling and nothing can write a drifting copy.
     */
    name: text().generatedAlwaysAs(
      // coalesce/||, not concat_ws — the expression must be IMMUTABLE.
      (): SQL =>
        sql`nullif(btrim(coalesce("first_name", '') || ' ' || coalesce("last_name", '')), '')`,
    ),
    /**
     * `name` as the people searches match it (OSO-2363, drizzle/0233):
     * `people_fold(name)`, ' niels orbaek chemnitz'. Kept by a trigger, never
     * written by the app; NULL only for a row 0234 has not filled in yet.
     * Read through `src/db/people-match.ts` and nowhere else.
     */
    nameFold: text("name_fold"),
    email: text().notNull(),

    passwordAlgorithm: passwordAlgorithm(),
    /** argon2id PHC string (contains its own salt and parameters). */
    passwordHash: text(),
    /** Legacy Discourse only: hex salt. Nulled on rehash. */
    legacyPasswordSalt: text(),
    /** Legacy Discourse only: PBKDF2 iteration count. Nulled on rehash. */
    legacyPasswordIterations: integer(),
    passwordChangedAt: ts(),
    /**
     * The 30-day name wait of drizzle/0196, replaced by `nameChangesLeft`
     * (0201). Read and written by nothing; dropped in a later migration.
     */
    nameChangedAt: ts(),
    /**
     * How many times the person may still change a name they already have
     * (drizzle/0201): one, for free, per account. `PATCH /me` and re-picking
     * a confirmed name's words spend it; support gives another on /admin, and
     * a change's undo link gives it back.
     */
    nameChangesLeft: smallint().notNull().default(1),
    /**
     * The person shows a confirmed name (drizzle/0199): a row in
     * `verified_names`, kept in step by trigger. The blue badge's flag, read
     * wherever a name is; the legal name itself is read only for the profile.
     */
    nameVerified: boolean().notNull().default(false),

    avatarUploadId: fk().references((): AnyPgColumn => uploads.id, {
      onDelete: "set null",
    }),

    /** Email confirmed and allowed to sign in. */
    active: boolean().notNull().default(false),
    /** Placeholder account created by an invite, never signed in. */
    staged: boolean().notNull().default(false),
    /** Platform-wide staff. Distinct from a group's own admin/moderator role. */
    admin: boolean().notNull().default(false),
    moderator: boolean().notNull().default(false),

    /**
     * A group bot's account, not a person's. The explicit signal — never
     * inferred from `password_hash IS NULL` or similar — because it drives
     * real behaviour: the AI badge on its posts/messages, and exemption from
     * any MitID-verification expectation (`user_profiles.verified_at` stays
     * permanently null for a bot, which is fine precisely because this column
     * says why). See `group_bots` in `db/schema/bots.ts` for the rest of a
     * bot's configuration.
     */
    isBot: boolean().notNull().default(false),

    /**
     * An organisation's account, not a person's (drizzle/0216). Explicit, as
     * `is_bot` is, because it drives behaviour: no DMs either way, not in the
     * person search, only ever a group's admin, and verified by its
     * `organisations` row (src/db/verified.ts) instead of by MitID.
     */
    isOrganisation: boolean().notNull().default(false),

    suspendedAt: ts(),
    suspendedTill: ts(),

    lastSeenAt: ts(),
    /** Soft delete: a deleted account keeps its id so old references resolve. */
    deletedAt: ts(),

    /**
     * The UI language the person chose (`da` / `en` / `kl`); `null` = never
     * chosen, which reads as Danish. Written only by `PATCH /me` and by signup
     * (from the `theta_locale` cookie). Emails and pushes are rendered in it.
     */
    locale: text().$type<Locale>(),
    /**
     * The colour theme the person chose (`light` / `dark` / `system`); `null`
     * = never chosen, which reads as `system`. Written only by `PATCH /me`.
     * Each device keeps its own copy too, so the page paints in the right
     * colours before the account is known; the account's copy is what a new
     * device, or one whose site data was cleared, adopts after sign-in.
     */
    theme: text().$type<Theme>(),
    /**
     * The rest of Udseende, kept the same way (drizzle/0123): Tekststørrelse
     * (`small` / `normal` / `large` / `larger`, OSO-1243), Ekstra tydelig
     * tekst (OSO-1244) and Høj kontrast (OSO-1245). `null` = never chosen,
     * which reads as Normal and off. A switch the phone or browser forces on
     * is not stored here: that is the device's, not the person's choice.
     */
    textSize: text().$type<TextSize>(),
    boldText: boolean(),
    highContrast: boolean(),

    /**
     * PERSONAL INVITATION LINKS (OSO-454, drizzle/0087). `canInvite` is the
     * kill switch a Theta admin flips: off, every live link of this person
     * stops resolving and they cannot make another. The other two say who
     * brought THIS account in, and through which link — written by the signup
     * that created it, so an account created any other way has neither.
     */
    canInvite: boolean().notNull().default(true),
    /**
     * THE APP-STORE REVIEW ACCOUNT (drizzle/0112). On, the account stays in
     * the groups it is already in: joining, applying, invitations, invitation
     * links, event sign-ups outside them and creating a group are all refused
     * (src/modules/users/review-account.ts). A site admin sets it.
     */
    reviewAccount: boolean().notNull().default(false),
    /**
     * "Må ikke skrive til fremmede" (OSO-1341, drizzle/0131): on, the person
     * may only start a conversation with people they share a group with. A
     * site admin sets it from the staff report queue.
     */
    dmStrangersRevoked: boolean().notNull().default(false),
    invitedById: fk().references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    inviteLinkId: fk().references((): AnyPgColumn => personalInviteLinks.id, {
      onDelete: "set null",
    }),
    /**
     * When a client showed this account the welcome screen (OSO-974,
     * drizzle/0088). NULL = not yet; every account older than the screen was
     * stamped by the migration. See `welcomePending` in data/personal-invites.ts.
     */
    welcomedAt: ts(),
    /**
     * "Ikke nu" on the offer to turn on totrinsbekræftelse after sign-in
     * (drizzle/0208): how often, and when last. `Me.twoStepOffer` shows it
     * again 30 days after the first, never after the second.
     */
    twoStepOfferDismissals: smallint().notNull().default(0),
    twoStepOfferDismissedAt: ts(),

    ...timestamps,
  },
  (t) => [
    index("users_invited_by_id_idx")
      .on(t.invitedById)
      .where(sql`${t.invitedById} IS NOT NULL`),
    index("users_invite_link_id_idx")
      .on(t.inviteLinkId)
      .where(sql`${t.inviteLinkId} IS NOT NULL`),
    uniqueIndex("users_email_key").on(sql`lower(${t.email})`),
    // Media authorization asks "whose avatar is this upload?" on every image
    // request; see src/data/media.ts and drizzle/0009.
    index("users_avatar_upload_id_idx")
      .on(t.avatarUploadId)
      .where(sql`${t.avatarUploadId} IS NOT NULL`),
    index("users_last_seen_at_idx").on(t.lastSeenAt.desc()),
    // Search-by-name for the mention picker.
    index("users_name_lower_idx").on(sql`lower(${t.name})`),
    // Bots are rare; this is what the AI-badge join and the platform-wide
    // bot rate limit scan.
    index("users_is_bot_idx").on(t.isBot).where(sql`${t.isBot}`),
    check("users_locale_known", sql`${t.locale} IN ('da', 'en', 'kl')`),
    check("users_name_changes_left_check", sql`${t.nameChangesLeft} >= 0`),
    check("users_theme_known", sql`${t.theme} IN ('light', 'dark', 'system')`),
    check("users_text_size_known", sql`${t.textSize} IN ('small', 'normal', 'large', 'larger')`),
    check(
      "users_password_algorithm_shape",
      sql`(
        ${t.passwordAlgorithm} IS NULL
        OR (${t.passwordAlgorithm} = 'argon2id' AND ${t.passwordHash} IS NOT NULL)
        OR (${t.passwordAlgorithm} = 'pbkdf2_sha256'
            AND ${t.passwordHash} IS NOT NULL
            AND ${t.legacyPasswordSalt} IS NOT NULL
            AND ${t.legacyPasswordIterations} IS NOT NULL)
      )`,
    ),
  ],
);

/**
 * A MEMBER'S OWN INVITATION LINK ONTO THETA — OSO-454, drizzle/0087 says why
 * it is not a `group_invite_links` row. It brings a person onto the platform
 * and RECOMMENDS `groupIds` (groups the creator is in; changeable since 0176);
 * it grants no membership. The token is derived from the id
 * (`personalInviteLinkTokenFor`), so deactivating is `revokedAt`, not a delete.
 * Who came in through it is `users.inviteLinkId`.
 */
export const personalInviteLinks = pgTable(
  "personal_invite_links",
  {
    id: publicPk("personal_invite_links"),
    createdById: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The creator's own note ("til mor"); never shown to anybody else. */
    label: text(),
    /**
     * What the person opening the link reads (drizzle/0176), unlike `label`.
     * Null for none; the holder reads it through
     * `app_personal_invite_link_message_by_token_hash`, never the table.
     */
    message: text(),
    groupIds: bigint({ mode: "number" }).array().notNull().default(sql`'{}'`),
    /**
     * Whether an activation through this link tells its creator (drizzle/0127,
     * OSO-1271). On by default; the creator switches it off per link.
     */
    notifySignups: boolean().notNull().default(true),
    tokenHash: text().notNull(),
    revokedAt: ts(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("personal_invite_links_token_hash_key").on(t.tokenHash),
    // A bare `DESC` in the SQL, which means NULLS FIRST — see README.
    index("personal_invite_links_created_by_id_idx").on(
      t.createdById,
      t.createdAt.desc().nullsFirst(),
    ),
  ],
);

/**
 * One logged-in browser or app install.
 *
 * The raw token never touches the database: the cookie holds a random secret,
 * the row holds hashToken(secret), an HMAC under the key ring. A database leak therefore
 * does not hand over live sessions.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: publicPk("sessions"),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text().notNull(),
    userAgent: text(),
    ipAddress: text(),
    lastSeenAt: ts(),
    expiresAt: ts().notNull(),
    revokedAt: ts(),
    /**
     * When this session last passed a second factor (sign-in, step-up,
     * enrolment), OSO-2223. NULL on an account with two-step is a PENDING
     * session (`src/auth/plugin.ts`).
     */
    twoStepAt: ts(),
    /**
     * When this session last gave the account's proof (password or mailed
     * code) to turn two-step on (drizzle/0208). Within 15 minutes of it, or
     * of signing in, the setup asks no proof again. Written only by an
     * accepted proof on the setup routes.
     */
    setupProvenAt: ts(),
    /**
     * Minted for the app (its token went out in the body): the staff gate's
     * 30 days rather than the web's 7, whichever carrier sends it (OSO-2223).
     */
    appSession: boolean().notNull().default(false),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("sessions_token_hash_key").on(t.tokenHash),
    index("sessions_user_id_idx").on(t.userId),
    index("sessions_expires_at_idx").on(t.expiresAt),
  ],
);

/** A single-use emailed token: activation, password reset, email change, login. */
export const emailTokens = pgTable(
  "email_tokens",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The address the token was sent to (an email change targets the new one). */
    email: text().notNull(),
    tokenHash: text().notNull(),
    scope: emailTokenScope().notNull(),
    /** `hashToken()` of the 6-digit code a 'login' mail carries. Not unique. */
    codeHash: text(),
    /** Wrong codes tried against this row. Five spend it; see drizzle/0070. */
    failedAttempts: integer().notNull().default(0),
    /** Where an event sign-up's 'login' link lands once redeemed — a same-site path, or null (OSO-785). */
    redirect: text(),
    /**
     * An event sign-up from the anonymous form waiting on this mail (OSO-785):
     * redeeming the token (`POST /event-signups/redeem`, a 'signup' or a
     * 'login' one) answers the event `going` (`interested` when full). NULL
     * for every other token.
     */
    eventId: fk().references((): AnyPgColumn => events.id, { onDelete: "cascade" }),
    /**
     * With `eventId`: the sign-up group the form's box NAMED — joined at the
     * click only if it is still the event's sign-up group. NULL = no join.
     */
    joinGroupId: fk().references((): AnyPgColumn => groups.id, { onDelete: "set null" }),
    /**
     * With a 'signup' `eventId`: the name the form was given, written to the
     * account only at the click — whoever typed it is not proved to own the
     * address until then. On a 'name_undo' token (drizzle/0200): the shown
     * name before the change, which the undo puts back.
     */
    firstName: text(),
    lastName: text(),
    /**
     * With an `eventId` on an invite-only event: the note for the attendance
     * request the click makes when the address is not on the list (drizzle/0124).
     */
    eventNote: text(),
    /**
     * A 'name_undo' token (drizzle/0201): `users.name_changes_left` before the
     * change. The undo gives the change back, never beyond this. NULL for
     * every other token.
     */
    prevNameChangesLeft: smallint(),
    confirmedAt: ts(),
    expiresAt: ts().notNull(),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("email_tokens_token_hash_key").on(t.tokenHash),
    index("email_tokens_user_id_scope_idx").on(t.userId, t.scope),
    index("email_tokens_event_id_idx").on(t.eventId).where(sql`${t.eventId} IS NOT NULL`),
  ],
);

/**
 * OPEN SIGN-UP'S PENDING REQUESTS (`/login/opret-konto` without an invitation,
 * 2026-11-27). What the form was given, held until the 6-digit code mailed to
 * the address is typed back (`POST /signup-requests/redeem-code`). NO ACCOUNT
 * IS MADE AT THE SUBMIT: the address is not proven until then, and the submit
 * answers every address alike. The code then makes the account with the
 * password the form was given, or signs an existing one in.
 *
 * Login codes' rules (OSO-866), as `group_creation_requests`: hashed, alive
 * until `code_expires_at` (15 minutes), only the address's newest request
 * takes one, five wrong guesses spend it, and `failed_attempts` summed over
 * the address's last day is the per-address cap. `confirmed_at` is "spent or
 * superseded"; a superseded row is kept so its wrong guesses still count.
 *
 * `password_hash` is argon2id, as `users.password_hash`. The nightly purge
 * deletes a row once `expires_at` (a day) passes, spent or not. No RLS
 * (drizzle/0163): only the backend reads it, and no viewer ever owns a row.
 */
export const signupRequests = pgTable(
  "signup_requests",
  {
    id: pk(),
    firstName: text().notNull(),
    lastName: text().notNull(),
    /** Lowercased, as the address is looked up. */
    email: text().notNull(),
    passwordHash: text().notNull(),
    /**
     * `hashToken()` of the key the 202 handed to the browser that sent the
     * form. The code is spent only with it: the inbox proves the address, the
     * key proves it is the same person who chose the password.
     */
    requestTokenHash: text().notNull(),
    codeHash: text(),
    codeExpiresAt: ts(),
    failedAttempts: integer().notNull().default(0),
    expiresAt: ts().notNull(),
    confirmedAt: ts(),
    ...createdAtOnly,
  },
  (t) => [
    index("signup_requests_email_idx").on(t.email, t.createdAt),
    index("signup_requests_expires_at_idx").on(t.expiresAt),
  ],
);

/**
 * Theta's own per-user data. Was `theta_user_profiles`.
 *
 * Kept as its own table rather than folded into `users`: `users` is the
 * authentication record and is read on every request, this is display data
 * read when a profile is rendered.
 */
export const userProfiles = pgTable(
  "user_profiles",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bioText: text(),
    coverImageId: fk().references(() => uploads.id, { onDelete: "set null" }),

    /** MitID identity verification (see lib/theta/mitid). */
    verifiedAt: ts(),
    /**
     * HMAC of the MitID token's `sub` claim (routes/v1/registrations.ts) —
     * one stable code per verified identity, so the same person cannot verify
     * two accounts. Despite the column name, no CPR number is ever received,
     * hashed or stored.
     */
    mitidCprHash: text(),
    mitidUuid: text(),

    /** Typed Danish location token, e.g. "region:1081", "kommune:0851". */
    baseLocation: text(),

    /** The profile's links (OSO-1290), in the person's order. Why jsonb and not a table: drizzle/0128. */
    links: jsonb().$type<ProfileLinkRow[]>().notNull().default(sql`'[]'::jsonb`),

    /**
     * "Hvem kan skrive til dig" as two levels (OSO-1341, drizzle/0130): `true`
     * is anything but Alle. Kept in step with `whoCanMessage` by a trigger
     * (drizzle/0229) for the previous build and installed apps; read nothing
     * new from it.
     */
    dmSharedGroupsOnly: boolean().notNull().default(false),
    /** "Hvem kan skrive til dig", three levels (Kontakter R13, drizzle/0229). */
    whoCanMessage: text().$type<WhoCanMessage>().notNull().default("everyone"),

    ...timestamps,
  },
  (t) => [
    // Media authorization: a profile cover is PUBLIC tier, but only once we
    // know the upload IS one. See drizzle/0009.
    index("user_profiles_cover_image_id_idx")
      .on(t.coverImageId)
      .where(sql`${t.coverImageId} IS NOT NULL`),
    uniqueIndex("user_profiles_user_id_key").on(t.userId),
    // One verified identity may back only one account.
    uniqueIndex("user_profiles_mitid_cpr_hash_key")
      .on(t.mitidCprHash)
      .where(sql`${t.mitidCprHash} IS NOT NULL`),
    check("user_profiles_who_can_message_known", sql`${t.whoCanMessage} IN ('everyone', 'contacts_and_groups', 'contacts')`),
    check(
      "user_profiles_base_location_format",
      sql`${t.baseLocation} IS NULL OR ${t.baseLocation} ~ '^(land|region|kommune|postnummer):[a-z0-9]+$'`,
    ),
  ],
);

/**
 * "Frequently used" emoji for the reaction picker. Was
 * `theta_user_emoji_frequencies`: an aggregate per (user, emoji), not a log.
 * Written by both reaction paths (post reactions and DM reactions).
 */
export const userEmojiFrequencies = pgTable(
  "user_emoji_frequencies",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emoji: text().notNull(),
    /**
     * Snapshot of a custom emoji's image, so display never re-resolves it.
     * The third of the three copies the port decided against — see `reactions`
     * in db/schema/posts.ts, which carries the record, and OSO-469, which holds
     * the open decision. OSO-469's own text names two tables and misses this
     * one.
     */
    customEmojiUrl: text(),
    count: integer().notNull().default(0),
    lastUsedAt: ts().notNull().default(sql`now()`),
  },
  (t) => [
    uniqueIndex("user_emoji_frequencies_user_id_emoji_key").on(
      t.userId,
      t.emoji,
    ),
    index("user_emoji_frequencies_user_id_count_idx").on(
      t.userId,
      t.count.desc(),
    ),
  ],
);

/**
 * Web-push (VAPID) subscription. Was `theta_push_subscriptions`.
 * `error_count`/`first_error_at`/`last_error_at` drive expiry of dead endpoints.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text().notNull(),
    p256dhKey: text().notNull(),
    authKey: text().notNull(),
    userAgent: text(),
    errorCount: integer().notNull().default(0),
    firstErrorAt: ts(),
    lastErrorAt: ts(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_key").on(t.endpoint),
    index("push_subscriptions_user_id_idx").on(t.userId),
  ],
);

/** Expo (React Native) push token. Was `theta_expo_push_subscriptions`. */
export const expoPushSubscriptions = pgTable(
  "expo_push_subscriptions",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expoToken: text().notNull(),
    platform: pushPlatform(),
    /**
     * What the installed build can draw beyond a plain push, as it said when
     * it registered (OSO-1028): `activity-push` = faces and covers on Android.
     * Empty for every build from before it said.
     */
    capabilities: text().array().notNull().default(sql`'{}'`),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("expo_push_subscriptions_expo_token_key").on(t.expoToken),
    index("expo_push_subscriptions_user_id_idx").on(t.userId),
  ],
);

/**
 * A feedback-widget submission. Was `theta_feedbacks`. Admin-only surface.
 * `image_urls` was a JSON string in a text column; it is jsonb here.
 */
export const feedbacks = pgTable(
  "feedbacks",
  {
    id: publicPk("feedbacks"),
    userId: fk().references(() => users.id, { onDelete: "set null" }),
    message: text(),
    /**
     * THE ATTACHMENTS ARE UPLOAD ROWS NOW — spec §2.13 #124, and DS5
     * `voice_url` / `image_urls` are bare TEXT with no foreign key: the
     * client built the string from an upload response and the row kept a
     * copy. Nothing then connected the file to the record, so the orphan
     * reaper (`uploadsRepo.isReferenced`, which does not name this table)
     * would delete a file the admin triage screen still links to. That is
     * DS5, and a `text` column cannot fix it — only a reference can.
     *
     * `voiceUploadId` has NO `onDelete` clause on purpose. `NO ACTION` means
     * deleting a referenced upload is REFUSED by the database rather than
     * silently nulling the memo out of a submission somebody is triaging.
     * An invariant a screen relies on is a constraint, not a convention.
     * Images ride `feedbackUploads` below for the same guarantee, because an
     * array of ids cannot carry a foreign key at all.
     *
     * The two legacy columns stay until §4.1 Step 4 deletes `/theta/*`:
     * `src/routes/admin-feedback.ts` renders them behind a live screen, so
     * `POST /api/v1/feedback` writes BOTH the reference and the resolved
     * URL. The reference is the record; the URL is a bridge with a deletion
     * date.
     */
    voiceUploadId: bigint({ mode: "number" }).references(
      (): AnyPgColumn => uploads.id,
    ),
    voiceUrl: text(),
    imageUrls: text().array(),
    transcript: text(),
    transcribedAt: ts(),
    status: feedbackStatus().notNull().default("open"),
    /** First close (solved/ignored); NULL while open. Purged 180 days after (drizzle/0065). */
    closedAt: ts(),
    linearIssueIdentifier: text(),
    linearIssueUrl: text(),
    /**
     * THE CLAIM ON THE LINEAR CREATE — drizzle/0022
     * "One issue per feedback" used to be a read-then-write inside the
     * route, which two simultaneous taps carrying two `Idempotency-Key`s
     * walked straight through: two issues in Linear, one of them recorded
     * nowhere. These two columns are what a request CLAIMS before it calls
     * Linear, so the decision is serialised without holding a transaction
     * open across a 30-second network call.
     *
     * `claimed_at NOT NULL` with `linear_issue_url NULL` means a create is
     * in flight — or died before it could be recorded, which is the one
     * window this side cannot close and the only place it is visible.
     * The migration argues both at length.
     */
    linearIssueClaimedAt: ts(),
    linearIssueClaimedBy: fk().references((): AnyPgColumn => users.id, {
      onDelete: "set null",
    }),
    replySubject: text(),
    replyBody: text(),
    repliedAt: ts(),
    /** "iOS 26.0 · app 1.4.2" — only when the member ticked to send it (OSO-794). */
    clientInfo: text(),
    /** When the operator's morning mail covered it (drizzle/0181); NULL until then. */
    operatorAlertedAt: ts(),
    repliedById: fk().references((): AnyPgColumn => users.id, {
      onDelete: "set null",
    }),
    /**
     * When the Linear sync saw this row's issue COMPLETED and moved it to
     * `solved` (drizzle/0132). It opens the "Fikset – mangler svar" queue:
     * solved, fixed, no reply since `fixed_at`, not dismissed.
     */
    fixedAt: ts(),
    /** An admin decided the fix needs no reply ("Intet svar nødvendigt"). */
    fixReplyDismissedAt: ts(),
    ...timestamps,
  },
  (t) => [
    index("feedbacks_created_at_idx").on(t.createdAt.desc()),
    index("feedbacks_status_idx").on(t.status),
    index("feedbacks_closed_at_idx")
      .on(t.closedAt)
      .where(sql`${t.closedAt} IS NOT NULL`),
    index("feedbacks_user_id_idx").on(t.userId),
  ],
);

/**
 * EVERY REPLY SENT TO A FEEDBACK'S AUTHOR, in order (drizzle/0132).
 *
 * `feedbacks.reply_*` holds only the latest and is still written, for the
 * wire's `replySubject`/`replyBody`/`repliedAt`; this is the log. Admin-only
 * under RLS, like `feedbacks` triage. `linear_comment_id` is set once the
 * reply has been posted as a comment on the row's Linear issue — NULL means
 * "not yet", and is what the next push picks up (a reply sent before the
 * issue existed is carried over when it does).
 */
export const feedbackReplies = pgTable(
  "feedback_replies",
  {
    id: publicPk("feedback_replies"),
    feedbackId: fk()
      .notNull()
      .references((): AnyPgColumn => feedbacks.id, { onDelete: "cascade" }),
    subject: text().notNull(),
    body: text().notNull(),
    repliedById: fk().references((): AnyPgColumn => users.id, {
      onDelete: "set null",
    }),
    linearCommentId: text(),
    ...createdAtOnly,
  },
  (t) => [index("feedback_replies_feedback_id_idx").on(t.feedbackId, t.createdAt)],
);

/**
 * A feedback submission's images, one row per attached file.
 *
 * A JOIN TABLE AND NOT A `bigint[]` COLUMN, for the reason DS5 exists: an
 * array cannot carry a foreign key, so an array of upload ids would be the
 * same unenforced reference `image_urls` already was, written in a different
 * notation. Here `upload_id` has no `ON DELETE` clause — `NO ACTION` — so the
 * orphan reaper cannot delete a file this submission points at.
 *
 * `position` preserves the order the reporter attached them in; the composite
 * primary key is what stops the same file being attached twice.
 */
export const feedbackUploads = pgTable(
  "feedback_uploads",
  {
    feedbackId: bigint({ mode: "number" }).notNull(),
    uploadId: bigint({ mode: "number" }).notNull(),
    position: integer().notNull().default(0),
    ...createdAtOnly,
  },
  // The keys are spelled out with their names rather than declared inline with
  // `.references()`, because this table was created by hand-written SQL and so
  // carries Postgres' default constraint names, not drizzle-kit's. See README,
  // "Migrations are hand-written".
  (t) => [
    primaryKey({
      name: "feedback_uploads_pkey",
      columns: [t.feedbackId, t.uploadId],
    }),
    foreignKey({
      name: "feedback_uploads_feedback_id_fkey",
      columns: [t.feedbackId],
      foreignColumns: [feedbacks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "feedback_uploads_upload_id_fkey",
      columns: [t.uploadId],
      foreignColumns: [uploads.id],
    }),
    index("feedback_uploads_feedback_id_position_idx").on(
      t.feedbackId,
      t.position,
    ),
  ],
);
