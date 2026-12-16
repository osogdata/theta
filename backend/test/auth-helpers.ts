import type { FastifyInstance, InjectOptions } from "fastify";
import { expect } from "vitest";
import { hashPassword } from "../src/auth/password.ts";
import { hashToken } from "../src/auth/tokens.ts";
import { admin, createUser, uniq, type SeededUser } from "./factories.ts";

/**
 * Helpers shared by the auth domain's test files. Seeds go through the ADMIN
 * connection for the reason `factories.ts` states: a fixture must be able to
 * create the secret group the code under test then fails to see.
 */

export const PASSWORD = "hemmeligt-og-langt-123";

/** A user who can actually sign in. */
export async function createSignedInUser(
  overrides: Parameters<typeof createUser>[0] = {},
): Promise<SeededUser> {
  return createUser({
    passwordAlgorithm: "argon2id",
    passwordHash: await hashPassword(PASSWORD),
    active: true,
    ...overrides,
  });
}

/**
 * A signed-in context.
 *
 * `csrf` IS GONE, with the double-submit scheme it named. Step 4 deleted
 * `GET /session/csrf.json`, and D6 had already replaced the token on `/api/v1`
 * with a required `X-Theta-Client` header plus an Origin check
 * (`src/http/client-header.ts`). A session is now just its cookie.
 */
export interface Session {
  cookie: string;
}

/** D6's header. Any non-empty `name/version` will do. */
export const CLIENT_HEADER = { "x-theta-client": "theta-test/1.0" } as const;

/**
 * Sign in over the real `POST /api/v1/sessions`.
 *
 * `login` MUST BE AN EMAIL — ruling O-22 removed the username arm from
 * `findLoginCandidate`. It was an authentication path no legitimate user could
 * deliberately use (the handle is an opaque number nobody is shown) and that
 * anyone who scraped one from an old `/profil/<username>` link could.
 *
 * The parameter keeps the name `login` because that is what the field is
 * called on the wire, and the FORM content type is kept deliberately: the
 * parser in `src/server.ts` still exists and this is the one fixture that
 * exercises it.
 */
export async function signIn(
  app: FastifyInstance,
  login: string,
  password = PASSWORD,
): Promise<Session> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/sessions",
    headers: {
      ...CLIENT_HEADER,
      "content-type": "application/x-www-form-urlencoded",
    },
    payload: new URLSearchParams({ login, password }).toString(),
  });
  expect(res.statusCode, `sign in as ${login}: ${res.body}`).toBe(201);
  const session = res.cookies.find((c) => c.name === "_t");
  expect(session).toBeDefined();
  return { cookie: `_t=${session!.value}` };
}

/** `app.inject`, with the session cookie and D6's header already on it. */
export function as(
  app: FastifyInstance,
  session: Session | null,
  options: InjectOptions & { url: string },
) {
  const method = String(options.method ?? "GET").toUpperCase();
  // Only declare a JSON body when there IS one: Fastify rejects an empty body
  // that claims `content-type: application/json` with a 400 before any handler
  // runs, and several of these routes take no body at all.
  const headers: Record<string, string> = {
    ...(options.payload === undefined
      ? {}
      : { "content-type": "application/json" }),
    ...(method === "GET" || method === "HEAD" ? {} : CLIENT_HEADER),
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (session) headers.cookie = session.cookie;
  return app.inject({ ...options, headers });
}

// --- Seeds the shared factories do not have --------------------------------

/**
 * `userId` is the uploader, and it matters: referencing an upload requires
 * owning it, so a fixture that leaves it NULL is not a realistic upload — it
 * is one nobody may point at. Pass the acting user whenever the test then
 * references the row.
 */
export async function createUpload(
  url = `/uploads/default/${uniq("file")}.png`,
  userId: number | null = null,
): Promise<{ id: number; url: string }> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize)
    VALUES (${userId}, ${uniq("sha")}, 'cover.png', ${url}, 'png', 'image/png',
            1024)
    RETURNING id`;
  return { id: Number(rows[0]!.id), url };
}

/** A post that is attributed to nobody — `is_anonymous` is a real column now. */
export async function createAnonymousPost(input: {
  groupId: number;
  authorId: number;
  bodyRaw: string;
}): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO posts (container_type, container_id, group_id, author_id,
                       body_raw, body_html, is_anonymous)
    VALUES ('group', ${input.groupId}, ${input.groupId}, ${input.authorId},
            ${input.bodyRaw}, ${`<p>${input.bodyRaw}</p>`}, true)
    RETURNING id`;
  return Number(rows[0]!.id);
}

/**
 * An invite seeded directly, with the same derived token the route would
 * produce. Returns the RAW token, which only ever exists in memory.
 */
