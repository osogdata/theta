import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../../../src/config.ts";
import { callsRepo, notificationsRepo, withData } from "../../../src/data/index.ts";
import { buildServer } from "../../../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "../../factories.ts";
import { signIn } from "../../groups-factories.ts";

/**
 * AN IPHONE'S VOIP TOKEN, AND THE `calls` CAPABILITY (OSO-1655, spec §3.1
 * rule 5 and §4 `apns_voip_tokens`).
 *
 *  - `POST /me/push-subscriptions` takes `kind: "voip"` and answers the same
 *    201 as the other kinds; `GET` lists it and `DELETE` removes it, as an
 *    Expo row. A token moves to whoever registers it last.
 *  - An Expo subscription whose build said `calls` is a device that can ring.
 */

let app: FastifyInstance;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});

/** APNs configured, and these apps (`THETA_APNS_BUNDLE_IDS`) allowed to register. */
const APNS = {
  THETA_APNS_KEY_ID: "KEYID",
  THETA_APNS_TEAM_ID: "TEAMID",
  THETA_APNS_KEY: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
  THETA_APNS_TOPIC: "dk.theta.app.voip",
  THETA_APNS_BUNDLE_IDS: "dk.theta.app,dk.theta.app.dev",
} as const;
const savedEnv = Object.fromEntries(Object.keys(APNS).map((k) => [k, process.env[k]]));

function allowBundleIds(): void {
  Object.assign(process.env, APNS);
  resetConfig();
}

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfig();
});

afterAll(async () => {
  await app.close();
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

async function person(name: string): Promise<SeededUser> {
  const user = await createUser({ name });
  cookies[user.id] = await signIn(user.id);
  return user;
}

/** A PushKit token: hex, 64 characters on every iPhone so far. */
function voipToken(): string {
  return Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

async function subscribe(user: SeededUser, payload: Record<string, unknown>) {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/me/push-subscriptions",
    headers: { cookie: cookies[user.id]!, ...CLIENT, "content-type": "application/json" },
    payload,
  });
  return { status: res.statusCode, body: res.json(), headers: res.headers };
}

async function list(user: SeededUser, query = "") {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/me/push-subscriptions${query}`,
    headers: { cookie: cookies[user.id]!, ...CLIENT },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data as { id: string; kind: string; deviceToken: string | null }[];
}

async function stored(token: string) {
  return admin<{ user_id: string; env: string; bundle_id: string | null }[]>`
    SELECT user_id, env, bundle_id FROM apns_voip_tokens WHERE token = ${token}`;
}

describe("POST /me/push-subscriptions kind voip", () => {
  it("registers a voip token (201) and re-registering is idempotent", async () => {
    allowBundleIds();
    const ada = await person("Ada Ringer");
    const token = voipToken();
    const body = { kind: "voip", deviceToken: token, env: "sandbox", bundleId: "dk.theta.app.dev" };

    const first = await subscribe(ada, body);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.data).toMatchObject({
      kind: "voip",
      endpoint: null,
      deviceToken: token,
      userAgent: null,
      platform: "ios",
      errorCount: 0,
      can: { delete: true },
    });
    expect(first.body.data.id).toMatch(/^voip_[1-9][0-9]*$/);
    expect(first.headers.location).toBe(`/api/v1/me/push-subscriptions/${first.body.data.id}`);

    const again = await subscribe(ada, { ...body, env: "production" });
    expect(again.status).toBe(201);
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(await stored(token)).toEqual([{ user_id: String(ada.id), env: "production", bundle_id: "dk.theta.app.dev" }]);

    // Without `bundleId` the column is NULL, never a stale value.
    await subscribe(ada, { kind: "voip", deviceToken: token, env: "sandbox" });
    expect((await stored(token))[0]!.bundle_id).toBeNull();

    expect((await list(ada)).map((r) => r.id)).toEqual([first.body.data.id]);
    expect((await list(ada, "?kind=voip")).map((r) => r.id)).toEqual([first.body.data.id]);
    expect((await list(ada, `?deviceToken=${token}`)).map((r) => r.id)).toEqual([first.body.data.id]);
    expect(await list(ada, "?kind=expo")).toEqual([]);

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/v1/me/push-subscriptions/${first.body.data.id}`,
      headers: { cookie: cookies[ada.id]!, ...CLIENT },
    });
    expect(removed.statusCode).toBe(204);
    expect(await stored(token)).toEqual([]);
  });

  it("a bundle id that is not on THETA_APNS_BUNDLE_IDS is 422 validationFailed on bundleId", async () => {
    allowBundleIds();
    const ada = await person("Ada Ringer");
    const token = voipToken();
    const res = await subscribe(ada, { kind: "voip", deviceToken: token, env: "sandbox", bundleId: "com.example.other" });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error.code).toBe("validationFailed");
    expect(res.body.error.fields).toEqual([expect.objectContaining({ path: "bundleId", code: "validationFailed" })]);
    expect(await stored(token)).toEqual([]);
  });

  it("without THETA_APNS_BUNDLE_IDS the bundle id is not stored: the configured topic rings", async () => {
    delete process.env.THETA_APNS_BUNDLE_IDS;
    resetConfig();
    const ada = await person("Ada Ringer");
    const token = voipToken();
    const res = await subscribe(ada, { kind: "voip", deviceToken: token, env: "sandbox", bundleId: "com.example.other" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await stored(token)).toEqual([{ user_id: String(ada.id), env: "sandbox", bundle_id: null }]);
  });

  it("the same token re-registered by another user moves to that user", async () => {
    const [ada, bo] = [await person("Ada Ringer"), await person("Bo Svarer")];
    const token = voipToken();
    const mine = await subscribe(ada, { kind: "voip", deviceToken: token, env: "sandbox" });
    expect(mine.status).toBe(201);

    // Somebody else's id answers 204 and deletes nothing.
    const foreign = await app.inject({
      method: "DELETE",
      url: `/api/v1/me/push-subscriptions/${mine.body.data.id}`,
      headers: { cookie: cookies[bo.id]!, ...CLIENT },
    });
    expect(foreign.statusCode).toBe(204);
    expect(await stored(token)).toHaveLength(1);

    const theirs = await subscribe(bo, { kind: "voip", deviceToken: token, env: "sandbox" });
    expect(theirs.status).toBe(201);
    expect(theirs.body.data.id).toBe(mine.body.data.id);
    expect((await stored(token)).map((r) => r.user_id)).toEqual([String(bo.id)]);
    expect(await list(ada)).toEqual([]);
    expect((await list(bo)).map((r) => r.id)).toEqual([mine.body.data.id]);
  });

  it("refuses a token that is not hex and a bundle id with other characters (422)", async () => {
    const ada = await person("Ada Ringer");
    for (const body of [
      { kind: "voip", deviceToken: "not-a-token", env: "sandbox" },
      { kind: "voip", deviceToken: voipToken(), env: "staging" },
      { kind: "voip", deviceToken: voipToken(), env: "sandbox", bundleId: "dk.theta app" },
      { kind: "voip", deviceToken: voipToken(), env: "sandbox", platform: "ios" },
    ]) {
      expect((await subscribe(ada, body)).status, JSON.stringify(body)).toBe(422);
    }
  });
});

