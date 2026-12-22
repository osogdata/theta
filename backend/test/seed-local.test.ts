import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { CONVERSATIONS, EVENTS, GROUPS, PASSWORD, POSTS, USERS } from "../tools/seed-local/data.ts";
import { SEED_MARK, SeedRefused, seedLocal } from "../tools/seed-local/seed.ts";
import { signIn } from "./auth-helpers.ts";
import { admin, createUser, truncateAll } from "./factories.ts";

/**
 * `pnpm db:seed` against the suite's throwaway database. Running here in CI is
 * the point: the seed drives the real `/api/v1`, so a change to a route or a
 * table that breaks it goes red on that PR instead of on somebody's laptop.
 */
const urls = [process.env.DATABASE_ADMIN_URL!, process.env.DATABASE_URL!];
let app: FastifyInstance;

async function mark(): Promise<string | null> {
  const [row] = await admin<{ mark: string | null }[]>`
    SELECT shobj_description(oid, 'pg_database') AS mark FROM pg_database WHERE datname = current_database()`;
  return row!.mark;
}

async function clearMark(): Promise<void> {
  const [row] = await admin<{ db: string }[]>`SELECT current_database() AS db`;
  await admin.unsafe(`COMMENT ON DATABASE "${row!.db}" IS NULL`);
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await clearMark();
  await truncateAll();
  await app.close();
});

describe("pnpm db:seed", () => {
  it("refuses a database with accounts it did not make, and writes nothing", async () => {
    await createUser({ name: "Rigtig Person" });
    await expect(seedLocal(app, admin, urls)).rejects.toBeInstanceOf(SeedRefused);
    const [count] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
    expect(count!.n).toBe(1);
    expect(await mark()).toBeNull();
    await truncateAll();
  });

  it("refuses a database that is not on this machine", async () => {
    const remote = new URL(urls[1]!);
    remote.hostname = "stage.theta.dk";
    await expect(seedLocal(app, admin, [urls[0]!, remote.toString()])).rejects.toThrow(/not this machine/);
    expect(await mark()).toBeNull();
  });

  it("fills an empty database, and a seeded person can sign in and see their feed", async () => {
    const summary = await seedLocal(app, admin, urls);
    expect(summary).toEqual({
      users: Object.keys(USERS).length,
      groups: Object.keys(GROUPS).length,
      posts: POSTS.length,
      events: EVENTS.length,
      conversations: CONVERSATIONS.length,
    });
    expect(await mark()).toBe(SEED_MARK);

    const session = await signIn(app, USERS.mette.email, PASSWORD);
    const feed = await app.inject({ method: "GET", url: "/api/v1/feed", headers: { cookie: session.cookie } });
    expect(feed.statusCode).toBe(200);
    expect((feed.json() as { data: unknown[] }).data.length).toBeGreaterThan(3);

    const convs = await app.inject({ method: "GET", url: "/api/v1/conversations", headers: { cookie: session.cookie } });
    expect((convs.json() as { data: unknown[] }).data).toHaveLength(CONVERSATIONS.length);
  });

  it("will not fill it twice, but resets it on request", async () => {
    await expect(seedLocal(app, admin, urls)).rejects.toThrow(/db:seed:reset/);
    await admin`UPDATE site_settings SET search_provider='shadow'`;
    await seedLocal(app, admin, urls, { reset: true });
    expect(await admin`SELECT search_provider FROM site_settings`).toEqual([{ search_provider: "legacy" }]);
    const [count] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
    expect(count!.n).toBe(Object.keys(USERS).length);
  });

  it("can reset a run that failed halfway", async () => {
    await clearMark();
    await truncateAll();
    const broken = { ...app, inject: () => Promise.reject(new Error("backend down")) } as unknown as FastifyInstance;
    await expect(seedLocal(broken, admin, urls)).rejects.toThrow(/backend down/);
    await seedLocal(app, admin, urls, { reset: true });
    const [count] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
    expect(count!.n).toBe(Object.keys(USERS).length);
  });
});
