import { sql } from "drizzle-orm";
import { check, customType, foreignKey, index, integer, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import { fk, ts } from "./_shared.ts";

const vector = customType<{ data: string }>({ dataType: () => "tsvector" });
const identity = () => ({ kind: text().notNull(), sourceId: fk().notNull() });

export const searchDocuments = pgTable("search_documents", {
  ...identity(), title: text().notNull(), body: text().notNull(), words: vector().notNull(),
  sortAt: ts().notNull(), version: integer().notNull(),
}, (t) => [
  primaryKey({ columns: [t.kind, t.sourceId] }),
  index("search_words_idx").using("gin", t.words),
  // The trigram index needs the extension, absent in the schema-only database.
]);

export const searchDocumentGroups = pgTable("search_document_groups", {
  ...identity(), groupId: fk(),
}, (t) => [
  foreignKey({ name: "search_scope_document_fk", columns: [t.kind, t.sourceId],
    foreignColumns: [searchDocuments.kind, searchDocuments.sourceId] }).onDelete("cascade"),
  check("search_scope_kind", sql`(${t.kind} = 'user' AND ${t.groupId} IS NULL) OR ${t.kind} = 'event' OR (${t.kind} IN ('group','post','comment') AND ${t.groupId} IS NOT NULL)`),
  uniqueIndex("search_scope_idx").on(t.kind, t.sourceId, t.groupId),
  uniqueIndex("search_global_idx").on(t.kind, t.sourceId).where(sql`${t.groupId} IS NULL`),
  index("search_by_group_idx").on(t.groupId, t.kind, t.sourceId),
]);

export const searchCheckpoints = pgTable("search_checkpoints", {
  kind: text().notNull(), version: integer().notNull(), high: fk().notNull(), lastId: fk().notNull(),
}, (t) => [primaryKey({ columns: [t.kind, t.version] })]);
