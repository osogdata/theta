import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  setGroupFeature,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { BOT_TOOLS } from "../src/modules/llm-bot/tools/index.ts";

/**
 * ============================================================================
 * A GROUP'S BOT — lifecycle only, no LLM involved
 * ============================================================================
 *
 * Proves the four things chunk 3 promises independent of anything LLM-shaped:
 * an admin can create/edit/enable/disable a bot, a non-admin cannot, the
 * persona is served to every member (public since OSO-677), and the
 * created bot holds a REAL membership row — mentionable, and carrying
 * `isBot: true` everywhere `UserSummary` goes.
 *
 * THE MEMBERSHIP ROW AND THE MEMBER LIST ARE NOT THE SAME QUESTION, and the
 * tests below hold both halves apart. The row has to exist: it is what puts
 * the bot inside the group's RLS so it can read the content it answers about
 * and post the answer. But it is plumbing, not a person — so it is absent
 * from the member count, from `GET /groups/{ref}/members`'s list (it has a
 * spot of its own on the page, from `?bots=only`) and from the CSV export,
 * while remaining present in the @-mention picker, which is how anybody
 * actually summons it.
 */

let app: FastifyInstance;

let owner: SeededUser;
let member: SeededUser;
let stranger: SeededUser;
let group: SeededGroup;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  owner = await createUser({ name: "Ejer" });
  member = await createUser({ name: "Medlem" });
  stranger = await createUser({ name: "Fremmed" });

  for (const [name, user] of Object.entries({ owner, member, stranger })) {
    cookies[name] = await signIn(user.id);
  }

  group = await createGroup({ privacyLevel: "public_group", slug: uniq("botgruppe") });
  await createMembership(owner.id, group.id, { role: "admin" });
  await createMembership(member.id, group.id);
  // Bots are an experiment, off for every group until an operator turns them
  // on. Everything below this line is about what an ENABLED group can do; the
  // gate itself is the describe block at the bottom of the file.
  await setGroupFeature(group.id, "group_bots");
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

function get(url: string, who?: string) {
  return app.inject({
    method: "GET",
    url,
    ...(who ? { headers: { cookie: cookies[who]! } } : {}),
  });
}

function write(method: "POST" | "PATCH", url: string, who: string | null, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who]! } : {}) },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

interface GroupBotBody {
  configured: boolean;
  enabled: boolean;
  user: { id: number; name: string; isBot: boolean } | null;
  persona: string | null;
}

