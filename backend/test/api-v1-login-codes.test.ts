import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { landingPath } from "../src/routes/v1/login-codes.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, uniq, type SeededUser } from "./factories.ts";
import { hashPassword } from "../src/auth/password.ts";
import { signIn } from "./groups-factories.ts";
import { BROWSER, createEmailToken, expectBodyToken, expectCookieOnly } from "./auth-helpers.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * LOG IN WITH A CODE FROM AN EMAIL (OSO-866) — src/routes/v1/login-codes.ts.
 *
 * What these pin, beyond "it signs in": the request never says whether an
 * address has an account; the mail carries the code and no link; five wrong
 * guesses spend a code, ten a day refuse codes for the account, and neither
 * can be raced past by sending the guesses at once.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const OWNER_PASSWORD = "hemmeligt-og-langt-123";

let app: FastifyInstance;
let outbox: MailOutbox;

const strip = (body: string): string =>
  body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

function call(options: InjectOptions & { url: string }) {
  return app.inject({
    ...options,
    headers: {
      ...(options.payload === undefined ? {} : { "content-type": "application/json" }),
      ...CLIENT,
      ...((options.headers as Record<string, string> | undefined) ?? {}),
    },
  });
}

const seedAccount = (overrides: Parameters<typeof createUser>[0] = {}): Promise<SeededUser> =>
  createUser({ active: true, name: "Test Bruger", ...overrides });

/** Ask for a mail and read the code out of it. */
async function requestCode(
  email: string,
  extra: { redirect?: string | null; client?: "app" | "web" } = {},
): Promise<{ code: string }> {
  const res = await call({ method: "POST", url: "/api/v1/login-codes", payload: { email, ...extra } });
  expect(res.statusCode).toBe(202);
  const mail = outbox.to(email).at(-1)!;
  const code = /^(\d{6})$/m.exec(mail.text)?.[1];
  expect(code).toBeTruthy();
  return { code: code! };
}

const redeemCode = (email: string, code: string) =>
  call({ method: "POST", url: "/api/v1/login-codes/redeem", payload: { email, code } });

/** A six-digit code that is not `code`. */
const wrong = (code: string, n = 1): string =>
  ((Number(code) + n) % 1_000_000).toString().padStart(6, "0");

