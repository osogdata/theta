import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { fk, nowDefault, pk, ts } from "./_shared.ts";
import { users } from "./users.ts";

/**
 * A SUSPENSION OR A BAN, AS STAFF MADE IT (drizzle/0183). `users.suspended_till`
 * is what every check reads; this is the record behind it: who, until when,
 * why, and who lifted it. A 'ban' runs to 9999-12-31 and blocks the person's
 * verified identity (`bannedIdentities`). The row outlives the account.
 */
export const accountSuspensions = pgTable(
  "account_suspensions",
  {
    id: pk(),
    userId: fk().references(() => users.id, { onDelete: "set null" }),
    kind: text().$type<"suspension" | "ban">().notNull(),
    suspendedTill: ts().notNull(),
    reason: text().notNull(),
    createdById: fk().references(() => users.id, { onDelete: "set null" }),
    createdAt: ts().notNull().default(nowDefault),
    liftedAt: ts(),
    liftedById: fk().references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    index("account_suspensions_user_id_idx").on(t.userId),
    check("account_suspensions_kind_check", sql`${t.kind} IN ('suspension', 'ban')`),
  ],
);

/**
 * THE IDENTITY HASHES OF A BANNED PERSON (drizzle/0183), copied when the ban is
 * made so that deleting the account, which clears them on the profile, does
 * not free the person to verify a new one. Hashes only. Read through
 * `app_identity_banned` by the person verifying.
 */
export const bannedIdentities = pgTable(
  "banned_identities",
  {
    id: pk(),
    suspensionId: bigint({ mode: "number" })
      .notNull()
      .references(() => accountSuspensions.id, { onDelete: "cascade" }),
    source: text().$type<"mitid" | "theta">().notNull(),
    identityHash: text().notNull(),
    createdAt: ts().notNull().default(nowDefault),
  },
  (t) => [
    uniqueIndex("banned_identities_source_hash_key").on(t.source, t.identityHash),
    index("banned_identities_suspension_id_idx").on(t.suspensionId),
    check("banned_identities_source_check", sql`${t.source} IN ('mitid', 'theta')`),
  ],
);
