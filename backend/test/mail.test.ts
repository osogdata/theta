import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import { withLocale } from "../src/lib/i18n.ts";
import {
  BRAND,
  buildActivationEmail,
  buildExistingUserInviteEmail,
  buildOperatorDigestEmail,
  buildFeedbackReplyEmail,
  buildConversationLinkActivationEmail,
  buildConversationLinkExistingUserEmail,
  buildGroupLinkActivationEmail,
  buildGroupLinkExistingUserEmail,
  buildInviteEmail,
  buildPasswordResetEmail,
  buildLoginCodeEmail,
  buildAccountDeletedEmail,
  buildAccountCodeEmail,
  buildDataExportReadyEmail,
  buildEmailChangeCodeEmail,
  buildEmailChangedEmail,
  buildNameChangedEmail,
  buildTwoStepEmail,
  buildEventSignupEmail,
  buildContentRemovedEmail,
  buildStaffDmReportEmail,
  buildThetaVerifiedEmail,
  buildOrganisationVouchEmail,
  buildVerificationAnnouncementEmail,
  buildGroupCreationConfirmEmail,
  buildSignupCodeEmail,
  deliverEmail,
  emailTransport,
  LoggingTransport,
  resetEmailTransport,
  runMailJob,
  selectTransport,
  sendEmail,
  setEmailTransport,
  ResendApiTransport,
  ResendBatchTransport,
  URGENT_MAIL_PRIORITY,
  rateLimitWaitMs,
  SmtpTransport,
  smtpTransportOptions,
  type ComposedEmail,
  type OutgoingEmail,
} from "../src/modules/mail/index.ts";
import {
  buildDigestEmail,
  buildNotificationEmail,
  type DigestCluster,
  type DigestItem,
} from "../src/modules/notifications/email.ts";
import { QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { POOLS, WORK_OPTIONS } from "../src/modules/notifications/worker.ts";
import { installMailOutbox, restoreMailOutbox } from "./mail-helpers.ts";

/**
 * There is one mail path and this file is why we believe it.
 *
 * The port shipped with two: `notifications/email.ts` owned a transport and
 * the kill switch, and `auth/mail.ts` had a second `sendAuthEmail()` that
 * wrote to a test sink and returned. Every auth test passed. No invitation,
 * activation or password reset could ever have been delivered, and wiring SMTP
 * into the first path would not have fixed the second — it would have made the
 * second bypass the kill switch.
 *
 * So the assertions here are deliberately about the SHAPE of the system and
 * not only its output:
 *
 *   * every sender reaches `deliverEmail()` and nothing else touches a
 *     transport (the source is grepped, below — a structural test for a
 *     structural bug);
 *   * the kill switch is honoured on every kind, auth mail included;
 *   * the transport is chosen from configuration, and the recorder cannot grow
 *     without bound;
 *   * every absolute link in every template resolves against FRONTEND_URL.
 */

const ENV_KEYS = [
  "THETA_EMAILS_ENABLED",
  "THETA_MAIL_TRANSPORT",
  "THETA_EMAIL_FROM",
  "THETA_EMAIL_REPLY_TO",
  "FRONTEND_URL",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASSWORD",
  "NODE_ENV",
  "DM_KEY_PROVIDER",
  "OPENBAO_ADDR",
] as const;

let saved: Record<string, string | undefined>;

/** Production refuses the local DM key provider (config.ts); these tests never ask for a DM key. */
function useProductionDmKeys(): void {
  process.env.DM_KEY_PROVIDER = "openbao";
  process.env.OPENBAO_ADDR = "http://127.0.0.1:1";
}

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  resetConfig();
  resetEmailTransport();
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  resetConfig();
  resetEmailTransport();
  restoreMailOutbox();
});

function recorder(): { sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  setEmailTransport({
    async send(email: OutgoingEmail) {
      sent.push(email);
    },
  });
  return { sent };
}

const SAMPLE: ComposedEmail = {
  kind: "password_reset",
  to: "ada@example.test",
  subject: "Nulstil din adgangskode",
  text: "tekst",
  html: "<p>html</p>",
};


describe("the kill switch", () => {
  it("stops delivery when THETA_EMAILS_ENABLED is off", async () => {
    process.env.THETA_EMAILS_ENABLED = "0";
    resetConfig();
    const box = recorder();

    expect(await deliverEmail(SAMPLE)).toBe(false);
    expect(box.sent).toHaveLength(0);
  });

  it("is honoured on EVERY kind, including the auth mails that used to bypass it", async () => {
    process.env.THETA_EMAILS_ENABLED = "0";
    resetConfig();
    const box = recorder();

    const messages: ComposedEmail[] = [
      buildInviteEmail({ to: "a@example.test", groupName: "Nabohaven", url: "https://x/i" }),
      buildExistingUserInviteEmail({
        to: "b@example.test",
        groupName: "Nabohaven",
        url: "https://x/i",
      }),
      buildActivationEmail({ to: "c@example.test", url: "https://x/a" }),
      buildPasswordResetEmail({ to: "d@example.test", url: "https://x/r" }),
      buildLoginCodeEmail({ to: "d@example.test", code: "012345" }),
      buildNotificationEmail(
        [
          {
            title: "Ada kommenterede",
            body: "b",
            icon: "/i.png",
            badge: "/i.png",
            tag: "t",
            data: { url: "/opslag/1", notification_id: 1 },
          },
        ],
        "e@example.test",
        1,
      )!,
      buildDigestEmail(
        [{ heading: "Nye opslag", clusters: [{ lead: { title: "t", url: "/opslag/1" } }] }],
        "f@example.test",
        1,
      )!,
    ];

    for (const message of messages) {
      expect(await deliverEmail(message)).toBe(false);
      // …and the job handler, which is how a queued message gets there.
      expect(await runMailJob({ ...message })).toBe(false);
    }
    expect(box.sent).toHaveLength(0);
  });

  it("delivers when it is on", async () => {
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
    const box = recorder();

    expect(await deliverEmail(SAMPLE)).toBe(true);
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]!.to).toBe("ada@example.test");
  });
});

/**
 * THE ADDRESS NOTHING CAN DELIVER TO.
 *
 * A group's bot is a real account with a synthetic
 * `bot-{groupId}@bots.theta.invalid` address, and for a fortnight the daily
 * digest and every group-wide fan-out mailed it there: the relay answered
 * every one with `421 4.4.0 Unable to lookup DNS for bots.theta.invalid`. The
 * real fix is upstream (`notify()` notifies no bot at all, the digest sweep
 * selects none) — this is the backstop at the one door, for the next
 * synthetic account invented by somebody who has not read those files.
 */
describe("a reserved .invalid recipient", () => {
  beforeEach(() => {
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
  });

  it("is never handed to the transport", async () => {
    const box = recorder();

    expect(await deliverEmail({ ...SAMPLE, to: "bot-42@bots.theta.invalid" })).toBe(
      false,
    );
    expect(box.sent).toHaveLength(0);
  });

  it("is refused on the job path too, without a retry", async () => {
    const box = recorder();

    // `false`, like the kill switch — "we did not mail this", not "this
    // failed", so pg-boss does not retry a message no DNS will ever resolve.
    expect(
      await runMailJob({ ...SAMPLE, to: "Theta-bot <bot-42@bots.theta.invalid>" }),
    ).toBe(false);
    expect(box.sent).toHaveLength(0);
  });

  it("still delivers to a real address that merely mentions the word", async () => {
    const box = recorder();

    expect(await deliverEmail({ ...SAMPLE, to: "invalid@example.test" })).toBe(true);
    expect(box.sent).toHaveLength(1);
  });
});

describe("THETA_MAIL_ALLOWED_DOMAINS", () => {
  beforeEach(() => {
    process.env.THETA_EMAILS_ENABLED = "1";
    process.env.THETA_MAIL_ALLOWED_DOMAINS = "team.example.com, Example.org";
    resetConfig();
  });
  afterEach(() => {
    delete process.env.THETA_MAIL_ALLOWED_DOMAINS;
    resetConfig();
  });

  it("delivers a bare address at a listed domain, in any case", async () => {
    const box = recorder();

    expect(await deliverEmail({ ...SAMPLE, to: "ops@TEAM.example.com" })).toBe(true);
    expect(await deliverEmail({ ...SAMPLE, to: "ida+x@example.org" })).toBe(true);
    expect(box.sent).toHaveLength(2);
  });

  it("drops every other domain, look-alikes included, without a retry", async () => {
    const box = recorder();

    for (const to of [
      "a@example.test",
      "a@sub.team.example.com",
      "a@team.example.com.evil.test",
      // More than one address: nodemailer would send to each.
      "x@evil.test, a@team.example.com",
      "x@evil.test;a@team.example.com",
      "Evil <x@evil.test>, a@team.example.com",
      "x@evil.test a@team.example.com",
      "x@evil.test\na@team.example.com",
      "<x@evil.test> a@team.example.com",
      "",
      // One address to nodemailer, but naming another: only bare addresses pass.
      "Ida <a@team.example.com>",
      "a@team.example.com x@evil.test",
      "x@evil.test <a@team.example.com>",
      '"Evil, x@evil.test" <a@team.example.com>',
      "a@team.example.com (x@evil.test)",
      "x@evil.test@team.example.com",
      '"x@evil.test"@team.example.com',
      "<@evil.test:a@team.example.com>",
      " a@team.example.com",
      "a@team.example.com\r\nBcc: x@evil.test",
    ]) {
      expect(await deliverEmail({ ...SAMPLE, to })).toBe(false);
    }
    expect(await runMailJob({ ...SAMPLE, to: "a@example.test" })).toBe(false);
    expect(box.sent).toHaveLength(0);
  });

  it("must be set for stage when mail is on (stage holds real addresses)", () => {
    const before = process.env.SENTRY_ENVIRONMENT;
    process.env.SENTRY_ENVIRONMENT = "stage";
    process.env.THETA_MAIL_ALLOWED_DOMAINS = " , ";
    resetConfig();
    try {
      expect(() => config()).toThrow(/THETA_MAIL_ALLOWED_DOMAINS/);
    } finally {
      if (before === undefined) delete process.env.SENTRY_ENVIRONMENT;
      else process.env.SENTRY_ENVIRONMENT = before;
    }
  });

  it("is every domain when unset", async () => {
    delete process.env.THETA_MAIL_ALLOWED_DOMAINS;
    resetConfig();
    const box = recorder();

    expect(await deliverEmail({ ...SAMPLE, to: "a@example.test" })).toBe(true);
    expect(box.sent).toHaveLength(1);
  });
});

