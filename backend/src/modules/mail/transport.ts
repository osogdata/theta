import nodemailer, { type Transporter } from "nodemailer";
import { config } from "../../config.ts";

/**
 * THE MAIL PATH. THERE IS ONLY ONE.
 *
 * Every email this service sends — invitation, invitation to an existing
 * account, activation, password reset, the bundled notification mail and the
 * daily digest — is composed into an `OutgoingEmail`, enqueued by
 * `src/modules/mail/outbox.ts`, and handed to the ONE transport below by
 * `deliverEmail()`. There is no second sender, no second kill switch and no
 * second place to configure the sender identity.
 *
 * WHY THIS FILE EXISTS AT ALL. The port grew two disconnected mail stacks:
 * `notifications/email.ts` owned a transport interface and the
 * `THETA_EMAILS_ENABLED` switch, while `auth/mail.ts` had its own
 * `sendAuthEmail()` that wrote to a test sink, logged, and returned — it never
 * reached a transport and never consulted the switch. So password reset and
 * invitations were silently dead, AND anyone who wired SMTP into
 * `setEmailTransport()` would reasonably have believed they were done while
 * auth mail stayed dead and, once wired, would have bypassed the kill switch.
 * `auth/mail.ts` is deleted; this is the survivor.
 *
 * SENDER IDENTITY IS CONFIGURATION, NOT CONSTANTS. The plugin applied From,
 * Reply-To and the frontend origin from three Ruby constants in
 * `discourse-plugin/lib/theta/email_interceptor.rb` via a Mail interceptor
 * registered on every outgoing message. Here they are `THETA_EMAIL_FROM`,
 * `THETA_EMAIL_REPLY_TO` and `FRONTEND_URL`, whose DEFAULTS are those exact
 * strings, and they are applied at the one chokepoint below rather than by a
 * global hook that rewrote mail another component had already addressed.
 *
 * Reply-To is defaulted only when the caller has not chosen one — the plugin's
 * rule, and it exists because an admin answering feedback sets their own
 * address so the reply reaches a person.
 */

export type EmailKind =
  | "invite"
  | "invite_existing_user"
  | "group_link_activation"
  | "group_link_existing_user"
  | "activation"
  | "password_reset"
  | "login_code"
  | "email_change_code"
  | "email_changed"
  | "name_changed"
  // No longer composed (the MitID takeover is gone, drizzle/0201), kept so a
  // job queued by the previous build during a rolling deploy still parses.
  | "mitid_moved"
  | "two_step_changed"
  | "account_deleted"
  | "data_export_ready"
  | "notification"
  | "digest"
  | "feedback_reply"
  // No longer composed (the morning `operator_digest` and, for the staff's
  // report mail, the `staffReport` notification replaced them), kept so
  // a job queued by the previous build during a rolling deploy still parses.
  | "feedback_received"
  | "staff_dm_report"
  | "illegal_content_report"
  | "group_creation_confirm"
  | "signup_code"
  | "verification_request"
  | "verification_announcement"
  | "theta_verified"
  | "operator_digest"
  | "content_removed";

/** A fully composed message. Nothing downstream of this rewrites it. */
export interface OutgoingEmail {
  /** What this is. Carried for logging and for assertions; never rendered. */
  kind: EmailKind;
  to: string;
  from: string;
  replyTo: string;
  subject: string;
  text: string;
  html: string;
  /** Extra headers — today only RFC 8058's one-click unsubscribe pair. */
  headers?: Record<string, string>;
}

/** What a composer produces: everything but the sender identity. */
export type ComposedEmail = Omit<OutgoingEmail, "from" | "replyTo"> & {
  /** Override the default Reply-To. Almost nothing should. */
  replyTo?: string;
};

export interface EmailTransport {
  send(email: OutgoingEmail): Promise<void>;
  /** Released on shutdown. Optional: only SMTP holds anything. */
  close?(): Promise<void>;
}

// Transports

/**
 * How many messages `LoggingTransport` keeps for inspection.
 *
 * It USED to keep every message it had ever been given in an unbounded array,
 * on a long-lived process, with the full HTML body of each. That is a slow
 * memory leak proportional to traffic. The buffer is a debugging aid, so it is
 * a ring: newest last, oldest dropped.
 */
const RECORD_LIMIT = 50;

/**
 * Does not send. Records and logs.
 *
 * This is the correct transport in three situations, and it says which one it
 * is in every line it prints: no SMTP configured, the kill switch is off, or a
 * test installed it. It is NEVER silently selected in production while mail is
 * enabled — `config()` refuses to boot in that combination.
 */