const sessionCount = async (userId: number): Promise<number> =>
  Number(
    (await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${userId}`)[0]!.n,
  );

const loginRows = (userId: number) =>
  admin<{ failed_attempts: number; confirmed_at: Date | null }[]>`
    SELECT failed_attempts, confirmed_at FROM email_tokens
     WHERE user_id = ${userId} AND scope = 'login' ORDER BY id`;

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

describe("POST /api/v1/login-codes", () => {
  it("always 202 and the same body, whether or not the account exists", async () => {
    const user = await seedAccount();
    const known = await call({ method: "POST", url: "/api/v1/login-codes", payload: { email: user.email } });
    const unknown = await call({
      method: "POST",
      url: "/api/v1/login-codes",
      payload: { email: `${uniq("ghost")}@example.test` },
    });

    expect(known.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(202);
    expect(strip(unknown.body)).toBe(strip(known.body));
    expect(outbox.ofKind("login_code")).toHaveLength(1);
    expect(outbox.to(user.email)).toHaveLength(1);
  });

  it("puts the code in the body and never in the subject", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email);
    const mail = outbox.to(user.email)[0]!;
    expect(mail.subject).not.toContain(code);
    expect(mail.html).toContain(code);
  });

  it("sends NOTHING to an account that never finished activation", async () => {
    const user = await seedAccount({ active: false });
    const res = await call({ method: "POST", url: "/api/v1/login-codes", payload: { email: user.email } });
    expect(res.statusCode).toBe(202);
    expect(outbox.to(user.email)).toHaveLength(0);
  });

  it("requires X-Theta-Client — a cross-site form must not be a mail cannon", async () => {
    const user = await seedAccount();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/login-codes",
      headers: { "content-type": "application/json" },
      payload: { email: user.email },
    });
    expect(res.statusCode).toBe(403);
    expect(outbox.to(user.email)).toHaveLength(0);
  });

  it("asking again expires the previous code", async () => {
    const user = await seedAccount();
    const first = await requestCode(user.email);
    const second = await requestCode(user.email);

    expect((await redeemCode(user.email, first.code)).statusCode).toBe(401);
    expect((await redeemCode(user.email, second.code)).statusCode).toBe(200);
  });
});

describe("POST /api/v1/login-codes/redeem", () => {
  it("signs in with the code, and leaves other sessions alone", async () => {
    const user = await seedAccount();
    await admin`
      INSERT INTO sessions (user_id, token_hash, expires_at)
      VALUES (${user.id}, ${uniq("other-session")}, now() + interval '1 day')`;
    const { code } = await requestCode(user.email);

    const res = await redeemCode(user.email, code);
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: { token: string; user: { id: number } } }>().data;
    expect(data.user.id).toBe(user.id);
    // Both carriers, as `POST /sessions`: the cookie for the web…
    expect(res.cookies.find((c) => c.name === "_t" && c.value !== "")).toBeTruthy();
    // …and the bearer token for the app.
    const me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${data.token}` },
    });
    expect(me.json<{ data: { id: number } | null }>().data?.id).toBe(user.id);
    expect(await sessionCount(user.id)).toBe(2);
  });

  it("a code signs in once", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email);
    expect((await redeemCode(user.email, code)).statusCode).toBe(200);
    expect((await redeemCode(user.email, code)).statusCode).toBe(401);
  });

  it("takes the code with the spaces a copy from the mail can carry", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email);
    const spaced = `${code.slice(0, 3)} ${code.slice(3)} `;
    expect((await redeemCode(user.email, spaced)).statusCode).toBe(200);
  });

  it("refuses an expired code", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email);
    await admin`
      UPDATE email_tokens SET expires_at = now() - interval '1 second'
       WHERE user_id = ${user.id} AND scope = 'login'`;
    expect((await redeemCode(user.email, code)).statusCode).toBe(401);
  });

  it("answers every refusal the same: unknown address, no code, wrong code", async () => {
    const user = await seedAccount();
    const noCode = await redeemCode(user.email, "123456");
    const unknown = await redeemCode(`${uniq("ghost")}@example.test`, "123456");
    const { code } = await requestCode(user.email);
    const wrongCode = await redeemCode(user.email, wrong(code));

    for (const res of [noCode, unknown, wrongCode]) {
      expect(res.statusCode).toBe(401);
      expect(res.json<{ error: { code: string } }>().error.code).toBe("invalidCredentials");
    }
    expect(strip(unknown.body)).toBe(strip(wrongCode.body));
    expect(strip(noCode.body)).toBe(strip(wrongCode.body));
  });

  it("five wrong guesses spend the code — the right one no longer works", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email);
    for (let i = 1; i <= 5; i++) {
      expect((await redeemCode(user.email, wrong(code, i))).statusCode).toBe(401);
    }
    expect((await redeemCode(user.email, code)).statusCode).toBe(401);
    expect(await sessionCount(user.id)).toBe(0);
  });

  it("concurrent guesses cannot race past the five-try cap", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => redeemCode(user.email, wrong(code, i + 1))),
    );
    expect(results.every((r) => r.statusCode === 401)).toBe(true);

    // The row lock queues them: exactly five were counted, and the rest found
    // the code already spent. Without the lock all ten read it as unspent.
    const [row] = await loginRows(user.id);
    expect(row!.failed_attempts).toBe(5);
    expect(row!.confirmed_at).not.toBeNull();
  });

  it("ten wrong codes in a day refuse codes for the account, without spending the right one", async () => {
    const user = await seedAccount();
    // Two codes, five wrong guesses each: ten in the window.
    for (let round = 0; round < 2; round++) {
      const { code } = await requestCode(user.email);
      for (let i = 1; i <= 5; i++) await redeemCode(user.email, wrong(code, i));
      // The per-process limiter would stop this at its own ceiling; the cap
      // under test is the one in Postgres, which has to hold without it.
      resetAuthRateLimits();
    }

    const { code } = await requestCode(user.email);
    expect((await redeemCode(user.email, code)).statusCode).toBe(401);
    // Refusing the right code must not count as another wrong one, nor spend it.
    const rows = await loginRows(user.id);
    expect(rows.at(-1)!.failed_attempts).toBe(0);
    expect(rows.at(-1)!.confirmed_at).toBeNull();
  });

  it("the daily window rolls: wrong codes older than 24 hours no longer count", async () => {
    const user = await seedAccount();
    for (let round = 0; round < 2; round++) {
      const { code } = await requestCode(user.email);
      for (let i = 1; i <= 5; i++) await redeemCode(user.email, wrong(code, i));
      resetAuthRateLimits();
    }
    await admin`
      UPDATE email_tokens SET created_at = now() - interval '25 hours'
       WHERE user_id = ${user.id} AND scope = 'login'`;

    const { code } = await requestCode(user.email);
    expect((await redeemCode(user.email, code)).statusCode).toBe(200);
  });

  it("a suspended account is refused, and the code is not spent", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email);
    await admin`UPDATE users SET suspended_till = now() + interval '1 day' WHERE id = ${user.id}`;

    expect((await redeemCode(user.email, code)).statusCode).toBe(401);
    expect(await sessionCount(user.id)).toBe(0);

    await admin`UPDATE users SET suspended_till = NULL WHERE id = ${user.id}`;
    expect((await redeemCode(user.email, code)).statusCode).toBe(200);
  });
});

