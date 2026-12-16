import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSystemData, withSystemData } from "../src/data/notifications.ts";
import { RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { sendThetaMessage, thetaMessageProblem } from "../src/modules/notifications/theta-message.ts";
import { buildServer } from "../src/server.ts";
import { as, createSignedInUser, signIn, type Session } from "./auth-helpers.ts";
import { admin, type SeededUser } from "./factories.ts";

/**
 * A MESSAGE FROM THETA (`thetaMessage`): staff's sentence and a path on Theta,
 * to a list of people, under Theta's name and logo. Bell and push, never
 * mailed, no actor.
 */

let server: FastifyInstance;
let reader: SeededUser;
let other: SeededUser;
let readerSession: Session;

beforeAll(async () => {
  setJobQueue(new RecordingQueue());
  server = await buildServer();
  reader = await createSignedInUser({ name: "Gry Administrator" });
  other = await createSignedInUser({ name: "Bo Administrator" });
  readerSession = await signIn(server, reader.email);
});

afterAll(async () => {
  await server.close();
  await closeSystemData();
});

describe("thetaMessageProblem", () => {
  const ok = { userIds: [1], text: "Der er en ny gruppe for administratorer", href: "/grupper/1" };

  it("accepts a sentence and a Theta path", () => {
    expect(thetaMessageProblem(ok)).toBeNull();
  });

  it("refuses an empty or too long text, another site, and nobody", () => {
    expect(thetaMessageProblem({ ...ok, text: "  " })).toMatch(/empty/);
    expect(thetaMessageProblem({ ...ok, text: "x".repeat(201) })).toMatch(/at most 200/);
    expect(thetaMessageProblem({ ...ok, href: "https://example.com" })).toMatch(/path on Theta/);
    expect(thetaMessageProblem({ ...ok, href: "//example.com" })).toMatch(/path on Theta/);
    expect(thetaMessageProblem({ ...ok, userIds: [] })).toMatch(/nobody/);
  });
});

describe("sendThetaMessage", () => {
  it("rings each bell once under Theta's name and logo, links the path, and mails nobody", async () => {
    const written = await withSystemData((ctx) =>
      sendThetaMessage(ctx, {
        userIds: [reader.id, other.id, reader.id],
        text: " Der er en ny gruppe for administratorer på Theta ",
        href: "/grupper/367066345690148",
      }),
    );
    expect(written).toBe(2);

    const bell = await as(server, readerSession, { method: "GET", url: "/api/v1/notifications" });
    expect(bell.statusCode, bell.body).toBe(200);
    const rows = (bell.json().data as Array<Record<string, any>>).filter((n) => n.notificationType === "theta_message");
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.text).toBe("Theta: Der er en ny gruppe for administratorer på Theta");
    expect(row.href).toBe("/grupper/367066345690148");
    expect(row.app.name).toBe("Theta");
    expect(row.app.logoUrl).toMatch(/\/icon-192\.png$/);
    expect(row.actor).toBeNull();

    const [mail] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pending_notification_emails WHERE user_id = ${reader.id}`;
    expect(mail!.n).toBe(0);
  });
});