describe("sender identity", () => {
  it("defaults to hej@theta.dk as both From and Reply-To", async () => {
    delete process.env.THETA_EMAIL_FROM;
    delete process.env.THETA_EMAIL_REPLY_TO;
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
    const box = recorder();

    await deliverEmail(SAMPLE);
    expect(box.sent[0]!.from).toBe("Theta <hej@theta.dk>");
    expect(box.sent[0]!.replyTo).toBe("hej@theta.dk");
  });

  it("is configurable — it is not a constant any more", async () => {
    process.env.THETA_EMAIL_FROM = "Andet <hej@andet.test>";
    process.env.THETA_EMAIL_REPLY_TO = "svar@andet.test";
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
    const box = recorder();

    await deliverEmail(SAMPLE);
    expect(box.sent[0]!.from).toBe("Andet <hej@andet.test>");
    expect(box.sent[0]!.replyTo).toBe("svar@andet.test");
  });

  it("lets a sender keep its own Reply-To (an admin answering feedback)", async () => {
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
    const box = recorder();

    await deliverEmail({ ...SAMPLE, replyTo: "admin@example.test" });
    expect(box.sent[0]!.replyTo).toBe("admin@example.test");
  });
});

describe("the launch page's mail (OSO-1499, OSO-1554)", () => {
  const confirm = () =>
    buildGroupCreationConfirmEmail({
      to: "ny@example.test",
      url: "https://theta.test/opret-faellesskab/bekraeft/k1.abc",
      code: "042917",
      groupName: "Spejderne",
    });

  it("asks for the code first, with the link for another device, and the same mail for every address", () => {
    const mail = confirm();
    expect(mail.kind).toBe("group_creation_confirm");
    expect(mail.subject).toContain("Spejderne");
    expect(mail.html.indexOf("042917")).toBeLessThan(mail.html.indexOf("Opret gruppen"));
    expect(mail.text).toContain("042917");
    expect(mail.text).toContain("15 minutter");
    expect(mail.text).toContain("7 dage");
    expect(mail.text).toContain("https://theta.test/opret-faellesskab/bekraeft/k1.abc");
  });

  it("never puts the code in the subject", () => {
    expect(confirm().subject).not.toContain("042917");
  });
});

describe("open sign-up's code mail (2026-12-08)", () => {
  // 13:32 UTC in December is 14:32 in Copenhagen; 12:05 UTC in July is 14:05.
  const winter = new Date("2026-12-08T13:32:00Z");
  const summer = new Date("2026-07-01T12:05:00Z");

  it("puts the send time, in Danish time, in the subject so mail clients do not thread the mails", () => {
    expect(buildSignupCodeEmail({ to: "a@x.test", code: "123456", sentAt: winter }).subject).toBe(
      "Bekræft din e-mail til Theta (kl. 14.32)",
    );
    expect(buildSignupCodeEmail({ to: "a@x.test", code: "123456", sentAt: summer }).subject).toBe(
      "Bekræft din e-mail til Theta (kl. 14.05)",
    );
    expect(withLocale("en", () => buildSignupCodeEmail({ to: "a@x.test", code: "123456", sentAt: winter }).subject)).toBe(
      "Confirm your email for Theta (at 14:32)",
    );
    expect(buildSignupCodeEmail({ to: "a@x.test", code: "123456", sentAt: winter }).subject).not.toContain("123456");
  });

  it("says what to do when the code does not work, and where to get help, once each", () => {
    const mail = buildSignupCodeEmail({ to: "a@x.test", code: "123456", sentAt: winter });
    const trouble = "Virker koden ikke? Gå tilbage til Theta, og tryk 'Send igen'. Har du fået flere mails, så brug koden fra den nyeste.";
    expect(mail.text).toContain(trouble);
    expect(mail.text).toContain("Brug for hjælp? Skriv til support@theta.dk.");
    expect(mail.text.split("koden fra den nyeste")).toHaveLength(2);
    expect(mail.text).toContain("Du skal ikke svare på denne e-mail");
    // After the lifetime line.
    expect(mail.text.indexOf(trouble)).toBeGreaterThan(mail.text.indexOf("15 minutter"));
    expect(mail.html).toContain('href="mailto:support@theta.dk"');
    expect(mail.html).toContain("tryk &#39;Send igen&#39;");
  });
});