describe("a group's bot", () => {
  it("is unconfigured before anyone creates one — a state, not an error", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/bot`, "member");
    expect(res.statusCode).toBe(200);
    // `tools` is platform fact, not group state, and is asserted on its own in
    // "the tool list" below — matched loosely here so adding a tool does not
    // fail a test about what "unconfigured" means.
    expect(res.json<{ data: GroupBotBody }>().data).toMatchObject({
      configured: false,
      enabled: false,
      user: null,
      persona: null,
    });
  });

  it("refuses creation to a non-admin member", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/bot`,
      "member",
      { name: "Hjælperen", persona: "Du er venlig og kortfattet." },
    );
    expect(res.statusCode).toBe(403);
  });

  it("refuses creation to a signed-out caller", async () => {
    const res = await write("POST", `/api/v1/groups/${group.slug}/bot`, null, {
      name: "Hjælperen",
      persona: "Du er venlig og kortfattet.",
    });
    expect(res.statusCode).toBe(401);
  });

  let botUserId: number;

  it("lets a group admin create the bot", async () => {
    const res = await write("POST", `/api/v1/groups/${group.slug}/bot`, "owner", {
      name: "Hjælperen",
      persona: "Du er venlig og kortfattet.",
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ data: GroupBotBody }>().data;
    expect(body.configured).toBe(true);
    expect(body.enabled).toBe(true);
    expect(body.user?.name).toBe("Hjælperen");
    expect(body.user?.isBot).toBe(true);
    expect(body.persona).toBe("Du er venlig og kortfattet.");
    botUserId = body.user!.id;
  });

  /**
   * OSO-677 (product decision): the persona is PUBLIC to every viewer who can
   * see the group's content — the trace routes quote it verbatim in every
   * transcript anyway, and the bot itself may share its instructions when
   * asked. It used to be `null` for anyone but an admin.
   */
  it("serves the persona to an ordinary member and to an admin alike", async () => {
    const asMember = await get(`/api/v1/groups/${group.slug}/bot`, "member");
    const memberBody = asMember.json<{ data: GroupBotBody }>().data;
    expect(memberBody.configured).toBe(true);
    expect(memberBody.user?.isBot).toBe(true);
    expect(memberBody.persona).toBe("Du er venlig og kortfattet.");

    const asAdmin = await get(`/api/v1/groups/${group.slug}/bot`, "owner");
    expect(asAdmin.json<{ data: GroupBotBody }>().data.persona).toBe(
      "Du er venlig og kortfattet.",
    );
  });

  it("answers a double-submit with the bot that already exists, not a second one", async () => {
    const res = await write("POST", `/api/v1/groups/${group.slug}/bot`, "owner", {
      name: "Et andet navn",
      persona: "Anden persona",
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ data: GroupBotBody }>().data;
    // The row that won the race — unchanged by this second call's body.
    expect(body.user?.id).toBe(botUserId);
    expect(body.user?.name).toBe("Hjælperen");
  });

  it("lets an admin edit the name and persona", async () => {
    const res = await write("PATCH", `/api/v1/groups/${group.slug}/bot`, "owner", {
      name: "Ny Hjælper",
      persona: "Ny persona.",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: GroupBotBody }>().data;
    expect(body.user?.name).toBe("Ny Hjælper");
    expect(body.persona).toBe("Ny persona.");
  });

  it("refuses an edit from a non-admin member", async () => {
    const res = await write("PATCH", `/api/v1/groups/${group.slug}/bot`, "member", {
      name: "Kapret",
    });
    expect(res.statusCode).toBe(403);
  });

  it("disables and re-enables without touching the persona", async () => {
    const disabled = await write(
      "POST",
      `/api/v1/groups/${group.slug}/bot/disable`,
      "owner",
    );
    expect(disabled.statusCode).toBe(200);
    let body = disabled.json<{ data: GroupBotBody }>().data;
    expect(body.enabled).toBe(false);
    expect(body.persona).toBe("Ny persona.");

    const enabled = await write("POST", `/api/v1/groups/${group.slug}/bot/enable`, "owner");
    expect(enabled.statusCode).toBe(200);
    body = enabled.json<{ data: GroupBotBody }>().data;
    expect(body.enabled).toBe(true);
    expect(body.persona).toBe("Ny persona.");
  });

  it("refuses enable/disable from a non-admin member", async () => {
    const res = await write("POST", `/api/v1/groups/${group.slug}/bot/disable`, "member");
    expect(res.statusCode).toBe(403);
  });

  /**
   * IT IS ON THE MEMBER PAGE, IN A SPOT OF ITS OWN (drizzle/0104, after 0045
   * hid it and 0047 put it back in the list). The list is people, the set the
   * count counts; `?bots=only` is the bot alone, which the page shows above
   * them; `?bots=include` is both, for the admin page.
   *
   * `isBot` on the row is what the client draws the AI badge from, so it is
   * asserted rather than assumed — a row that appears without it is the bot
   * passing as a person, which is the outcome this whole feature is built to
   * prevent.
   */
  it("is left out of the member list by default", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members`, "owner");
    expect(res.statusCode).toBe(200);
    const rows = res.json<{ data: { user: { id: number } }[] }>().data;

    expect(rows.some((r) => r.user.id === botUserId)).toBe(false);
    expect(rows.some((r) => r.user.id === owner.id)).toBe(true);
    expect(rows.some((r) => r.user.id === member.id)).toBe(true);
  });

  it("is the only row under ?bots=only, flagged as a bot", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members?bots=only`, "member");
    expect(res.statusCode).toBe(200);
    const rows = res.json<{ data: { user: { id: number; isBot: boolean } }[] }>().data;
    expect(rows.map((r) => r.user.id)).toEqual([botUserId]);
    expect(rows[0]!.user.isBot).toBe(true);
  });

  it("is listed beside the people under ?bots=include", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members?bots=include`, "owner");
    const rows = res.json<{ data: { user: { id: number } }[] }>().data;
    expect(rows.some((r) => r.user.id === botUserId)).toBe(true);
    expect(rows.some((r) => r.user.id === owner.id)).toBe(true);
  });

  it("is not in the member COUNT — the list and the number come from one set", async () => {
    const res = await get(`/api/v1/groups/${group.slug}`, "owner");
    expect(res.statusCode).toBe(200);
    const { memberCount } = res.json<{ data: { memberCount: number } }>().data;

    const list = await get(`/api/v1/groups/${group.slug}/members`, "owner");
    const rows = list.json<{ data: unknown[] }>().data;
    expect(memberCount).toBe(rows.length);

    const all = await get(`/api/v1/groups/${group.slug}/members?bots=include`, "owner");
    expect(all.json<{ data: unknown[] }>().data.length).toBe(memberCount + 1);
  });

  it("is not in the CSV export of members either", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members/export`, "owner");
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(String(botUserId));
  });

  it("is mentionable — appears in the @-mention picker (GET /users?inGroup=)", async () => {
    const res = await get(`/api/v1/users?inGroup=${group.slug}`, "member");
    expect(res.statusCode).toBe(200);
    const rows = res.json<{ data: { id: number; isBot: boolean }[] }>().data;
    const botRow = rows.find((r) => r.id === botUserId);
    // If this is undefined, the bot exists but `active: true` regressed —
    // see the note on `createGroupBot`'s `active` field.
    expect(botRow?.isBot).toBe(true);
  });
});

