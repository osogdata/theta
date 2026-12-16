import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { verifyPassword } from "../src/auth/password.ts";
import {
  AUTH_LIMITS,
  chargeAuthAttempt,
  effectiveLimits,
  elasticCapacity,
  MAX_ELASTIC_ENTRIES,
  PROXIED_FANOUT,
  resetAuthRateLimits,
} from "../src/auth/rate-limit.ts";
import { config, resetConfig } from "../src/config.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, uniq } from "./factories.ts";
import { rotatePassword } from "./auth-helpers.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * OPEN SIGN-UP — src/routes/v1/signup-requests.ts.
 *
 * What these pin: the form answers the same empty 202 for every address,
 * creates nothing but a request and one code mail, and keeps the password
 * hashed; the code typed back makes a new address an active account with the
 * form's name and password, activates a never-activated one with it, and
 * signs an existing one in WITHOUT changing its password; the code has login
 * codes' limits; a password reset ends a request still out.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const CODE = /^(\d{6})$/m;
const PASSWORD = "en-lang-kode-1";

let app: FastifyInstance;
let outbox: MailOutbox;

const post = (url: string, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url, headers: { ...CLIENT, "content-type": "application/json" }, payload });

const form = (email: string, extra: Record<string, unknown> = {}) => ({
  firstName: "Mette",
  lastName: "Hansen",
  email,
  password: PASSWORD,
  ...extra,
});

/** The key each address's last submit answered: what the page sends with the code. */
const keys = new Map<string, string>();
async function submit(payload: Record<string, unknown>) {
  const res = await post("/api/v1/signup-requests", payload);
  const key = res.statusCode === 202 ? (res.json().data?.request as string | undefined) : undefined;
  if (key) keys.set(String(payload.email).trim().toLowerCase(), key);
  return res;
}
const redeemCode = (email: string, code: string, request = keys.get(email.toLowerCase()) ?? "ingen-noegle") =>
  post("/api/v1/signup-requests/redeem-code", { email, code, request });

function lastMail(email: string) {
  const mail = outbox.to(email).at(-1);
  expect(mail?.kind).toBe("signup_code");
  return mail!;
}

function codeFor(email: string): string {
  const code = CODE.exec(lastMail(email).text)?.[1];
  expect(code).toBeTruthy();
  return code!;
}

/** Any six digits but these. */
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");

const userByEmail = async (email: string) =>
  (
    await admin<
      { id: string; active: boolean; password_hash: string | null; first_name: string | null; last_name: string | null }[]
    >`SELECT id, active, password_hash, first_name, last_name FROM users WHERE lower(email) = ${email.toLowerCase()} AND deleted_at IS NULL`
  )[0];

/** Whether an argon2id hash is of `plaintext`. */
const hashOf = async (hash: string, plaintext: string) =>
  (await verifyPassword({ algorithm: "argon2id", hash } as Parameters<typeof verifyPassword>[0], plaintext)).ok;

const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, "");

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

afterAll(async () => {
  restoreMailOutbox();
  await app?.close();
  await closeFactories();
});

beforeEach(() => {
  outbox.clear();
  resetAuthRateLimits();
});