/**
 * THE MAIL IS CODE-ONLY (2026-12-01), like the sign-up mail: no button, no
 * link, and `redirect` / `client` — which shaped the link — are accepted and
 * ignored, because an installed app still sends `client: "app"`.
 */
describe("POST /api/v1/login-links/redeem — retired", () => {
  // Kept for apps installed before the mails went code-only: a 410 is their "link expired".
  it("answers 410 for any token and signs nobody in", async () => {
    const user = await seedAccount();
    const token = await createEmailToken({ userId: user.id, email: user.email, scope: "login" });
    const before = await sessionCount(user.id);
    const res = await call({ method: "POST", url: "/api/v1/login-links/redeem", payload: { token } });
    expect(res.statusCode, res.body).toBe(410);
    expect(await sessionCount(user.id)).toBe(before);
  });
});

describe("POST /api/v1/login-codes — the mail", () => {
  it("carries the code and no link", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email);
    const mail = outbox.to(user.email).at(-1)!;
    expect(mail.subject).toBe("Log ind på Theta");
    expect(mail.text).toContain(code);
    expect(mail.text).not.toMatch(/https?:\/\//);
    expect(mail.html).not.toContain("/adgang/");
  });

  it("takes the old redirect and client fields, and the code still signs in", async () => {
    const user = await seedAccount();
    const { code } = await requestCode(user.email, { redirect: "/grupper/haven", client: "app" });
    expect((await redeemCode(user.email, code)).statusCode).toBe(200);
  });
});

/**
 * `landingPath`: the same-site check the activation resend's `?next=` goes
 * through. Only a same-site path is kept, and a bad one is dropped to null.
 */
describe("landingPath", () => {
  it("keeps a same-site path", () => {
    expect(landingPath("/grupper/haven?fane=om#top")).toBe("/grupper/haven?fane=om#top");
  });

  it("drops anything that would leave the site", () => {
    for (const evil of [
      "//evil.example/x",
      "/\\evil.example",
      "/.//evil.example",
      "/%2e//evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "https://evil.example/",
      "javascript:alert(1)",
      "feed",
      "",
    ]) {
      expect(landingPath(evil), JSON.stringify(evil)).toBeNull();
    }
  });
});