/**
 * ============================================================================
 * THE TOOL LIST — what the group's admin page shows
 * ============================================================================
 *
 * Derived from `BOT_TOOLS`, never a second hand-written copy: the failure this
 * guards is an admin page confidently describing a capability the bot does not
 * have any more. If a tool is added or retired and this test is not touched,
 * it still passes — that is the point. What it pins is that the list IS the
 * tool set, that it survives before a bot exists, and that `description` is
 * the model-facing string rather than a paraphrase.
 */
describe("a group's bot — the tool list", () => {
  it("lists exactly the tools the loop dispatches on", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/bot`, "owner");
    expect(res.statusCode).toBe(200);

    const tools = res.json().data.tools as { name: string; label: string; description: string }[];
    expect(tools.map((t) => t.name).sort()).toEqual(
      BOT_TOOLS.map((t) => t.schema.name).sort(),
    );
    for (const tool of tools) {
      const source = BOT_TOOLS.find((t) => t.schema.name === tool.name)!;
      expect(tool.description, `${tool.name} must be the model-facing text`).toBe(
        source.schema.description,
      );
      expect(tool.label.length, `${tool.name} needs a human label`).toBeGreaterThan(0);
    }
  });

  /** An admin deciding whether to create a bot is asking what one could do. */
  it("is present before any bot exists, for a group with the flag on", async () => {
    const fresh = await createGroup({ privacyLevel: "public_group", slug: uniq("uden-bot") });
    await createMembership(owner.id, fresh.id, { role: "admin" });
    await setGroupFeature(fresh.id, "group_bots");

    const res = await get(`/api/v1/groups/${fresh.id}/bot`, "owner");
    expect(res.json().data.configured).toBe(false);
    expect(res.json().data.tools).toHaveLength(BOT_TOOLS.length);
  });

  /** Members can already read tool arguments in a trace; nothing here is secret (OSO-677). */
  it("is visible to an ordinary member too", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/bot`, "member");
    expect(res.json().data.tools).toHaveLength(BOT_TOOLS.length);
    expect(res.json().data.persona, "persona is public since OSO-677").not.toBeNull();
  });
});

/**
 * ============================================================================
 * THE EXPERIMENTAL GATE — a group nobody enabled has no bot surface at all
 * ============================================================================
 *
 * The reason this exists: before `group_features`, the only operator control
 * over group bots was the `THETA_LLM_*` environment, which is global. Setting
 * it let EVERY group admin on the platform attach a bot. There was no way to
 * run the experiment with three groups, which is what an experiment is.
 *
 * 404 RATHER THAN 403 IS THE POINT, and these assertions are what hold it. A
 * 403 would confirm the capability is configured here and refuse the caller,
 * which invites "ask an admin to give me access" for something that is not a
 * permission at all. 404 says the same thing `/groups/{ref}` says about a
 * group you may not see: there is nothing here.
 *
 * It is not a secrecy mechanism, and nothing here should be read as claiming
 * one — the bot paths are in the published OpenAPI document, and a malformed
 * body is still answered 422 by schema validation before the gate is
 * consulted. What the flag controls is the CAPABILITY, not knowledge of it.
 */
