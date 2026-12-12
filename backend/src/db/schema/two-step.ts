import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAtOnly, pk, publicPk, ts } from "./_shared.ts";
import { sessions, users } from "./users.ts";

/**
 * TOTRINSBEKRÆFTELSE (OSO-2222, spec
 * theta-internal/plans/superpowers/specs/2026-12-09-totrinsbekraeftelse-design.md).
 * drizzle/0203 creates these, with RLS; `sessions.two_step_at` is in users.ts.
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * A second factor: an authenticator app (`totp`) or a passkey (`passkey`, the
 * columns are here, the WebAuthn code comes with OSO-2224). An account HAS
 * two-step while it has at least one ACTIVE row (`app_has_two_step`). One `totp` per
 * account.
 *
 * `secret_ciphertext` is a data key wrapped by the DM key provider
 * (`modules/two-step/totp.ts`): its first 20 bytes are the RFC 6238 secret.
 * `last_used_step` is the newest 30-second step a code was accepted for, so the
 * same code (or an older one) is refused (replay).
 */
export const twoStepFactors = pgTable(
  "two_step_factors",
  {
    id: publicPk("two_step_factors"),
    userId: bigint({ mode: "number" }).notNull(),
    /** `passkey` | `totp`. */
    kind: text().notNull(),
    name: text().notNull(),
    ...createdAtOnly,
    lastUsedAt: ts(),
    credentialId: bytea(),
    publicKey: bytea(),
    signCount: bigint({ mode: "number" }),
    transports: text().array(),
    secretCiphertext: text(),
    lastUsedStep: bigint({ mode: "number" }),
    /**
     * drizzle/0205: set, the factor is the FIRST one, WAITING for
     * `POST /me/two-step/activate` from this session; it counts for nothing
     * until then. NULL = active.
     */
    setupSessionId: bigint({ mode: "number" }),
  },
  (t) => [
    foreignKey({
      name: "two_step_factors_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "two_step_factors_setup_session_id_sessions_id_fk",
      columns: [t.setupSessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
    index("two_step_factors_user_id_idx").on(t.userId),
    index("two_step_factors_setup_session_id_idx")
      .on(t.setupSessionId)
      .where(sql`${t.setupSessionId} IS NOT NULL`),
    uniqueIndex("two_step_factors_one_totp_key").on(t.userId).where(sql`${t.kind} = 'totp'`),
    uniqueIndex("two_step_factors_credential_id_key").on(t.credentialId),
    check(
      "two_step_factors_shape",
      sql`(${t.kind} = 'totp' AND ${t.secretCiphertext} IS NOT NULL)
       OR (${t.kind} = 'passkey' AND ${t.credentialId} IS NOT NULL AND ${t.publicKey} IS NOT NULL)`,
    ),
  ],
);

/** Ten one-time codes per account, stored as `hashToken`. Not a factor. */
export const twoStepRecoveryCodes = pgTable(
  "two_step_recovery_codes",
  {
    id: pk(),
    userId: bigint({ mode: "number" }).notNull(),
    codeHash: text().notNull(),
    usedAt: ts(),
    ...createdAtOnly,
  },
  (t) => [
    foreignKey({
      name: "two_step_recovery_codes_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    index("two_step_recovery_codes_user_id_idx").on(t.userId),
  ],
);

/** WebAuthn challenges, single use, 5 minutes. Used from OSO-2224 on. */
export const twoStepChallenges = pgTable(
  "two_step_challenges",
  {
    id: pk(),
    challenge: text().notNull(),
    purpose: text().notNull(),
    userId: bigint({ mode: "number" }),
    sessionId: bigint({ mode: "number" }),
    expiresAt: ts().notNull(),
    ...createdAtOnly,
  },
  (t) => [
    foreignKey({
      name: "two_step_challenges_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "two_step_challenges_session_id_sessions_id_fk",
      columns: [t.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
    uniqueIndex("two_step_challenges_challenge_key").on(t.challenge),
    index("two_step_challenges_expires_at_idx").on(t.expiresAt),
  ],
);

/**
 * D8's counter: wrong authenticator and recovery codes, one row per account.
 * The window opens at the first wrong code and lasts 24 hours; the row is
 * locked before a code is checked (`modules/two-step/failures.ts`).
 */
export const twoStepFailures = pgTable(
  "two_step_failures",
  {
    userId: bigint({ mode: "number" }).primaryKey(),
    windowStartedAt: ts().notNull(),
    failures: integer().notNull(),
  },
  (t) => [
    foreignKey({
      name: "two_step_failures_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
  ],
);

/**
 * D10: two-step changes and step-up staff actions, kept a year. `user_id` is
 * whose account, `actor_id` who did it (the same person, or an admin). Both
 * go NULL when the account is deleted (`app_delete_account` deletes the
 * row), so the record of a deletion outlives it; `detail.userId` keeps the
 * id. `session_id` has no foreign key: sessions are purged sooner than this.
 */
export const securityEvents = pgTable(
  "security_events",
  {
    id: pk(),
    userId: bigint({ mode: "number" }),
    actorId: bigint({ mode: "number" }),
    sessionId: bigint({ mode: "number" }),
    kind: text().notNull(),
    detail: jsonb().notNull().default(sql`'{}'::jsonb`),
    ...createdAtOnly,
  },
  (t) => [
    foreignKey({
      name: "security_events_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("set null"),
    foreignKey({
      name: "security_events_actor_id_users_id_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    }).onDelete("set null"),
    index("security_events_user_id_created_at_idx").on(t.userId, t.createdAt),
    index("security_events_created_at_idx").on(t.createdAt),
  ],
);
