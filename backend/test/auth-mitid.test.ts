import {
  constants,
  createHmac,
  createSign,
  generateKeyPairSync,
  type JsonWebKey,
} from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { clearJwksCache, fetchJwks, verifyIdToken } from "../src/modules/auth/jwt.ts";
import { MITID_ACCEPTED_LEVELS, mitidLevelAccepted } from "../src/modules/auth/mitid-subject.ts";
import { closeFactories } from "./factories.ts";

/**
 * MitID verification — the token verifier.
 *
 * Two layers, tested separately: the token verifier (which is where a mistake
 * lets somebody in as anybody) and the endpoint's binding rules (which are
 * where a mistake lets one identity back two accounts).
 *
 * The JWKS is served by a stubbed `fetch`; the signing key is generated here,
 * so these tests need no network and no Criipto tenant.
 *
 * `verifyIdToken` IS ASYNC AS OF THE `jose` MIGRATION — the library verifies
 * through WebCrypto, which has no synchronous door — so every call below is
 * awaited. That is the only reason any pre-existing test in this file changed;
 * each one still asserts exactly the property it asserted before.
 */

const DOMAIN = "theta-test.criipto.id";
const CLIENT_ID = "urn:theta:test";
const ISSUER = `https://${DOMAIN}`;
const CPR_SECRET = "test-cpr-hmac-secret";
const KID = "test-key-1";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwk = publicKey.export({ format: "jwk" }) as JsonWebKey;
const JWKS = { keys: [{ ...jwk, kid: KID, use: "sig", alg: "RS256" }] };

/**
 * THE SAME KEY, PUBLISHED WITHOUT AN `alg`. RFC 7517 makes `alg` optional and
 * plenty of real JWKS endpoints omit it; when it IS present a JWKS consumer
 * may use it to reject a mismatched header, which would mask the thing the
 * PS256 test below is trying to pin. This fixture removes that safety net so
 * the only thing standing between a PS256 token and acceptance is the
 * `algorithms: ["RS256"]` option in `src/modules/auth/jwt.ts`.
 */
const JWKS_NO_ALG = { keys: [{ ...jwk, kid: KID, use: "sig" }] };

const b64 = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function signToken(
  claims: Record<string, unknown>,
  header: Record<string, unknown> = {},
): string {
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID, ...header });
  const body = b64({
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: "mitid-subject-default",
    exp: Math.floor(Date.now() / 1000) + 300,
    iat: Math.floor(Date.now() / 1000),
    ...claims,
  });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

let realFetch: typeof fetch;
let jwksRequests: string[];

