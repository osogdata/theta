import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import { fk, nowDefault, publicPk, ts } from "./_shared.ts";
import { users } from "./users.ts";

/**
 * KONTAKTER (OSO-2339, drizzle/0213): a private, mutual contact list.
 *
 * ONE ROW PER PAIR, in canonical order (`user_a_id < user_b_id`), so "are
 * these two contacts" is one primary-key probe and removing it removes it for
 * both. Only the two people in it can read it (RLS); nobody else's response
 * ever says who your contacts are. `source` is how it came about: somebody's
 * personal link (`link`) or an accepted request (`request`). Both sides
 * cascade with their account and nothing is carried across a re-signup (D13).
 */
export const contacts = pgTable(
  "contacts",
  {
    userAId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userBId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    source: text().notNull(),
    createdAt: ts().notNull().default(nowDefault),
  },
  (t) => [
    primaryKey({ name: "contacts_pkey", columns: [t.userAId, t.userBId] }),
    index("contacts_user_b_id_idx").on(t.userBId),
    check("contacts_ordered", sql`${t.userAId} < ${t.userBId}`),
    check("contacts_source_known", sql`${t.source} IN ('link', 'request')`),
  ],
);

/**
 * "TILFØJ SOM KONTAKT" (D6): ONE ROW PER DIRECTED PAIR, reused rather than
 * appended to. Its state is in its stamps:
 *
 *   pending    neither stamp
 *   declined   `declined_at`: SILENT, the sender keeps seeing it as sent, and
 *              a new attempt within 30 days of it changes nothing
 *   withdrawn  `withdrawn_at`: the sender took it back
 *
 * One row per pair is what bounds it: a send, withdraw, send loop rewrites the
 * same row and cannot fill the table or keep notifying (`createdAt` is when
 * the recipient was last told). Accepting, or becoming contacts any other way,
 * deletes the pair's rows.
 */
export const contactRequests = pgTable(
  "contact_requests",
  {
    id: publicPk("contact_requests"),
    fromUserId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    toUserId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: ts().notNull().default(nowDefault),
    declinedAt: ts(),
    withdrawnAt: ts(),
  },
  (t) => [
    uniqueIndex("contact_requests_from_user_id_to_user_id_key").on(t.fromUserId, t.toUserId),
    index("contact_requests_to_user_id_idx").on(t.toUserId),
    check("contact_requests_not_self", sql`${t.fromUserId} <> ${t.toUserId}`),
  ],
);
