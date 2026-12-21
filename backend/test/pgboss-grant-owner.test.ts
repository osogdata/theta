import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.ts";
import { withSystemData } from "../src/data/notifications.ts";
import { enqueueInTx, QUEUES } from "../src/modules/notifications/queue.ts";
import {
  startNotificationJobs,
  stopNotificationJobs,
} from "../src/modules/notifications/worker.ts";
import { admin } from "./factories.ts";

/**
 * THETA-APP-A8 (2026-12-18): A PROCESS WHOSE DATABASE_URL LOGGED IN AS THE
 * OWNER. The boot's grant to the request role revoked the owner's table-wide
 * INSERT on pgboss.job_common, and pg-boss could no longer put a job back for
 * retry anywhere. Staged by making the request role the owner: the request
 * pool itself is built once, at import, so its URL cannot be swapped here.
 */
const ownerRole = new URL(process.env.DATABASE_ADMIN_URL!).username;
vi.mock("../src/db/pgboss-tx.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/db/pgboss-tx.ts")>()),
  requestRole: async () => new URL(process.env.DATABASE_ADMIN_URL!).username,
}));

const schema = config().PGBOSS_SCHEMA;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await startNotificationJobs({ work: false });
}, 60_000);

afterAll(async () => {
  warn.mockRestore();
  await stopNotificationJobs();
}, 60_000);

describe("when the request role is pg-boss's own role", () => {
  /**
   * Read from the ACL itself, not with has_table_privilege: the test
   * database's owner is a superuser, whom nothing is ever refused, so only
   * the entry shows the REVOKE. Production's owner is not one.
   */
  it("the boot leaves the owner's table-wide INSERT on every job table", async () => {
    const rows = await admin<{ table_name: string; may: boolean }[]>`
      SELECT q.table_name,
             EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                      WHERE a.grantee = c.relowner AND a.privilege_type = 'INSERT') AS may
        FROM (SELECT DISTINCT table_name FROM ${admin(`${schema}.queue`)}) q
        JOIN pg_class c ON c.oid = format('%I.%I', ${schema}::text, q.table_name)::regclass`;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => !row.may)).toEqual([]);
  });

  it("says so at boot", () => {
    expect(warn.mock.calls.flat().join("\n")).toContain(`DATABASE_URL logs in as "${ownerRole}"`);
  });

  it("enqueueInTx still works in a job's transaction", async () => {
    expect(await withSystemData((ctx) => enqueueInTx(ctx, QUEUES.mail, { n: 2 }))).toBe(true);
  });
});
