import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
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
  const uncaught: unknown[] = [];
  const onUncaught = (e: unknown) => uncaught.push(e);
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    process.off("uncaughtException", onUncaught);
    for (const c of cleanups.splice(0)) await c();
    uncaught.length = 0;
  });

  async function client() {
    const p = await proxy();
    const sql = postgres({
      host: "127.0.0.1",
      port: p.port,
      user: decodeURIComponent(target.username),
      password: decodeURIComponent(target.password),
      database: target.pathname.slice(1),
      max: 1,
      onnotice: () => {},
    });
    cleanups.push(async () => {
      await sql.end({ timeout: 0 }).catch(() => {});
      p.close();
    });
    return { sql, cut: p.cut };
  }

  it("rejects a query on a reserved connection, and nothing escapes", async () => {
    process.on("uncaughtException", onUncaught);
    const { sql, cut } = await client();
    const reserved = await sql.reserve();
    await reserved`select 1`;
    cut();
    await new Promise((r) => setTimeout(r, 50));

    const err = await reserved`select 1`.then(
      () => null,
      (e: { code?: string }) => e,
    );
    reserved.release();
    await new Promise((r) => setTimeout(r, 50));

    expect(err?.code).toBe("CONNECTION_CLOSED");
    expect(uncaught).toEqual([]);
  });

  it("rejects sql.begin when the connection closes inside it, and nothing escapes", async () => {
    process.on("uncaughtException", onUncaught);
    const { sql, cut } = await client();

    const result = sql
      .begin(async (tx) => {
        await tx`select 1`;
        cut();
        await new Promise((r) => setTimeout(r, 50));
        await tx`select 2`;
        await tx`select 3`;
      })
      .then(
        () => "committed",
        (e: { code?: string }) => e.code ?? String(e),
      );

    expect(await result).toBe("CONNECTION_CLOSED");
    await new Promise((r) => setTimeout(r, 50));
    expect(uncaught).toEqual([]);
  });
});