export class LoggingTransport implements EmailTransport {
  readonly #recorded: OutgoingEmail[] = [];
  readonly #reason: string;

  constructor(reason = "no transport configured") {
    this.#reason = reason;
  }

  /** The last `RECORD_LIMIT` messages, oldest first. */
  get sent(): readonly OutgoingEmail[] {
    return this.#recorded;
  }

  async send(email: OutgoingEmail): Promise<void> {
    this.#recorded.push(email);
    if (this.#recorded.length > RECORD_LIMIT) {
      this.#recorded.splice(0, this.#recorded.length - RECORD_LIMIT);
    }
    // eslint-disable-next-line no-console
    console.info(
      `[theta-mail] kind=${email.kind} to=${email.to} ` +
        `subject=${JSON.stringify(email.subject)} (NOT DELIVERED: ${this.#reason})`,
    );
  }
}

export interface SmtpSettings {
  host: string;
  port: number;
  /** Implicit TLS (port 465). False means plain connect + STARTTLS. */
  secure: boolean;
  /** Refuse to send if STARTTLS is not offered. On by default. */
  requireTls: boolean;
  user: string | null;
  password: string | null;
}

/**
 * How long a hung Resend connection may hold the mail queue — OSO-574.
 *
 * nodemailer's defaults are two minutes to connect and to greet and TEN
 * MINUTES on the socket, and delivery is serial: a queue's handler runs one
 * message at a time, so a connection that opens and then says nothing holds
 * every message behind it for as long as the socket allows — throwing nothing,
 * retrying nothing, and reaching neither the log nor Sentry. That is a silent
 * stall with no ceiling. Measured on prod over six days it has never happened
 * (`theta.mail` run p50 0.66 s, max 1.9 s, zero retries), which is the point:
 * there is no evidence it is a bottleneck today and no bound on it if it ever
 * becomes one.
 *
 * The numbers are chosen against that measurement: 30 s of socket is fifteen
 * times the slowest send ever recorded, so nothing healthy trips them, and a
 * connection that does trip one fails fast into pg-boss's existing retry
 * (limit 3, 30 s backoff) where the error is visible.
 *
 * A SEPARATE FUNCTION so a test can read the decision without opening a
 * socket — the same reason `resolveTransport` below is exported.
 */
export function smtpTransportOptions(s: SmtpSettings) {
  return {
    host: s.host,
    port: s.port,
    secure: s.secure,
    requireTLS: !s.secure && s.requireTls,
    ...(s.user != null
      ? { auth: { user: s.user, pass: s.password ?? "" } }
      : {}),
    /**
     * SIZED FOR THE SENDERS OF 2026-11, three `theta.mail` jobs at once, the
     * per-notification mail queue and the digest sweep (whose single job
     * sends every member's digest inline and held the transport for ~37 s on
     * stage). The pools run more now (`theta.mail` a Resend batch,
     * `theta.email-flush` eight), so over SMTP a send can wait inside
     * nodemailer for a connection. SMTP is stage and dev only; prod sends
     * through Resend's HTTP API.
     */
    pool: true,
    maxConnections: 5,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  };
}

/**
 * Real delivery, over SMTP.
 *
 * SMTP and not a provider HTTP API on purpose: the platform's mail already
 * goes out through Resend's SMTP endpoint — the Discourse container runs with
 * `DISCOURSE_SMTP_ADDRESS=smtp.resend.com`, port 587, STARTTLS, username
 * `resend`, password = the API key — so pointing this at the same host with
 * the same credentials changes the sending program and nothing else. It is
 * also the only shape that works unchanged if the provider is ever swapped.
 *
 * The connection is opened lazily and pooled: a process that never sends mail
 * never opens a socket, and one that sends a digest to a thousand members does
 * not open a thousand connections.
 */
export class SmtpTransport implements EmailTransport {
  readonly #settings: SmtpSettings;
  #transporter: Transporter | null = null;

  constructor(settings: SmtpSettings) {
    this.#settings = settings;
  }

  #open(): Transporter {
    if (this.#transporter) return this.#transporter;
    this.#transporter = nodemailer.createTransport(
      smtpTransportOptions(this.#settings),
    );
    return this.#transporter;
  }

