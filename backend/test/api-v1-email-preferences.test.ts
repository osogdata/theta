import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signWithKeyId } from "../src/crypto/keys.ts";
import {
  EMAIL_TOKEN_TTL_SECONDS,
  emailPreferencesToken,
  verifyEmailPreferencesToken,
} from "../src/modules/notifications/email-token.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createGroup, createUser, uniq, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * OSO-924 — the signed link in a notification mail's footer, and RFC 8058's
 * one-click unsubscribe. The credential opens the EMAIL switches of ONE member
 * and nothing else; everything that is not that is one 404.
 */

let app: FastifyInstance;
const CLIENT = { "x-theta-client": "theta-test/1.0" };
let ada: SeededUser;
let bo: SeededUser;

const EMAIL_KEYS = [
  "dailyDigest",
  "emailActivity",
  "emailEvents",
  "emailGroups",
  "emailInvites",
  "emailMentions",
  "emailMessages",
  "emailModeration",
  "emailNews",
  "emailPosts",
  "emailReactions",
];

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  ada = await createUser({ name: "Ada Lovelace" });
  bo = await createUser({ name: "Bo Bendtsen" });
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

async function prefsRow(userId: number) {
  const [row] = await admin`
    SELECT push_activity, push_posts, email_posts, email_messages, daily_digest, quiet_hours_start
    FROM notification_preferences WHERE user_id = ${userId}`;
  return row;
}

describe("the token", () => {
  it("names the member it was minted for", () => {
    expect(verifyEmailPreferencesToken(emailPreferencesToken(ada.id))).toBe(ada.id);
  });

  it("refuses a forged, re-addressed, expired, wrong-purpose or malformed token", () => {
    const token = emailPreferencesToken(ada.id);
    const [, exp, kid, mac] = token.split(".");
    // A flipped MAC.
    expect(verifyEmailPreferencesToken(`${ada.id}.${exp}.${kid}.${mac!.replace(/^./, (c) => (c === "A" ? "B" : "A"))}`)).toBeNull();
    // Ada's signature under Bo's id.
    expect(verifyEmailPreferencesToken(`${bo.id}.${exp}.${kid}.${mac}`)).toBeNull();
    // A later expiry under the old signature.
    expect(verifyEmailPreferencesToken(`${ada.id}.${Number(exp) + 1}.${kid}.${mac}`)).toBeNull();
    // Past its expiry.
    const later = Date.now() + (EMAIL_TOKEN_TTL_SECONDS + 1) * 1000;
    expect(verifyEmailPreferencesToken(token, later)).toBeNull();
    // The same payload signed for another purpose.
    const media = signWithKeyId("media-url", `email-preferences:${ada.id}:${exp}`);
    expect(verifyEmailPreferencesToken(`${ada.id}.${exp}.${media}`)).toBeNull();
    for (const junk of ["", "abc", `${ada.id}`, `${ada.id}.${exp}`, `-1.${exp}.${kid}.${mac}`]) {
      expect(verifyEmailPreferencesToken(junk)).toBeNull();
    }
  });
});

describe("GET/PATCH /email-preferences/{token}", () => {
  it("answers the email switches and nothing else", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/email-preferences/${emailPreferencesToken(ada.id)}`,
    });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json().data).sort()).toEqual(EMAIL_KEYS);
    // The defaults, for a member who has never saved anything.
    expect(res.json().data.emailMessages).toBe(true);
    expect(res.json().data.emailPosts).toBe(false);
  });

  it("is one 404 for a bad token and for a deleted account", async () => {
    const forged = await app.inject({
      method: "GET",
      url: `/api/v1/email-preferences/${ada.id}.9999999999.k1.AAAA`,
    });
    expect(forged.statusCode).toBe(404);

    const gone = await createUser({ name: "Slettet" });
    const token = emailPreferencesToken(gone.id);
    await admin`UPDATE users SET deleted_at = now() WHERE id = ${gone.id}`;
    const res = await app.inject({ method: "GET", url: `/api/v1/email-preferences/${token}` });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toEqual(forged.json().error);
  });

  it("changes only email switches, and refuses any other field", async () => {
    const url = `/api/v1/email-preferences/${emailPreferencesToken(ada.id)}`;
    // Only the one-click POST is exempt from the client header; the PATCH is
    // the page's, and keeps D6's guard.
    const headerless = await app.inject({ method: "PATCH", url, payload: { emailPosts: true } });
    expect(headerless.statusCode).toBe(403);
    const refused = await app.inject({ method: "PATCH", url, headers: CLIENT, payload: { pushActivity: false } });
    expect(refused.statusCode).toBe(422);
    const quiet = await app.inject({ method: "PATCH", url, headers: CLIENT, payload: { quietHoursStart: 1 } });
    expect(quiet.statusCode).toBe(422);
    // News mail is consent; a forwarded link may only take it away.
    const optIn = await app.inject({ method: "PATCH", url, headers: CLIENT, payload: { emailNews: true } });
    expect(optIn.statusCode).toBe(422);
    expect(await prefsRow(ada.id)).toBeUndefined();

    const res = await app.inject({ method: "PATCH", url, headers: CLIENT, payload: { emailPosts: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.emailPosts).toBe(true);
    expect(await prefsRow(ada.id)).toMatchObject({
      email_posts: true,
      push_activity: true,
      quiet_hours_start: null,
    });
    // Bo is untouched by Ada's link.
    expect(await prefsRow(bo.id)).toBeUndefined();
  });
});

describe("turning every notification mail off", () => {
  it("answers RFC 8058's one-click POST — form body, no client header", async () => {
    const carl = await createUser({ name: "Carl Carlsen" });
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("havn") });
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, posts_override)
      VALUES (${carl.id}, ${group.id}, true)`;

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/email-preferences/${emailPreferencesToken(carl.id)}/unsubscribe`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "List-Unsubscribe=One-Click",
    });
    expect(res.statusCode).toBe(200);
    for (const key of EMAIL_KEYS) expect(res.json().data[key]).toBe(false);

    // Push and the group's own choice survive; only its email is off.
    expect(await prefsRow(carl.id)).toMatchObject({ push_activity: true, push_posts: false });
    const [override] = await admin`
      SELECT posts_override, email_override FROM group_notification_overrides
      WHERE user_id = ${carl.id}`;
    expect(override).toEqual({ posts_override: true, email_override: false });

    // RFC 8058's own examples send it multipart.
    const eva = await createUser({ name: "Eva Esbensen" });
    const multipart = await app.inject({
      method: "POST",
      url: `/api/v1/email-preferences/${emailPreferencesToken(eva.id)}/unsubscribe`,
      headers: { "content-type": "multipart/form-data; boundary=x" },
      payload: '--x\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--x--\r\n',
    });
    expect(multipart.statusCode).toBe(200);
    expect(await prefsRow(eva.id)).toMatchObject({ email_messages: false, daily_digest: false });
  });

  it("refuses the one-click POST with a bad token", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/email-preferences/${bo.id}.9999999999.k1.AAAA/unsubscribe`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "List-Unsubscribe=One-Click",
    });
    expect(res.statusCode).toBe(404);
    expect(await prefsRow(bo.id)).toBeUndefined();
  });

  it("has a signed-in twin on the settings page", async () => {
    const dora = await createUser({ name: "Dora Dahl" });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/me/notification-preferences/unsubscribe",
      headers: { cookie: await signIn(dora.id), ...CLIENT },
    });
    expect(res.statusCode).toBe(200);
    for (const key of EMAIL_KEYS) expect(res.json().data[key]).toBe(false);
    expect(res.json().data.pushActivity).toBe(true);
  });
});
