import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";

/**
 * A CONNECTION THE SERVER CLOSES MUST FAIL ITS QUERIES, NOT THE PROCESS.
 *
 * postgres.js 3.4.9's `nextWrite` wrote to `socket` after `closed()` had set
 * it to null, from a setImmediate with no query to reject: an
 * uncaughtException, `TypeError: Cannot read properties of null (reading
 * 'write')`. Every database restart on 2026-12-08 (six replicas, then the
 * primary's switchover) took backend pods down with it, and every request on
 * those pods failed. Upstream's fix (porsager/postgres#1209) was never merged
 * and 3.x gets no more releases, so `patches/postgres@3.4.9.patch` carries it.
 *
 * The proxy stands in for a database instance going away: it lets the client
 * connect, then cuts the TCP connection.
 */

const target = new URL(process.env.DATABASE_ADMIN_URL!);

function proxy(): Promise<{ port: number; cut: () => void; close: () => void }> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((down) => {
    const up = net.connect(Number(target.port || 5432), target.hostname);
    sockets.add(down);
    sockets.add(up);
    down.pipe(up).pipe(down);
    down.on("error", () => up.destroy());
    up.on("error", () => down.destroy());
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        cut: () => {
          for (const s of sockets) s.destroy();
          sockets.clear();
        },
        close: () => server.close(),
      }),
    ),
  );
}

describe("postgres.js on a connection the server closed", () => {
  const escaped: unknown[] = [];
  const onEscape = (e: unknown) => escaped.push(e);
  const cleanups: Array<() => Promise<void> | void> = [];
  const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));
  const BIG = "x".repeat(4096); // over 1 KB: nextWrite runs synchronously

  beforeEach(() => {
    process.on("uncaughtException", onEscape);
    process.on("unhandledRejection", onEscape);
  });

  afterEach(async () => {
    process.off("uncaughtException", onEscape);
    process.off("unhandledRejection", onEscape);
    for (const c of cleanups.splice(0)) await c();
    escaped.length = 0;
  });

  async function client() {
    const p = await proxy();
    const sql = postgres({
      host: "127.0.0.1",
      port: p.port,
      user: decodeURIComponent(target.username),
      password: decodeURIComponent(target.password),
      database: target.pathname.slice(1),
      max: 1, // one connection: a slot the pool loses is the whole pool
      onnotice: () => {},
    });
    cleanups.push(async () => {
      await sql.end({ timeout: 0 }).catch(() => {});
      p.close();
    });
    return { sql, cut: p.cut };
  }

  /** The pool works again: the dead slot was reconnected, not lost or kept. */
  async function recovers(sql: postgres.Sql) {
    const [row] = await sql`select 1 as one`;
    expect(row?.one).toBe(1);
    const [big] = await sql`select length(${BIG}::text) as n`;
    expect(big?.n).toBe(BIG.length);
  }

  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: { code?: string }) => e.code ?? String(e),
    );

  for (const size of ["small", "big"] as const) {
    const param = size === "big" ? BIG : "y";

    it(`a reserved connection: the ${size} query rejects, release() and the pool recover`, async () => {
      const { sql, cut } = await client();
      const reserved = await sql.reserve();
      await reserved`select 1`;
      cut();
      await tick();

      expect(await code(reserved`select ${param}::text`)).toBe("CONNECTION_CLOSED");
      reserved.release();
      await tick();

      await recovers(sql);
      expect(escaped).toEqual([]);
    });

    it(`sql.begin: closed inside it, a ${size} statement rejects and the pool recovers`, async () => {
      const { sql, cut } = await client();
      const late: string[] = [];

      const result = code(
        sql.begin(async (tx) => {
          await tx`select 1`;
          cut();
          await tick();
          late.push(await code(tx`select ${param}::text`));
        }),
      );

      expect(await result).toBe("CONNECTION_CLOSED");
      await tick(100);
      expect(late).toEqual(["CONNECTION_CLOSED"]);

      await recovers(sql);
      expect(escaped).toEqual([]);
    });
  }
});