  async send(email: OutgoingEmail): Promise<void> {
    await this.#open().sendMail({
      to: email.to,
      from: email.from,
      replyTo: email.replyTo,
      subject: email.subject,
      text: email.text,
      html: email.html,
      headers: email.headers,
    });
  }

  async close(): Promise<void> {
    this.#transporter?.close();
    this.#transporter = null;
  }
}

/**
 * Real delivery, over Resend's HTTP API — `THETA_MAIL_TRANSPORT=resend-api`.
 *
 * The SAME provider and the SAME key as the SMTP path (Resend's SMTP password
 * IS the API key), over HTTPS instead of port 587: the DTU Computerome cluster
 * blocks outbound SMTP to smtp.resend.com while HTTPS gets through. One POST
 * per message; a non-2xx answer throws, so pg-boss's retry sees it exactly as
 * it sees an SMTP failure. The error carries the status and Resend's message,
 * never the key. 30 s ceiling, matching `socketTimeout` above.
 */
export class ResendApiTransport implements EmailTransport {
  readonly #key: string;
  readonly #fetch: typeof fetch;

  constructor(apiKey: string, fetchImpl: typeof fetch = fetch) {
    this.#key = apiKey;
    this.#fetch = fetchImpl;
  }

  send(email: OutgoingEmail): Promise<void> {
    return this.sendOne(email);
  }

  /** One message, one POST /emails. */
  protected async sendOne(email: OutgoingEmail): Promise<void> {
    await this.postWaitingOut429("/emails", resendBody(email));
  }

  /**
   * POST `body` to `path`, waiting out a 429 (see `rateLimitWaitMs`). Throws
   * on any other non-2xx, with Resend's message and never the key; answers
   * the parsed body of a 2xx.
   */
  protected async postWaitingOut429(path: string, body: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.#fetch(`https://api.resend.com${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.#key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 429 && attempt < RATE_LIMIT_RETRIES) {
        await new Promise((r) => setTimeout(r, rateLimitWaitMs(res.headers.get("retry-after"))));
        continue;
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new ResendApiError(res.status, `Resend API ${res.status}: ${detail}`);
      }
      return res.json().catch(() => null);
    }
  }
}

export class ResendApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function resendBody(email: OutgoingEmail) {
  return {
    from: email.from,
    to: [email.to],
    reply_to: email.replyTo,
    subject: email.subject,
    text: email.text,
    html: email.html,
    headers: email.headers,
  };
}

/**
 * RESEND'S BATCH ENDPOINT: UP TO 100 MESSAGES IN ONE REQUEST (2026-12-07).
 *
 * Resend allows 10 requests a second per team, and one POST /emails per
 * message made that 10 mails a second at best — about 6 in practice, with
 * the 429s. The launch evening asked for 10-25 sign-up codes a second; the
 * queue grew past the codes' 15-minute life and every code went out dead.
 *
 * So `send()` no longer posts. It parks the message, and a single drain loop
 * per process posts what is parked to POST /emails/batch, at most
 * `MAX_BATCH` at a time and at most one request per `MIN_INTERVAL_MS` (two
 * worker replicas at 4/s stay under the team's 10/s). Each caller's promise
 * settles with its own message's fate, so the job pool still completes or
 * fails every job by itself (jobPool.ts). The pool keeps enough jobs in
 * flight to fill a batch (TRANSACTIONAL_MAIL_POOL, worker.ts).
 *
 * WHEN THE BATCH IS REFUSED with a 4xx other than 429 — one malformed
 * address can fail the whole request — its messages are sent one by one, so
 * the bad one fails alone and the other 99 go out. A 5xx or a network error
 * fails them all, and pg-boss retries each job as before.
 *
 * The batch endpoint takes no attachments; no mail here has any.
 */
export class ResendBatchTransport extends ResendApiTransport {
  static readonly MAX_BATCH = 100;
  static readonly MIN_INTERVAL_MS = 250;
  /** How long the first parked message waits for company. */
  static readonly LINGER_MS = 50;

  readonly #parked: { email: OutgoingEmail; resolve: () => void; reject: (e: unknown) => void }[] = [];
  #draining = false;
  #lastPostAt = 0;