/**
 * A BOT IS SEATED IN ITS GROUP'S CHAT WITHOUT JOINING (drizzle/0193). Group
 * chats are opt-in for people, but a bot answers only in a room it holds a
 * seat in, and it cannot press "Deltag" — so whichever comes first, the bot
 * or the chat, it ends up seated.
 */
describe("a group's bot in the group's chat", () => {
  async function botGroup(): Promise<SeededGroup> {
    const g = await createGroup({ privacyLevel: "private_group", slug: uniq("botchat") });
    await createMembership(owner.id, g.id, { role: "admin" });
    await setGroupFeature(g.id, "group_bots");
    return g;
  }
  async function seated(conversationId: number, userId: number): Promise<boolean> {
    const rows = await admin`
      SELECT 1 FROM conversation_participants WHERE conversation_id = ${conversationId} AND user_id = ${userId}`;
    return rows.length === 1;
  }
  const turnOnChat = async (g: SeededGroup) => {
    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/groups/${g.slug}/chat`,
      headers: { ...CLIENT, cookie: cookies.owner! },
    });
    expect(res.statusCode).toBe(200);
    return res.json<{ data: { conversationId: number } }>().data.conversationId;
  };
  const createBot = async (g: SeededGroup) => {
    const res = await write("POST", `/api/v1/groups/${g.slug}/bot`, "owner", {
      name: "Hjælperen",
      persona: "Du er venlig og kortfattet.",
    });
    expect(res.statusCode).toBe(201);
    return res.json<{ data: GroupBotBody }>().data.user!.id;
  };

  it("a bot created before the chat is seated when the chat is turned on", async () => {
    const g = await botGroup();
    const botUserId = await createBot(g);
    const chatId = await turnOnChat(g);
    expect(await seated(chatId, botUserId)).toBe(true);
    // And still nobody else but the admin who turned it on.
    expect(await seated(chatId, member.id)).toBe(false);
  });

  it("a bot created in a group that has a chat is seated in it", async () => {
    const g = await botGroup();
    const chatId = await turnOnChat(g);
    const botUserId = await createBot(g);
    expect(await seated(chatId, botUserId)).toBe(true);
  });
});

describe("group bots — the experimental gate", () => {
  let plain: SeededGroup;
  let plainOwner: SeededUser;

  beforeAll(async () => {
    plainOwner = await createUser({ name: "Ejer uden bot" });
    cookies.plainOwner = await signIn(plainOwner.id);
    plain = await createGroup({ privacyLevel: "public_group", slug: uniq("ingenbot") });
    await createMembership(plainOwner.id, plain.id, { role: "admin" });
    // Deliberately NO setGroupFeature: this is the default every group is in.
  });

  it("hides the whole bot surface from a group nobody enabled", async () => {
    for (const [method, url] of [
      ["GET", `/api/v1/groups/${plain.id}/bot`],
      ["GET", `/api/v1/groups/${plain.id}/bot/traces`],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { ...CLIENT, cookie: cookies.plainOwner! },
      });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });

  it("refuses to create one — and says 404, not 403", async () => {
    // A VALID body on purpose: schema validation runs before the handler, so
    // a malformed one is answered 422 by Fastify without the gate ever being
    // consulted, and would prove nothing about the gate.
    const res = await write("POST", `/api/v1/groups/${plain.id}/bot`, "plainOwner", {
      name: "Smuglet bot",
      persona: "Skulle ikke kunne oprettes.",
    });
    expect(res.statusCode).toBe(404);
  });

  /**
   * The admin of an ENABLED group sees the surface, and it is the same admin
   * role in both cases — so the difference is the flag and nothing else.
   */
  it("shows the surface once the flag is on, to the same kind of admin", async () => {
    const before = await get(`/api/v1/groups/${plain.id}/bot`, "plainOwner");
    expect(before.statusCode).toBe(404);

    await setGroupFeature(plain.id, "group_bots");

    const after = await get(`/api/v1/groups/${plain.id}/bot`, "plainOwner");
    expect(after.statusCode).toBe(200);
    expect(after.json().data.configured).toBe(false);
  });

  /** Switched off again is switched off — not "on but empty". */
  it("takes the surface away again when the flag is turned off", async () => {
    await setGroupFeature(plain.id, "group_bots", false);
    const res = await get(`/api/v1/groups/${plain.id}/bot`, "plainOwner");
    expect(res.statusCode).toBe(404);
  });
});
