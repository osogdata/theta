import { defineConfig } from "vitest/config";

/**
 * Tests run against a REAL, THROWAWAY Postgres database — created before the
 * run, migrated, and dropped after. Not a mock, not a shared dev database.
 *
 * That is not thoroughness for its own sake: half of what this service relies
 * on lives IN Postgres. Row-level security, the `groups_enforce_depth` and
 * `posts_enforce_container` triggers, the CHECK constraints, the enum labels
 * and the partial indexes are all invisible to a mocked query layer, and the
 * bug class this whole design exists to prevent (PR #107) is precisely a read
 * path that behaved differently against the real policies.
 *
 * The database name carries the pid so several agents can run the suite on the
 * same host at once without colliding — and so a crashed run leaves a
 * droppable artefact rather than corrupting anything shared. It NEVER touches
 * `discourse_development` or `theta_stage`.
 */
const host = process.env.TEST_PG_HOST ?? "127.0.0.1";
const port = process.env.TEST_PG_PORT ?? "5432";
const adminUser = process.env.TEST_PG_ADMIN_USER ?? "theta";
const adminPassword = process.env.TEST_PG_ADMIN_PASSWORD ?? "theta";
const appUser = process.env.TEST_PG_APP_USER ?? "theta_app";
const appPassword = process.env.TEST_PG_APP_PASSWORD ?? "theta_app";

const database =
  process.env.THETA_TEST_DB ?? `theta_test_${process.pid}`;
// globalSetup runs in this same process and must target the same database.
process.env.THETA_TEST_DB = database;
process.env.TEST_PG_MAINTENANCE_URL = `postgres://${adminUser}:${adminPassword}@${host}:${port}/postgres`;

const adminUrl = `postgres://${adminUser}:${adminPassword}@${host}:${port}/${database}`;
const appUrl = `postgres://${appUser}:${appPassword}@${host}:${port}/${database}`;

// `test.env` below reaches the WORKERS. globalSetup runs in THIS process and
// does not see it, so the same values are exported here as well.
process.env.DATABASE_ADMIN_URL = adminUrl;
process.env.DATABASE_URL = appUrl;

export default defineConfig({
  test: {
    globals: false,
    globalSetup: ["./test/global-setup.ts"],
    // Runs once per test FILE, before that file's own hooks: it empties the
    // database so no file inherits another's rows. See test/setup-file.ts.
    setupFiles: ["./test/setup-file.ts"],
    // One fork: the suite shares one database, and this host runs several
    // agents at once. Parallel workers would fight over the same rows and
    // triple the memory for no wall-clock gain on a suite this size.
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: appUrl,
      // THE READ-REPLICA PATH, ON FOR THE WHOLE SUITE: every GET's handler
      // body runs on a pool that refuses writes (src/db/client.ts `readDb`,
      // default_transaction_read_only), so each GET that writes proves the
      // fallback to the primary works. Same database: no lag to model.
      DATABASE_READ_URL: appUrl,
      DATABASE_ADMIN_URL: adminUrl,
      THETA_MASTER_KEYS: `k1:${Buffer.alloc(32, 0x5a).toString("base64")}`,
      THETA_ACTIVE_KEY_ID: "k1",
      // The test Postgres has no TLS; production refuses to boot without a DB CA
      // unless this is set (test/db-tls.test.ts unsets it to test the refusal).
      DATABASE_TLS_DISABLED: "1",
      // Silent, so a passing run prints only test output. A 500 inside a
      // handler is otherwise undebuggable — the error handler logs it and
      // nothing shows it — so `VITEST_LOG_LEVEL=error npx vitest run …` turns
      // the server log back on for one run.
      LOG_LEVEL: process.env.VITEST_LOG_LEVEL ?? "silent",
      COOKIE_SECURE: "0",
      // Off, so a test that revokes a session by SQL sees it refused on the
      // next request. test/session-cache.test.ts turns it on for itself.
      THETA_SESSION_CACHE_TTL_MS: "0",
      // NO OPERATOR TO TELL, unless a test says otherwise. The default
      // recipient of the feedback alert is a REAL ADDRESS (config.ts), and a
      // suite that submits feedback in dozens of places would compose mail to
      // it in every one of them — invisible while the transport is a recorder,
      // and noise in every `expect(outbox.all).toHaveLength(0)` that is asking
      // about a different mail entirely. The file that tests the alert sets
      // this to an address of its own.
      THETA_FEEDBACK_NOTIFY_TO: "",
      // The default names two real accounts; a test that wants a submitter
      // to skip the inbox names its own.
      THETA_FEEDBACK_DIRECT_TO_LINEAR_USER_IDS: "",
      THETA_TEST_DB: database,
    },
    include: ["test/**/*.test.ts"],
  },
});