describe("POST /signup-requests", () => {
  it("answers the same empty 202 and sends the same mail for a new, an existing and a never-activated address, and creates no account", async () => {
    const fresh = `${uniq("ny")}@example.test`;
    const member = await createUser({ name: "Har Konto" });
    const half = await createUser({ name: "Halv Konto", active: false });

    const answers = await Promise.all(
      [fresh, member.email.toLowerCase(), half.email.toLowerCase()].map((email) => submit(form(email))),
    );
    expect(answers.map((r) => r.statusCode)).toEqual([202, 202, 202]);
    // The same shape for all three: a random key, and nothing else.
    const keyless = (body: string) => strip(body).replace(/"request":"[^"]*"/, "");
    expect(new Set(answers.map((r) => keyless(r.body))).size).toBe(1);
    const sentKeys = answers.map((r) => r.json().data.request as string);
    expect(new Set(sentKeys).size).toBe(3);

    expect(outbox.all.map((m) => m.kind)).toEqual(["signup_code", "signup_code", "signup_code"]);
    // The same subject but for the send time (one minute may turn between them).
    const subjects = new Set(outbox.all.map((m) => m.subject.replace(/\(kl\. \d\d\.\d\d\)$/, "")));
    expect(subjects.size).toBe(1);
    expect(lastMail(fresh).subject).not.toContain(codeFor(fresh));

    expect(await userByEmail(fresh)).toBeUndefined();
    expect((await userByEmail(half.email))!.active).toBe(false);
  });

  it("keeps the code and the password hashed, and the address lower-cased", async () => {
    const email = `${uniq("rens")}@example.test`;
    await submit(form(email.toUpperCase()));
    const code = codeFor(email);
    const [row] = await admin<{ code_hash: string; password_hash: string; code_expires_at: Date }[]>`
      SELECT code_hash, password_hash, code_expires_at FROM signup_requests WHERE email = ${email}`;
    expect(row!.code_hash).not.toContain(code);
    expect(row!.password_hash).not.toContain(PASSWORD);
    expect(await hashOf(row!.password_hash, PASSWORD)).toBe(true);
    const minutes = (row!.code_expires_at.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
  });

  it("is a 422 for a malformed address, a missing name or a short password, and sends nothing", async () => {
    const answers = await Promise.all([
      submit(form("ikke-en-adresse")),
      submit(form(`${uniq("x")}@example.test`, { lastName: "  " })),
      submit(form(`${uniq("y")}@example.test`, { password: "kort" })),
    ]);
    expect(answers.map((r) => r.statusCode)).toEqual([422, 422, 422]);
    expect(outbox.all).toHaveLength(0);
  });

  it("is refused for everybody alike when the operators switch open sign-up off", async () => {
    process.env.THETA_OPEN_SIGNUP = "0";
    resetConfig();
    try {
      const res = await submit(form(`${uniq("lukket")}@example.test`));
      expect(res.statusCode).toBe(403);
      expect(outbox.all).toHaveLength(0);
    } finally {
      delete process.env.THETA_OPEN_SIGNUP;
      resetConfig();
    }
  });

  it("lets only the newest mail's code work when the form is sent again without the key", async () => {
    const email = `${uniq("igen")}@example.test`;
    await submit(form(email));
    const first = codeFor(email);
    await submit(form(email));
    const second = codeFor(email);
    if (first !== second) expect((await redeemCode(email, first)).statusCode).toBe(401);
    expect((await redeemCode(email, second)).statusCode).toBe(200);
  });

  it("keeps the same browser's earlier code working when it sends its key again (Send igen)", async () => {
    const email = `${uniq("sammevindue")}@example.test`;
    await submit(form(email));
    const key = keys.get(email)!;
    const first = codeFor(email);
    const again = await submit(form(email, { request: key }));
    expect(again.statusCode).toBe(202);
    // The same key back: the page needs nothing new.
    expect(again.json().data.request).toBe(key);
    const second = codeFor(email);
    // The FIRST mail's code still works with it.
    expect((await redeemCode(email, first, key)).statusCode).toBe(200);
    // And spent every code of the key: the second does nothing more.
    expect((await redeemCode(email, second, key)).statusCode).toBe(401);
  });

  it("answers a key the address has no live request for with a new key, and stops the earlier codes", async () => {
    const email = `${uniq("fremmednoegle")}@example.test`;
    await submit(form(email));
    const mine = keys.get(email)!;
    const first = codeFor(email);
    // A key from another address, or made up: ignored.
    const other = `${uniq("anden")}@example.test`;
    await submit(form(other));
    const res = await submit(form(email, { request: keys.get(other)! }));
    expect(res.statusCode).toBe(202);
    const fresh = res.json().data.request as string;
    expect(fresh).not.toBe(mine);
    expect(fresh).not.toBe(keys.get(other));
    const second = codeFor(email);
    // The answer has the same shape as any other.
    expect(Object.keys(res.json().data)).toEqual(["request"]);
    const old = await redeemCode(email, first, mine);
    expect(old.statusCode).toBe(401);
    expect(old.json().error.fields[0].code).toBe("signupCodeExpired");
    expect((await redeemCode(email, second, fresh)).statusCode).toBe(200);
  });

  it("lets another browser's request (another key) stop this one's codes", async () => {
    const email = `${uniq("toevinduer")}@example.test`;
    await submit(form(email));
    const mine = keys.get(email)!;
    const myCode = codeFor(email);
    await submit(form(email, { request: mine }));
    // Another window: no key, or its own.
    await submit(form(email));
    const theirs = keys.get(email)!;
    expect(theirs).not.toBe(mine);
    const res = await redeemCode(email, myCode, mine);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.fields[0].code).toBe("signupCodeExpired");
    expect((await redeemCode(email, codeFor(email), theirs)).statusCode).toBe(200);
  });

  it("keeps at most three live codes per key", async () => {
    const email = `${uniq("tre")}@example.test`;
    await submit(form(email));
    const key = keys.get(email)!;
    const codes = [codeFor(email)];
    for (let i = 0; i < 3; i++) {
      resetAuthRateLimits();
      await submit(form(email, { request: key }));
      codes.push(codeFor(email));
    }
    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM signup_requests WHERE email = ${email} AND confirmed_at IS NULL`;
    expect(row!.n).toBe(3);
    // The first of four is gone; were it the same six digits as a live one, it would still match.
    if (!codes.slice(1).includes(codes[0]!)) {
      const res = await redeemCode(email, codes[0]!, key);
      expect(res.statusCode).toBe(401);
      expect(res.json().error.fields[0].code).toBe("signupCodeWrong");
    }
    expect((await redeemCode(email, codes[1]!, key)).statusCode).toBe(200);
  });
});

describe("POST /signup-requests/redeem-code", () => {
  it("makes a new address an active account with the form's name and password, and signs it in", async () => {
    const email = `${uniq("ny")}@example.test`;
    await submit(form(email, { firstName: " Anne Kathrine ", lastName: "Jensen" }));
    const code = codeFor(email);
    outbox.clear();

    const res = await redeemCode(email.toUpperCase(), code.replace(/(\d{3})/, "$1 "));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.cookies.some((c) => c.name === "_t")).toBe(true);

    const user = await userByEmail(email);
    expect(user).toMatchObject({ active: true, first_name: "Anne Kathrine", last_name: "Jensen" });
    expect(await hashOf(user!.password_hash!, PASSWORD)).toBe(true);
    expect(Number(res.json().data.user.id)).toBe(Number(user!.id));
    expect(outbox.all).toHaveLength(0);

    // Spent: the same code does nothing more.
    expect((await redeemCode(email, code)).statusCode).toBe(401);
  });

  it("spends the code only with the key its own request was given: a newer request by somebody else cannot be taken up", async () => {
    const email = `${uniq("kaploeb")}@example.test`;
    await submit(form(email));
    const mine = keys.get(email)!;
    // Somebody else sends the form for the same address with THEIR password.
    await submit(form(email, { password: "en-fremmeds-kode-7" }));
    const theirs = keys.get(email)!;
    const newestCode = codeFor(email);
    // The owner types the newest mail's code into their own page: refused.
    expect((await redeemCode(email, newestCode, mine)).statusCode).toBe(401);
    expect(await userByEmail(email)).toBeUndefined();
    // Only the browser that sent that request can use it.
    expect((await redeemCode(email, newestCode, theirs)).statusCode).toBe(200);
  });

  it("signs an existing account in and leaves its name and password alone", async () => {
    const member = await createUser({ name: "Har Navn" });
    const email = member.email.toLowerCase();
    const before = (await userByEmail(email))!.password_hash;
    await submit(form(email, { firstName: "Fremmed", lastName: "Person", password: "en-andens-kode-9" }));

    const res = await redeemCode(email, codeFor(email));
    expect(res.statusCode, res.body).toBe(200);
    expect(Number(res.json().data.user.id)).toBe(member.id);
    expect(await userByEmail(email)).toMatchObject({ first_name: "Har", last_name: "Navn", password_hash: before });
  });

  it("activates a never-activated account with the form's password", async () => {
    const half = await createUser({ name: "Halv Konto", active: false });
    const email = half.email.toLowerCase();
    await submit(form(email));
    const res = await redeemCode(email, codeFor(email));
    expect(res.statusCode, res.body).toBe(200);
    const user = await userByEmail(email);
    expect(user!.active).toBe(true);
    expect(await hashOf(user!.password_hash!, PASSWORD)).toBe(true);
  });

  it("answers every refusal with the one 401, and says why in `fields` from the requests alone", async () => {
    const nobody = await redeemCode(`${uniq("ingen")}@example.test`, "123456");
    const email = `${uniq("forkert")}@example.test`;
    await submit(form(email));
    const code = codeFor(email);
    const wrongOne = await redeemCode(email, wrong(code));
    await admin`UPDATE signup_requests SET code_expires_at = now() - interval '1 second' WHERE email = ${email}`;
    const expired = await redeemCode(email, code);

    const answers = [nobody, wrongOne, expired];
    expect(answers.map((r) => r.statusCode)).toEqual([401, 401, 401]);
    expect(answers.map((r) => r.json().error.code)).toEqual(["invalidCredentials", "invalidCredentials", "invalidCredentials"]);
    // The top message is the one older clients already show.
    expect(new Set(answers.map((r) => r.json().error.message)).size).toBe(1);
    expect(answers.map((r) => r.json().error.fields)).toEqual([
      [{ path: "code", code: "signupCodeExpired", message: "Koden virker ikke længere. Tryk 'Send igen' for at få en ny." }],
      [{ path: "code", code: "signupCodeWrong", message: "Koden passer ikke. Tjek de 6 cifre, og prøv igen." }],
      [{ path: "code", code: "signupCodeExpired", message: "Koden virker ikke længere. Tryk 'Send igen' for at få en ny." }],
    ]);
    expect(await userByEmail(email)).toBeUndefined();
  });

  it("says the same for an address with an account and one without: the reasons never read accounts", async () => {
    const member = await createUser({ name: "Har Konto" });
    const answers = [];
    for (const email of [member.email.toLowerCase(), `${uniq("uden")}@example.test`]) {
      await submit(form(email));
      const code = codeFor(email);
      answers.push(await redeemCode(email, wrong(code)));
      // A key of its own but a stranger's guess at the address: nothing to tell.
      answers.push(await redeemCode(email, code, "en-fremmeds-noegle"));
    }
    expect(answers.map((r) => r.json().error.fields[0].code)).toEqual(["signupCodeWrong", "signupCodeExpired", "signupCodeWrong", "signupCodeExpired"]);
    expect(new Set(answers.map((r) => strip(r.body))).size).toBe(2);
  });

  it("spends the code on the fifth wrong guess, and says too many tries", async () => {
    const email = `${uniq("gaet")}@example.test`;
    await submit(form(email));
    const code = codeFor(email);
    const reasons: string[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await redeemCode(email, wrong(code));
      expect(res.statusCode).toBe(401);
      reasons.push(res.json().error.fields[0].code);
    }
    expect(reasons).toEqual(["signupCodeWrong", "signupCodeWrong", "signupCodeWrong", "signupCodeWrong", "signupCodeTooManyTries"]);
    const after = await redeemCode(email, code);
    expect(after.statusCode).toBe(401);
    expect(after.json().error.fields[0].code).toBe("signupCodeTooManyTries");
    expect(await userByEmail(email)).toBeUndefined();
  });

  it("spends all of a key's live codes on the fifth wrong guess", async () => {
    const email = `${uniq("noeglebudget")}@example.test`;
    await submit(form(email));
    const key = keys.get(email)!;
    const first = codeFor(email);
    await submit(form(email, { request: key }));
    const second = codeFor(email);
    const bad = ["000000", "111111", "222222", "333333", "444444", "555555", "666666"].filter(
      (c) => c !== first && c !== second,
    );
    for (let i = 0; i < 5; i++) await redeemCode(email, bad[i]!, key);
    const res = await redeemCode(email, first, key);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.fields[0].code).toBe("signupCodeTooManyTries");
    expect((await redeemCode(email, second, key)).statusCode).toBe(401);
    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM signup_requests WHERE email = ${email} AND code_hash IS NOT NULL`;
    expect(row!.n).toBe(0);
    // "Send igen" with the key mails a code that works.
    resetAuthRateLimits();
    expect((await submit(form(email, { request: key }))).json().data.request).toBe(key);
    expect((await redeemCode(email, codeFor(email), key)).statusCode).toBe(200);
  });

  it("starts the key's five tries again with each Send igen: four typos, a new code, a typo and the right code", async () => {
    const email = `${uniq("forfra")}@example.test`;
    await submit(form(email));
    const key = keys.get(email)!;
    const first = codeFor(email);
    for (let i = 0; i < 4; i++) expect((await redeemCode(email, wrong(first), key)).json().error.fields[0].code).toBe("signupCodeWrong");
    resetAuthRateLimits();
    await submit(form(email, { request: key }));
    const fresh = codeFor(email);
    const typo = ["000000", "111111", "222222"].find((c) => c !== first && c !== fresh)!;
    expect((await redeemCode(email, typo, key)).json().error.fields[0].code).toBe("signupCodeWrong");
    expect((await redeemCode(email, fresh, key)).statusCode).toBe(200);
  });

  it("never tells a key whose tries are spent that somebody else asked for the address since", async () => {
    const email = `${uniq("lur")}@example.test`;
    await submit(form(email));
    const spy = keys.get(email)!;
    const code = codeFor(email);
    for (let i = 0; i < 5; i++) await redeemCode(email, wrong(code), spy);
    const before = await redeemCode(email, wrong(code), spy);
    expect(before.json().error.fields[0].code).toBe("signupCodeTooManyTries");
    // The address's owner starts signing up: another key.
    resetAuthRateLimits();
    await submit(form(email, { password: "ejerens-egen-kode-3" }));
    const after = await redeemCode(email, wrong(code), spy);
    expect(strip(after.body)).toBe(strip(before.body));
    // And asking costs nothing: the polls were not counted against the address.
    const [row] = await admin<{ n: number }[]>`
      SELECT coalesce(sum(failed_attempts), 0)::int AS n FROM signup_requests WHERE email = ${email}`;
    expect(row!.n).toBe(5);
    // The owner's code still works.
    expect((await redeemCode(email, codeFor(email))).statusCode).toBe(200);
  });

  it("leaves one key live when the same address's form is sent twice at once", async () => {
    const email = `${uniq("samtidig")}@example.test`;
    await submit(form(email));
    const key = keys.get(email)!;
    resetAuthRateLimits();
    await Promise.all([submit(form(email, { request: key })), submit(form(email))]);
    const rows = await admin<{ k: string }[]>`
      SELECT DISTINCT request_token_hash AS k FROM signup_requests WHERE email = ${email} AND confirmed_at IS NULL`;
    expect(rows).toHaveLength(1);
  });

  it("signs up with the newest request's name and password when an older mail's code is typed", async () => {
    const email = `${uniq("nyeste")}@example.test`;
    await submit(form(email, { firstName: "Gammel", password: "den-gamle-kode-1" }));
    const key = keys.get(email)!;
    const older = codeFor(email);
    await submit(form(email, { firstName: "Ny", request: key, password: "den-nye-kode-22" }));
    expect((await redeemCode(email, older, key)).statusCode).toBe(200);
    const user = (await userByEmail(email))!;
    expect(user.first_name).toBe("Ny");
    expect(await hashOf(user.password_hash!, "den-nye-kode-22")).toBe(true);
    expect(await hashOf(user.password_hash!, "den-gamle-kode-1")).toBe(false);
  });

  it("refuses codes for an address after ten wrong in a day, a new request's too", async () => {
    const email = `${uniq("loft")}@example.test`;
    await submit(form(email));
    for (let i = 0; i < 5; i++) await redeemCode(email, wrong(codeFor(email)));
    await submit(form(email));
    for (let i = 0; i < 5; i++) await redeemCode(email, wrong(codeFor(email)));
    await submit(form(email));
    resetAuthRateLimits();
    const capped = await redeemCode(email, codeFor(email));
    expect(capped.statusCode).toBe(401);
    expect(capped.json().error.fields[0].code).toBe("signupCodeTooManyTries");

    // A day later the window has rolled.
    await admin`UPDATE signup_requests SET created_at = now() - interval '25 hours' WHERE email = ${email} AND failed_attempts > 0`;
    expect((await redeemCode(email, codeFor(email))).statusCode).toBe(200);
  });

  it("ends a request still out when the account's password is reset", async () => {
    const member = await createUser({ name: "Nulstil Mig" });
    const email = member.email.toLowerCase();
    await submit(form(email));
    const code = codeFor(email);
    await rotatePassword(app, "reset", { id: member.id, email });
    expect((await redeemCode(email, code)).statusCode).toBe(401);
  });
});