/**
 * CHANGE MY ADDRESS (OSO-902) — the same code machinery, signed in, scope
 * 'email_change'. What these pin: nothing changes before the code; the code
 * goes to the NEW address; a taken address is said only to whoever holds its
 * code; the five-try and ten-a-day caps hold here too; the old address is told.
 * And since OSO-1081 the ask needs proof of the CURRENT owner: the password,
 * or for an account without one a code from its own mailbox.
 */
describe("POST /api/v1/me/email-change (+ /confirm)", () => {
  const cookies = new Map<number, string>();
  const as = async (user: SeededUser, url: string, payload: Record<string, string>) => {
    if (!cookies.has(user.id)) cookies.set(user.id, await signIn(user.id));
    return call({ method: "POST", url, payload, headers: { cookie: cookies.get(user.id)! } });
  };
  let ownerHash = "";
  beforeAll(async () => {
    ownerHash = await hashPassword(OWNER_PASSWORD);
  });
  /** An account with a password, which is what the ask is proved with by default. */
  const seedOwner = () => seedAccount({ passwordAlgorithm: "argon2id", passwordHash: ownerHash });
  const ask = (
    user: SeededUser,
    email: string,
    proof: Record<string, string> = { currentPassword: OWNER_PASSWORD },
  ) => as(user, "/api/v1/me/email-change", { email, ...proof });
  /** Mail a proof code to a passwordless account's own address, and read it. */
  const accountCode = async (user: SeededUser): Promise<string> => {
    expect((await as(user, "/api/v1/me/account-code", {})).statusCode).toBe(202);
    return /^(\d{6})$/m.exec(outbox.to(user.email).at(-1)!.text)![1]!;
  };
  const fieldOf = (res: { json: <T>() => T }) =>
    res.json<{ error: { fields: { path: string; message: string }[] } }>().error.fields[0]!;
  const confirm = (user: SeededUser, code: string) => as(user, "/api/v1/me/email-change/confirm", { code });
  const codeIn = (address: string): string => /^(\d{6})$/m.exec(outbox.to(address).at(-1)!.text)![1]!;
  const emailOf = async (id: number) =>
    (await admin<{ email: string }[]>`SELECT email FROM users WHERE id = ${id}`)[0]!.email;
  const fresh = () => `${uniq("new")}@example.test`;

  it("mails the code to the NEW address and changes nothing until it is confirmed", async () => {
    const user = await seedOwner();
    const next = fresh();
    expect((await ask(user, next)).statusCode).toBe(202);
    expect(outbox.ofKind("email_change_code").map((m) => m.to)).toEqual([next]);
    expect(await emailOf(user.id)).toBe(user.email);

    const res = await confirm(user, codeIn(next));
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { email: string } }>().data.email).toBe(next);
    expect(await emailOf(user.id)).toBe(next);
  });

  it("tells the OLD address, without naming the new one; the session survives", async () => {
    const user = await seedOwner();
    const next = fresh();
    await ask(user, next);
    await confirm(user, codeIn(next));

    const notice = outbox.ofKind("email_changed");
    expect(notice.map((m) => m.to)).toEqual([user.email]);
    expect(notice[0]!.text).not.toContain(next);
    const me = await call({ method: "GET", url: "/api/v1/me", headers: { cookie: cookies.get(user.id)! } });
    expect(me.json<{ data: { email: string } | null }>().data?.email).toBe(next);
  });

  it("spends login codes still out at the old address", async () => {
    const user = await seedOwner();
    const { code } = await requestCode(user.email);
    const next = fresh();
    await ask(user, next);
    await confirm(user, codeIn(next));
    expect((await redeemCode(next, code)).statusCode).toBe(401);
  });

  it("spends a proof code still out at the old address (OSO-1081)", async () => {
    const user = await seedAccount();
    const next = fresh();
    expect((await ask(user, next, { emailCode: await accountCode(user) })).statusCode).toBe(202);
    await accountCode(user);
    await confirm(user, codeIn(next));
    const live = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM email_tokens
       WHERE user_id = ${user.id} AND scope = 'account_proof'
         AND confirmed_at IS NULL AND expires_at > now()`;
    expect(live[0]!.n).toBe(0);
  });

  it("a wrong code is a field-level 422, not a 401, and changes nothing", async () => {
    const user = await seedOwner();
    const next = fresh();
    await ask(user, next);
    const res = await confirm(user, wrong(codeIn(next)));
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { fields: { path: string }[] } }>().error.fields[0]!.path).toBe("code");
    expect(await emailOf(user.id)).toBe(user.email);
  });

  it("refuses an expired code", async () => {
    const user = await seedOwner();
    const next = fresh();
    await ask(user, next);
    await admin`UPDATE email_tokens SET expires_at = now() - interval '1 second'
                 WHERE user_id = ${user.id} AND scope = 'email_change'`;
    expect((await confirm(user, codeIn(next))).statusCode).toBe(422);
    expect(await emailOf(user.id)).toBe(user.email);
  });

  it("asking again expires the previous code", async () => {
    const user = await seedOwner();
    const first = fresh();
    await ask(user, first);
    const firstCode = codeIn(first);
    const second = fresh();
    await ask(user, second);
    expect((await confirm(user, firstCode)).statusCode).toBe(422);
    expect((await confirm(user, codeIn(second))).statusCode).toBe(200);
    expect(await emailOf(user.id)).toBe(second);
  });

  it("a taken address: the ask is the same 202, the confirm is a 409 naming nobody", async () => {
    const user = await seedOwner();
    const other = await seedOwner();
    const taken = other.email.toUpperCase();
    const takenRes = await ask(user, taken);
    const freeRes = await ask(user, fresh());
    expect(takenRes.statusCode).toBe(202);
    expect(strip(takenRes.body)).toBe(strip(freeRes.body));

    await ask(user, taken);
    const res = await confirm(user, codeIn(taken));
    expect(res.statusCode).toBe(409);
    expect(res.body).not.toContain(String(other.id));
    expect(await emailOf(user.id)).toBe(user.email);
    expect(outbox.ofKind("email_changed")).toHaveLength(0);
  });

  it("five wrong guesses spend the code", async () => {
    const user = await seedOwner();
    const next = fresh();
    await ask(user, next);
    const code = codeIn(next);
    for (let i = 1; i <= 5; i++) expect((await confirm(user, wrong(code, i))).statusCode).toBe(422);
    expect((await confirm(user, code)).statusCode).toBe(422);
    expect(await emailOf(user.id)).toBe(user.email);
  });

  it("ten wrong codes in a day refuse the right one", async () => {
    const user = await seedOwner();
    for (let round = 0; round < 2; round++) {
      const next = fresh();
      await ask(user, next);
      const code = codeIn(next);
      for (let i = 1; i <= 5; i++) await confirm(user, wrong(code, i));
      resetAuthRateLimits();
    }
    const next = fresh();
    await ask(user, next);
    expect((await confirm(user, codeIn(next))).statusCode).toBe(422);
    expect(await emailOf(user.id)).toBe(user.email);
  });

  it("refuses a malformed address and a signed-out caller", async () => {
    const user = await seedOwner();
    expect((await ask(user, "not-an-address")).statusCode).toBe(422);
    const anon = await call({ method: "POST", url: "/api/v1/me/email-change", payload: { email: fresh() } });
    expect(anon.statusCode).toBe(401);
    expect(outbox.ofKind("email_change_code")).toHaveLength(0);
  });

  /* The current owner's proof (OSO-1081). */

  it("refuses an ask with no proof, for either kind of account, worded for an older app", async () => {
    const withPassword = await seedOwner();
    const res = await ask(withPassword, fresh(), {});
    expect(res.statusCode).toBe(422);
    expect(fieldOf(res)).toMatchObject({ path: "currentPassword", message: "Opdater appen for at skifte e-mail, eller gør det på theta.dk." });

    const without = await seedAccount();
    const bare = await ask(without, fresh(), {});
    expect(bare.statusCode).toBe(422);
    expect(fieldOf(bare)).toMatchObject({ path: "emailCode", message: "Opdater appen for at skifte e-mail, eller gør det på theta.dk." });
    expect(outbox.ofKind("email_change_code")).toHaveLength(0);
  });

  // OSO-1616 #1: every scope, not a list. A `signup` link mailed to the old
  // address signs in too, and the old mailbox is no longer the account's.
  it("spends what was mailed to the OLD address, a signup link included", async () => {
    const user = await seedOwner();
    const signup = await createEmailToken({ userId: user.id, email: user.email, scope: "signup" });
    const { code: loginCode } = await requestCode(user.email);
    const next = fresh();
    await ask(user, next);
    expect((await confirm(user, codeIn(next))).statusCode).toBe(200);

    const activate = await call({ method: "POST", url: "/api/v1/registrations/activate", payload: { token: signup } });
    expect(activate.statusCode, activate.body).toBe(410);
    // Asked at the new address, so "unknown address" cannot be why it fails.
    expect((await redeemCode(next, loginCode)).statusCode).toBe(401);
  });

  it("refuses a wrong password, and a code in place of an existing password", async () => {
    const user = await seedOwner();
    expect(fieldOf(await ask(user, fresh(), { currentPassword: "forkert-adgangskode" })).path).toBe("currentPassword");
    expect(fieldOf(await ask(user, fresh(), { emailCode: "123456" })).path).toBe("currentPassword");
    expect(outbox.ofKind("email_change_code")).toHaveLength(0);
  });

  it("an account with no password asks with a code from its own mailbox, spent once", async () => {
    const user = await seedAccount();
    const proof = await accountCode(user);
    const next = fresh();
    expect((await ask(user, next, { emailCode: proof })).statusCode).toBe(202);
    expect(outbox.to(next)).toHaveLength(1);
    // Spent: the same code does not buy a second ask.
    const again = await ask(user, fresh(), { emailCode: proof });
    expect(again.statusCode).toBe(422);
    expect(fieldOf(again).path).toBe("emailCode");
    expect((await confirm(user, codeIn(next))).statusCode).toBe(200);
  });

  it("refuses a code of another scope, and another account's code", async () => {
    const user = await seedAccount();
    const other = await seedAccount();
    const { code: loginCode } = await requestCode(user.email);
    expect(fieldOf(await ask(user, fresh(), { emailCode: loginCode })).path).toBe("emailCode");
    const othersCode = await accountCode(other);
    expect(fieldOf(await ask(user, fresh(), { emailCode: othersCode })).path).toBe("emailCode");
    expect(outbox.ofKind("email_change_code").filter((m) => m.to !== other.email)).toHaveLength(0);
  });
});

// OSO-1616 #3: see "the body's token is only for a client that sent no Origin"
// in api-v1-auth.test.ts.
describe("the body's token, by code", () => {
  const redeem = {
    "POST /login-codes/redeem": async (email: string) => ({
      url: "/api/v1/login-codes/redeem",
      payload: { email, code: (await requestCode(email)).code },
    }),
  };

  it.each(Object.keys(redeem) as (keyof typeof redeem)[])("%s: none for a browser, one for the app", async (name) => {
    const user = await seedAccount();
    expectCookieOnly(await call({ method: "POST", ...(await redeem[name](user.email)), headers: BROWSER }));
    expectBodyToken(await call({ method: "POST", ...(await redeem[name](user.email)) }));
  });
});
/**
 * OSO-1616 #1. A reset or a change is what somebody does to shut another
 * person out, so everything mailed before it that could still sign in, or
 * move the account, is spent with the old password.
 */
describe.each(["reset", "change"] as const)("a password %s spends every mailed credential", (how) => {
  const NEW_PASSWORD = "endnu-mere-hemmeligt-456";
  let ownerHash = "";
  beforeAll(async () => {
    ownerHash = await hashPassword(OWNER_PASSWORD);
  });
  const seedOwner = () => seedAccount({ passwordAlgorithm: "argon2id", passwordHash: ownerHash });

  /** Reset or change the password; answers a cookie that is live afterwards. */
  const rotate = async (user: SeededUser, cookie?: string): Promise<string> => {
    if (how === "change") {
      const kept = cookie ?? (await signIn(user.id));
      const res = await call({
        method: "POST",
        url: "/api/v1/me/password",
        headers: { cookie: kept },
        payload: { currentPassword: OWNER_PASSWORD, newPassword: NEW_PASSWORD },
      });
      expect(res.statusCode, res.body).toBe(204);
      return kept;
    }
    const token = await createEmailToken({ userId: user.id, email: user.email, scope: "password_reset" });
    const res = await call({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      payload: { token, password: NEW_PASSWORD },
    });
    expect(res.statusCode, res.body).toBe(200);
    // A reset revokes every session, the asker's too: a fresh one stands in.
    return signIn(user.id);
  };

  it("a login code no longer signs in", async () => {
    const user = await seedOwner();
    const { code } = await requestCode(user.email);
    await rotate(user);
    const before = await sessionCount(user.id);
    expect((await redeemCode(user.email, code)).statusCode).toBe(401);
    expect(await sessionCount(user.id)).toBe(before);
  });

  it("a pending email change can no longer be confirmed", async () => {
    const user = await seedOwner();
    const cookie = await signIn(user.id);
    const next = `${uniq("new")}@example.test`;
    const asked = await call({
      method: "POST",
      url: "/api/v1/me/email-change",
      headers: { cookie },
      payload: { email: next, currentPassword: OWNER_PASSWORD },
    });
    expect(asked.statusCode, asked.body).toBe(202);
    const code = /^(\d{6})$/m.exec(outbox.to(next).at(-1)!.text)![1]!;

    const live = await rotate(user, cookie);
    const res = await call({
      method: "POST",
      url: "/api/v1/me/email-change/confirm",
      headers: { cookie: live },
      payload: { code },
    });
    expect(res.statusCode, res.body).toBe(422);
    expect((await admin<{ email: string }[]>`SELECT email FROM users WHERE id = ${user.id}`)[0]!.email).toBe(
      user.email,
    );
  });

  it("a signup link no longer signs in", async () => {
    const user = await seedOwner();
    const token = await createEmailToken({ userId: user.id, email: user.email, scope: "signup" });
    await rotate(user);
    const before = await sessionCount(user.id);
    const res = await call({ method: "POST", url: "/api/v1/registrations/activate", payload: { token } });
    expect(res.statusCode, res.body).toBe(410);
    expect(await sessionCount(user.id)).toBe(before);
  });

  // An account with a password cannot be mailed an account-proof code, so
  // that one is pinned on the rows.
  it("leaves no unspent token of any scope, the account-proof code and a name change's undo included", async () => {
    const user = await seedOwner();
    for (const scope of ["signup", "password_reset", "email_change", "login", "account_proof", "name_undo"] as const) {
      await createEmailToken({ userId: user.id, email: user.email, scope });
    }
    const other = await seedOwner();
    await createEmailToken({ userId: other.id, email: other.email, scope: "login" });

    await rotate(user);
    const unspent = (userId: number) =>
      admin<{ scope: string }[]>`
        SELECT scope FROM email_tokens WHERE user_id = ${userId} AND confirmed_at IS NULL`;
    expect((await unspent(user.id)).map((row) => row.scope)).toEqual([]);
    // Somebody else's are not this account's to spend.
    expect((await unspent(other.id)).map((row) => row.scope)).toEqual(["login"]);
  });
});