describe("the `calls` capability", () => {
  it('an Expo subscription with capabilities ["calls"] is stored and counted by callableOthers', async () => {
    const [ada, bo] = [await person("Ada Ringer"), await person("Bo Svarer")];
    for (const user of [ada, bo]) {
      await admin`INSERT INTO user_features (user_id, feature, enabled, opted_in)
                  VALUES (${user.id}, 'calls', true, true)`;
    }
    const [conv] = await admin<{ id: string }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${ada.id}) RETURNING id`;
    const conversationId = Number(conv!.id);
    for (const user of [ada, bo]) {
      await admin`INSERT INTO conversation_participants (conversation_id, user_id, state)
                  VALUES (${conversationId}, ${user.id}, 'accepted')`;
    }
    const callable = () =>
      withData({ id: ada.id, isStaff: false }, (ctx) => callsRepo.callableOthersFor(ctx, [conversationId]));
    expect((await callable()).get(conversationId) ?? 0).toBe(0);

    const expoToken = `ExponentPushToken[calls-${bo.id}]`;
    const created = await subscribe(bo, {
      kind: "expo",
      deviceToken: expoToken,
      platform: "android",
      capabilities: ["activity-push", "calls"],
    });
    expect(created.status).toBe(201);
    const [row] = await admin<{ capabilities: string[] }[]>`
      SELECT capabilities FROM expo_push_subscriptions WHERE expo_token = ${expoToken}`;
    expect(row!.capabilities).toEqual(["activity-push", "calls"]);

    expect((await callable()).get(conversationId)).toBe(1);
  });
});