/**
 * THE LAUNCH KNOBS — `RATE_LIMIT_SIGNUP_*` (src/config.ts, `OPERATOR_TUNING`
 * in src/auth/rate-limit.ts), for 2026-12-04's ~5,000 sign-ups an hour.
 *
 * What these pin: unset, every number is the table's and the roof is
 * `x PROXIED_FANOUT`, as before; set, the roof and the per-origin number are
 * the operator's, the roof does NOT follow the per-origin number, the
 * per-address number never moves, and the counter store grows with the roof.
 */
describe("the sign-up rate limits an operator can raise", () => {
  const NAMES = [
    "RATE_LIMIT_ENABLED",
    "RATE_LIMIT_SIGNUP_REQUEST_PER_ORIGIN",
    "RATE_LIMIT_SIGNUP_REQUEST_ROOF",
    "RATE_LIMIT_SIGNUP_CONFIRM_PER_ORIGIN",
    "RATE_LIMIT_SIGNUP_CONFIRM_ROOF",
  ] as const;
  const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));

  const use = (env: Partial<Record<(typeof NAMES)[number], string>>) => {
    for (const name of NAMES) if (name !== "RATE_LIMIT_ENABLED") delete process.env[name];
    Object.assign(process.env, { RATE_LIMIT_ENABLED: "1", ...env });
    resetConfig();
    resetAuthRateLimits();
  };

  afterAll(() => {
    for (const name of NAMES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    resetConfig();
  });

  /** What `chargeAuthAttempt` reads. Peer 127.0.0.1 and any other ip: a CLAIMED address, as every one is in prod. */
  const from = (ip: string) =>
    ({ ip, socket: { remoteAddress: "127.0.0.1" }, viewer: { id: null } }) as unknown as Parameters<
      typeof chargeAuthAttempt
    >[0];
  const addr = (i: number) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;

  /** A fresh address and a fresh subject each time, so only the roof can refuse. Answers how many got through. */
  function rotate(bucket: "signupRequest" | "signupConfirm", upTo: number): number {
    for (let i = 0; i < upTo; i++) {
      try {
        chargeAuthAttempt(from(addr(i)), bucket, `ny-${i}@example.test`);
      } catch {
        return i;
      }
    }
    return upTo;
  }

  it("keeps every number as it was when nothing is set", () => {
    use({});
    expect(effectiveLimits("signupRequest")).toEqual({
      allowance: AUTH_LIMITS.signupRequest,
      roofTotal: 1_500,
      roofFailure: 1_500,
    });
    expect(effectiveLimits("signupConfirm")).toEqual({
      allowance: AUTH_LIMITS.signupConfirm,
      roofTotal: 3_000,
      roofFailure: 3_000,
    });
    for (const bucket of Object.keys(AUTH_LIMITS) as (keyof typeof AUTH_LIMITS)[]) {
      const table = AUTH_LIMITS[bucket];
      expect(effectiveLimits(bucket), bucket).toEqual({
        allowance: table,
        roofTotal: table.perOriginTotal * PROXIED_FANOUT,
        roofFailure: table.perOriginFailure * PROXIED_FANOUT,
      });
    }
    expect(elasticCapacity()).toBe(MAX_ELASTIC_ENTRIES);
  });

  it("refuses the 1,501st claimed sign-up of the hour by default, and the 3,001st confirm", () => {
    use({});
    expect(rotate("signupRequest", 1_600)).toBe(1_500);
    expect(rotate("signupConfirm", 3_100)).toBe(3_000);
  });

  it("applies a raised roof to both buckets, total and failure alike", () => {
    use({ RATE_LIMIT_SIGNUP_REQUEST_ROOF: "2000", RATE_LIMIT_SIGNUP_CONFIRM_ROOF: "4000" });
    expect(effectiveLimits("signupRequest")).toMatchObject({ roofTotal: 2_000, roofFailure: 2_000 });
    expect(effectiveLimits("signupConfirm")).toMatchObject({ roofTotal: 4_000, roofFailure: 4_000 });
    expect(rotate("signupRequest", 2_100)).toBe(2_000);
    expect(rotate("signupConfirm", 4_100)).toBe(4_000);
    // Only these two: sign-in's roof is the table's.
    expect(effectiveLimits("signIn")).toMatchObject({ roofTotal: 3_000, roofFailure: 1_500 });
  });

  it("raises the per-origin number without moving the roof, and never the per-address one", () => {
    use({ RATE_LIMIT_SIGNUP_REQUEST_PER_ORIGIN: "300", RATE_LIMIT_SIGNUP_CONFIRM_PER_ORIGIN: "600" });
    expect(effectiveLimits("signupRequest")).toEqual({
      allowance: { ...AUTH_LIMITS.signupRequest, perOriginFailure: 300, perOriginTotal: 300 },
      roofTotal: 1_500,
      roofFailure: 1_500,
    });
    expect(effectiveLimits("signupConfirm").allowance).toMatchObject({ perOriginTotal: 600, perSubject: 10 });

    // One school, 300 people: all through, the 301st refused.
    const school = from("198.51.100.20");
    for (let i = 0; i < 300; i++) chargeAuthAttempt(school, "signupRequest", `elev-${i}@example.test`);
    expect(() => chargeAuthAttempt(school, "signupRequest", "en-for-meget@example.test")).toThrow();

    // One inbox is still five mails an hour, from any number of addresses.
    for (let i = 0; i < 5; i++) chargeAuthAttempt(from(addr(1_000 + i)), "signupRequest", "samme@example.test");
    expect(() => chargeAuthAttempt(from(addr(2_000)), "signupRequest", "samme@example.test")).toThrow();
  });

  it("grows the counter store by the room a raised roof needs", () => {
    use({ RATE_LIMIT_SIGNUP_REQUEST_ROOF: "5000", RATE_LIMIT_SIGNUP_CONFIRM_ROOF: "10000" });
    expect(elasticCapacity()).toBe(MAX_ELASTIC_ENTRIES + 3 * (5_000 - 1_500) + 3 * (10_000 - 3_000));
    // A roof set LOWER than the table's never shrinks it.
    use({ RATE_LIMIT_SIGNUP_REQUEST_ROOF: "100" });
    expect(elasticCapacity()).toBe(MAX_ELASTIC_ENTRIES);
  });

  it("refuses a zero, a fraction and a stray extra zero at boot", () => {
    for (const bad of ["0", "1.5", "1000000"]) {
      use({ RATE_LIMIT_SIGNUP_REQUEST_ROOF: bad });
      expect(() => config(), bad).toThrow(/RATE_LIMIT_SIGNUP_REQUEST_ROOF/);
    }
    use({ RATE_LIMIT_SIGNUP_CONFIRM_PER_ORIGIN: "20000" });
    expect(() => config()).toThrow(/RATE_LIMIT_SIGNUP_CONFIRM_PER_ORIGIN/);
  });

  it("is what the route charges: a per-origin number of 2 refuses the third form from one address", async () => {
    use({ RATE_LIMIT_SIGNUP_REQUEST_PER_ORIGIN: "2" });
    const send = (i: number) =>
      app.inject({
        method: "POST",
        url: "/api/v1/signup-requests",
        headers: { ...CLIENT, "content-type": "application/json", "x-forwarded-for": "203.0.113.44" },
        payload: form(`${uniq(`koe-${i}`)}@example.test`),
      });
    const codes = [(await send(1)).statusCode, (await send(2)).statusCode, (await send(3)).statusCode];
    expect(codes).toEqual([202, 202, 429]);
  });
});
