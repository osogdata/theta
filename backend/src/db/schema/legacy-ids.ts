import { bigint, pgTable, primaryKey, text, unique } from "drizzle-orm/pg-core";

/**
 * OLD ID -> NEW ID, for every row that existed when drizzle/0076 rewrote the
 * keys to random fifteen-digit numbers (OSO-883). `entity` is the table name.
 *
 * What still carries an old id — a link in sent mail, a post shared on
 * social media, a push already on a phone — resolves through here (the
 * `/legacy-ids` route, and next-app's redirects). Nothing created after the
 * migration has a row, so an old-style number can only ever reach a
 * pre-cutover row and the table re-opens no enumeration of new content.
 * Written once, by that migration; never again.
 */
export const legacyIds = pgTable(
  "legacy_ids",
  {
    entity: text().notNull(),
    oldId: bigint({ mode: "number" }).notNull(),
    newId: bigint({ mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ name: "legacy_ids_pkey", columns: [t.entity, t.oldId] }),
    unique("legacy_ids_new_key").on(t.entity, t.newId),
  ],
);
