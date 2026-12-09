import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { laterPosition, parsePosition } from "../src/db/position.ts";
import { replicaTransactions } from "../src/lib/metrics.ts";
import { buildServer } from "../src/server.ts";
import { PASSWORD, as, createSignedInUser, signIn } from "./auth-helpers.ts";
import { closeFactories } from "./factories.ts";

/**
 * OSO-1924: every answer says how far the database had got, and a read that
 * says how far its client has seen is never served from behind that.
 *
 * The suite's read pool is the primary itself (vitest.config.ts), which is
 * never in recovery: its position is `pg_current_wal_lsn()`, and only a
 * position from the future is "behind" it. That is enough to drive both arms.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

const HEADER = "x-theta-position";

async function behindCount(): Promise<number> {
  const metric = await replicaTransactions.get();
  return metric.values.find((v) => v.labels.outcome === "behind")?.value ?? 0;
}

describe("positions", () => {
  it("reads only Postgres's own spelling, and compares by value", () => {
    expect(parsePosition("16/b374d848")).toBe("16/B374D848");
    expect(parsePosition(" 0/1 ")).toBe("0/1");
    for (const bad of [undefined, "", "16", "16/", "x/1", "1/2/3", "123456789/0", "0/1; drop"]) {
      expect(parsePosition(bad), String(bad)).toBeNull();
    }
    expect(laterPosition(null, "0/5")).toBe("0/5");
    expect(laterPosition("0/5", null)).toBe("0/5");
    // By value, not by text: "0/A" > "0/9", "1/0" > "0/FFFFFFFF".
    expect(laterPosition("0/9", "0/A")).toBe("0/A");
    expect(laterPosition("1/0", "0/FFFFFFFF")).toBe("1/0");
  });
});

describe("X-Theta-Position", () => {
  it("comes with every answer, and a write's covers the write", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email, PASSWORD);

    const before = await as(app, session, { method: "GET", url: "/api/v1/me" });
    expect(before.statusCode).toBe(200);
    const read = parsePosition(before.headers[HEADER] as string | undefined);
    expect(read).not.toBeNull();

    const write = await as(app, session, { method: "PATCH", url: "/api/v1/me", payload: { theme: "dark" } });
    expect(write.statusCode).toBe(200);
    const written = parsePosition(write.headers[HEADER] as string | undefined);
    expect(written).not.toBeNull();
    // A write moves the WAL on, and its position is read after the commit.
    expect(laterPosition(read, written)).toBe(written);
    expect(written).not.toBe(read);
  });

  it("comes with an answer that has no body, such as a 204 delete", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email, PASSWORD);

    const res = await as(app, session, { method: "DELETE", url: "/api/v1/sessions/current" });
    expect(res.statusCode).toBe(204);
    expect(parsePosition(res.headers[HEADER] as string | undefined)).not.toBeNull();
  });

  it("serves a read its client has seen further than this instance from the primary", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email, PASSWORD);
    const count = await behindCount();

    const res = await as(app, session, {
      method: "GET",
      url: "/api/v1/me",
      headers: { [HEADER]: "FFFFFFFF/FFFFFFFF" },
    });
    // The read still answers, from the primary, and says that it did.
    expect(res.statusCode).toBe(200);
    expect(Number(res.json().data.id)).toBe(Number(user.id));
    expect(await behindCount()).toBe(count + 1);
  });

  it("serves a read that is caught up, or sends nothing usable, as before", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email, PASSWORD);
    const count = await behindCount();

    const first = await as(app, session, { method: "GET", url: "/api/v1/me" });
    const seen = first.headers[HEADER] as string;
    for (const sent of [seen, "0/0", "not-a-position"]) {
      const res = await as(app, session, { method: "GET", url: "/api/v1/me", headers: { [HEADER]: sent } });
      expect(res.statusCode, sent).toBe(200);
    }
    expect(await behindCount()).toBe(count);
  });
});
