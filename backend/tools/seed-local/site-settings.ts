import type { Sql } from "postgres";

/** Test and local resets only: recreate 0233's singleton or undo a test's changes. */
export async function seedSiteSettings(admin: Sql): Promise<void> {
  await admin`INSERT INTO site_settings DEFAULT VALUES
    ON CONFLICT (singleton) DO UPDATE SET search_provider = DEFAULT`;
}