export async function createInvite(input: {
  groupId: number;
  invitedById: number;
  email: string;
  userId?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}): Promise<{ id: number; token: string; email: string }> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO invites (group_id, invited_by_id, email, user_id, token_hash,
                         created_at, updated_at)
    VALUES (${input.groupId}, ${input.invitedById}, ${input.email},
            ${input.userId ?? null}, ${uniq("placeholder")},
            ${input.createdAt ?? new Date()}, ${input.updatedAt ?? new Date()})
    RETURNING id`;
  const id = Number(rows[0]!.id);

  const { inviteTokenFor } = await import("../src/modules/auth/tokens.ts");
  const token = inviteTokenFor(id);
  await admin`UPDATE invites SET token_hash = ${hashToken(token)} WHERE id = ${id}`;
  return { id, token, email: input.email };
}

export async function createEmailToken(input: {
  userId: number;
  email: string;
  scope: "signup" | "password_reset" | "email_change" | "login" | "account_proof" | "name_undo";
  expiresAt?: Date;
  confirmedAt?: Date | null;
}): Promise<string> {
  const { mintEmailToken } = await import("../src/modules/auth/tokens.ts");
  const token = mintEmailToken();
  await admin`
    INSERT INTO email_tokens (user_id, email, token_hash, scope, expires_at,
                              confirmed_at)
    VALUES (${input.userId}, ${input.email}, ${hashToken(token)}, ${input.scope},
            ${input.expiresAt ?? new Date(Date.now() + 3_600_000)},
            ${input.confirmedAt ?? null})`;
  return token;
}

export async function inviteRow(id: number): Promise<{
  accepted_at: Date | null;
  declined_at: Date | null;
  user_id: number | null;
}> {
  const rows = await admin<
    { accepted_at: Date | null; declined_at: Date | null; user_id: number | null }[]
  >`SELECT accepted_at, declined_at, user_id FROM invites WHERE id = ${id}`;
  return rows[0]!;
}

export async function membershipRow(
  userId: number,
  groupId: number,
): Promise<{ status: string; role: string } | null> {
  const rows = await admin<{ status: string; role: string }[]>`
    SELECT status, role FROM memberships
    WHERE user_id = ${userId} AND group_id = ${groupId}`;
  return rows[0] ?? null;
}

/**
 * OSO-1616 #3 — the headers a browser's POST carries that the app's does not.
 * `Host` is set to match so that the Origin check of
 * src/http/client-header.ts lets the request through.
 */
export const BROWSER = { origin: "https://app.theta.dk", host: "app.theta.dk" };

type SessionAnswer = {
  statusCode: number;
  body: string;
  cookies: { name: string; value: string }[];
  json: () => { data: Record<string, unknown> & { session?: Record<string, unknown> | null } };
};

/** The session a sign-in answered: `data` itself, or registration's `data.session`. */
function answered(res: SessionAnswer): { credentials: Record<string, unknown>; cookie: string } {
  expect(res.statusCode, res.body).toBeLessThan(300);
  const data = res.json().data;
  const cookie = res.cookies.find((c) => c.name === "_t")?.value;
  expect(cookie).toBeTruthy();
  return { credentials: data.session ?? data, cookie: cookie! };
}

/** A browser's answer: signed in by the cookie, and the credential nowhere in the body. */
export function expectCookieOnly(res: SessionAnswer): void {
  const { credentials, cookie } = answered(res);
  expect(credentials).not.toHaveProperty("token");
  expect(credentials.sessionId).toBeTruthy();
  expect(res.body).not.toContain(cookie);
}

/** The app's answer: the body carries the same credential the cookie does. */
export function expectBodyToken(res: SessionAnswer): void {
  const { credentials, cookie } = answered(res);
  expect(credentials.token).toBe(cookie);
}

/**
 * OSO-1616 #1: reset or change the password of a `createSignedInUser` account,
 * through the routes.
 */
export async function rotatePassword(
  app: FastifyInstance,
  how: "reset" | "change",
  user: { id: number; email: string },
): Promise<void> {
  const headers = { ...CLIENT_HEADER, "content-type": "application/json" };
  const newPassword = "endnu-mere-hemmeligt-456";
  if (how === "reset") {
    const token = await createEmailToken({ userId: user.id, email: user.email, scope: "password_reset" });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/password-resets/redeem",
      headers,
      payload: { token, password: newPassword },
    });
    expect(res.statusCode, res.body).toBe(200);
    return;
  }
  const { cookie } = await signIn(app, user.email);
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/me/password",
    headers: { ...headers, cookie },
    payload: { currentPassword: PASSWORD, newPassword },
  });
  expect(res.statusCode, res.body).toBe(204);
}