beforeAll(async () => {
  process.env.IDURA_DOMAIN = DOMAIN;
  process.env.IDURA_CLIENT_ID = CLIENT_ID;
  process.env.IDURA_CPR_HMAC_SECRET = CPR_SECRET;
  resetAuthEnv();
  clearJwksCache();

  realFetch = globalThis.fetch;
  jwksRequests = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    jwksRequests.push(url);
    if (url === `https://${DOMAIN}/.well-known/jwks.json`) {
      return new Response(JSON.stringify(JWKS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

});

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env.IDURA_DOMAIN;
  delete process.env.IDURA_CLIENT_ID;
  delete process.env.IDURA_CPR_HMAC_SECRET;
  resetAuthEnv();
  await closeFactories();
});


describe("the id-token verifier", () => {
  const opts = { jwks: JWKS as { keys: JsonWebKey[] }, issuer: ISSUER, audience: CLIENT_ID };

  it("accepts a well-formed token and returns its claims", async () => {
    const claims = await verifyIdToken(signToken({ sub: "abc", uuid: "u-1" }), opts);
    expect(claims?.sub).toBe("abc");
    expect(claims?.uuid).toBe("u-1");
  });

  it("rejects a tampered payload", async () => {
    const token = signToken({ sub: "abc" });
    const [head, , sig] = token.split(".");
    const forged = `${head}.${b64({
      iss: ISSUER,
      aud: CLIENT_ID,
      sub: "somebody-else",
      exp: Math.floor(Date.now() / 1000) + 300,
    })}.${sig}`;
    expect(await verifyIdToken(forged, opts)).toBeNull();
  });

  it('rejects alg: "none" — the unsigned-token attack', async () => {
    const head = b64({ alg: "none", typ: "JWT", kid: KID });
    const body = b64({
      iss: ISSUER,
      aud: CLIENT_ID,
      sub: "abc",
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    expect(await verifyIdToken(`${head}.${body}.`, opts)).toBeNull();
  });

  it("rejects an HS256 token signed with the public key as the secret", async () => {
    const head = b64({ alg: "HS256", typ: "JWT", kid: KID });
    const body = b64({
      iss: ISSUER,
      aud: CLIENT_ID,
      sub: "abc",
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const mac = createHmac("sha256", pem).update(`${head}.${body}`).digest("base64url");
    expect(await verifyIdToken(`${head}.${body}.${mac}`, opts)).toBeNull();
  });

  /**
   * The algorithm allow-list, pinned on its own.
   *
   * `alg: "none"` and `alg: "HS256"` above are refused by more than one thing
   * at once — `jose` will not build a key set for a MAC algorithm and will not
   * verify an unsigned JWS — so neither of them actually proves that
   * `algorithms: ["RS256"]` was passed. PS256 does: it is an RSA signature
   * algorithm over the SAME key, so the key set resolves it happily and the
   * signature is genuinely valid. The only thing that refuses it is our list.
   *
   * DELETE `algorithms: ["RS256"]` FROM `verifyIdToken` AND THIS TEST FAILS —
   * verified by doing exactly that. Nothing else in the file notices.
   */
  it("rejects a PS256 token signed by the very same RSA key", async () => {
    const optsNoAlg = {
      jwks: JWKS_NO_ALG as { keys: JsonWebKey[] },
      issuer: ISSUER,
      audience: CLIENT_ID,
    };

    // The fixture is good: RS256 against this alg-less JWKS still verifies, so
    // a PS256 refusal below is about the algorithm and not about the key.
    expect(await verifyIdToken(signToken({ sub: "abc" }), optsNoAlg)).not.toBeNull();

    const head = b64({ alg: "PS256", typ: "JWT", kid: KID });
    const body = b64({
      iss: ISSUER,
      aud: CLIENT_ID,
      sub: "abc",
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    const signer = createSign("RSA-SHA256");
    signer.update(`${head}.${body}`);
    signer.end();
    const sig = signer
      .sign({
        key: privateKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      })
      .toString("base64url");

    expect(await verifyIdToken(`${head}.${body}.${sig}`, optsNoAlg)).toBeNull();
    expect(await verifyIdToken(`${head}.${body}.${sig}`, opts)).toBeNull();
  });

  it("rejects a token minted for a different audience", async () => {
    expect(await verifyIdToken(signToken({ aud: "urn:somebody:else" }), opts)).toBeNull();
  });

  it("accepts an audience array that contains us", async () => {
    expect(
      await verifyIdToken(signToken({ aud: ["urn:other", CLIENT_ID] }), opts),
    ).not.toBeNull();
  });

  it("rejects a token with no audience at all", async () => {
    const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
    const body = b64({
      iss: ISSUER,
      sub: "abc",
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    const signer = createSign("RSA-SHA256");
    signer.update(`${head}.${body}`);
    signer.end();
    const token = `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
    expect(await verifyIdToken(token, opts)).toBeNull();
  });

  it("rejects a token from a different issuer", async () => {
    expect(await verifyIdToken(signToken({ iss: "https://evil.example" }), opts)).toBeNull();
  });

  it("rejects an expired token", async () => {
    expect(
      await verifyIdToken(signToken({ exp: Math.floor(Date.now() / 1000) - 3600 }), opts),
    ).toBeNull();
  });

  it("rejects a token that is not valid yet", async () => {
    expect(
      await verifyIdToken(signToken({ nbf: Math.floor(Date.now() / 1000) + 3600 }), opts),
    ).toBeNull();
  });

  /**
   * Sixty seconds of clock skew, in both directions.
   *
   * `jose`'s `clockTolerance` DEFAULTS TO ZERO, so this is not something the
   * library gives us — `verifyIdToken` passes `clockTolerance: 60` because the
   * file's contract has always allowed a minute of drift between us and the
   * broker. DELETE THAT OPTION AND BOTH EXPECTATIONS BELOW FAIL — verified by
   * doing exactly that.
   */
  it("allows 60s of clock skew on exp and nbf", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await verifyIdToken(signToken({ exp: now - 30 }), opts)).not.toBeNull();
    expect(
      await verifyIdToken(signToken({ exp: now + 300, nbf: now + 30 }), opts),
    ).not.toBeNull();

    // And the skew is a minute, not an afternoon.
    expect(await verifyIdToken(signToken({ exp: now - 300 }), opts)).toBeNull();
    expect(
      await verifyIdToken(signToken({ exp: now + 3600, nbf: now + 300 }), opts),
    ).toBeNull();
  });

  /**
   * `iat` IN THE FUTURE. `jose` looks at `iat` only when `maxTokenAge` is set,
   * and `maxTokenAge` would additionally impose a maximum age this file has
   * never had — so the half we want is enforced by hand in `verifyIdToken`.
   * DELETE THAT `if` AND THIS TEST FAILS.
   */
  it("rejects a token issued an hour in the future", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(
      await verifyIdToken(signToken({ iat: now + 3600, exp: now + 7200 }), opts),
    ).toBeNull();
    // Within the skew it is fine.
    expect(await verifyIdToken(signToken({ iat: now + 30 }), opts)).not.toBeNull();
  });

  it("rejects a token whose kid is not in the JWKS", async () => {
    expect(await verifyIdToken(signToken({}, { kid: "some-other-key" }), opts)).toBeNull();
  });

  /**
   * `exp` IS MANDATORY HERE. `jose` treats it as optional — a token without one
   * simply never expires — so `verifyIdToken` passes `requiredClaims: ["exp"]`.
   * DELETE THAT AND THIS TEST FAILS.
   */
  it("rejects a token with no exp at all", async () => {
    const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
    const body = b64({ iss: ISSUER, aud: CLIENT_ID, sub: "abc" });
    const signer = createSign("RSA-SHA256");
    signer.update(`${head}.${body}`);
    signer.end();
    const token = `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
    expect(await verifyIdToken(token, opts)).toBeNull();
  });

  it("rejects garbage", async () => {
    expect(await verifyIdToken("not.a.jwt", opts)).toBeNull();
    expect(await verifyIdToken("onlyonepart", opts)).toBeNull();
  });

  it("rejects a malformed JWKS rather than throwing", async () => {
    const broken = { jwks: { keys: "nope" } as unknown as { keys: JsonWebKey[] }, issuer: ISSUER, audience: CLIENT_ID };
    expect(await verifyIdToken(signToken({}), broken)).toBeNull();
  });
});

/**
 * Every failure looks the same from outside.
 *
 * This is the property the library actively works AGAINST. `node:crypto`
 * returned a boolean and the old code turned every branch into `return null`;
 * `jose` throws `JWTExpired`, `JWTClaimValidationFailed` (naming the claim!),
 * `JWKSNoMatchingKey`, `JOSEAlgNotAllowed` and `JWSSignatureVerificationFailed`
 * — each one a precise description of which check an attacker just failed. If
 * any of that escapes `verifyIdToken`, the one caller
 * (`POST /me/identity-verification`, which answers a single `validationFailed`
 * for all of them) becomes an oracle: mint tokens, read the reason, iterate
 * until the reason changes, and you have learned the issuer, the audience and
 * which `kid` is live without ever holding a key.
 *
 * So: every distinguishable failure must produce the SAME value, and no
 * failure may produce an exception at all.
 */
describe("verification failures are indistinguishable to the caller", () => {
  const opts = { jwks: JWKS as { keys: JsonWebKey[] }, issuer: ISSUER, audience: CLIENT_ID };

  it("collapses every kind of failure to exactly null, and never throws", async () => {
    const now = Math.floor(Date.now() / 1000);

    const tamperedSignature = (() => {
      const token = signToken({ sub: "abc" });
      const [head, body, sig] = token.split(".");
      const flipped = Buffer.from(String(sig), "base64url");
      flipped[0] = (flipped[0] ?? 0) ^ 0xff;
      return `${head}.${body}.${flipped.toString("base64url")}`;
    })();

    const cases: Array<[string, string]> = [
      ["bad aud", signToken({ aud: "urn:somebody:else" })],
      ["bad iss", signToken({ iss: "https://evil.example" })],
      ["expired", signToken({ exp: now - 3600 })],
      ["wrong kid", signToken({}, { kid: "some-other-key" })],
      ["tampered signature", tamperedSignature],
      ["not yet valid", signToken({ nbf: now + 3600 })],
      ["no exp", signToken({ exp: undefined })],
      ["alg none", `${b64({ alg: "none", typ: "JWT", kid: KID })}.${b64({ iss: ISSUER, aud: CLIENT_ID, exp: now + 300 })}.`],
      ["garbage", "not.a.jwt"],
    ];

    const seen: unknown[] = [];
    for (const [label, token] of cases) {
      let outcome: unknown;
      try {
        outcome = await verifyIdToken(token, opts);
      } catch (error) {
        // A thrown error is itself the leak: it carries the reason AND it is a
        // different observable outcome from `null`.
        throw new Error(`"${label}" threw instead of returning null: ${String(error)}`);
      }
      // Not `toBeNull()` — `Object.is` against the FIRST outcome, so the
      // assertion is "identical to every other failure", not merely "falsy".
      expect(Object.is(outcome, seen[0] ?? null), `"${label}" was distinguishable`).toBe(true);
      seen.push(outcome);
    }

    expect(seen).toEqual(new Array(cases.length).fill(null));
    expect(new Set(seen).size).toBe(1);
  });

  it("leaks nothing through the JWKS fetch path either", async () => {
    // A domain the stubbed fetch answers 404 for: still `null`, never a reason.
    expect(await fetchJwks("nowhere.example.test")).toBeNull();
    expect(jwksRequests.at(-1)).toBe("https://nowhere.example.test/.well-known/jwks.json");
  });
});

/**
 * The route half moved with the route. The verifier stayed.
 *
 * `POST /theta/mitid/verify` was deleted by Step 4;
 * `POST /api/v1/me/identity-verification` is the operation now, and its
 * behaviour — binding the identity, storing only the HMAC, the 409 when the
 * identity already backs another account, idempotence for the same account,
 * the refusal of an unsigned or alien token, and the two-flow race — is pinned
 * in test/api-v1-auth.test.ts under "#11 — POST /me/identity-verification".
 *
 * WHAT COULD NOT MOVE, AND IS WHY THIS FILE SURVIVES: everything above.
 * `verifyIdToken` is a pure function in `src/modules/auth/jwt.ts`, it is the
 * single thing standing between a stranger and any account on the platform,
 * and a route test can only ever exercise the paths its own fixture happens to
 * produce. The algorithm-confusion cases in particular — an HS256 token signed
 * with the PUBLIC KEY as the secret, and a PS256 token signed with the real
 * private key — cannot be reached through the route at all, because the route
 * hands the verifier a token the test had to mint correctly to get there.
 */

/**
 * OSO-2333: the level of assurance, read from the signed token. Idura names it
 * in `authenticationtype`; a standard `acr` is read too. Each one present must
 * be substantial or high, and a token naming neither is refused. The routes'
 * half is in test/api-v1-auth.test.ts, test/mitid-app-flow.test.ts and
 * test/two-step-passkeys.test.ts.
 */
describe("the MitID level of assurance", () => {
  const LOW = "urn:grn:authn:dk:mitid:low";
  const SUBSTANTIAL = "urn:grn:authn:dk:mitid:substantial";
  const HIGH = "urn:grn:authn:dk:mitid:high";

  it("accepts substantial and high, in either claim", () => {
    expect([...MITID_ACCEPTED_LEVELS].sort()).toEqual([HIGH, SUBSTANTIAL]);
    for (const level of [SUBSTANTIAL, HIGH]) {
      expect(mitidLevelAccepted({ authenticationtype: level })).toBe(true);
      expect(mitidLevelAccepted({ acr: level })).toBe(true);
      expect(mitidLevelAccepted({ acr: level, authenticationtype: SUBSTANTIAL })).toBe(true);
    }
  });

  it("refuses low, a missing level, and anything that is not one of the two", () => {
    for (const claims of [
      {},
      { authenticationtype: LOW },
      { acr: LOW },
      { acr: LOW, authenticationtype: SUBSTANTIAL },
      { acr: HIGH, authenticationtype: LOW },
      { authenticationtype: "urn:grn:authn:dk:mitid:business" },
      { authenticationtype: SUBSTANTIAL.toUpperCase() },
      { authenticationtype: [SUBSTANTIAL] },
      { acr: null, authenticationtype: SUBSTANTIAL },
      { loA: "SUBSTANTIAL" },
    ]) {
      expect(mitidLevelAccepted(claims), JSON.stringify(claims)).toBe(false);
    }
  });
});
