import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * SPØRGSMÅL OG SVAR — `/feedback-faq`. Anybody reads the list, signed in or
 * not; only a site admin saves it (a site moderator does not), and a save
 * replaces the whole list in the order given.
 */

let app: FastifyInstance;
let siteAdmin: SeededUser;
let siteModerator: SeededUser;
let member: SeededUser;
const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

const read = (user?: SeededUser) =>
  app.inject({
    method: "GET",
    url: "/api/v1/feedback-faq",
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });
const save = (user: SeededUser | null, payload: object) =>
  app.inject({
    method: "PUT",
    url: "/api/v1/feedback-faq",
    headers: { ...CLIENT, ...(user ? { cookie: cookies[user.id]! } : {}) },
    payload,
  });

const list = [
  {
    name: "Venner",
    questions: [
      { question: "Kan man være venner på Theta?", answer: "Ikke lige nu.\n\nMåske senere." },
      { question: "Kan jeg følge nogen?", answer: "Nej." },
    ],
  },
  { name: "Grupper", questions: [] },
];

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  siteAdmin = await createUser({ name: "Siteadmin", admin: true });
  siteModerator = await createUser({ name: "Sitemoderator" });
  member = await createUser({ name: "Medlem" });
  await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;
  for (const user of [siteAdmin, siteModerator, member]) cookies[user.id] = await signIn(user.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("GET/PUT /feedback-faq", () => {
  it("lets a site admin save the whole list, in order", async () => {
    const res = await save(siteAdmin, { topics: list });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ topics: list, can: { edit: true } });
  });

  it("is read by anybody, and says who may edit", async () => {
    const anonymous = await read();
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json().data).toEqual({ topics: list, can: { edit: false } });
    expect((await read(member)).json().data.can.edit).toBe(false);
    expect((await read(siteModerator)).json().data.can.edit).toBe(false);
    expect((await read(siteAdmin)).json().data.can.edit).toBe(true);
  });

  it("replaces the list: what is left out is gone", async () => {
    const next = [{ name: "Grupper", questions: [{ question: "Hvordan?", answer: "Sådan." }] }];
    expect((await save(siteAdmin, { topics: next })).statusCode).toBe(200);
    expect((await read()).json().data.topics).toEqual(next);
  });

  it("refuses everybody but a site admin, and changes nothing", async () => {
    const before = (await read()).json().data.topics;
    expect((await save(null, { topics: [] })).statusCode).toBe(401);
    expect((await save(member, { topics: [] })).statusCode).toBe(403);
    expect((await save(siteModerator, { topics: [] })).statusCode).toBe(403);
    expect((await read()).json().data.topics).toEqual(before);
  });

  it("refuses an empty field", async () => {
    const res = await save(siteAdmin, { topics: [{ name: " ", questions: [] }] });
    expect(res.statusCode).toBe(422);
  });
});
