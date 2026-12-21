import { sql } from "drizzle-orm";
import { check, customType, index, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { fk, ts } from "./_shared.ts";

const vector = customType<{ data: string }>({ dataType: () => "tsvector" });

export const searchDocuments = pgTable("search_documents", {
  kind: text().notNull(), sourceId: fk().notNull(), groupIds: fk().array(),
  title: text().notNull(), body: text().notNull(), words: vector().notNull(),
  sortAt: ts().notNull(), version: integer().notNull(),
}, (t) => [
  primaryKey({ columns: [t.kind, t.sourceId] }),
  check("search_scope_kind", sql`CASE WHEN ${t.groupIds} IS NULL THEN ${t.kind} IN ('user','event')
    ELSE array_ndims(${t.groupIds}) = 1 AND cardinality(${t.groupIds}) > 0
      AND array_position(${t.groupIds}, NULL) IS NULL AND CASE ${t.kind}
        WHEN 'group' THEN ${t.groupIds} = ARRAY[${t.sourceId}]
        WHEN 'event' THEN true
        ELSE ${t.kind} IN ('post','comment') AND cardinality(${t.groupIds}) = 1 END END`),
  index("search_scope_words_idx").using("gin", t.groupIds, t.words),
  // The trigram index needs the extension, absent in the schema-only database.
]);

export const searchCheckpoints = pgTable("search_checkpoints", {
  kind: text().notNull(), version: integer().notNull(), high: fk().notNull(), lastId: fk().notNull(),
}, (t) => [primaryKey({ columns: [t.kind, t.version] })]);