  override send(email: OutgoingEmail): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.#parked.push({ email, resolve, reject });
      if (!this.#draining) {
        this.#draining = true;
        void this.#drain();
      }
    });
  }

  async #drain(): Promise<void> {
    try {
      await sleep(ResendBatchTransport.LINGER_MS);
      while (this.#parked.length > 0) {
        const wait = this.#lastPostAt + ResendBatchTransport.MIN_INTERVAL_MS - Date.now();
        if (wait > 0) await sleep(wait);
        const batch = this.#parked.splice(0, ResendBatchTransport.MAX_BATCH);
        this.#lastPostAt = Date.now();
        await this.#post(batch);
      }
    } finally {
      this.#draining = false;
      // Parked while the last batch was settling, after the loop looked.
      if (this.#parked.length > 0) {
        this.#draining = true;
        void this.#drain();
      }
    }
  }

  async #post(batch: { email: OutgoingEmail; resolve: () => void; reject: (e: unknown) => void }[]): Promise<void> {
    try {
      await this.postWaitingOut429("/emails/batch", batch.map((b) => resendBody(b.email)));
      for (const b of batch) b.resolve();
    } catch (err) {
      const refused = err instanceof ResendApiError && err.status >= 400 && err.status < 500 && err.status !== 429;
      if (!refused || batch.length === 1) {
        for (const b of batch) b.reject(err);
        return;
      }
      // One by one, so the message that was refused fails alone.
      for (const b of batch) {
        const wait = this.#lastPostAt + ResendBatchTransport.MIN_INTERVAL_MS - Date.now();
        if (wait > 0) await sleep(wait);
        this.#lastPostAt = Date.now();
        await this.sendOne(b.email).then(b.resolve, b.reject);
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * A 429 IS WAITED OUT HERE, not handed to pg-boss. Its retry is 30 s and up,
 * and the mail most likely to meet a 429 is a login code sent during a
 * fan-out: three short waits keep it seconds late instead of half a minute.
 * Resend sends `retry-after` in seconds; capped so a strange value cannot
 * hold a pool slot, and anything unreadable waits one second.
 */
const RATE_LIMIT_RETRIES = 3;
const RATE_LIMIT_MAX_WAIT_MS = 5_000;
export function rateLimitWaitMs(retryAfter: string | null): number {
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return 1_000;
  return Math.min(seconds * 1_000, RATE_LIMIT_MAX_WAIT_MS);
}

// Selection

let override: EmailTransport | null = null;
let resolved: EmailTransport | null = null;

/**
 * Which transport the configuration asks for, and why.
 *
 * Exported so the boot log and the tests can assert the DECISION without
 * opening a socket. `THETA_MAIL_TRANSPORT=auto` (the default) picks SMTP when
 * a host is configured and the logging transport otherwise; `smtp` and `log`
 * force one. The kill switch is deliberately NOT part of this choice — a
 * disabled instance still resolves the transport it would have used, and
 * `deliverEmail` is the single place that decides not to send.
 */
export function selectTransport(): { transport: EmailTransport; reason: string } {
  const cfg = config();
  const mode = cfg.THETA_MAIL_TRANSPORT;

  if (mode === "log") {
    return {
      transport: new LoggingTransport("THETA_MAIL_TRANSPORT=log"),
      reason: "log (forced)",
    };
  }

  if (mode === "resend-api") {
    const key = cfg.smtp?.password ?? (cfg.SMTP_PASSWORD?.trim() || null);
    if (!key) throw new Error("THETA_MAIL_TRANSPORT=resend-api but SMTP_PASSWORD is not set");
    return { transport: new ResendBatchTransport(key), reason: "resend-api api.resend.com (batch)" };
  }

  if (!cfg.smtp) {
    // `config()` has already refused to boot if this happens in production
    // with mail enabled, so reaching here means dev, test, or an operator who
    // knows mail is off.
    return {
      transport: new LoggingTransport("SMTP_HOST is not set"),
      reason: "log (no SMTP_HOST)",
    };
  }

  return {
    transport: new SmtpTransport(cfg.smtp),
    reason: `smtp ${cfg.smtp.host}:${cfg.smtp.port}`,
  };
}

/** Install a transport by hand. Tests, and nothing else, should call this. */
export function setEmailTransport(next: EmailTransport): void {
  override = next;
  resolved = null;
}

/** Forget both the override and the cached configured transport. */
export function resetEmailTransport(): void {
  override = null;
  resolved = null;
}

export function emailTransport(): EmailTransport {
  if (override) return override;
  resolved ??= selectTransport().transport;
  return resolved;
}

export async function closeEmailTransport(): Promise<void> {
  const current = override ?? resolved;
  resolved = null;
  await current?.close?.();
}

// The chokepoint

/**
 * THE ONLY FUNCTION THAT HANDS A MESSAGE TO A TRANSPORT.
 *
 * Applies the configured sender identity and honours `THETA_EMAILS_ENABLED`.
 * Returns whether the message was handed over, so a caller that records "we
 * mailed this member" records the truth.
 *
 * The plugin needed TWO switches here and got them out of step:
 * `theta_emails_enabled` guarded each mailer individually (so a mailer that
 * forgot to check it sent anyway) and `theta_block_outgoing_emails` was a
 * last-mile interceptor that had to swap in a null delivery method, because
 * `Mail::Message#deliver!` runs interceptors and then delivers regardless of
 * `perform_deliveries`. There is no such trapdoor in this stack: nothing can
 * reach a transport except through this function, so one switch is enough.
 */
/**
 * Is mail switched on at all?
 *
 * EXISTS SO THAT NOTHING ELSE READS `THETA_EMAILS_ENABLED`. A caller that
 * wants to refuse early — the admin feedback reply, which tells the admin
 * their answer is going nowhere while they can still do something about it —
 * asks here instead of consulting the config a second time. The DECISION
 * stays in this file; `test/mail.test.ts` enforces that by grep, and a second
 * reader is how stage ended up with two kill switches disagreeing.
 *
 * This is a hint for a message, not a guard. `deliverEmail` still checks.
 */
export function emailsEnabled(): boolean {
  return config().THETA_EMAILS_ENABLED;
}

/**
 * An address nothing can ever deliver to — the `.invalid` TLD, reserved by
 * RFC 2606 for exactly this.
 *
 * WHY THE CHOKEPOINT CHECKS AT ALL. A group's bot is a real account with a
 * synthetic `bot-{groupId}@bots.theta.invalid` address, and for a fortnight
 * the daily digest and every group-wide fan-out mailed it there; the relay
 * answered `421 4.4.0 Unable to lookup DNS for bots.theta.invalid`, and a
 * stream of 4xx to a domain that does not resolve is a sending-reputation
 * problem, not a curiosity. The real fix is upstream — `notify()` notifies no
 * bot at all and the digest sweep selects none — but the next synthetic
 * account will be invented by somebody who has not read either of those
 * files, and this is the one place every message passes through.
 *
 * It can never swallow a real message: `.invalid` is guaranteed by the RFC
 * never to resolve, so anything addressed there was undeliverable already.
 * `false` — the same answer the kill switch gives — is the truth for the
 * caller ("we did not mail this member") and tells `runMailJob` not to retry.
 */
function undeliverableAddress(to: string): boolean {
  return /\.invalid\s*>?\s*$/i.test(to.trim());
}

/**
 * Outside `THETA_MAIL_ALLOWED_DOMAINS`, when that is set: stage's switch for
 * mailing the team only. Only a BARE address passes (`local@domain`: no display
 * name, brackets, quotes, commas or spaces), because every parser, nodemailer's
 * and Resend's alike, reads that as the one address checked here. Anything
 * richer could name a second recipient to one of them, so it is refused. Our
 * templates address bare addresses. Exact domain, case-insensitive.
 */
const BARE_ADDRESS = /^[^@\s<>()"',;:\\[\]]+@([^@\s<>()"',;:\\[\]]+)$/;
function outsideAllowedDomains(to: string, allowed: ReadonlySet<string>): boolean {
  if (allowed.size === 0) return false;
  const domain = BARE_ADDRESS.exec(to)?.[1]?.toLowerCase();
  return !domain || !allowed.has(domain);
}

export async function deliverEmail(email: ComposedEmail): Promise<boolean> {
  const cfg = config();
  if (!cfg.THETA_EMAILS_ENABLED) return false;

  if (undeliverableAddress(email.to)) {
    // eslint-disable-next-line no-console
    console.warn(
      `[theta-mail] kind=${email.kind} to=${email.to} ` +
        "(NOT DELIVERED: reserved .invalid domain, RFC 2606)",
    );
    return false;
  }

  if (outsideAllowedDomains(email.to, cfg.mailAllowedDomains)) {
    // eslint-disable-next-line no-console
    console.info(
      `[theta-mail] kind=${email.kind} to=${email.to} ` +
        "(NOT DELIVERED: outside THETA_MAIL_ALLOWED_DOMAINS)",
    );
    return false;
  }

  await emailTransport().send({
    ...email,
    from: cfg.THETA_EMAIL_FROM,
    replyTo: email.replyTo ?? cfg.THETA_EMAIL_REPLY_TO,
  });
  return true;
}
