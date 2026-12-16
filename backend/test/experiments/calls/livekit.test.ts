import { afterEach, describe, expect, it } from "vitest";
import { config, resetConfig } from "../../../src/config.ts";
import { listRoomNames, mintCallToken, requireLivekit, roomName } from "../../../src/experiments/calls/livekit.ts";

const VARS = [
  "THETA_LIVEKIT_URL",
  "THETA_LIVEKIT_API_URL",
  "THETA_LIVEKIT_API_KEY",
  "THETA_LIVEKIT_API_SECRET",
] as const;
const APNS = [
  "THETA_APNS_KEY_ID",
  "THETA_APNS_TEAM_ID",
  "THETA_APNS_KEY",
  "THETA_APNS_TOPIC",
  "THETA_APNS_URL",
  "THETA_APNS_BUNDLE_IDS",
] as const;
const saved = Object.fromEntries([...VARS, ...APNS].map((v) => [v, process.env[v]]));

function setAll(): void {
  process.env.THETA_LIVEKIT_URL = "wss://lk.example.test";
  process.env.THETA_LIVEKIT_API_URL = "http://livekit:7880";
  process.env.THETA_LIVEKIT_API_KEY = "devkey";
  process.env.THETA_LIVEKIT_API_SECRET = "devsecret-devsecret-devsecret-0123";
  resetConfig();
}

afterEach(() => {
  for (const v of [...VARS, ...APNS]) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
  resetConfig();
});

describe("listRoomNames", () => {
  it("is null when LiveKit is not configured: nobody can say which rooms are gone", async () => {
    for (const v of VARS) delete process.env[v];
    resetConfig();
    expect(await listRoomNames(["call_1"])).toBeNull();
  });
});

describe("calls livekit config", () => {
  it("config().livekit is null when any of the four vars is missing", () => {
    for (const missing of VARS) {
      setAll();
      delete process.env[missing];
      resetConfig();
      expect(config().livekit, missing).toBeNull();
    }
    setAll();
    expect(config().livekit).toEqual({
      publicUrl: "wss://lk.example.test",
      apiUrl: "http://livekit:7880",
      apiKey: "devkey",
      apiSecret: "devsecret-devsecret-devsecret-0123",
    });
  });

  it("apnsVoip defaults its url, and is null when one var is missing", () => {
    process.env.THETA_APNS_KEY_ID = "KEYID";
    process.env.THETA_APNS_TEAM_ID = "TEAMID";
    process.env.THETA_APNS_KEY = "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----";
    process.env.THETA_APNS_TOPIC = "dk.theta.app.voip";
    delete process.env.THETA_APNS_URL;
    delete process.env.THETA_APNS_BUNDLE_IDS;
    resetConfig();
    expect(config().apnsVoip).toEqual({
      keyId: "KEYID",
      teamId: "TEAMID",
      key: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
      topic: "dk.theta.app.voip",
      url: "https://api.push.apple.com",
      bundleIds: null,
    });
    // The apps that may register a VoIP token: comma-separated, blanks dropped.
    process.env.THETA_APNS_BUNDLE_IDS = " dk.theta.app , dk.theta.app.dev ,";
    resetConfig();
    expect(config().apnsVoip?.bundleIds).toEqual(["dk.theta.app", "dk.theta.app.dev"]);
    delete process.env.THETA_APNS_TOPIC;
    resetConfig();
    expect(config().apnsVoip).toBeNull();
  });

  it("requireLivekit throws integrationNotConfigured when unset", () => {
    for (const v of VARS) delete process.env[v];
    resetConfig();
    expect(() => requireLivekit()).toThrow(expect.objectContaining({ code: "integrationNotConfigured" }));
  });

  it("mintCallToken embeds identity, room and a 600 s expiry", async () => {
    setAll();
    const jwt = await mintCallToken({
      callId: 42,
      userPublicId: "123456789012345",
      name: "Alice",
      roomName: roomName(42),
    });
    const payload = JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString());
    expect(payload.sub).toBe("123456789012345");
    expect(payload.video.room).toBe("call_42");
    expect(payload.video.roomJoin).toBe(true);
    expect(payload.exp - payload.nbf).toBe(600);
  });
});
