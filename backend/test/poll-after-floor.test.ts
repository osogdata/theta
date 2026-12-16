import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import { advertisedPollAfterMs, finishEnvelope, ok, unchanged } from "../src/http/envelope.ts";
import { buildServer } from "../src/server.ts";
import { closeFactories, createGroup, createMembership, createUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * THE POLL FLOOR (THETA_POLL_AFTER_FLOOR_MS)
 *
 * Clients wait `meta.pollAfterMs` between polls, so the load of an open screen
 * is the server's to set. The floor is the operator's knob for a crowd (the
 * 2026-12-04 sign-up): raise every advertised cadence to at least N ms with a
 * restart, not a deploy. Three properties a wrong floor gets wrong:
 *   1. at 0 (the default) nothing changes;
 *   2. it only ever RAISES — a route already slower than the floor keeps its own;
 *   3. a response with no `pollAfterMs` (a finished broadcast: "stop polling")
 *      stays without one.
 * And it has to hold on the wire, on the full AND the `unchanged` answer,
 * because those are produced by different helpers.
 */

type Meta = { requestId: string; state?: string; unchanged?: true; pollAfterMs?: number };

describe("advertisedPollAfterMs / finishEnvelope", () => {
  it("leaves the route's cadence alone at floor 0", () => {
    expect(advertisedPollAfterMs(1_000, 0)).toBe(1_000);
    const body = finishEnvelope(ok(1, { state: "s", pollAfterMs: 1_000 }), "req_1");
    expect((body.meta as Meta).pollAfterMs).toBe(1_000);
  });

  it("raises a faster cadence to the floor and keeps a slower one", () => {
    expect(advertisedPollAfterMs(1_000, 5_000)).toBe(5_000);
    expect(advertisedPollAfterMs(10_000, 5_000)).toBe(10_000);
    const body = finishEnvelope(unchanged("s", 1_000), "req_1", 5_000);
    expect(body.meta).toEqual({ requestId: "req_1", unchanged: true, state: "s", pollAfterMs: 5_000 });
  });

  it("never adds a cadence to a response that has none", () => {
    expect(advertisedPollAfterMs(undefined, 5_000)).toBeUndefined();
    const body = finishEnvelope(ok(1, { state: "s" }), "req_1", 5_000);
    expect(body.meta).toEqual({ requestId: "req_1", state: "s" });
  });
});

describe("THETA_POLL_AFTER_FLOOR_MS", () => {
  afterAll(() => {
    delete process.env.THETA_POLL_AFTER_FLOOR_MS;
    resetConfig();
  });

  it("defaults to 0", () => {
    delete process.env.THETA_POLL_AFTER_FLOOR_MS;
    resetConfig();
    expect(config().THETA_POLL_AFTER_FLOOR_MS).toBe(0);
  });

  it("refuses a negative floor at boot", () => {
    process.env.THETA_POLL_AFTER_FLOOR_MS = "-1";
    resetConfig();
    expect(() => config()).toThrow(/THETA_POLL_AFTER_FLOOR_MS/);
  });
});

describe("the floor on the wire", () => {
  const FLOOR = 7_000;
  let app: FastifyInstance;
  let cookie: string;
  let groupId: number;

  beforeAll(async () => {
    process.env.THETA_POLL_AFTER_FLOOR_MS = String(FLOOR);
    resetConfig();
    app = await buildServer();
    await app.ready();
    const user = await createUser({ active: true });
    const group = await createGroup();
    groupId = group.id;
    await createMembership(user.id, group.id);
    cookie = await signIn(user.id);
  });

  afterAll(async () => {
    await app?.close();
    await closeFactories();
    delete process.env.THETA_POLL_AFTER_FLOOR_MS;
    resetConfig();
  });

  const get = async (url: string) => {
    const res = await app.inject({ method: "GET", url, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    return res.json<{ meta: Meta }>().meta;
  };

  it("lifts the 1 s group feed to the floor, full and unchanged alike", async () => {
    const full = await get(`/api/v1/groups/${groupId}/posts`);
    expect(full.pollAfterMs).toBe(FLOOR);

    const again = await get(
      `/api/v1/groups/${groupId}/posts?ifChanged=${encodeURIComponent(full.state ?? "")}`,
    );
    expect(again.unchanged).toBe(true);
    expect(again.pollAfterMs).toBe(FLOOR);
  });

  it("lifts the 5 s notifications poll to the floor", async () => {
    expect((await get("/api/v1/notifications")).pollAfterMs).toBe(FLOOR);
  });

  it("leaves /me's 15 s, already above the floor, where it was", async () => {
    expect((await get("/api/v1/me")).pollAfterMs).toBe(15_000);
  });
});
