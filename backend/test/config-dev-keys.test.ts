import { afterEach, describe, expect, it } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import { DEV_MASTER_KEYS } from "../src/crypto/key-ring.ts";

/**
 * The published dev keys fail closed (config.ts, assertDevKeysAllowed): only a
 * process that says it is development (NODE_ENV set explicitly) AND is local
 * (loopback HOST, or the THETA_ALLOW_DEV_KEYS opt-in) may boot on them.
 */
const REAL_RING = `k1:${Buffer.alloc(32, 7).toString("base64")}`;
const REAL_KEK = Buffer.alloc(32, 4).toString("base64");
const NAMES = [
  "NODE_ENV", "HOST", "THETA_ALLOW_DEV_KEYS", "THETA_MASTER_KEYS", "THETA_ACTIVE_KEY_ID",
  "DATABASE_TLS_DISABLED", "DM_KEY_PROVIDER", "DM_LOCAL_KEK", "OPENBAO_ADDR", "OPENBAO_AUTH",
];
const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));

afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetConfig();
});

/** Starts from a clean slate for every name above, so the vitest env cannot leak in. */
function load(env: Record<string, string>): () => ReturnType<typeof config> {
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, env);
  resetConfig();
  return () => config();
}

const DEV_RING = { THETA_MASTER_KEYS: DEV_MASTER_KEYS, DM_LOCAL_KEK: REAL_KEK };
const DEV_KEK = { THETA_MASTER_KEYS: REAL_RING };

describe("the published dev keys", () => {
  it("are refused with NODE_ENV unset on a non-loopback HOST", () => {
    expect(load({ ...DEV_RING, HOST: "0.0.0.0" })).toThrow(/NODE_ENV is not set[\s\S]*THETA_MASTER_KEYS/);
  });

  it("are refused with NODE_ENV unset even on loopback — the default is not a decision", () => {
    expect(load({ ...DEV_KEK, HOST: "127.0.0.1" })).toThrow(/NODE_ENV is not set[\s\S]*DM_LOCAL_KEK/);
  });

  it("are refused in development on a non-loopback HOST, naming the opt-in", () => {
    // Nothing set but the env and the bind: both dev defaults are in use.
    const run = load({ NODE_ENV: "development", HOST: "0.0.0.0" });
    expect(run).toThrow(/HOST=0\.0\.0\.0 is not a loopback address/);
    expect(run).toThrow(/THETA_MASTER_KEYS[\s\S]*DM_LOCAL_KEK[\s\S]*THETA_ALLOW_DEV_KEYS=1/);
  });

  it("refuses OPENBAO_AUTH=token off loopback", () => {
    expect(
      load({ ...DEV_KEK, NODE_ENV: "development", HOST: "10.0.0.5", DM_KEY_PROVIDER: "openbao", OPENBAO_ADDR: "http://127.0.0.1:8200", OPENBAO_AUTH: "token" }),
    ).toThrow(/OPENBAO_AUTH=token/);
  });

  it("are refused in production (the existing guard)", () => {
    expect(load({ ...DEV_RING, NODE_ENV: "production", DATABASE_TLS_DISABLED: "1" })).toThrow(
      /THETA_MASTER_KEYS must be set in production/,
    );
    // THETA_ALLOW_DEV_KEYS is never honoured in production.
    expect(
      load({ ...DEV_RING, NODE_ENV: "production", DATABASE_TLS_DISABLED: "1", THETA_ALLOW_DEV_KEYS: "1" }),
    ).toThrow(/THETA_MASTER_KEYS must be set in production/);
  });

  it.each(["127.0.0.1", "localhost", "::1", "[::1]", "127.0.1.1"])("are allowed in development on loopback %s", (host) => {
    const cfg = load({ NODE_ENV: "development", HOST: host })();
    expect(cfg.masterKeys.get("k1")).toBeDefined();
  });

  it("are allowed in development with no HOST (it defaults to loopback) and in test", () => {
    expect(load({ NODE_ENV: "development" })).not.toThrow();
    expect(load({ NODE_ENV: "test" })).not.toThrow();
  });

  it("are allowed off loopback with THETA_ALLOW_DEV_KEYS=1", () => {
    expect(load({ NODE_ENV: "development", HOST: "0.0.0.0", THETA_ALLOW_DEV_KEYS: "1" })).not.toThrow();
  });

  it("do not need the opt-in once every key is your own", () => {
    expect(load({ NODE_ENV: "development", HOST: "0.0.0.0", THETA_MASTER_KEYS: REAL_RING, DM_LOCAL_KEK: REAL_KEK })).not.toThrow();
    // The dev KEK is not in use when OpenBao wraps the keys.
    expect(
      load({ HOST: "0.0.0.0", THETA_MASTER_KEYS: REAL_RING, DM_KEY_PROVIDER: "openbao", OPENBAO_ADDR: "http://127.0.0.1:8200" }),
    ).not.toThrow();
  });
});
