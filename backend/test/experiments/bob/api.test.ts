import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../../../src/server.ts";
import {
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  setGroupFeature,
  uniq,
  type SeededGroup,
} from "../../factories.ts";
import { signIn } from "../../groups-factories.ts";

/**
 * BOB, THE GROUP'S FETA: the switch behind him (`bob` group experiment).
 * Staff grant, then the group's admins switch him on; anyone who may see the
 * group's content can read whether he is there, signed in or not.
 */

let app: FastifyInstance;
let granted: SeededGroup;
let plain: SeededGroup;
let secret: SeededGroup;
const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  const admin = await createUser({ name: "Admin" });
  const member = await createUser({ name: "Medlem" });
  const stranger = await createUser({ name: "Fremmed" });
  cookies.admin = await signIn(admin.id);
  cookies.member = await signIn(member.id);
  cookies.stranger = await signIn(stranger.id);

  granted = await createGroup({ privacyLevel: "public_group", slug: uniq("bobgruppe") });
  plain = await createGroup({ privacyLevel: "public_group", slug: uniq("ingenbob") });
  secret = await createGroup({ privacyLevel: "private_group", slug: uniq("lukketbob") });
  for (const g of [granted, plain, secret]) {
    await createMembership(admin.id, g.id, { role: "admin" });
    await createMembership(member.id, g.id);
  }
  await setGroupFeature(granted.id, "bob");
  await setGroupFeature(secret.id, "bob");
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

const read = (slug: string, who?: string) =>
  app.inject({ method: "GET", url: `/api/v1/groups/${slug}/bob`, ...(who ? { headers: { cookie: cookies[who]! } } : {}) });

const put = (slug: string, who: string | null, enabled: boolean) =>
  app.inject({
    method: "PUT",
    url: `/api/v1/groups/${slug}/bob`,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who]! } : {}) },
    payload: { enabled },
  });

describe("Bob's switch", () => {
  it("says not granted, as a 200, for a group without the experiment", async () => {
    const res = await read(plain.slug, "member");
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ granted: false, enabled: false });
  });

  it("starts off in a granted group", async () => {
    expect((await read(granted.slug, "member")).json().data).toEqual({ granted: true, enabled: false });
  });

  it("refuses the switch to a member who is not an admin, and to the signed out", async () => {
    expect((await put(granted.slug, "member", true)).statusCode).toBe(403);
    expect((await put(granted.slug, null, true)).statusCode).toBe(401);
  });

  it("refuses the switch where staff have not granted it", async () => {
    expect((await put(plain.slug, "admin", true)).statusCode).toBe(404);
  });

  it("lets an admin switch him on, and everyone who sees the group reads it", async () => {
    const res = await put(granted.slug, "admin", true);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ granted: true, enabled: true });
    for (const who of ["member", "stranger", undefined]) {
      expect((await read(granted.slug, who)).json().data).toEqual({ granted: true, enabled: true });
    }
  });

  it("goes off again when the grant is taken back, whatever the switch says", async () => {
    await setGroupFeature(granted.id, "bob", false);
    expect((await read(granted.slug, "member")).json().data).toEqual({ granted: false, enabled: false });
    await setGroupFeature(granted.id, "bob", true);
  });

  it("is hidden from outsiders of a private group, like its posts", async () => {
    expect((await put(secret.slug, "admin", true)).statusCode).toBe(200);
    expect((await read(secret.slug, "member")).json().data.enabled).toBe(true);
    expect((await read(secret.slug, "stranger")).statusCode).toBe(404);
  });
});