describe("transport selection", () => {
  it("logs, and does not deliver, when no SMTP host is configured", () => {
    delete process.env.SMTP_HOST;
    process.env.THETA_MAIL_TRANSPORT = "auto";
    resetConfig();

    const { transport, reason } = selectTransport();
    expect(transport).toBeInstanceOf(LoggingTransport);
    expect(reason).toContain("no SMTP_HOST");
  });

  it("picks SMTP as soon as a host is configured", () => {
    process.env.SMTP_HOST = "smtp.example.test";
    process.env.SMTP_PORT = "587";
    process.env.THETA_MAIL_TRANSPORT = "auto";
    resetConfig();

    const { transport, reason } = selectTransport();
    expect(transport).toBeInstanceOf(SmtpTransport);
    expect(reason).toBe("smtp smtp.example.test:587");
  });

  it("can be forced to log even with SMTP configured", () => {
    process.env.SMTP_HOST = "smtp.example.test";
    process.env.THETA_MAIL_TRANSPORT = "log";
    resetConfig();
    expect(selectTransport().transport).toBeInstanceOf(LoggingTransport);
  });

  it("can be forced to Resend's HTTP API, keyed by SMTP_PASSWORD", () => {
    process.env.SMTP_HOST = "smtp.resend.com";
    process.env.SMTP_PASSWORD = "re_test_key";
    process.env.THETA_MAIL_TRANSPORT = "resend-api";
    resetConfig();
    const { transport, reason } = selectTransport();
    expect(transport).toBeInstanceOf(ResendBatchTransport);
    expect(reason).toBe("resend-api api.resend.com (batch)");
  });

  it("refuses resend-api without a key", () => {
    delete process.env.SMTP_PASSWORD;
    process.env.THETA_MAIL_TRANSPORT = "resend-api";
    resetConfig();
    expect(() => selectTransport()).toThrow(/resend-api but SMTP_PASSWORD is not set/);
  });

  it("posts the message to Resend and throws on a non-2xx answer", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let status = 200;
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(status === 200 ? '{"id":"x"}' : '{"message":"bad"}', { status });
    }) as unknown as typeof fetch;
    const t = new ResendApiTransport("re_test_key", fake);
    const msg: OutgoingEmail = { ...SAMPLE, from: "Theta <noreply@theta.dk>", replyTo: "admin@theta.dk" };
    await t.send(msg);
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer re_test_key");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      from: msg.from, to: [msg.to], reply_to: msg.replyTo, subject: msg.subject, text: msg.text, html: msg.html,
    });
    status = 422;
    await expect(t.send(msg)).rejects.toThrow(/Resend API 422/);
    await expect(t.send(msg)).rejects.not.toThrow(/re_test_key/);
  });

  describe("ResendBatchTransport", () => {
    const msg = (to: string): OutgoingEmail => ({
      ...SAMPLE, to, from: "Theta <noreply@theta.dk>", replyTo: "admin@theta.dk",
    });

    it("gathers concurrent sends into one POST /emails/batch, at most 100, each promise its own", async () => {
      vi.useFakeTimers();
      try {
        const calls: { url: string; body: unknown[] }[] = [];
        const fake = (async (url: string, init: RequestInit) => {
          calls.push({ url, body: JSON.parse(String(init.body)) as unknown[] });
          return new Response('{"data":[]}', { status: 200 });
        }) as unknown as typeof fetch;
        const t = new ResendBatchTransport("re_test_key", fake);
        const sends = Array.from({ length: 150 }, (_, i) => t.send(msg(`u${i}@example.com`)));
        await vi.runAllTimersAsync();
        await Promise.all(sends);
        expect(calls.map((c) => c.url)).toEqual([
          "https://api.resend.com/emails/batch",
          "https://api.resend.com/emails/batch",
        ]);
        expect(calls.map((c) => c.body.length)).toEqual([100, 50]);
        expect(calls[0]!.body[0]).toEqual({
          from: "Theta <noreply@theta.dk>", to: ["u0@example.com"], reply_to: "admin@theta.dk",
          subject: SAMPLE.subject, text: SAMPLE.text, html: SAMPLE.html,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps posts at least MIN_INTERVAL_MS apart", async () => {
      vi.useFakeTimers();
      try {
        const at: number[] = [];
        const fake = (async () => {
          at.push(Date.now());
          return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch;
        const t = new ResendBatchTransport("re_test_key", fake);
        const sends = Array.from({ length: 350 }, (_, i) => t.send(msg(`u${i}@example.com`)));
        await vi.runAllTimersAsync();
        await Promise.all(sends);
        expect(at).toHaveLength(4);
        for (let i = 1; i < at.length; i++) {
          expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(ResendBatchTransport.MIN_INTERVAL_MS);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends a refused batch one by one, so only the bad message fails", async () => {
      vi.useFakeTimers();
      try {
        const urls: string[] = [];
        const fake = (async (url: string, init: RequestInit) => {
          urls.push(url);
          if (url.endsWith("/batch")) return new Response('{"message":"invalid to"}', { status: 422 });
          const body = JSON.parse(String(init.body)) as { to: string[] };
          return body.to[0] === "bad"
            ? new Response('{"message":"invalid to"}', { status: 422 })
            : new Response('{"id":"x"}', { status: 200 });
        }) as unknown as typeof fetch;
        const t = new ResendBatchTransport("re_test_key", fake);
        const good1 = t.send(msg("a@example.com"));
        const bad = t.send(msg("bad"));
        const good2 = t.send(msg("b@example.com"));
        const settled = Promise.allSettled([good1, bad, good2]);
        await vi.runAllTimersAsync();
        const [r1, r2, r3] = await settled;
        expect(r1.status).toBe("fulfilled");
        expect(r2.status).toBe("rejected");
        expect(r3.status).toBe("fulfilled");
        expect(urls).toEqual([
          "https://api.resend.com/emails/batch",
          "https://api.resend.com/emails",
          "https://api.resend.com/emails",
          "https://api.resend.com/emails",
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("fails the whole batch on a 5xx, for pg-boss to retry each job", async () => {
      vi.useFakeTimers();
      try {
        let calls = 0;
        const fake = (async () => {
          calls++;
          return new Response("oops", { status: 503 });
        }) as unknown as typeof fetch;
        const t = new ResendBatchTransport("re_test_key", fake);
        const settled = Promise.allSettled([t.send(msg("a@example.com")), t.send(msg("b@example.com"))]);
        await vi.runAllTimersAsync();
        const results = await settled;
        expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
        expect(calls).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("waits out a 429 instead of failing the job, and gives up after three", async () => {
    vi.useFakeTimers();
    try {
      let answers = [429, 429, 200];
      let calls = 0;
      const fake = (async () => {
        const status = answers[calls++] ?? 429;
        return new Response("{}", { status, headers: { "retry-after": "1" } });
      }) as unknown as typeof fetch;
      const t = new ResendApiTransport("re_test_key", fake);
      const msg: OutgoingEmail = { ...SAMPLE, from: "Theta <noreply@theta.dk>", replyTo: "admin@theta.dk" };

      const sent = t.send(msg);
      await vi.runAllTimersAsync();
      await expect(sent).resolves.toBeUndefined();
      expect(calls).toBe(3);

      answers = [];
      calls = 0;
      const refused = t.send(msg);
      const settled = expect(refused).rejects.toThrow(/Resend API 429/);
      await vi.runAllTimersAsync();
      await settled;
      expect(calls).toBe(4); // the first try and three waits
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads Resend's retry-after in seconds, capped and defaulted", () => {
    expect(rateLimitWaitMs("2")).toBe(2_000);
    expect(rateLimitWaitMs("600")).toBe(5_000);
    expect(rateLimitWaitMs(null)).toBe(1_000);
    expect(rateLimitWaitMs("soon")).toBe(1_000);
  });

  it("refuses to boot production with mail on and nothing that can deliver", () => {
    process.env.NODE_ENV = "production";
    useProductionDmKeys();
    process.env.THETA_EMAILS_ENABLED = "1";
    process.env.THETA_MAIL_TRANSPORT = "auto";
    delete process.env.SMTP_HOST;
    resetConfig();

    // This is the guard the whole rewrite exists for: mail enabled, no
    // transport, and previously nothing but a log line to say so.
    expect(() => selectTransport()).toThrow(/no mail transport can deliver/);
  });

  it("accepts log-only in production when it is asked for explicitly", () => {
    process.env.NODE_ENV = "production";
    useProductionDmKeys();
    process.env.THETA_EMAILS_ENABLED = "1";
    process.env.THETA_MAIL_TRANSPORT = "log";
    delete process.env.SMTP_HOST;
    resetConfig();
    expect(selectTransport().transport).toBeInstanceOf(LoggingTransport);
  });

  it("caches the configured transport instead of rebuilding it per message", () => {
    delete process.env.SMTP_HOST;
    resetConfig();
    expect(emailTransport()).toBe(emailTransport());
  });
});

describe("what bounds the mail path's latency", () => {
  /**
   * OSO-571. pg-boss's defaults are one job per fetch and a two-second poll,
   * so a queue on them moves one message per two seconds and every job waits
   * out a uniform draw over the interval — measured on stage 2026-08-30 as
   * `theta.mail` avg 1.28 s / max 4.35 s of WAIT against 0.006 s of run.
   * Activation mail is sent while a person watches a signup form, so both
   * queues are worked in a pool (OSO-948), polled every second when empty.
   * the notification mail eight at a time, one member's runs in order;
   * `theta.mail` a Resend batch, with one recipient's mails kept in order
   * (`serializeBy`) and the urgent kinds fetched first (`URGENT_MAIL_KINDS`).
   */
  it("works both mail queues in a pool polled every second, transactional mail a batch at a time", () => {
    for (const queue of [QUEUES.mail, QUEUES.emailFlush]) {
      expect(WORK_OPTIONS[queue]).toBeUndefined();
      expect(POOLS[queue]).toMatchObject({ idleMs: 1_000 });
    }
    // A full Resend batch in flight: the transport, not the pool, keeps the
    // request rate under Resend's 10/s (ResendBatchTransport).
    expect(POOLS[QUEUES.mail]!.concurrency).toBe(ResendBatchTransport.MAX_BATCH);
    expect(POOLS[QUEUES.emailFlush]).toMatchObject({ concurrency: 8, idleMs: 1_000 });
    expect(POOLS[QUEUES.emailFlush]!.serializeBy?.({ userId: 7 })).toBe("7");
  });

  /**
   * Media pipeline §3.3: two 1080p x264 runs at `-threads 2` on a four-core
   * box is the one configuration §4.2 says must not happen, and `batchSize: 1`
   * is what stops it. It is a one-word change away from being lost to a
   * refactor of a table it now shares with two other queues.
   */
  it("leaves the transcode queue at one job at a time", () => {
    expect(WORK_OPTIONS[QUEUES.transcode]).toEqual({ batchSize: 1 });
  });

  /**
   * OSO-574. nodemailer's defaults are 2 min to connect/greet and TEN MINUTES
   * on the socket. Delivery is serial, so a hung Resend connection holds every
   * message behind it for that long, throws nothing and reaches neither the
   * log nor Sentry. Explicit timeouts turn a silent stall into a failure
   * pg-boss retries and Sentry sees.
   */
  it("bounds a hung SMTP connection instead of inheriting nodemailer's ten minutes", () => {
    const options = smtpTransportOptions({
      host: "smtp.example.test",
      port: 587,
      secure: false,
      requireTls: true,
      user: "resend",
      password: "key",
    });
    expect(options.connectionTimeout).toBe(10_000);
    expect(options.greetingTimeout).toBe(10_000);
    expect(options.socketTimeout).toBe(30_000);
    // Sized for the senders of 2026-11; see the comment on the option.
    expect(options).toMatchObject({ pool: true, maxConnections: 5 });
    expect(options.requireTLS).toBe(true);
    expect(options.auth).toEqual({ user: "resend", pass: "key" });
  });
});

describe("LoggingTransport", () => {
  it("keeps a BOUNDED record — the old one grew forever on a live process", async () => {
    const transport = new LoggingTransport("test");
    for (let i = 0; i < 200; i++) {
      await transport.send({ ...SAMPLE, from: "f", replyTo: "r", subject: `#${i}` });
    }
    expect(transport.sent.length).toBeLessThanOrEqual(50);
    // Newest kept, oldest dropped.
    expect(transport.sent.at(-1)!.subject).toBe("#199");
    expect(transport.sent.some((m) => m.subject === "#0")).toBe(false);
  });
});

describe("the outbox", () => {
  it("queues rather than sending on the request path", async () => {
    const queue = new RecordingQueue();
    setJobQueue(queue);
    process.env.THETA_EMAILS_ENABLED = "1";
    resetConfig();
    const box = recorder();

    const headers = { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
    await sendEmail({ ...SAMPLE, headers });

    expect(box.sent).toHaveLength(0);
    expect(queue.for(QUEUES.mail)).toHaveLength(1);

    // …and the job is what delivers it, headers included (OSO-924).
    expect(await runMailJob(queue.for(QUEUES.mail)[0]!)).toBe(true);
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]!.subject).toBe(SAMPLE.subject);
    expect(box.sent[0]!.headers).toEqual(headers);
  });

  it("puts mail a person is waiting for ahead of the rest", async () => {
    const queue = new RecordingQueue();
    setJobQueue(queue);

    await sendEmail({ ...SAMPLE, kind: "invite" });
    await sendEmail({ ...SAMPLE, kind: "login_code" });
    await sendEmail({ ...SAMPLE, kind: "password_reset" });

    expect(queue.jobs.map((j) => [j.data.kind, j.options?.priority])).toEqual([
      ["invite", undefined],
      ["login_code", URGENT_MAIL_PRIORITY],
      ["password_reset", URGENT_MAIL_PRIORITY],
    ]);
  });

  it("round-trips the whole message through the queue payload", async () => {
    const outbox = installMailOutbox();
    const message = buildInviteEmail({
      to: "ny@example.test",
      groupName: "Nabohaven",
      url: "https://app.example.test/login/opret-konto?invite=abc",
    });
    await sendEmail(message);
    expect(outbox.all[0]).toEqual(message);
  });
});

describe("templates", () => {
  const links = (html: string): string[] =>
    [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);

  it("resolves every absolute link against FRONTEND_URL and nothing else", () => {
    process.env.FRONTEND_URL = "https://theta.example.test";
    resetConfig();

    const mails = [
      buildNotificationEmail(
        [
          {
            title: "t",
            body: "b",
            icon: "/i.png",
            badge: "/i.png",
            tag: "t",
            data: { url: "/opslag/1", notification_id: 1 },
          },
        ],
        "a@example.test",
        1,
      )!,
      buildDigestEmail(
        [{ heading: "Nye opslag", clusters: [{ lead: { title: "t", url: "/opslag/1" } }] }],
        "a@example.test",
        1,
      )!,
    ];

    for (const mail of mails) {
      for (const href of links(mail.html)) {
        expect(href.startsWith("https://theta.example.test")).toBe(true);
      }
      expect(mail.text).toContain("https://theta.example.test");
      expect(mail.text).not.toContain("app.theta.dk");
    }
  });

  it("defaults FRONTEND_URL to the plugin's hard-coded origin", () => {
    delete process.env.FRONTEND_URL;
    resetConfig();
    const mail = buildDigestEmail(
      [{ heading: "Nye opslag", clusters: [{ lead: { title: "t", url: "/opslag/1" } }] }],
      "a@example.test",
      1,
    )!;
    // discourse-plugin/lib/theta/email_interceptor.rb:7
    expect(mail.text).toContain("https://app.theta.dk");
  });

  it("keeps the plugin's invitation wording", () => {
    const mail = buildInviteEmail({
      to: "ny@example.test",
      groupName: "Nabohaven",
      url: "https://app.theta.dk/login/opret-konto?invite=abc",
    });
    expect(mail.subject).toBe("Du er inviteret til Nabohaven");
    expect(mail.html).toContain("Du er inviteret!");
    expect(mail.html).toContain("Opret konto");
    expect(mail.kind).toBe("invite");
  });

  it("sends an existing account to accept/decline, not to the signup form", () => {
    const mail = buildExistingUserInviteEmail({
      to: "kendt@example.test",
      groupName: "Nabohaven",
      url: "https://app.theta.dk/invitationer/abc",
    });
    expect(mail.html).toContain("Se invitation");
    expect(mail.html).toContain("/invitationer/abc");
    expect(mail.html).not.toContain("opret-konto");
  });

  it("escapes a group name into the HTML part", () => {
    const mail = buildInviteEmail({
      to: "a@example.test",
      groupName: '<img src=x onerror="alert(1)">',
      url: "https://app.theta.dk/x",
    });
    expect(mail.html).not.toContain("<img src=x");
    expect(mail.html).toContain("&lt;img");
  });

  /**
   * REPOINTED BY STEP 4. The constant used to live in `src/routes/auth.ts`,
   * which is deleted; `POST /api/v1/password-resets` is the route that mints
   * the token now, so that is the file the promise in the email is read
   * against. The assertion is unchanged and is the same kind of assertion:
   * the sentence a member reads has to be the number the token actually gets,
   * and the only way to know is to look at where the token is minted.
   */
  it("promises a reset lifetime that matches the token that is actually minted", () => {
    const routes = readFileSync(
      new URL("../src/routes/v1/sessions.ts", import.meta.url),
      "utf8",
    );
    const match = /const EMAIL_TOKEN_TTL_MS = (\d+) \* 60 \* 60 \* 1000;/.exec(routes);
    expect(match).not.toBeNull();
    const mail = buildPasswordResetEmail({ to: "a@example.test", url: "https://x/r" });
    expect(mail.text).toContain(`i ${match![1]} timer`);
  });

  it("offers no unsubscribe footer on transactional mail, and always on notification mail", () => {
    const settings = "/email-indstillinger/";
    expect(buildPasswordResetEmail({ to: "a@x.test", url: "u" }).html).not.toContain(settings);
    expect(
      buildInviteEmail({ to: "a@x.test", groupName: "G", url: "u" }).html,
    ).not.toContain(settings);
    expect(
      buildDigestEmail([{ heading: "H", clusters: [{ lead: { title: "t", url: "/x" } }] }], "a@x.test", 1)!.html,
    ).toContain(settings);
  });

  it("gives every template a plain-text part as well as HTML", () => {
    const all: ComposedEmail[] = [
      buildInviteEmail({ to: "a@x.test", groupName: "G", url: "https://x/1" }),
      buildExistingUserInviteEmail({ to: "a@x.test", groupName: "G", url: "https://x/2" }),
      buildActivationEmail({ to: "a@x.test", url: "https://x/3" }),
      buildPasswordResetEmail({ to: "a@x.test", url: "https://x/4" }),
    ];
    for (const mail of all) {
      expect(mail.text.length).toBeGreaterThan(20);
      expect(mail.html).toContain("<a href=");
      expect(mail.subject.length).toBeGreaterThan(0);
      // The link is in both parts: a client that renders neither the button
      // nor HTML still has something to click.
      const url = /https:\/\/x\/\d/.exec(mail.text)![0];
      expect(mail.html).toContain(url);
    }
  });

  /**
   * OSO-440. The port's shell had no logo and a near-black button, and mail
   * stopped looking like Theta. The branding lives in ONE place — `layout()`
   * in `src/modules/mail/templates.ts` — so this asks every template for it
   * rather than checking one and hoping: a template that stops going through
   * the shared shell fails here.
   */
  it("puts the Theta logo and the brand palette on every template", () => {
    process.env.FRONTEND_URL = "https://theta.example.test";
    resetConfig();

    const all: ComposedEmail[] = [
      buildInviteEmail({ to: "a@x.test", groupName: "G", url: "https://x/1" }),
      buildExistingUserInviteEmail({ to: "a@x.test", groupName: "G", url: "https://x/2" }),
      buildActivationEmail({ to: "a@x.test", url: "https://x/3" }),
      buildPasswordResetEmail({ to: "a@x.test", url: "https://x/4" }),
      buildLoginCodeEmail({ to: "a@x.test", code: "012345" }),
      buildNotificationEmail(
        [
          {
            title: "t",
            body: "b",
            icon: "/i.png",
            badge: "/i.png",
            tag: "t",
            data: { url: "/opslag/1", notification_id: 1 },
          },
        ],
        "a@x.test",
        1,
      )!,
      buildDigestEmail([{ heading: "H", clusters: [{ lead: { title: "t", url: "/x" } }] }], "a@x.test", 1)!,
      // The SEVENTH template, and the one this list forgot. It is the only
      // build* that neither `tools/render-emails.ts` previews nor any other
      // assertion here touches, so without it "every template" was six.
      buildFeedbackReplyEmail({
        to: "a@x.test",
        replyTo: "admin@x.test",
        recipientName: "Ada",
        adminName: "Niels",
        subject: "Svar på din feedback",
        body: "Tak for din besked.",
        original: "Knappen virker ikke.",
      }),
      // …and the EIGHTH and NINTH, forgotten the same way (OSO-455). The
      // first of them is the mail the design report screenshotted, which is
      // how a list that says "every template" comes to be checked against a
      // design pass it was never in.
      buildGroupLinkActivationEmail({ to: "a@x.test", groupName: "G", url: "https://x/8" }),
      buildGroupLinkExistingUserEmail({ to: "a@x.test", groupName: "G", url: "https://x/9" }),
      // A group conversation's link (OSO-1713), named and not.
      buildConversationLinkActivationEmail({ to: "a@x.test", conversationName: "G", url: "https://x/8" }),
      buildConversationLinkExistingUserEmail({ to: "a@x.test", conversationName: null, url: "https://x/9" }),
      // The launch page's (OSO-1499).
      buildGroupCreationConfirmEmail({ to: "a@x.test", url: "https://x/c", code: "123456", groupName: "G" }),
      // Open sign-up's code (2026-11-27).
      buildSignupCodeEmail({ to: "a@x.test", code: "123456" }),
      // The TENTH — the operator alert. It is the only one here whose reader
      // is us, and it is held to the same design pass as the rest: a member's
      // mail and ours should not be able to drift apart.
      buildOperatorDigestEmail({
        to: "drift@theta.test",
        feedback: [
          { submitterName: "Ada", submitterEmail: "ada@example.dk", message: "Knappen virker ikke.", hasVoice: false, imageCount: 0 },
        ],
        verificationRequests: [{ requesterName: "Ada", requesterEmail: "a@x.test", reason: "Jeg har ikke MitID." }],
        illegalReports: [{ subject: "comment", category: "hate_speech" }],
        groupReports: [{ reason: "spam", count: 2 }],
        userReports: [{ reason: "impersonation", count: 1 }],
      }),
      // The ELEVENTH — the account-deletion receipt (OSO-692).
      buildAccountDeletedEmail({ to: "a@x.test" }),
      // The TWELFTH — "dine data er klar" (OSO-693).
      buildDataExportReadyEmail({ to: "a@x.test", url: "https://app.theta.test/indstillinger/privatliv", expiresAt: new Date() }),
      // The THIRTEENTH and FOURTEENTH — changing the address (OSO-902).
      buildEmailChangeCodeEmail({ to: "a@x.test", code: "012345" }),
      buildEmailChangedEmail({ to: "a@x.test" }),
      // The FIFTEENTH — an event sign-up's confirmation (OSO-785).
      buildEventSignupEmail({ to: "a@x.test", url: "https://x/15", eventTitle: "Fest", account: "new" }),
      // The SIXTEENTH — the code that deletes an account with no password (OSO-1081).
      buildAccountCodeEmail({ to: "a@x.test", code: "012345" }),
      // The SEVENTEENTH — a DM report waiting for Theta's staff (OSO-1341).
      buildStaffDmReportEmail({ to: "a@x.test" }),
      buildContentRemovedEmail({
        to: "forfatter@theta.test",
        isComment: false,
        removal: "hidden",
        group: "Vitser",
        category: "Hadtale",
        note: "Antisemitisme",
        excerpt: "En grim vits",
        decisionPath: "/afgoerelser/1",
      }),
      // Mandatory verification's announcement (OSO-1577); its operator alert is in the morning mail above.
      buildVerificationAnnouncementEmail({ to: "a@x.test", date: "15. januar 2027" }),
      buildThetaVerifiedEmail({ to: "a@x.test", joined: ["G"], requested: [], created: [] }),
      // A name change, with its "Fortryd" link (drizzle/0200).
      buildNameChangedEmail({ to: "a@x.test", from: "Bo Hansen", name: "Hr Hansen", url: "https://x/n" }),
      // Totrinsbekræftelse's family (OSO-2223), one template for every change.
      buildTwoStepEmail({ to: "a@x.test", change: { kind: "recoveryCodeUsed", left: 9 } }),
      // An organisation vouches for an adult in the groups it runs (OSO-2344).
      buildOrganisationVouchEmail({
        to: "a@x.test",
        organisationName: "Højskolen",
        voucherName: "Bo Hansen",
        groupNames: ["Forårsholdet"],
        url: "https://x/v",
        days: 30,
      }),
    ];

    /**
     * "EVERY TEMPLATE" IS COUNTED, NOT ASSERTED. The list above has been wrong
     * twice — once at six, once at seven — because a new `build*Email` is
     * added to a module and nobody remembers the tests. Counting the exports
     * makes the tenth one fail here on the day it is written.
     *
     * BOTH FILES, because there are two: the transactional templates live in
     * `mail/templates.ts` and the two bundled ones in
     * `notifications/email.ts`, which is exactly the split that let this list
     * look complete while missing a third of it.
     */
    const exported = [
      "src/modules/mail/templates.ts",
      "src/modules/notifications/email.ts",
    ].flatMap((file) =>
      [
        // Resolved against THIS file, not the cwd: vitest is run from the
        // repo root as often as from `backend/`, and a cwd-relative path
        // throws ENOENT there instead of asserting anything.
        ...readFileSync(new URL(`../${file}`, import.meta.url), "utf8").matchAll(
          /export function (build\w+Email)\b/g,
        ),
      ].map((m) => m[1]!),
    );
    expect(
      all.length,
      `the mail modules export ${exported.length} templates (${exported.join(", ")})`,
    ).toBe(exported.length);

    for (const mail of all) {
      // The header is fetched over the network by the client, so the src has
      // to be absolute and has to resolve against FRONTEND_URL like every link.
      expect(mail.html, mail.kind).toContain(
        'src="https://theta.example.test/email-header-2.png"',
      );
      /**
       * The wordmark is now inside the image, so the alt text is the wordmark.
       *
       * Clients block remote images by default; while the header was a mark
       * beside live text, a blocked header still read "Theta". It no longer
       * can, and `alt` is the only thing standing between a blocked image and
       * a broken-image icon where the brand should be (OSO-459).
       */
      expect(mail.html, `${mail.kind} keeps the wordmark`).toContain('alt="Theta"');
      // Indigo — `--primary` in next-app/app/globals.css. Never the port's #18181b.
      expect(mail.html, `${mail.kind} is on brand`).toContain(BRAND.primary);
      expect(mail.html, `${mail.kind} dropped the placeholder palette`).not.toContain(
        "#18181b",
      );
      // Light-mode only: an inverted page hides the black logo mark. The digest
      // alone opts into dark (OSO-1130), with a lockup drawn for the dark ground.
      if (mail.kind === "digest") {
        expect(mail.html).toContain('name="color-scheme" content="light dark"');
        expect(mail.html).toContain('src="https://theta.example.test/email-header-dark-2.png"');
      } else {
        expect(mail.html, mail.kind).toContain('name="color-scheme" content="light"');
        expect(mail.html, mail.kind).not.toContain("prefers-color-scheme");
      }

      /**
       * OSO-455, and both of these are about what the shell got WRONG rather
       * than about a style anybody is free to change:
       *
       *  - `#9ca3af` was the colour of the footer, the copy-this-link line and
       *    three hand-rolled spans of fine print. It measures 2.54:1 on the
       *    card and 2.31:1 on the page ground — a bit over half of WCAG AA's
       *    4.5 for small text, on the lines a reader most needs when something
       *    has gone wrong. It has no readable use at these sizes, so its
       *    absence is the check.
       *  - The 4px accent bar asks for a 16px corner radius. No renderer can
       *    draw that — the vertical radius is clamped to the box height — so
       *    the bar came out square and its corners stuck out past the card's
       *    arc. `overflow:hidden` on the card is what rounds it, and a client
       *    that honours neither draws a square card where a square bar is
       *    correct.
       */
      expect(mail.html, `${mail.kind} has no sub-AA grey left`).not.toContain("#9ca3af");
      expect(mail.html, `${mail.kind} clips the accent bar`).toContain("overflow:hidden");
    }
  });

  /**
   * THE `<img>` SIZE IS A CLAIM ABOUT A FILE IN THE OTHER PACKAGE
   *
   * `HEADER_W`/`HEADER_H` in `templates.ts` say the header is 156x40 and that
   * `next-app/public/email-header-2.png` is three times that — 3x because no
   * mail client can be relied on for `srcset`, so sharpness on a phone comes
   * from shipping the big one and pinning the tag to the small size.
   *
   * NOTHING ELSE CONNECTS THE TWO. The constants are in `backend/`, the file
   * and the generator that writes it are in `next-app/`, and changing `WIDTH`
   * in `next-app/scripts/generate-mail-header.mjs` would ship a stretched
   * header with a green suite. So read the PNG's own IHDR — bytes 16..24 of
   * any PNG are width and height, big-endian — and check the arithmetic.
   */
  it("ships a header PNG that is exactly 3x the size the <img> claims", () => {
    // Resolved against THIS file: vitest runs from the repo root as often as
    // from `backend/`, and a cwd-relative path throws ENOENT there instead.
    const png = readFileSync(
      new URL("../../next-app/public/email-header-2.png", import.meta.url),
    );
    const tag = buildPasswordResetEmail({ to: "a@x.test", url: "https://x/4" }).html.match(
      /email-header-2\.png" width="(\d+)" height="(\d+)"/,
    );
    expect(tag, "the header <img> carries explicit width and height").not.toBeNull();
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
      Number(tag![1]) * 3,
      Number(tag![2]) * 3,
    ]);
  });

  it("ships the dark lockup at the same size (OSO-1130)", () => {
    const png = readFileSync(
      new URL("../../next-app/public/email-header-dark-2.png", import.meta.url),
    );
    const digest = buildDigestEmail(
      [{ heading: "A", clusters: [{ lead: { title: "t", url: "/x" } }] }],
      "a@x.test",
      1,
    )!;
    const tag = digest.html.match(/email-header-dark-2\.png" width="(\d+)" height="(\d+)"/);
    expect(tag).not.toBeNull();
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
      Number(tag![1]) * 3,
      Number(tag![2]) * 3,
    ]);
  });

  /**
   * The plain-text part is not a second-class citizen: it is what a screen
   * reader, a text client and every spam filter actually read. A wording
   * change that lands only in the HTML is the failure this catches.
   */
  it("keeps the caveat in the plain-text part too, not only in the fine print", () => {
    const reset = buildPasswordResetEmail({ to: "a@x.test", url: "https://x/4" });
    expect(reset.text).toContain("Har du ikke bedt om det");
    expect(reset.html).toContain("Har du ikke bedt om det");

    const groupLink = buildGroupLinkActivationEmail({
      to: "a@x.test",
      groupName: "G",
      url: "https://x/8",
    });
    expect(groupLink.text).toContain("Linket virker i");
    expect(groupLink.html).toContain("Linket virker i");
  });

  /**
   * The quoted feedback is prose somebody typed into a textarea, or a voice
   * memo transcribed — it arrives with line breaks in it. The plain-text part
   * keeps them for free; the HTML part has to be told, and did not, so the
   * same message read as one run-on block in one half of the mail.
   */
  it("keeps the line breaks in the quoted feedback, in both parts", () => {
    const mail = buildFeedbackReplyEmail({
      to: "a@x.test",
      replyTo: "admin@x.test",
      recipientName: "Ada",
      adminName: "Niels",
      subject: "Svar",
      body: "Tak.",
      original: "Første linje.\nAnden linje.",
    });
    expect(mail.text).toContain("> Første linje.\n> Anden linje.");
    expect(mail.html).toContain("Første linje.<br>Anden linje.");
  });

  /**
   * OSO-1582: the admin's words were paragraphs in the intro's own style, so
   * nobody could tell the automatic text from the answer. A face and a name
   * head them now, in both parts, and the text part marks the quote as one.
   */
  it("heads the admin's reply with their face and name, apart from the automatic text", () => {
    const args = {
      to: "a@x.test",
      replyTo: "admin@x.test",
      recipientName: "Ada",
      adminName: "Niels <Ø>",
      subject: "Svar",
      body: "Tak.\n\nVi ses.",
      original: "Knappen virker ikke.",
    };
    const mail = buildFeedbackReplyEmail({ ...args, adminAvatar: "https://app.theta.test/api/v1/media/7/avatar-96" });

    const face = mail.html.indexOf('<img src="https://app.theta.test/api/v1/media/7/avatar-96" width="36" height="36"');
    const name = mail.html.indexOf("Niels &lt;Ø&gt;</td>");
    const reply = mail.html.indexOf("Tak.</p>");
    const quote = mail.html.indexOf("Din oprindelige besked:");
    // Intro, then face, name, reply, and only then the quote.
    expect(mail.html.indexOf("har svaret på den feedback")).toBeLessThan(face);
    expect(face).toBeGreaterThan(-1);
    expect(face).toBeLessThan(name);
    expect(name).toBeLessThan(reply);
    expect(reply).toBeLessThan(quote);
    // The reply is in the text colour; the intro keeps the automatic grey.
    expect(mail.html).toContain('color:#111827;">Tak.</p>');
    expect(mail.html).toContain('color:#111827;">Vi ses.</p>');

    expect(mail.text).toContain("Niels <Ø>:\n\nTak.\n\nVi ses.\n\nDin oprindelige besked:\n> Knappen virker ikke.");
    // Still the admin as Reply-To.
    expect(mail.replyTo).toBe("admin@x.test");

    // No face to show: the name heads the reply alone, with no broken image.
    const bare = buildFeedbackReplyEmail(args).html;
    expect(bare).not.toContain('width="36"');
    expect(bare).toContain("Niels &lt;Ø&gt;</td>");
  });

  /**
   * OSO-455, both halves of the card's top edge and its foot:
   *
   *  - The 4px accent bar carries `border-radius` AND sits in a card with
   *    `overflow:hidden`. Only the clip actually rounds a 4px box, but a
   *    sanitiser that drops `overflow` while keeping `border-radius` would
   *    otherwise draw a fully square bar — the reported defect, worse.
   *  - The button's own bottom padding stacks on the card's 24px foot
   *    padding in the three mails that END on the button, which measured 49px
   *    under it against 32px over. `cta(..., { last: true })` is what stops
   *    that, and only those three may pass it.
   */
  it("rounds the accent bar two ways, and does not double the space under a closing button", () => {
    const html = buildInviteEmail({ to: "a@x.test", groupName: "G", url: "u" }).html;
    expect(html).toContain("border-radius:16px 16px 0 0");
    expect(html).toContain("overflow:hidden");

    // Ends on the copy-this-link line: the button keeps its full 24px.
    expect(html).toContain("padding:16px 0 24px;");

    // Ends on the button: the card's foot padding IS the space below it.
    const notification = buildNotificationEmail(
      [
        {
          title: "T",
          body: "B",
          icon: "",
          badge: "",
          tag: "theta",
          data: { url: "/x", notification_id: 1 },
        },
      ],
      "a@x.test",
      1,
    )!;
    expect(notification.html).toContain("padding:16px 0 8px;");
    expect(notification.html).not.toContain("padding:16px 0 24px;");
  });
});

/**
 * THE OPERATOR'S MORNING MAIL: the one template whose reader is us.
 *
 * Which rows it lists is pinned in `test/api-v1-admin.test.ts` and
 * `test/verification-required.test.ts`. What is left here is what the message
 * itself must never do: leak markup a member typed into our inbox, grow
 * without bound, or quote a truncated message without saying so.
 */
describe("the operator's morning mail", () => {
  type Feedback = Parameters<typeof buildOperatorDigestEmail>[0]["feedback"][number];
  const item = (over: Partial<Feedback> = {}): Feedback => ({
    submitterName: "Ada Lovelace",
    submitterEmail: "ada@example.dk",
    message: "Knappen virker ikke",
    hasVoice: false,
    imageCount: 0,
    ...over,
  });
  const digest = (feedback: Feedback[] = [item()], verificationRequests: { requesterName: string; requesterEmail: string; reason: string }[] = []) =>
    buildOperatorDigestEmail({ to: "drift@theta.test", feedback, verificationRequests });

  it("counts both kinds in the subject and carries both parts", () => {
    const mail = digest([item(), item()], [{ requesterName: "Bo", requesterEmail: "bo@x.dk", reason: "Udlandet" }]);
    expect(mail.kind).toBe("operator_digest");
    expect(mail.subject).toBe("Theta: 1 anmodning om verificering og 2 feedback");
    expect(mail.text).toContain("Ada Lovelace (ada@example.dk) skrev:");
    expect(mail.text).toContain("Bo (bo@x.dk) har ikke MitID");
    expect(mail.text).toContain("/admin/feedback");
    expect(mail.text).toContain("/admin/verificering");
    expect(mail.html).toContain("<!doctype html>");
    expect(digest([], [
      { requesterName: "Bo", requesterEmail: "bo@x.dk", reason: "a" },
      { requesterName: "Cy", requesterEmail: "cy@x.dk", reason: "b" },
    ]).subject).toBe("Theta: 2 anmodninger om verificering");
  });

  it("lists illegal content first, as what and which category, and never the content", () => {
    const mail = buildOperatorDigestEmail({
      to: "drift@theta.test",
      feedback: [item()],
      verificationRequests: [{ requesterName: "Bo", requesterEmail: "bo@x.dk", reason: "Udlandet" }],
      illegalReports: [
        { subject: "post", category: "threats" },
        { subject: "dm", category: "fraud" },
      ],
    });
    expect(mail.subject).toBe("Theta: 2 anmeldelser af ulovligt indhold, 1 anmodning om verificering og 1 feedback");
    expect(mail.text.indexOf("ULOVLIGT INDHOLD (2)")).toBeLessThan(mail.text.indexOf("ANMODNINGER OM VERIFICERING"));
    expect(mail.text).toContain("Et opslag, anmeldt som: Trusler eller vold");
    expect(mail.text).toContain("Beskeder i en samtale, anmeldt som: Svindel");
    expect(mail.text).toContain("/admin/reports");
    expect(mail.html).toContain("Ulovligt indhold (2)");
    expect(
      buildOperatorDigestEmail({
        to: "drift@theta.test",
        feedback: [],
        verificationRequests: [],
        illegalReports: [{ subject: "comment", category: "other" }],
      }).subject,
    ).toBe("Theta: 1 anmeldelse af ulovligt indhold");
  });

  it("counts group reports per reason, right after illegal content (OSO-1721)", () => {
    const mail = buildOperatorDigestEmail({
      to: "drift@theta.test",
      feedback: [item()],
      verificationRequests: [],
      illegalReports: [{ subject: "post", category: "threats" }],
      groupReports: [
        { reason: "impersonation", count: 2 },
        { reason: "other", count: 1 },
      ],
    });
    expect(mail.subject).toBe("Theta: 1 anmeldelse af ulovligt indhold, 3 anmeldelser af grupper og 1 feedback");
    const at = (s: string) => mail.text.indexOf(s);
    expect(at("ULOVLIGT INDHOLD (1)")).toBeLessThan(at("ANMELDELSER AF GRUPPER (3)"));
    expect(at("ANMELDELSER AF GRUPPER (3)")).toBeLessThan(at("FEEDBACK (1)"));
    expect(mail.text).toContain("Udgiver sig for at være en anden: 2 anmeldelser\nAndet: 1 anmeldelse");
    expect(mail.html).toContain("Anmeldelser af grupper (3)");
    expect(mail.text).not.toContain("—");
    expect(
      buildOperatorDigestEmail({
        to: "drift@theta.test",
        feedback: [],
        verificationRequests: [],
        groupReports: [{ reason: "hateful", count: 1 }],
      }).subject,
    ).toBe("Theta: 1 anmeldelse af en gruppe");
  });

  it("counts reported people per reason, right after the groups (OSO-1961)", () => {
    const mail = buildOperatorDigestEmail({
      to: "drift@theta.test",
      feedback: [item()],
      verificationRequests: [],
      groupReports: [{ reason: "spam", count: 1 }],
      userReports: [
        { reason: "impersonation", count: 4 },
        { reason: "hateful", count: 1 },
      ],
    });
    expect(mail.subject).toBe("Theta: 1 anmeldelse af en gruppe, 5 anmeldelser af personer og 1 feedback");
    const at = (s: string) => mail.text.indexOf(s);
    expect(at("ANMELDELSER AF GRUPPER (1)")).toBeLessThan(at("ANMELDELSER AF PERSONER (5)"));
    expect(at("ANMELDELSER AF PERSONER (5)")).toBeLessThan(at("FEEDBACK (1)"));
    expect(mail.text).toContain(
      "Falsk profil, eller udgiver sig for at være en anden: 4 anmeldelser\nHadefuld eller chikanerende: 1 anmeldelse",
    );
    expect(mail.html).toContain("Anmeldelser af personer (5)");
    expect(mail.text).not.toContain("—");
    expect(
      buildOperatorDigestEmail({
        to: "drift@theta.test",
        feedback: [],
        verificationRequests: [],
        userReports: [{ reason: "spam", count: 1 }],
      }).subject,
    ).toBe("Theta: 1 anmeldelse af en person");
  });

  /** A member with no name is still somebody the operator can answer. */
  it("falls back to the address, and names a deleted account as such", () => {
    expect(digest([item({ submitterName: "   " })]).text).toContain("ada@example.dk skrev:");
    expect(digest([item({ submitterName: null, submitterEmail: null })]).text).toContain("En slettet konto skrev:");
  });

  it("escapes what the member typed", () => {
    const mail = digest([item({ message: "<img src=x onerror=alert(1)>" })], [
      { requesterName: "Bo", requesterEmail: "bo@x.dk", reason: "<b>hej</b>" },
    ]);
    expect(mail.html).not.toContain("<img src=x");
    expect(mail.html).not.toContain("<b>hej");
    expect(mail.html).toContain("&lt;img");
  });

  /** Line breaks survive into the quote. */
  it("keeps the shape of a multi-line report", () => {
    const mail = digest([item({ message: "Første linje\nAnden linje" })]);
    expect(mail.html).toContain("Første linje<br>Anden linje");
    expect(mail.text).toContain("Første linje\nAnden linje");
  });

  it("counts attachments rather than attaching them", () => {
    expect(digest([item({ hasVoice: true })]).text).toContain("Vedhæftet: en stemmebesked.");
    expect(digest([item({ imageCount: 1 })]).text).toContain("Vedhæftet: 1 skærmbillede.");
    expect(digest([item({ hasVoice: true, imageCount: 3 })]).text).toContain(
      "Vedhæftet: en stemmebesked og 3 skærmbilleder.",
    );
    expect(digest().text).not.toContain("Vedhæftet");
    expect(digest([item({ message: null, hasVoice: true })]).text).toContain("Ingen skrevet besked.");
  });

  /** A 40 kB message must not become a 40 kB email, and the cut must be visible. */
  it("truncates a huge message and says that it did", () => {
    expect(digest([item({ message: "x".repeat(2000) })]).text).not.toContain("forkortet");
    const long = digest([item({ message: "x".repeat(2001) })]);
    expect(long.text).toContain("forkortet");
    expect(long.text).toContain("…");
    expect(long.text.length).toBeLessThan(3000);
  });

  /** A mail Gmail cuts short loses its end: the few, waiting members go first. */
  it("lists verification requests before feedback", () => {
    const mail = digest([item()], [{ requesterName: "Bo", requesterEmail: "bo@x.dk", reason: "Udlandet" }]);
    expect(mail.text.indexOf("ANMODNINGER OM VERIFICERING")).toBeLessThan(mail.text.indexOf("FEEDBACK ("));
  });

  /** A weekend backlog is counted past the cap, not quoted. */
  it("quotes at most ten items per section and counts the rest", () => {
    const many = Array.from({ length: 13 }, (_, i) => item({ message: `Besked nummer ${i + 1}.` }));
    const mail = digest(many);
    expect(mail.text).toContain("FEEDBACK (13)");
    expect(mail.text).toContain("Besked nummer 10.");
    expect(mail.text).not.toContain("Besked nummer 11.");
    expect(mail.text).toContain("3 mere, som ikke er vist her.");
    expect(digest(many.slice(0, 10)).text).not.toContain("mere, som ikke");
  });

  it("stays under Gmail's clip at its fullest", () => {
    // Every item at the excerpt limit, in Danish prose with its two-byte letters.
    const long = "Når jeg åbner gruppen på min telefon, så forsvinder knappen øverst & ".repeat(30).slice(0, 2000);
    const mail = digest(
      Array.from({ length: 50 }, () => item({ message: long, hasVoice: true, imageCount: 3 })),
      Array.from({ length: 50 }, () => ({ requesterName: "Bo", requesterEmail: "bo@x.dk", reason: long })),
    );
    expect(Buffer.byteLength(mail.html)).toBeLessThan(102_000);
  });

  it("does not throw on an empty morning", () => {
    expect(() => digest([], [])).not.toThrow();
  });

  /** It is operator mail, not member mail: no unsubscribe footer. */
  it("offers no unsubscribe footer", () => {
    expect(digest().html).not.toContain("/email-indstillinger/");
  });
});

/**
 * The digest nests — OSO-451.
 *
 * The reported bug in one line: "Vibeke kommenterede i Læsekredsen / Vi ses torsdag" told
 * the reader nothing, because a comment was an entry in a flat "Nye
 * kommentarer" list with no post above it. These assertions are about the
 * SHAPE the builder produces from a nested input — the assembly of that input
 * out of the database is `test/notification-jobs.test.ts`.
 */
describe("the digest's clusters", () => {
  const cluster = (title: string, comments: string[]) => ({
    lead: { title, meta: "i dag kl. 10.00", body: `${title} skrev noget`, url: "/opslag/1" },
    comments: comments.map((c, i) => ({
      title: c,
      meta: "i dag kl. 11.0" + i,
      body: `${c} svarede`,
      url: `/opslag/1#kommentar-${i}`,
    })),
  });

  it("names the group on every card, as the web card's eyebrow does (OSO-1130)", () => {
    const mail = buildDigestEmail(
      [{ heading: "Læsekredsen", clusters: [cluster("Ada skrev", []), cluster("Bo skrev", [])] }],
      "a@x.test",
      1,
    )!;
    expect(mail.html.match(/>Læsekredsen<\/div>/g)).toHaveLength(2);
    expect(mail.html).not.toContain("<h3");
    // The plain-text twin keeps the group as a heading: there it is all the
    // grouping a reader has.
    expect(mail.text).toContain("Læsekredsen");
    expect(mail.html).not.toContain("Ada skrev i Læsekredsen");
  });

  it("nests a comment under the post it is on, in BOTH parts", () => {
    const mail = buildDigestEmail(
      [{ heading: "Læsekredsen", clusters: [cluster("Frederik skrev", ["Vibeke kommenterede"])] }],
      "a@x.test",
      1,
    )!;

    // HTML: the comment is a bubble under the card's rule, the post above it.
    const rule = mail.html.indexOf(`border-top:1px solid ${BRAND.border}`);
    expect(rule).toBeGreaterThan(-1);
    expect(mail.html.indexOf("Vibeke kommenterede")).toBeGreaterThan(rule);
    expect(mail.html.indexOf("Frederik skrev")).toBeLessThan(rule);

    // Text: two spaces of indentation, which is the whole of what a plain-text
    // reader has. A flat text twin would have kept the exact reported bug.
    expect(mail.text).toContain("- Frederik skrev · i dag kl. 10.00");
    expect(mail.text).toContain("  - Vibeke kommenterede · i dag kl. 11.00");
  });

  it("quotes an OLD post as a muted context strip above its new comments", () => {
    const mail = buildDigestEmail(
      [
        {
          heading: "Læsekredsen",
          clusters: [
            {
              context: {
                name: "Frederik Emil Clausen",
                snippet: "Vi har søgt puljen til fælles solceller…",
                url: "/opslag/3",
              },
              comments: [
                { title: "Vibeke kommenterede", meta: "i går kl. 21.40", body: "Vi ses torsdag!", url: "/opslag/3#kommentar-9" },
              ],
            },
          ],
        },
      ],
      "a@x.test",
      1,
    )!;

    expect(mail.html).toContain("Nye kommentarer til Frederik Emil Clausens opslag");
    expect(mail.html).toContain("Vi har søgt puljen til fælles solceller…");
    expect(mail.text).toContain(
      "Svar på: Frederik Emil Clausen · Vi har søgt puljen til fælles solceller…",
    );
    // A strip is a pointer at an old post, not a thing that happened: ONE
    // comment, so "én ting".
    expect(mail.subject).toBe("Der er sket én ting i dine grupper");
  });

  it("says how many comments it left out rather than truncating in silence", () => {
    const mail = buildDigestEmail(
      [
        {
          heading: "Læsekredsen",
          clusters: [{ ...cluster("Ada skrev", ["Bo kommenterede"]), more: { count: 4, url: "/opslag/1" } }],
        },
      ],
      "a@x.test",
      1,
    )!;
    expect(mail.html).toContain("+ 4 kommentarer mere");
    expect(mail.text).toContain("+ 4 kommentarer mere");
    // The four it did not print are not four things that happened TO THIS MAIL.
    expect(mail.subject).toBe("Der er sket 2 ting i dine grupper");
  });

  it("inflects that count — \"+ 1 kommentar mere\"", () => {
    // One over the cap is the commonest overflow there is, and it read
    // "+ 1 kommentarer mere". The subject line has inflected from the start.
    const mail = buildDigestEmail(
      [
        {
          heading: "Læsekredsen",
          clusters: [{ ...cluster("Ada skrev", ["Bo kommenterede"]), more: { count: 1, url: "/opslag/1" } }],
        },
      ],
      "a@x.test",
      1,
    )!;
    for (const part of [mail.html, mail.text]) {
      expect(part).toContain("+ 1 kommentar mere");
      // The label, not the mail: the count line under the heading legitimately
      // says "2 nye kommentarer" here — one printed and one over the cap.
      expect(part).not.toContain("kommentarer mere");
    }
  });

  it("counts printed rows, not clusters and not context strips", () => {
    const mail = buildDigestEmail(
      [
        { heading: "A", clusters: [cluster("En skrev", ["To kommenterede", "Tre kommenterede"])] },
        {
          heading: "B",
          clusters: [
            {
              context: { name: "Fire", snippet: "…", url: "/opslag/2" },
              comments: [{ title: "Fem kommenterede", url: "/opslag/2" }],
            },
          ],
        },
      ],
      "a@x.test",
      1,
    )!;
    // 1 post + 2 comments + 1 comment. The two clusters and the strip are not
    // things that happened.
    expect(mail.subject).toBe("Der er sket 4 ting i dine grupper");
  });

  it("drops an empty cluster, and a section left with none", () => {
    expect(
      buildDigestEmail([{ heading: "Tom", clusters: [{ comments: [] }] }], "a@x.test", 1),
    ).toBeNull();

    const mail = buildDigestEmail(
      [
        { heading: "Tom", clusters: [{ comments: [] }] },
        { heading: "Læsekredsen", clusters: [cluster("Ada skrev", [])] },
      ],
      "a@x.test",
      1,
    )!;
    expect(mail.html).not.toContain(">Tom</h3>");
  });

  it("gives a group-less block no heading rather than inventing one", () => {
    const mail = buildDigestEmail(
      [{ heading: "", clusters: [cluster("Ada skrev", [])] }],
      "a@x.test",
      1,
    )!;
    expect(mail.html).toContain("Ada skrev");
    expect(mail.html).not.toContain("<h3");
    expect(mail.text).not.toContain("Øvrigt");
  });

  /**
   * What is new under the group name — OSO-527.
   *
   * "Both the post and comment were new, but the layout makes it look like it
   * was only the comment." The nesting from OSO-451 is what made a post look
   * like a container instead of news; a line under the group name saying how
   * much of each thing arrived is what says otherwise.
   */
  it("says how much of each thing is new, under the group name, in BOTH parts", () => {
    const mail = buildDigestEmail(
      [
        {
          heading: "Læsekredsen",
          clusters: [
            cluster("Ada skrev", ["Bo kommenterede", "Cille kommenterede"]),
            cluster("Dan skrev", []),
          ],
        },
      ],
      "a@x.test",
      1,
    )!;
    for (const part of [mail.html, mail.text]) {
      expect(part).toContain("2 nye opslag, 2 nye kommentarer");
    }
  });

  it("inflects each count on its own — \"1 nyt opslag, 1 ny kommentar\"", () => {
    const mail = buildDigestEmail(
      [{ heading: "Læsekredsen", clusters: [cluster("Ada skrev", ["Bo kommenterede"])] }],
      "a@x.test",
      1,
    )!;
    // `opslag` is the same word in both numbers and the adjective in front of
    // it is not, which is why the phrase inflects and not a suffix.
    expect(mail.text).toContain("1 nyt opslag, 1 ny kommentar");
    expect(mail.text).not.toContain("1 nye opslag");
    expect(mail.text).not.toContain("1 ny kommentarer");
  });

  it("leaves a zero out rather than printing it", () => {
    const mail = buildDigestEmail(
      [
        {
          heading: "Læsekredsen",
          clusters: [
            {
              context: { name: "Bo", snippet: "Bos opslag", url: "/opslag/3" },
              comments: [{ title: "Ada kommenterede", url: "/opslag/3#kommentar-4" }],
            },
          ],
        },
      ],
      "a@x.test",
      1,
    )!;
    // Only comments arrived: the old post above them is a pointer, not news.
    expect(mail.text).toContain("1 ny kommentar");
    expect(mail.text).not.toContain("nyt opslag");
    expect(mail.text).not.toContain("0 nye");
  });

  it("counts the comments it left out, so the heading cannot undercut the link", () => {
    const mail = buildDigestEmail(
      [
        {
          heading: "Læsekredsen",
          clusters: [
            {
              ...cluster("Ada skrev", ["Bo kommenterede"]),
              more: { count: 4, url: "/opslag/1" },
            },
          ],
        },
      ],
      "a@x.test",
      1,
    )!;
    // One printed plus the four the cluster says it holds back. A heading
    // claiming one would be contradicted three lines below it.
    expect(mail.text).toContain("1 nyt opslag, 5 nye kommentarer");
    // The subject counts printed ROWS, which is a different question.
    expect(mail.subject).toBe("Der er sket 2 ting i dine grupper");
  });

  it("counts an events section in begivenheder, and never calls an upcoming one new", () => {
    const event = (title: string, url: string) => ({ lead: { title, url } });
    const mail = buildDigestEmail(
      [
        {
          heading: "Nye begivenheder",
          kind: "events" as const,
          clusters: [event("Fællesspisning", "/begivenheder/1")],
        },
        {
          heading: "Kommende begivenheder",
          kind: "upcoming" as const,
          clusters: [
            event("Arbejdsdag", "/begivenheder/2"),
            event("Loppemarked", "/begivenheder/3"),
          ],
        },
      ],
      "a@x.test",
      1,
    )!;
    expect(mail.text).toContain("1 ny begivenhed");
    expect(mail.text).not.toContain("nyt opslag");
    // Nothing in "Kommende" has happened yet, so it gets no count of what is
    // new — a "2 nye begivenheder" there would be the mail's one false line.
    expect(mail.text).not.toContain("2 nye begivenheder");
    // …and the subject counts what happened, not what is coming.
    expect(mail.subject).toBe("Der er sket én ting i dine grupper");
    expect(mail.text).toContain("Loppemarked");
  });

  it("sends nothing when the only section is what is coming up", () => {
    const mail = buildDigestEmail(
      [
        {
          heading: "Kommende begivenheder",
          kind: "upcoming" as const,
          clusters: [{ lead: { title: "Arbejdsdag", url: "/begivenheder/2" } }],
        },
      ],
      "a@x.test",
      1,
    );
    expect(mail).toBeNull();
  });

  it("hangs the count on a heading, so a group-less block gets none", () => {
    const mail = buildDigestEmail(
      [{ heading: "", clusters: [cluster("Ada skrev", [])] }],
      "a@x.test",
      1,
    )!;
    expect(mail.text).not.toContain("nyt opslag");
  });

  it("says once, under the subject, how much of each thing is new (OSO-1130)", () => {
    // The HTML's cards carry their group, so the count moved up from under
    // each group name to one line for the whole mail.
    const mail = buildDigestEmail(
      [
        { heading: "A", clusters: [cluster("En skrev", ["To kommenterede"])] },
        { heading: "B", clusters: [cluster("Tre skrev", [])] },
        { heading: "Nye begivenheder", kind: "events" as const, clusters: [{ lead: { title: "Fest", url: "/begivenheder/1" } }] },
      ],
      "a@x.test",
      1,
    )!;
    expect(mail.html).toContain(">2 nye opslag, 1 ny kommentar, 1 ny begivenhed</p>");
  });

  it("escapes a name and a snippet into every new shape", () => {
    const evil = '<img src=x onerror="alert(1)">';
    const mail = buildDigestEmail(
      [
        {
          heading: evil,
          clusters: [
            {
              context: { name: evil, snippet: evil, url: "/opslag/1" },
              comments: [{ title: evil, meta: evil, body: evil, url: "/opslag/1" }],
              more: { count: 2, url: "/opslag/1" },
            },
          ],
        },
      ],
      "a@x.test",
      1,
    )!;
    expect(mail.html).not.toContain("<img src=x");
    expect(mail.html).toContain("&lt;img");
  });
});

/**
 * THE DIGEST AS A FEED — OSO-1130. "E-mails still look like crap"; it should
 * look like the platform. Each post is a card like the web's `PostCard`: a
 * face, the first picture (public tier only), reactions and comments, and a
 * link into the post.
 */
describe("the digest's cards", () => {
  const AVATAR = "https://app.theta.test/api/v1/media/letter-avatars/A/4/96.png";
  const PHOTO = "https://app.theta.test/api/v1/media/77/card";
  const digest = (lead: Partial<DigestItem>, extra: Partial<DigestCluster> = {}) =>
    buildDigestEmail(
      [
        {
          heading: "Dagens fugl",
          clusters: [
            {
              lead: {
                title: "Ada skrev",
                meta: "i dag kl. 01.38",
                body: "Gåsegrib over Skagen",
                url: "/opslag/1",
                author: { name: "Ada Nielsen", avatar: AVATAR },
                ...lead,
              },
              ...extra,
            },
          ],
        },
      ],
      "a@x.test",
      1,
    )!;

  it("shows a public post's first picture across the card, with the rest counted", () => {
    const mail = digest({
      image: { url: PHOTO, width: 1200, height: 900 },
      imageCount: 3,
    });
    // Full card width (560 less its borders), the height in proportion, both
    // as attributes for Outlook.
    expect(mail.html).toContain(`<img src="${PHOTO}" width="558" height="419" alt="Billede fra opslaget"`);
    expect(mail.html).toContain("+2 billeder mere");
    expect(mail.html).not.toContain(">3 billeder");
  });

  it("never lets a tall picture be taller than the card is wide", () => {
    const mail = digest({ image: { url: PHOTO, width: 900, height: 1600 }, imageCount: 1 });
    expect(mail.html).toContain(`<img src="${PHOTO}" width="314" height="558"`);
    expect(mail.html).not.toContain("billede mere");
  });

  it("counts a private post's pictures in words and links none of them", () => {
    // The composer only hands over `image` for a public-tier picture; a
    // private group's would be a signed URL that dies before the mail is read.
    const three = digest({ imageCount: 3 });
    expect(three.html).toContain("3 billeder");
    expect(three.html).not.toContain("/api/v1/media/77");
    expect(digest({ imageCount: 1 }).html).toContain("1 billede<");
  });

  it("says nothing about pictures for a post with none", () => {
    const mail = digest({});
    expect(mail.html).not.toContain("billede");
    // The face is the only image on the card.
    expect([...mail.html.matchAll(/<img src="https:\/\/app\.theta\.test\/api/g)]).toHaveLength(1);
  });

  it("puts the author's face and name on the card, and the link into the post", () => {
    const mail = digest({});
    expect(mail.html).toContain(`<img src="${AVATAR}" width="36" height="36" alt=""`);
    expect(mail.html).toContain(">Ada Nielsen</a>");
    // The name, not the sentence: the card says who, the subject says what.
    expect(mail.html).not.toContain("Ada skrev");
    expect(mail.html).toMatch(/<a class="x-link" href="https:\/\/[^"]+\/opslag\/1"/);
    expect(mail.html).toContain("Åbn i Theta →");
    // …and the plain-text twin still reads as before.
    expect(mail.text).toContain("- Ada skrev · i dag kl. 01.38");
  });

  it("draws the reaction row and the comment count", () => {
    const mail = digest({ reactions: { emoji: ["❤️", "👍"], total: 7 }, commentCount: 2 });
    expect(mail.html).toContain("❤️👍 7");
    expect(mail.html).toContain("2 kommentarer");
    expect(digest({ commentCount: 1 }).html).toContain("1 kommentar<");
  });

  it("still counts reactions that are all custom emoji, in words", () => {
    // A custom emoji is a picture with a name; the mail cannot draw it, but
    // four people did react.
    expect(digest({ reactions: { emoji: [], total: 4 } }).html).toContain("4 reaktioner");
    expect(digest({ reactions: { emoji: [], total: 1 } }).html).toContain("1 reaktion<");
  });

  it("counts a post's videos and sound files, which a mail cannot play", () => {
    const mail = digest({ videoCount: 1, audioCount: 2 });
    expect(mail.html).toContain("1 video");
    expect(mail.html).toContain("2 lydfiler");
  });

  it("never draws a small picture larger than it is", () => {
    const mail = digest({ image: { url: PHOTO, width: 300, height: 200 }, imageCount: 1 });
    expect(mail.html).toContain(`<img src="${PHOTO}" width="300" height="200"`);
  });

  it("lets right-to-left text run its own way, and long names break inside the card", () => {
    const mail = digest({ body: "مرحبا بالجميع" });
    expect(mail.html).toContain('<p class="x-body" dir="auto"');
    expect(mail.html).toContain("word-wrap:break-word;word-break:break-word;");
  });

  it("draws a comment as a bubble with its author's face", () => {
    const mail = digest(
      {},
      {
        comments: [
          {
            title: "Bo kommenterede",
            meta: "i dag kl. 07.12",
            body: "Hvilket objektiv brugte du?",
            url: "/opslag/1#kommentar-2",
            author: { name: "Bo Jensen", avatar: "https://app.theta.test/b.png" },
          },
        ],
      },
    );
    const bubble = mail.html.indexOf(`background-color:${BRAND.page};border-radius:16px;`);
    expect(bubble).toBeGreaterThan(-1);
    expect(mail.html).toContain('<img src="https://app.theta.test/b.png" width="28" height="28"');
    expect(mail.html.indexOf(">Bo Jensen</div>")).toBeGreaterThan(bubble);
    expect(mail.html.indexOf("Hvilket objektiv brugte du?")).toBeGreaterThan(bubble);
  });

  it("dark mode is opt-in CSS: the light look stays inline for clients that ignore it", () => {
    const mail = digest({});
    expect(mail.html).toContain("@media (prefers-color-scheme: dark)");
    expect(mail.html).toContain("[data-ogsc] .x-text");
    expect(mail.html).toContain(`class="x-card" width="100%" style="background-color:${BRAND.card};`);
  });

  /**
   * GMAIL CLIPS A MAIL AT 102 KB OF HTML and hides the rest behind "[Meddelelse
   * afkortet]", which is where the button and the settings link live. The
   * fullest digest the job can build, measured with text that is as heavy as
   * text gets once escaped: eight clusters, each a post with a picture, three
   * comments and "+ N mere", sixteen events, 60-character names and 180
   * characters of quotation marks, emoji, line breaks or Danish everywhere.
   * Characters are not bytes (`"` escapes to six), so this is what proves the
   * byte budget in `templates.ts` holds.
   */
  it.each([
    ["Danish", "Natteravn på taget ved Utterslev Mose, den sad helt stille i en time og jeg fik et skarpt billede. ".repeat(2)],
    ["quotes", '"'.repeat(180)],
    ["ampersands", "&<>".repeat(60)],
    ["emoji", "😀".repeat(90)],
    ["line breaks", "a\n".repeat(90)],
  ].flatMap(([label, text]) => [
    [`${label}, new posts`, text!, false],
    // An older post's new comments: its card quotes the post and names its
    // author in a sentence, and a name may be 511 characters (first + last).
    [`${label}, quoted posts`, text!, true],
  ] as const))("keeps the fullest possible digest well under Gmail's clip: %s", (_, text, quoted) => {
    const long = [...text].slice(0, 180).join("");
    const author = [...text.repeat(3)].slice(0, 511).join("");
    const name = "Æ".repeat(60);
    const person = (n: number) => ({
      name,
      avatar: `https://app.theta.dk/api/v1/media/letter-avatars/%C3%86/${n % 8}/96.png?a=1&b=2`,
    });
    const post = (i: number) => `/grupper/123456789012345/opslag/12345678901234${i}?a=1&b=2`;
    const cluster = (i: number): DigestCluster => ({
      ...(quoted ? { context: { name: author, snippet: long.slice(0, 70), url: post(i) } } : {}),
      ...(quoted ? {} : { lead: {
        title: `${name} skrev`,
        meta: "i går kl. 21.15",
        body: long,
        url: post(i),
        author: person(i),
        image: { url: `https://app.theta.dk/api/v1/media/12345678901234${i}/card?a=1&b=2`, width: 1200, height: 900 },
        imageCount: 4,
        videoCount: 2,
        audioCount: 1,
        reactions: { emoji: ["❤️", "👍", "😮"], total: 23 },
        commentCount: 9,
      } }),
      comments: [0, 1, 2].map((c) => ({
        title: `${name} kommenterede`,
        meta: "i dag kl. 06.05",
        body: long,
        url: `${post(i)}#kommentar-98765432109876${c}`,
        author: person(c),
      })),
      more: { count: 6, url: post(i) },
    });
    const event = (i: number): DigestCluster => ({
      lead: { title: long, meta: "lør. 25. okt. kl. 08.00", body: long, url: `/begivenheder/12345678901234${i}?a=1&b=2` },
    });
    const mail = buildDigestEmail(
      [
        { heading: name, clusters: [0, 1, 2, 3].map(cluster) },
        { heading: `${name}2`, clusters: [4, 5, 6, 7].map(cluster) },
        { heading: "Nye begivenheder", kind: "events", clusters: [0, 1, 2, 3, 4, 5, 6, 7].map(event) },
        { heading: "Kommende begivenheder", kind: "upcoming", clusters: [0, 1, 2, 3, 4, 5, 6, 7].map(event) },
      ],
      "a@x.test",
      1,
    )!;
    const kb = Buffer.byteLength(mail.html) / 1024;
    console.log(`fullest digest, ${_}: ${kb.toFixed(1)} kB of HTML`);
    // About 80 kB at worst today. 90 is the line: a tenth of the clip in hand.
    expect(kb).toBeLessThan(90);
  });

  it("cuts heavy text to its byte budget at a whole character, never inside an entity", () => {
    const mail = digest({ body: '"'.repeat(180) });
    const body = mail.html.match(/<p class="x-body" dir="auto"[^>]*>([^<]*)<\/p>/)![1]!;
    expect(body.endsWith("&quot;…")).toBe(true);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(320);
    // An emoji is cut whole, not into half a surrogate pair.
    const emoji = digest({ body: "👍🏽".repeat(90) }).html;
    expect(emoji).not.toContain("\uFFFD");
    expect(emoji).toMatch(/👍🏽…<\/p>/);
  });
});

describe("no sender bypasses the single path", () => {
  /**
   * A grep, on purpose.
   *
   * The bug this replaced was not a wrong value; it was a second code path
   * that no behavioural test could see, because it behaved perfectly — into a
   * sink. The only assertion that would have caught it is this one: nothing
   * outside `src/modules/mail/` may send mail, and nothing outside
   * `transport.ts` may read the kill switch.
   */
  const SRC = new URL("../src/", import.meta.url).pathname;

  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.name.endsWith(".ts") ? [full] : [];
    });
  }

  /**
   * Comments stripped before matching. This module is heavily documented and
   * most of the documentation is ABOUT the duplicate stack that was deleted —
   * a grep that counted prose would fail on its own explanation of why it
   * exists, and the fix would be to delete the explanation.
   */
  function code(body: string): string {
    return body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  }

  const files = walk(SRC).map((path) => ({
    path: path.slice(SRC.length),
    body: code(readFileSync(path, "utf8")),
  }));

  it("has exactly one SMTP client, in the mail module", () => {
    const offenders = files.filter(
      (f) => /from "nodemailer"|require\("nodemailer"\)/.test(f.body) && f.path !== "modules/mail/transport.ts",
    );
    expect(offenders.map((f) => f.path)).toEqual([]);
  });

  it("acts on THETA_EMAILS_ENABLED in exactly one place", () => {
    // config.ts declares and guards it, transport.ts is the only thing that
    // DECIDES on it, and the two ENTRY POINTS only print it at boot. Anything
    // else in this list is a second kill switch waiting to disagree with the
    // first — which is precisely how stage ran with `theta_emails_enabled` off
    // and `theta_block_outgoing_emails` off at the same time.
    //
    // `worker.ts` joined the list when the job worker became its own process:
    // it is the process that now CONSUMES `theta.mail`, so a boot line saying
    // whether mail can leave is more use there than in the web process. Like
    // index.ts it only prints; the decision is still transport.ts's alone.
    const readers = files
      .filter((f) => /THETA_EMAILS_ENABLED/.test(f.body))
      .map((f) => f.path)
      .sort();
    expect(readers).toEqual([
      "config.ts",
      "index.ts",
      "modules/mail/transport.ts",
      "worker.ts",
    ]);
  });

  it("calls a transport's send() only from deliverEmail", () => {
    const callers = files.filter(
      (f) => /emailTransport\(\)\.send\(/.test(f.body) && f.path !== "modules/mail/transport.ts",
    );
    expect(callers.map((f) => f.path)).toEqual([]);
  });

  it("has no second frontend-origin variable", () => {
    const offenders = files.filter((f) => /THETA_FRONTEND_URL/.test(f.body));
    expect(offenders.map((f) => f.path)).toEqual([]);
  });

  it("resolves the frontend origin through exactly one accessor", () => {
    // The auth and notifications domains each used to expose their own
    // `frontendUrl`, which is how the same links ended up resolved against two
    // different variables. `appUrl()` in templates.ts is the survivor; the two
    // entry points' boot logs are the only other readers, and they only print
    // it. A THIRD name here would mean somebody is building a link outside
    // templates.ts.
    const readers = files
      .filter((f) => /\.frontendUrl\b/.test(f.body) && f.path !== "config.ts")
      .map((f) => f.path)
      .sort();
    expect(readers).toEqual([
      "index.ts",
      "modules/mail/templates.ts",
      "worker.ts",
    ]);
  });

  it("left no trace of the deleted second mail stack", () => {
    const offenders = files.filter((f) => /sendAuthEmail|setAuthEmailSink/.test(f.body));
    expect(offenders.map((f) => f.path)).toEqual([]);
  });
});
