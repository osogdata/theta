import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text } from "drizzle-orm/pg-core";

export const SEARCH_PROVIDERS = ["legacy", "shadow", "corpus"] as const;

export const siteSettings = pgTable("site_settings", {
  singleton: boolean().primaryKey().default(true),
  searchProvider: text({ enum: SEARCH_PROVIDERS }).notNull().default("legacy"),
}, (t) => [
  check("site_settings_singleton", sql`${t.singleton}`),
  check("site_settings_provider", sql`${t.searchProvider} IN ('legacy', 'shadow', 'corpus')`),
]);
