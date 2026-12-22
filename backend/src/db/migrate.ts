import { runMigrations } from "./migrator.ts";
import { adminClient } from "./client.ts";

/**
 * Applies every pending migration as the ADMIN role (table owner, BYPASSRLS).
 * Run with: pnpm db:migrate. `runMigrations` is drizzle's migrator plus
 * migrations that run outside a transaction (`*.no-tx.sql`).
 */
const { sql } = adminClient();

try {
  const { applied } = await runMigrations(sql);
  console.log(`migrations applied (${applied.length} new)`);
} finally {
  await sql.end();
}
