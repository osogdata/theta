import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mailMessages from "../src/messages/mail.ts";
import { buildServer } from "../src/server.ts";
import { CLIENT_HEADER, PASSWORD, as, createSignedInUser, signIn, type Session } from "./auth-helpers.ts";
import { admin, closeFactories, createGroup, createUser, uniq } from "./factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * THE ROUTES' OWN SENTENCES FOLLOW THE REQUEST'S LANGUAGE (docs/i18n/README.md).
 * test/i18n-locale.test.ts proves the mechanism with the problem catalogue's
 * defaults; this proves the messages a route writes itself, one per kind of
 * call site: a request guard, a Zod message in function form, and a
 * `Problem` thrown from inside a handler. Each is also asserted in Danish, so
 * the conversion is shown not to have changed what a Danish request gets.
 */

let app: FastifyInstance;
let outbox: MailOutbox;

beforeAll(async () => {
  app = await buildServer();
  outbox = installMailOutbox();
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

const EN = "theta_locale=en";
const english = (session: Session): Session => ({ cookie: `${session.cookie}; ${EN}` });

describe("route errors in the request's language", () => {
  it("a request guard: the missing X-Theta-Client header", async () => {
    const send = (cookie?: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/sessions",
        headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        payload: { login: "nobody@example.test", password: "wrong-password-123" },
      });
    const en = await send(EN);
    expect(en.statusCode).toBe(403);
    expect(en.json().error.message).toBe("The request is missing X-Theta-Client.");
    expect((await send()).json().error.message).toBe("Anmodningen mangler X-Theta-Client.");
  });

  it("a Zod message in function form is chosen per request, not at module load", async () => {
    const register = (cookie?: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/registrations",
        headers: { ...CLIENT_HEADER, ...(cookie ? { cookie } : {}) },
        payload: {
          email: `${uniq("kort")}@example.test`,
          firstName: "Kort",
          lastName: "Kode",
          password: "kort",
        },
      });
    const passwordMessage = (res: Awaited<ReturnType<typeof register>>) =>
      res
        .json<{ error: { fields: { path: string; message: string }[] } }>()
        .error.fields.find((f) => f.path === "password")?.message;

    const en = await register(EN);
    expect(en.statusCode).toBe(422);
    expect(passwordMessage(en)).toBe("Your password must be at least 10 characters.");
    expect(passwordMessage(await register())).toBe("Adgangskoden skal være mindst 10 tegn.");
  });

  it("the name fields' Zod messages are chosen per request too", async () => {
    const register = (cookie?: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/registrations",
        headers: { ...CLIENT_HEADER, ...(cookie ? { cookie } : {}) },
        payload: {
          email: `${uniq("navn")}@example.test`,
          firstName: " ",
          lastName: "",
          password: "et-langt-kodeord",
        },
      });
    const messages = (res: Awaited<ReturnType<typeof register>>) =>
      Object.fromEntries(
        res
          .json<{ error: { fields: { path: string; message: string }[] } }>()
          .error.fields.map((f) => [f.path, f.message]),
      );

    const en = await register(EN);
    expect(en.statusCode).toBe(422);
    expect(messages(en)).toMatchObject({
      firstName: "Enter your first name.",
      lastName: "Enter your last name.",
    });
    expect(messages(await register())).toMatchObject({
      firstName: "Indtast dit fornavn.",
      lastName: "Indtast dit efternavn.",
    });
  });

  it("a group route: posting without being a member", async () => {
    const group = await createGroup({ privacyLevel: "public_group" });
    const outsider = await createSignedInUser();
    const session = await signIn(app, outsider.email);
    const post = (who: Session) =>
      as(app, who, {
        method: "POST",
        url: `/api/v1/groups/${group.slug}/posts`,
        headers: { "idempotency-key": uniq("i18n-post-key") },
        payload: { bodyMarkdown: "Hej" },
      });

    const en = await post(english(session));
    expect(en.statusCode).toBe(403);
    expect(en.json().error).toMatchObject({
      code: "membershipRequired",
      message: "You need to be a member of the group to write a post.",
    });
    expect((await post(session)).json().error.message).toBe(
      "Du skal være medlem af gruppen for at skrive et opslag.",
    );
  });

  it("a DM route: messaging somebody who takes messages from shared groups only", async () => {
    const sender = await createSignedInUser();
    const stranger = await createUser();
    await admin`INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${stranger.id}, true)`;
    const session = await signIn(app, sender.email);
    const start = (who: Session) =>
      as(app, who, {
        method: "POST",
        url: "/api/v1/conversations",
        headers: { "idempotency-key": uniq("i18n-dm-key") },
        payload: { recipientUserIds: [stranger.id], bodyMarkdown: "Hej" },
      });

    const en = await start(english(session));
    expect(en.statusCode).toBe(403);
    expect(en.json().error.message).toBe("This person only takes messages from their contacts and people in a shared group");
    expect((await start(session)).json().error.message).toBe(
      "Personen modtager kun beskeder fra sine kontakter og folk i fælles grupper",
    );
  });

  it("a user route: blocking yourself", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email);
    const block = (who: Session) =>
      as(app, who, { method: "PUT", url: `/api/v1/me/blocks/${user.id}` });

    expect((await block(session)).json().error.message).toBe("Du kan ikke blokere dig selv.");
    const en = await block(english(session));
    expect(en.statusCode).toBe(422);
    expect(en.json().error.message).toBe("You can't block yourself.");
  });
});

describe("DELETE /me's receipt", () => {
  const deleteMe = (session: Session) =>
    as(app, session, { method: "DELETE", url: "/api/v1/me", payload: { currentPassword: PASSWORD } });
  const subjectTo = (email: string) => outbox.ofKind("account_deleted").find((m) => m.to === email)?.subject;

  it("is in the account's stored language, not the request's cookie", async () => {
    const english = await createSignedInUser();
    await admin`UPDATE users SET locale = 'en' WHERE id = ${english.id}`;
    const danish = await createSignedInUser();

    expect((await deleteMe(await signIn(app, english.email))).statusCode).toBe(204);
    const cookieOnly = await signIn(app, danish.email);
    expect((await deleteMe({ cookie: `${cookieOnly.cookie}; ${EN}` })).statusCode).toBe(204);

    expect(subjectTo(english.email)).toBe(mailMessages.en.deletedSubject);
    expect(subjectTo(danish.email)).toBe(mailMessages.da.deletedSubject);
  });
});
