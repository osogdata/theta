/**
 * OSO-567 — a deployment WITHOUT MitID configured must be loud about it.
 *
 * Production ran from the 2026-08-24 cutover to 2026-08-29 with no `IDURA_*`
 * in its environment. Every verification answered 501, and 501 is the one
 * 5xx `src/http/errors.ts` deliberately keeps out of the error log and out of
 * Sentry — so nobody found out until a member wrote in. Two things close that
 * gap, and this file is the proof of both:
 *
 *   1. the boot check says so once, at startup, and reports it;
 *   2. the route answers `integrationNotConfigured` (422), the code the
 *      catalogue already reserves for "built, but not set up in THIS
 *      environment", and reports every attempt.
 *
 * `MITID_OPTIONAL` is the one deployment that is allowed to opt out of 1 and 2
 * — stage, which has no Idura account — and the cases at the bottom pin down
 * that it silences the REPORTING only. If a waiver ever starts changing the
 * status code, or starts applying when it is unset, those are the tests that
 * should go red.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../src/auth/password.ts";
import { checkMitidAtBoot, resetAuthEnv } from "../src/modules/auth/env.ts";
import { reportError } from "../src/sentry.ts";
import { buildServer } from "../src/server.ts";
import { closeFactories, createUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

vi.mock("../src/sentry.ts", () => ({
  reportError: vi.fn(),
  startErrorTracking: () => false,
  stopErrorTracking: async () => {},
}));

const reported = vi.mocked(reportError);

let app: FastifyInstance;

beforeAll(async () => {
  delete process.env.IDURA_DOMAIN;
  delete process.env.IDURA_CLIENT_ID;
  delete process.env.IDURA_CPR_HMAC_SECRET;
  // Explicit, not merely absent: `MITID_OPTIONAL=1` inherited from the shell
  // would otherwise turn every "reports" assertion in this file green for the
  // wrong reason.
  delete process.env.MITID_OPTIONAL;
  resetAuthEnv();
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  resetAuthEnv();
  await app?.close();
  await closeFactories();
});

beforeEach(() => {
  reported.mockClear();
});

function fakeLog() {
  return { info: vi.fn(), warn: vi.fn() };
}

describe("checkMitidAtBoot", () => {
  it("warns and reports once when any of the three settings is missing", () => {
    const log = fakeLog();

    expect(checkMitidAtBoot(log)).toBe(false);

    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.info).not.toHaveBeenCalled();
    expect(reported).toHaveBeenCalledTimes(1);
    const [error, context] = reported.mock.calls[0]!;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/IDURA_CPR_HMAC_SECRET/);
    expect(context.where).toBe("boot");
  });

  it("says nothing to Sentry when all three are set", () => {
    process.env.IDURA_DOMAIN = "mitid.example";
    process.env.IDURA_CLIENT_ID = "urn:test";
    process.env.IDURA_CPR_HMAC_SECRET = "s";
    resetAuthEnv();
    try {
      const log = fakeLog();
      expect(checkMitidAtBoot(log)).toBe(true);
      expect(log.info).toHaveBeenCalledTimes(1);
      expect(log.warn).not.toHaveBeenCalled();
      expect(reported).not.toHaveBeenCalled();
    } finally {
      delete process.env.IDURA_DOMAIN;
      delete process.env.IDURA_CLIENT_ID;
      delete process.env.IDURA_CPR_HMAC_SECRET;
      resetAuthEnv();
    }
  });
});

describe("POST /api/v1/me/identity-verification without IDURA_*", () => {
  it("answers 422 integrationNotConfigured — not 501 — and reports the attempt", async () => {
    const user = await createUser({
      passwordAlgorithm: "argon2id",
      passwordHash: await hashPassword("hemmeligt-og-langt-123"),
      active: true,
      name: "Uden MitID",
    });
    const cookie = await signIn(user.id);

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/me/identity-verification",
      headers: {
        cookie,
        "x-theta-client": "theta-test/1.0",
        "content-type": "application/json",
      },
      payload: { idToken: "not-even-a-jwt" },
    });

    expect(res.statusCode).toBe(422);
    const body = res.json();
    expect(body.error.code).toBe("integrationNotConfigured");
    expect(body.error.message).toMatch(/MitID/);

    expect(reported).toHaveBeenCalledTimes(1);
    const [, context] = reported.mock.calls[0]!;
    expect(context.where).toBe("mitid-unconfigured");
    expect(context.requestId).toBe(body.meta.requestId);
  });
});

/**
 * THE WAIVER — `MITID_OPTIONAL`
 *
 * Stage re-fired the boot alarm on every redeploy (THETA-APP-9), because it
 * has no Idura account and never will. An alarm that is wrong every time is
 * one that stops being read, so the deployment is allowed to say so — once, in
 * its environment, where it is greppable.
 */
describe("MITID_OPTIONAL", () => {
  function waived<T>(run: () => T): T {
    process.env.MITID_OPTIONAL = "1";
    resetAuthEnv();
    try {
      return run();
    } finally {
      delete process.env.MITID_OPTIONAL;
      resetAuthEnv();
    }
  }

  it("still warns in the boot log, and still returns false", () => {
    const log = fakeLog();

    // The boot line is not the alarm. It is what answers "why is verification
    // off on this box?" for whoever is already looking at it.
    expect(waived(() => checkMitidAtBoot(log))).toBe(false);

    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.info).not.toHaveBeenCalled();
  });

  it("does not page Sentry at boot", () => {
    waived(() => checkMitidAtBoot(fakeLog()));

    expect(reported).not.toHaveBeenCalled();
  });

  it("still answers 422 on an attempt — the waiver is about us, not the member", async () => {
    const user = await createUser({
      passwordAlgorithm: "argon2id",
      passwordHash: await hashPassword("hemmeligt-og-langt-123"),
      active: true,
      name: "Uden MitID, med waiver",
    });
    const cookie = await signIn(user.id);

    process.env.MITID_OPTIONAL = "1";
    resetAuthEnv();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/me/identity-verification",
        headers: {
          cookie,
          "x-theta-client": "theta-test/1.0",
          "content-type": "application/json",
        },
        payload: { idToken: "not-even-a-jwt" },
      });

      expect(res.statusCode).toBe(422);
      expect(res.json().error.code).toBe("integrationNotConfigured");
      // The attempt is no longer reported, which is the only difference.
      expect(reported).not.toHaveBeenCalled();
    } finally {
      delete process.env.MITID_OPTIONAL;
      resetAuthEnv();
    }
  });

  it("is off unless it is set, so an unconsidered deployment still shouts", () => {
    // `booleanish` accepts "0"/"false" as well as absence; none of them is a
    // waiver.
    for (const value of ["0", "false"]) {
      reported.mockClear();
      process.env.MITID_OPTIONAL = value;
      resetAuthEnv();
      try {
        checkMitidAtBoot(fakeLog());
        expect(reported, `MITID_OPTIONAL=${value} must not waive`).toHaveBeenCalledTimes(1);
      } finally {
        delete process.env.MITID_OPTIONAL;
        resetAuthEnv();
      }
    }
  });
});
