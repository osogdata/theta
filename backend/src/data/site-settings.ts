import { siteSettings } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

export { SEARCH_PROVIDERS } from "../db/schema/site-settings.ts";
const fields = { searchProvider: siteSettings.searchProvider };

export async function read(ctx: DataContext) {
  const [settings] = await ctx.tx.select(fields).from(siteSettings);
  if (!settings) throw new Error("Missing site settings");
  return settings;
}

export async function setSearchProvider(ctx: DataContext, searchProvider: typeof siteSettings.$inferSelect.searchProvider) {
  const [saved] = await ctx.tx.update(siteSettings).set({ searchProvider }).returning(fields);
  if (!saved) throw new Error("Site settings not updated");
  return saved;
}
