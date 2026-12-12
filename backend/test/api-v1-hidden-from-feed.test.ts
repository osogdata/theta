import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import {
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * "VIS I MIT FEED" (drizzle/0203): a member takes a group out of their home
 * feed from the group header's bell. Only their feed: the group's own page,
 * and everybody else's feed, are unchanged.
 */

let app: FastifyInstance;
let member: SeededUser;
let other: SeededUser;
let stranger: SeededUser;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  member = await createUser({ name: "Medlem Mette" });
  other = await createUser({ name: "Medlem Ole" });
  stranger = await createUser({ name: "Udenfor Uffe" });
  for (const u of [member, other, stranger]) cookies[u.id] = await signIn(u.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

function req(method: "GET" | "PATCH", url: string, who: SeededUser, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie: cookies[who.id]! },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;

async function feedIds(who: SeededUser): Promise<number[]> {
  const res = await req("GET", "/feed?limit=50", who);
  expect(res.statusCode).toBe(200);
  return dataOf(res).map((e: { post: { id: number } }) => e.post.id);
}

describe("hiding a group from the home feed", () => {
  it("takes the group out of this member's feed only, and puts it back", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("skjul-feed") });
    await createMembership(member.id, g.id);
    await createMembership(other.id, g.id);
    const postId = await createPost({ groupId: g.id, authorId: other.id, bodyRaw: "Fra gruppen" });

    expect(await feedIds(member)).toContain(postId);
    expect(dataOf(await req("GET", `/groups/${g.id}`, member)).viewerMembership.hiddenFromFeed).toBe(false);
    const state = JSON.parse((await req("GET", "/feed?limit=50", member)).body).meta.state as string;

    expect((await req("PATCH", `/groups/${g.id}/membership`, member, { hiddenFromFeed: true })).statusCode).toBe(200);
    expect(await feedIds(member)).not.toContain(postId);
    expect(dataOf(await req("GET", `/groups/${g.id}`, member)).viewerMembership.hiddenFromFeed).toBe(true);
    // A poller holding the old token gets the new page, not "unchanged".
    const polled = await req("GET", `/feed?limit=50&ifChanged=${encodeURIComponent(state)}`, member);
    expect(polled.statusCode).toBe(200);
    expect(dataOf(polled).map((e: { post: { id: number } }) => e.post.id)).not.toContain(postId);
    // The group's own page still has it, and the other member's feed too.
    const groupPosts = dataOf(await req("GET", `/groups/${g.id}/posts`, member));
    expect(groupPosts.map((e: { post?: { id: number }; id?: number }) => e.post?.id ?? e.id)).toContain(postId);
    expect(await feedIds(other)).toContain(postId);

    expect((await req("PATCH", `/groups/${g.id}/membership`, member, { hiddenFromFeed: false })).statusCode).toBe(200);
    expect(await feedIds(member)).toContain(postId);
  });

  it("is a member's setting: somebody outside the group gets 404", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("skjul-feed") });
    expect((await req("PATCH", `/groups/${g.id}/membership`, stranger, { hiddenFromFeed: true })).statusCode).toBe(404);
  });
});
