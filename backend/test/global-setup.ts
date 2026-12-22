import postgres from "postgres";
import { runMigrations } from "../src/db/migrator.ts";

/**
 * Create the throwaway database, migrate it, and drop it afterwards.
 *
 * Runs once per `vitest` invocation, in the main process, before any worker
 * starts. The database name is fixed by vitest.config.ts (which runs in this
 * same process) and handed to the workers through `test.env`.
 *
 * DROP ... WITH (FORCE) on both ends: a previous crashed run may have left the
 * database behind with an idle connection still attached, and a test suite
 * that cannot start because of last week's crash is a test suite people stop
 * running.
 */
const maintenanceUrl =
  process.env.TEST_PG_MAINTENANCE_URL ??
  "postgres://theta:theta@127.0.0.1:5432/postgres";
const database = process.env.THETA_TEST_DB ?? "theta_test";
const appUser = process.env.TEST_PG_APP_USER ?? "theta_app";
const appPassword = process.env.TEST_PG_APP_PASSWORD ?? "theta_app";

function assertDisposableName(name: string): void {
  // A guardrail, not a formality: this file issues DROP DATABASE, and the same
  // host carries `discourse_development` (the live dev Discourse) and
  // `theta_stage` (the shared dev/stage database).
  if (!/^theta_test_[a-z0-9_]+$/.test(name)) {
    throw new Error(
      `Refusing to create/drop ${JSON.stringify(name)}: the test database name ` +
        "must match /^theta_test_[a-z0-9_]+$/.",
    );
  }
}

export async function setup(): Promise<void> {
  assertDisposableName(database);

  const maintenance = postgres(maintenanceUrl, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await maintenance.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await maintenance.unsafe(`CREATE DATABASE "${database}"`);
    // The unprivileged role is created by migration 0001, but it is a CLUSTER
    // object and may already exist from an earlier run; either way it needs
    // CONNECT on this brand-new database.
    await maintenance.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${appUser}') THEN
          CREATE ROLE ${appUser} LOGIN PASSWORD '${appPassword}';
        END IF;
      END $$;
    `);
    await maintenance.unsafe(`GRANT CONNECT ON DATABASE "${database}" TO ${appUser}`);
  } finally {
    await maintenance.end();
  }

  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (vitest.config.ts sets it)");

  const admin = postgres(adminUrl, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await runMigrations(admin);
  } finally {
    await admin.end();
  }
}

export async function teardown(): Promise<void> {
  assertDisposableName(database);
  const maintenance = postgres(maintenanceUrl, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await maintenance.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
}
