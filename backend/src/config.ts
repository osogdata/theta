import { isIP } from "node:net";
import { z } from "zod";
import { parseTrustProxy, type TrustProxyOption } from "./auth/trust-proxy.ts";
import { DEV_MASTER_KEYS, KEY_ID_PATTERN, parseMasterKeys } from "./crypto/key-ring.ts";
import { DEV_DM_LOCAL_KEK, parseLocalKek } from "./crypto/dm/local-kek.ts";
import { currentLocale, type Locale } from "./lib/i18n.ts";

/**
 * Zod speaks the reader's language, because its messages are shown to people.
 *
 * A schema-level `422` puts one `{path, code, message}` per bad field on the
 * wire, and `fromIssues` (`src/http/problems.ts`) passes Zod's own `message`
 * through verbatim. Every OTHER message this service produces is written in
 * Danish, because it is read by a member — and the frontend now SHOWS the
 * per-field ones rather than the envelope's "Ugyldige felter." (OSO-443), so a
 * too-long event title said "Too big: expected string to have <=255
 * characters" in a Danish composer.
 *
 * One global config, at the module every entrypoint imports before it parses
 * anything, rather than a message on each of a few hundred schema calls. The
 * hand-written messages are unaffected: `.min(1, "…")` and every `Problem`
 * still say exactly what they say.
 *
 * Danish unless the current scope says English (src/lib/i18n.ts): a request
 * in English gets Zod's English messages. Zod ships no Greenlandic, so a
 * request in Greenlandic gets the Danish ones — every Greenlandic reader of
 * Theta reads Danish too, and a mistranslated field error would be worse
 * than a Danish one. The hand-written messages are all three languages.
 */
const zodDanish = z.locales.da().localeError;
const zodByLocale: Record<Locale, typeof zodDanish> = {
  da: zodDanish,
  en: z.locales.en().localeError,
  kl: zodDanish,
};
z.config({
  localeError: (issue) => zodByLocale[currentLocale()](issue),
});

/**
 * Every environment variable the service reads, validated once, at boot.
 *
 * Nothing else in `src/` may touch `process.env` — with one deliberate
 * exception: `src/db/client.ts` (with `src/db/tls.ts`) opens its pools at
 * import time and reads DATABASE_URL, DATABASE_ADMIN_URL and DATABASE_CA_FILE
 * itself, because the pool has to exist before anything can import it. Those
 * variables are therefore declared in both places; the schema below is what
 * produces the readable error when one is missing, and what enforces the
 * production rule that DATABASE_CA_FILE is set.
 *
 * The config is parsed lazily (`config()`), not at module load, so that a test
 * harness can set DATABASE_URL to a throwaway database before anything reads
 * it.
 */

const booleanish = z
  .union([z.boolean(), z.enum(["0", "1", "true", "false"])])
  .transform((v) => v === true || v === "1" || v === "true");

/** Defaults the schema and the derived `transcription` block both fall back to. */
const SYV_API_URL = "https://platform.syv.ai/v1";
const TRANSCRIPTION_MODEL = "syv-transcribe";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  // Database.
  /** The unprivileged application role. RLS applies to it. */
  DATABASE_URL: z.string().min(1),
  /** The CNPG CA the backend verifies Postgres against (src/db/tls.ts). */
  DATABASE_CA_FILE: z.string().optional(),
  /** `1` = connect WITHOUT TLS in production. The test harness only. */
  DATABASE_TLS_DISABLED: booleanish.default(false),
  /** Table owner + BYPASSRLS. Migrations, pg-boss, admin tooling ONLY. */
  DATABASE_ADMIN_URL: z.string().min(1).optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  DATABASE_TRANSACTION_POOLING: booleanish.default(false),

  // HTTP.
  /**
   * Deploy identity, echoed by `GET /api/v1/meta` as `build`. Set it to the
   * commit sha in the deploy; `dev` is the honest answer everywhere else. It
   * exists so "which build is stage running" is answerable from the API rather
   * than by reading a log, and so a client can tell a new deploy from a
   * reconnect.
   */
  THETA_BUILD: z.string().default("dev"),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default("127.0.0.1"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  /**
   * Comma-separated origins allowed to send credentialed cross-origin
   * requests. EMPTY BY DEFAULT, and that is the correct production value: the
   * browser talks to Next.js, which proxies /theta/* server-side (see
   * next-app/next.config.ts `rewrites`), so every request is same-origin.
   * The React Native app is the reason this exists at all.
   */
  CORS_ORIGINS: z.string().default(""),
  /**
   * WHICH HOPS MAY SPEAK FOR THE CLIENT — the trust boundary `request.ip` (and
   * therefore D19's per-origin rate-limit key, and `sessions.ip_address`) rests
   * on. `loopback` is correct for this deployment, where Caddy and Next.js both
   * run on this host; see src/auth/trust-proxy.ts for the full reasoning, for
   * what the two proxies actually send, and for the values this accepts.
   *
   * It does NOT accept "true" — or "1", which every other switch here reads as
   * true: trusting the whole chain makes `request.ip` a string the caller
   * writes. Nor a hop count (`hops:<n>`): Fastify no longer honours one.
   */
  TRUST_PROXY: z.string().default("loopback"),

  // Error tracking.
  /**
   * Sentry ingest URL. EMPTY BY DEFAULT AND THAT IS NOT A PLACEHOLDER: with no
   * DSN the SDK is never initialised and every `reportError` is a no-op, which
   * is what dev, CI and the test suite want. See src/sentry.ts, which is the
   * only file that imports `@sentry/node`.
   *
   * A DSN is not a secret in the way a password is — it is embedded in the
   * frontend bundle and only permits WRITING events — but it belongs in the
   * deployment's config, not in a checked-in file.
   */
  SENTRY_DSN: z.string().default(""),
  /**
   * Which deployment an event came from. Defaults to `NODE_ENV`, which is
   * right for dev; stage and prod both run `NODE_ENV=production` and must set
   * this to something that tells them apart, or a stage crash and a prod crash
   * are the same issue.
   */
  SENTRY_ENVIRONMENT: z.string().default(""),

  // Rate limiting.
  /**
   * The shared limiter (spec D19). ON by default in every environment except
   * `test`, where the suite drives hundreds of requests as one viewer through
   * `app.inject()` and would otherwise assert the limiter by accident in every
   * file. `test/rate-limit.test.ts` turns it on explicitly.
   *
   * Leave the default alone unless you mean it: D19 records the absence of any
   * limiter in this backend as a CUTOVER BLOCKER, not a nicety.
   */
  RATE_LIMIT_ENABLED: booleanish.optional(),
  /**
   * Requests per window per viewer. 300/minute is five a second sustained,
   * which no human produces and which the noisiest real screen — the group
   * feed at its 1 Hz poll, plus images and an open composer — stays an order
   * of magnitude under. It is a ceiling on VOLUME; per-action abuse limits
   * ("30 conversations a day") belong next to the action, not here.
   */
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  /** The window, in milliseconds. */
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),

  /**
   * THE OPEN SIGN-UP'S CREDENTIAL LIMITS, for a launch (2026-12-04: ~20,000
   * sign-ups in about four hours). Four numbers an operator may change with a
   * ConfigMap and a restart instead of a code deploy. UNSET IS TODAY'S
   * BEHAVIOUR, exactly: each falls back to the table in
   * src/auth/rate-limit.ts, which is also where the reasoning lives — read
   * `OPERATOR_TUNING` there before setting any of them.
   *
   * `…_PER_ORIGIN` — attempts an hour from ONE client address (both origin
   *   counters; the two are equal for these buckets). Defaults 60 (request)
   *   and 120 (confirm). The number a school, an office or a carrier NAT
   *   shares between everybody behind it.
   * `…_ROOF` — attempts an hour over EVERY claimed address combined, which in
   *   production is every anonymous request (Traefik's `X-Forwarded-For`).
   *   Defaults 1,500 (request: 60 x PROXIED_FANOUT 25) and 3,000 (confirm:
   *   120 x 25). Once spent, every sign-up is refused for the rest of the
   *   hour. It does NOT move when `…_PER_ORIGIN` does.
   *
   * PER PROCESS. Every counter is in one backend process's memory, so the
   * site-wide roof is ROOF x BACKEND REPLICAS (2 today), a restart forgets
   * every counter, and the per-address limits are per process too.
   *
   * What a request costs, so what the roof bounds: one argon2id hash (64 MiB,
   * ~50-150 ms) and one code mail through Resend, to an address the CALLER
   * chose. A confirm costs a transaction and, on a right code, a session.
   *
   * Capped (10,000 per origin, 100,000 a roof) so a stray zero is a boot
   * error rather than a ceiling nobody meant: the counter store grows with
   * the roof (`elasticCapacity`), about 27 MB at the cap.
   */
  RATE_LIMIT_SIGNUP_REQUEST_PER_ORIGIN: z.coerce.number().int().positive().max(10_000).optional(),
  RATE_LIMIT_SIGNUP_REQUEST_ROOF: z.coerce.number().int().positive().max(100_000).optional(),
  RATE_LIMIT_SIGNUP_CONFIRM_PER_ORIGIN: z.coerce.number().int().positive().max(10_000).optional(),
  RATE_LIMIT_SIGNUP_CONFIRM_ROOF: z.coerce.number().int().positive().max(100_000).optional(),

  // Auth.
  /**
   * THE KEY RING (src/crypto/). Every token hash, invite token, signed URL and
   * cursor is keyed by an HKDF derivation of one of these, per purpose. New
   * values use THETA_ACTIVE_KEY_ID; every key in the ring still verifies, so a
   * rotation is "add k2, make it active, remove k1 later" — see
   * theta-internal/runbooks/rotate-master-key.md. Required in production; the
   * dev default is refused anywhere but local development (assertDevKeysAllowed).
   */
  THETA_MASTER_KEYS: z.string().min(1).default(DEV_MASTER_KEYS),
  THETA_ACTIVE_KEY_ID: z.string().regex(KEY_ID_PATTERN).default("k1"),
  // DM encryption (theta-internal/plans/superpowers/specs/2026-09-25-dm-encryption-design.md).
  /**
   * Who wraps the per-conversation data keys: `openbao` (Transit key
   * theta-dm — production) or `local` (DM_LOCAL_KEK — stage and dev).
   * Production refuses `local` unless SENTRY_ENVIRONMENT is stage.
   */
  DM_KEY_PROVIDER: z.enum(["openbao", "local"]).default("local"),
  /** 32 bytes, base64. Stage sets its own; unset = the fixed dev KEK, local development only. */
  DM_LOCAL_KEK: z.string().min(1).default(DEV_DM_LOCAL_KEK),
  OPENBAO_ADDR: z.string().default(""),
  /** `token` is for the dev-server test and local development; refused anywhere else. */
  OPENBAO_AUTH: z.enum(["kubernetes", "token"]).default("kubernetes"),
  /**
   * `1` = accept the published dev keys (the dev ring, the dev KEK, static
   * OpenBao token auth) on a non-loopback HOST — a container or VM you reach
   * from your own machine. Never honoured in production. See
   * `assertDevKeysAllowed`.
   */
  THETA_ALLOW_DEV_KEYS: booleanish.default(false),
  OPENBAO_TOKEN: z.string().default(""),
  OPENBAO_K8S_MOUNT: z.string().default("k8s-backend"),
  /** `theta-backend` for web and worker; `theta-dm-rotate` for the monthly rewrap job. */
  OPENBAO_K8S_ROLE: z.string().default("theta-backend"),
  OPENBAO_K8S_TOKEN_FILE: z.string().default("/var/run/secrets/openbao/token"),
  /** Not `transit/`: RGW's SSE-S3 policy may decrypt anything in that mount. */
  OPENBAO_TRANSIT_MOUNT: z.string().default("transit-dm"),
  OPENBAO_TRANSIT_KEY: z.string().default("theta-dm"),
  /** Port of the Prometheus `/metrics` listener (src/lib/metrics-server.ts); 0 = none. */
  METRICS_PORT: z.coerce.number().int().min(0).max(65_535).default(0),
  /**
   * A request slower than this is logged at warn, with its route template, and
   * counted in theta_http_slow_requests_total (src/http/request-metrics.ts).
   * 0 = never. One second is the API's latency SLO (theta-kube-setup
   * monitoring/alerts.yaml), so every line is a request that spent budget.
   */
  SLOW_REQUEST_MS: z.coerce.number().int().min(0).default(1000),
  /**
   * The lowest `meta.pollAfterMs` any response advertises (§1.10, D12). Every
   * pollable read names its own cadence — 1 s for an open group feed, post or
   * DM thread — and the clients wait exactly that long between polls, so
   * request volume scales with how many screens are open, not with how much
   * is happening. This raises every advertised value to at least this floor
   * (`max(route's own, floor)`) without a code deploy: set it on the
   * ConfigMap and restart when a crowd arrives (the 2026-12-04 sign-up), and
   * back to 0 after. 0 = each route's own cadence, unchanged. Applied once,
   * in `finishEnvelope` (src/http/envelope.ts), so no route can miss it; a
   * response that advertises no cadence still advertises none.
   */
  THETA_POLL_AFTER_FLOOR_MS: z.coerce.number().int().min(0).default(0),
  /**
   * THE ADAPTIVE POLL FLOOR (src/http/adaptive-poll-floor.ts): each web pod
   * raises the floor in steps (1 s → 10 s) as its event loop fills, its polls
   * answer slowly or its requests wait for a database connection, and lowers
   * it again slowly, with ±10 % jitter on every advertised cadence. Off by
   * default; THETA_POLL_AFTER_FLOOR_MS still holds as the lower bound.
   */
  THETA_POLL_FLOOR_ADAPTIVE: booleanish.default(false),
  /**
   * "PEOPLE YOU KNOW", the emergency switch (2026-12-13). On: the Grupper
   * ranking adds its people-you-know term (`recommendedPage`) and people
   * search weighs people by the groups they share with you (`people_mine`).
   * Off: both read an empty set of known people, so the Grupper list ranks
   * by size, activity and nearness alone and people search by name alone.
   * Those two queries were a third of the read replicas' time when a push to
   * everybody brought a crowd. Set it on the ConfigMap; no deploy needed.
   */
  THETA_PEOPLE_YOU_KNOW: booleanish.default(true),
  THETA_SEARCH_PROVIDER: z.enum(["legacy", "shadow", "corpus"]).default("legacy"),
  THETA_SEARCH_SHADOW_TIMEOUT_MS: z.coerce.number().int().min(100).max(5000).default(2000),
  /** Lifetime of a `_t` session cookie. Discourse used a year; so do we. */
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(365),
  /**
   * How long a GET or HEAD may reuse a session this pod resolved a moment ago
   * (src/auth/session-cache.ts), in ms; 0 = off. It is also how long another
   * pod can go on accepting a session revoked here, so keep it short.
   */
  THETA_SESSION_CACHE_TTL_MS: z.coerce.number().int().min(0).max(60_000).default(5000),
  /**
   * `Secure` on the session cookie. Defaults to on in production.
   * Must be off for plain-HTTP local development or the browser drops them.
   */
  COOKIE_SECURE: booleanish.optional(),
  /** `Domain` on the session cookie. Unset = host-only, which is what we want. */
  COOKIE_DOMAIN: z.string().optional(),

  // Jobs.
  PGBOSS_SCHEMA: z.string().default("pgboss"),
  /**
   * What this process does with the background queue.
   *
   *   all      — enqueue, consume and run the cron schedules (default; correct
   *              for the single-box deployment stage runs).
   *   enqueue  — enqueue only. Use in the web process when a SEPARATE worker
   *              process consumes; pg-boss treats scheduling as a cluster-wide
   *              singleton, so only a consumer may advance the clock.
   *   off      — do not open the queue at all. `enqueue()` falls back to the
   *              in-memory queue, which is what the test suite uses.
   *
   * See src/modules/notifications/worker.ts.
   */
  THETA_JOBS: z.enum(["all", "enqueue", "off"]).default("all"),

  // Outbound identity.
  /**
   * The origin every emailed and pushed link is resolved against. No trailing
   * slash (one is stripped for you — read `frontendUrl`, not the raw value).
   *
   * ONE VARIABLE, deliberately. It arrived twice during the port — `auth` read
   * `FRONTEND_URL` for invitation, activation and password-reset links while
   * `notifications` read `THETA_FRONTEND_URL` for digest and push links — with
   * the same default, so nobody noticed until an operator would have set one of
   * them and got mail pointing at two different hosts. `THETA_FRONTEND_URL` is
   * gone; this is the name.
   *
   * The default is the plugin's hard-coded constant
   * (`lib/theta/email_interceptor.rb:7`), so an instance that sets nothing
   * sends the links it sends today.
   */
  FRONTEND_URL: z.string().min(1).default("https://app.theta.dk"),

  // Mail.
  /**
   * The sender identity. Once three Ruby constants in the plugin
   * (`lib/theta/email_interceptor.rb`): `noreply@theta.dk` with Reply-To on
   * `osogdata.dk`. Now an address that answers: `hej@theta.dk` is a Google
   * group that reaches the operator. A `noreply@` From is something Resend warns
   * about and some filters score down, and a Reply-To on another domain than
   * the From is a phishing signal on mail whose whole point is "click this link
   * and choose a password".
   */
  THETA_EMAIL_FROM: z.string().min(1).default("Theta <hej@theta.dk>"),
  /**
   * Default Reply-To. Applied only when the sender has not chosen one — an
   * admin answering feedback sets their own so the reply reaches them. The
   * same address as the From, so a reply reaches it whether or not the client
   * honours Reply-To.
   */
  THETA_EMAIL_REPLY_TO: z.string().min(1).default("hej@theta.dk"),
  /**
   * WHO IS TOLD THAT A MEMBER SENT FEEDBACK. Empty means nobody, and nobody is
   * a supported answer — a dev box or a fork should not mail an operator who
   * has never heard of it.
   *
   * The default is nobody; the hosted instance sets its operator's inbox in
   * its ConfigMap. It is a separate variable from `THETA_EMAIL_REPLY_TO`,
   * because Reply-To is stamped on mail going OUT to members and this one is
   * an inbound alert, and an operator who wants the alert somewhere else (a
   * shared inbox, a ticket address) must be able to move it without changing
   * what members see when they hit reply.
   *
   * EVERYTHING ARRIVES ONCE A DAY: the weekday 08:30 morning mail
   * (`notifications/operator-digest.ts`) lists non-staff feedback, verification
   * requests and reports of illegal content (since drizzle/0190).
   */
  THETA_FEEDBACK_NOTIFY_TO: z.string().default(""),
  /**
   * User ids whose feedback goes STRAIGHT TO LINEAR instead of into the
   * `/admin/feedback` inbox: comma-separated, empty for nobody (the default).
   * Meant for the people who triage the inbox, for whom it is a step between
   * them and the tracker they would copy it into; the hosted instance sets
   * theirs in its ConfigMap.
   * See `modules/feedback/direct-to-linear.ts`.
   */
  THETA_FEEDBACK_DIRECT_TO_LINEAR_USER_IDS: z
    .string()
    .default(""),
  /**
   * The kill switch. OFF by default, which is the safe default for a fresh
   * environment: stage runs with mail disabled and a dev box must not mail real
   * members. Production sets it.
   *
   * ONE switch, not two: `theta_emails_enabled` and
   * `theta_block_outgoing_emails` are how stage ended up with one of them on
   * and one off. It is read in exactly one place —
   * `src/modules/mail/transport.ts#deliverEmail`, the only function that hands
   * a message to a transport.
   */
  THETA_EMAILS_ENABLED: booleanish.default(false),

  /**
   * Recipient domains mail may go to, comma-separated (`osogdata.dk`). Empty,
   * the default, is every domain: production leaves it unset. Stage sets it so
   * its mail can be switched on for the team without reaching the migrated
   * real addresses in its database. Checked in `deliverEmail`, beside the kill
   * switch; stage refuses to boot with mail on and this empty.
   */
  THETA_MAIL_ALLOWED_DOMAINS: z.string().default(""),

  /**
   * OPEN SIGN-UP (`POST /signup-requests`, 2026-11-27): on by default. The
   * operators' brake if it is abused — set it to 0 and the form's submit is
   * refused (`403`, "signupsDisabled") for everybody alike, without a deploy.
   * An invitation's sign-up (`POST /registrations`) is not affected.
   */
  THETA_OPEN_SIGNUP: booleanish.default(true),

  /**
   * Which transport delivers.
   *
   *   auto — SMTP when `SMTP_HOST` is set, the logging transport otherwise.
   *   smtp — SMTP; boot fails if `SMTP_HOST` is missing.
   *   log  — never deliver, log every message instead. The honest choice for a
   *          dev box, and the only way to run production with mail enabled and
   *          no SMTP server without the guard below stopping you.
   *   resend-api — Resend's HTTP API (https://api.resend.com) with the same
   *          key as SMTP_PASSWORD. For a network that blocks outbound SMTP:
   *          the DTU Computerome cluster does (2026-10-02).
   */
  THETA_MAIL_TRANSPORT: z.enum(["auto", "smtp", "log", "resend-api"]).default("auto"),

  /**
   * SMTP. The platform's mail already goes out through Resend's SMTP endpoint
   * — the Discourse container runs with `DISCOURSE_SMTP_ADDRESS=smtp.resend.com`,
   * port 587, STARTTLS, username `resend`, password = the API key — so these
   * take the same values and nothing about the mail changes except the program
   * that sends it. NOT defaulted to Resend: an instance must say where its mail
   * goes.
   */
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  /** Implicit TLS, i.e. port 465. False means plain connect then STARTTLS. */
  SMTP_SECURE: booleanish.default(false),
  /** Refuse to send if the server does not offer STARTTLS. Leave it on. */
  SMTP_REQUIRE_TLS: booleanish.default(true),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),

  // Push.
  /** VAPID (RFC 8292). Push is disabled entirely when the public key is empty. */
  THETA_VAPID_PUBLIC_KEY: z.string().default(""),
  THETA_VAPID_PRIVATE_KEY: z.string().default(""),
  /**
   * The `sub` claim identifying us to the push service. A `mailto:` or
   * `https:` URL, and `vapidSubjectProblem` below makes that a boot failure
   * rather than a preference — see it for why.
   */
  THETA_VAPID_CONTACT: z.string().default("mailto:hej@theta.dk"),
  /** Expo's push endpoint. Overridable so a test can point it at a stub. */
  THETA_EXPO_PUSH_URL: z
    .string()
    .default("https://exp.host/--/api/v2/push/send"),

  /**
   * The zone `digest_hour` and `quiet_hours_start/end` are expressed in.
   *
   * They are wall-clock hours a Danish member picked in a `<select>`
   * (`app/indstillinger/notifikationer/page.tsx:587,607,643`), so they only
   * mean anything against a named zone. The plugin compared them to
   * `Time.current.hour` — the Rails zone, UTC on this instance — so "quiet from
   * 22:00" actually started at midnight local in winter and 01:00 in summer.
   * See quirk QN3.
   */
  THETA_LOCAL_TIME_ZONE: z.string().default("Europe/Copenhagen"),
  /**
   * An Uptime Kuma push URL the nightly `theta.daily-stats` job GETs after a
   * snapshot is written, so a night with no row alerts. Unset = no ping.
   */
  THETA_DAILY_STATS_HEARTBEAT_URL: z.string().url().optional(),

  // Feedback triage: Linear and transcription.
  /**
   * Linear, for turning a piece of feedback into an issue. Was three
   * SiteSettings (`theta_linear_api_key/team_id/project_id`).
   *
   * The API key and the team are BOTH required before anything is attempted —
   * `issueCreate` needs a team and Linear answers a keyless request with a
   * generic error, so a half-configured integration would fail per-click with
   * a 502 instead of the honest "not configured" 422. The project is optional:
   * an issue may sit directly on the team.
   */
  THETA_LINEAR_API_KEY: z.string().default(""),
  THETA_LINEAR_TEAM_ID: z.string().default(""),
  THETA_LINEAR_PROJECT_ID: z.string().default(""),

  /**
   * syv.ai's hosted Danish speech-to-text, which transcribes feedback
   * voice-memos. Replaced the in-cluster Whisper service ("stenograf"), which
   * stayed behind on the old cluster at the move.
   *
   * The API key alone switches transcription on; the rest have defaults. The
   * base URL is the OpenAI-compatible root — the client appends
   * `/audio/transcriptions` — and is only ever changed by the tests.
   *
   * `THETA_TRANSCRIPTION_VOCAB` is a comma-separated list of names and terms
   * the model should expect. Without it "Theta" comes back as anything but.
   *
   * Transcription ALSO needs `ffmpeg` on PATH: the memo is transcoded to WAV
   * before it is sent. See `src/modules/feedback/audio.ts`.
   */
  THETA_SYV_API_KEY: z.string().default(""),
  THETA_SYV_API_URL: z.string().default(SYV_API_URL),
  THETA_TRANSCRIPTION_MODEL: z.string().default(TRANSCRIPTION_MODEL),
  THETA_TRANSCRIPTION_VOCAB: z
    .string()
    .default("Theta, Os & Data, MitID, Admin, Gruppeadmin"),

  /**
   * A group's bot talks to ONE fixed, platform-wide, self-hosted model
   * behind an OpenAI-compatible `/chat/completions` endpoint — not a
   * per-group choice (decided, not deferred: see the grilling session this
   * feature came out of). All three are required together, same shape as
   * `THETA_LINEAR_API_KEY`/`_TEAM_ID` above: a half-configured deployment
   * fails as the honest "bots not configured" rather than per-request.
   */
  THETA_LLM_BASE_URL: z.string().default(""),
  THETA_LLM_API_KEY: z.string().default(""),
  THETA_LLM_MODEL: z.string().default(""),
  /**
   * A SECOND MODEL TO TRY WHEN THE FIRST ONE IS NOT ANSWERING. Optional; empty
   * means no fallback and the old behaviour exactly.
   *
   * This exists because a provider's cheap/eval-tier models flap: on
   * 2026-09-02 `GLM-5.3-Flash` went 503 -> 200 -> 500 -> 503 inside ten
   * minutes, and every one of those failures is a member reading "noget gik
   * galt". Picking the stable model in config costs the cheap one entirely;
   * picking the cheap one costs a share of every conversation. Neither is a
   * decision a deploy can make correctly, because the answer changes by the
   * minute — so the request decides.
   */
  THETA_LLM_FALLBACK_MODEL: z.string().default(""),
  /** A bot reply is a background job (pg-boss), not a request a member is blocking on — generous by design. */
  THETA_LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  /** Platform-wide safety valve: bot-authored posts + messages, combined, per rolling hour. Not a per-group budget — v1 has none. */
  THETA_BOT_REPLY_RATE_LIMIT_PER_HOUR: z.coerce.number().int().positive().default(50),

  // --- Uploads: storage ------------------------------------------------------
  // Uploads: storage.
  /**
   * WHICH STORAGE DRIVER SERVES THE BYTES. This is the setting the whole
   * uploads domain is built around, and it exists because STAGE AND
   * PRODUCTION DISAGREE:
   *
   *   stage       `enable_s3_uploads = false` — Discourse's local file store,
   *               bytes under `public/uploads/`.
   *   production  SeaweedFS behind the S3 API, reached with PATH-STYLE
   *               addressing and fronted by a CDN. Three patches in
   *               `discourse-plugin/plugin.rb:21-48` exist only to force that
   *               (`force_path_style: true` on S3Helper and on the
   *               to-S3 migration helper, and `FileStore::S3Store#url_for`
   *               overridden to hand out the CDN URL instead of a presigned
   *               one pointing at the unreachable internal hostname
   *               `theta-seaweedfs-filer:8333`).
   *
   * Anything that hardcodes what stage happens to do is broken in production
   * and vice versa, so the driver is chosen here and nothing else knows.
   */
  UPLOADS_DRIVER: z.enum(["local", "s3"]).default("local"),
  /**
   * Where the `local` driver keeps its tree. Relative paths resolve against
   * the process's working directory. The layout inside it mirrors Discourse's
   * (`default/original/1X/<sha1>.<ext>`), so a production `public/uploads`
   * directory can be rsynced in as-is and every migrated `uploads.url` still
   * resolves.
   */
  UPLOADS_LOCAL_ROOT: z.string().default("./var/uploads"),
  /**
   * Origin (or origin + prefix) the serialized upload URLs are rewritten to —
   * `s3_cdn_url` in Discourse's vocabulary. EMPTY means "serve them ourselves
   * from this origin", which is what stage does and what the local driver
   * needs. With the s3 driver set and this empty, the serving routes stream
   * the object through this process rather than redirecting.
   *
   * No trailing slash (one is stripped; read `uploadsPublicBase`).
   */
  UPLOADS_PUBLIC_BASE_URL: z.string().default(""),
  /**
   * Other origins, comma-separated, that are Theta's and that an OLD body may
   * name a picture on — the old forum's own address, say (OSO-2213). A body's
   * `<img>` is shown only from Theta's media paths on `FRONTEND_URL`, on these
   * origins, or under `UPLOADS_PUBLIC_BASE_URL` (src/lib/own-images.ts). Empty
   * by default.
   */
  OWN_IMAGE_LEGACY_ORIGINS: z
    .string()
    .default("")
    .refine(
      (v) =>
        v.split(",").map((s) => s.trim()).filter(Boolean).every((o) => {
          try {
            const u = new URL(o);
            return /^https?:$/.test(u.protocol) && u.origin === o.replace(/\/+$/, "");
          } catch {
            return false;
          }
        }),
      "each entry must be an absolute http(s) origin, like https://example.org (no path)",
    ),

  // Uploads: the S3-compatible driver.
  UPLOADS_S3_BUCKET: z.string().default(""),
  /** Full URL of the S3 endpoint, e.g. `http://theta-seaweedfs-filer:8333`. */
  UPLOADS_S3_ENDPOINT: z.string().default(""),
  /** SeaweedFS ignores it, the SDK insists on one. Discourse defaults the same. */
  UPLOADS_S3_REGION: z.string().default("us-east-1"),
  UPLOADS_S3_ACCESS_KEY_ID: z.string().default(""),
  UPLOADS_S3_SECRET_ACCESS_KEY: z.string().default(""),
  /**
   * Path-style addressing (`https://host/bucket/key`) rather than virtual-host
   * style (`https://bucket.host/key`). DEFAULTS TO ON, because that is what
   * `plugin.rb`'s S3Helper patch forces and SeaweedFS does not serve the
   * virtual-host form at all. Switch it off only for real AWS S3.
   */
  UPLOADS_S3_FORCE_PATH_STYLE: booleanish.default(true),

  // Uploads: validation and hygiene.
  /**
   * The extension allowlist, `|`-separated. The base was
   * `SiteSetting.authorized_extensions` as `plugin.rb:70` sets it, verified
   * against the live instance — plus `mp4` and `mov`, which it did NOT
   * contain (quirk U5).
   *
   * That omission was a broken affordance, not a policy: the composer has a
   * video attachment kind and offers video uploads
   * (`next-app/lib/postRaw.ts#kindForFile`), so every video an iPhone or an
   * Android camera produces was accepted by the UI and refused by the
   * backend. The spec's reason for keeping them out was storage and bandwidth
   * cost, and that reason does not survive the scale correction (~50 users,
   * ~200 posts), while the mobile port makes phone-camera video the expected
   * case. Ruling 6 of theta-internal/port/api-design/20-SPEC.md §6.1 settles it: allow
   * them, with a size cap of their own — see UPLOADS_MAX_VIDEO_SIZE_KB.
   *
   * zip, the spreadsheet, slide and text types came with OSO-1104: a group
   * with a lot of material shares a folder as one zip. The server never opens
   * a zip; it is stored as it came and served as a download.
   */
  UPLOADS_AUTHORIZED_EXTENSIONS: z
    .string()
    .default(
      "jpg|jpeg|png|gif|heic|heif|webp|avif|svg|pdf|doc|docx|odt|ods|odp|xls|xlsx|ppt|pptx|csv|txt|zip|mp3|wav|ogg|webm|weba|m4a|flac|mp4|mov",
    ),
  /** `SiteSetting.max_image_size_kb`, 10 MB on the live instance. */
  UPLOADS_MAX_IMAGE_SIZE_KB: z.coerce.number().int().positive().default(10240),
  /**
   * EVERYTHING THAT IS NEITHER AN IMAGE NOR A VIDEO — a PDF, an Office
   * document, an audio recording (`hygiene.ts#prepareUpload`'s third class).
   *
   * 100 MB, the same number video carries. This started at Discourse's
   * `SiteSetting.max_attachment_size_kb`, 10240 on the live instance, and that
   * was never a decision anybody made here: it was the old system's default
   * read across with the rest of them, and it refuses an ordinary scanned
   * rapport or a recorded meeting — the two things members actually attach.
   * Raising it costs what video already costs, storage and one buffered
   * request, and the multipart stop in `routes/v1/uploads.ts` bounds the
   * request either way. IMAGES STAY AT 10 MB: nothing a phone camera produces
   * comes near it, and a photo that does wants resizing, not a bigger cap.
   */
  UPLOADS_MAX_ATTACHMENT_SIZE_KB: z.coerce
    .number()
    .int()
    .positive()
    .default(102400),
  /**
   * The most media one Messenger import may bring into a group's chat
   * (OSO-1018), in bytes. 5 GB (Niels, 2026-10-13): the largest real thread
   * seen was 1.6 GB, most of it video. The importer shows it and lets the admin leave file types out.
   */
  MESSENGER_IMPORT_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * 1024 * 1024 * 1024),
  /**
   * A VIDEO IS A DIFFERENT UPLOAD CLASS FROM AN IMAGE, so it gets its own cap.
   * It was written when the attachment class was Discourse's 10 MB, which
   * would have refused about eight seconds of phone video; OSO-700 has since
   * raised that class to the same 100 MB, so the two numbers agree today. The
   * class still exists apart because only this one moves: `VIDEO_HOST=bunny`
   * puts it at ~4 GB, where Bunny takes the bytes over TUS and this service
   * never holds them.
   *
   * 100 MB by default. A minute of 1080p30 H.264 off an iPhone is 60-90 MB,
   * and the cap is a length limit expressed in bytes, which is the only limit
   * the server can enforce without decoding the file. Prod sets 4 GB.
   *
   * WITH `VIDEO_HOST=local` THIS IS A DISK NUMBER (OSO-1450). `POST /uploads`
   * streams a video to the store and never holds it in memory, so the cap no
   * longer bounds the API pod's RSS; it bounds the transcode worker's `/tmp`,
   * which holds the source and the MP4 at once (theta-internal/port/
   * self-hosted-video-rollout.md has the arithmetic). Raise it only with that
   * volume. `UploadStore.move` streams through the process (no `CopyObject`,
   * which RGW refuses on the encrypted bucket), so it sets no ceiling here.
   */
  UPLOADS_MAX_VIDEO_SIZE_KB: z.coerce.number().int().positive().default(102400),
  /**
   * ffmpeg's `-threads` (and `-filter_threads`) for the transcode job
   * (OSO-1450). One video at a time on all of the worker's cores gives the
   * shortest time until sent (`batchSize: 1`), so this is the worker pod's CPU
   * limit: 6. More threads than the limit only buys CFS throttling, which is
   * exactly what the worker-strain alert watches. A box with fewer cores sets
   * it lower; ffmpeg is re-niced either way.
   */
  TRANSCODE_THREADS: z.coerce.number().int().positive().default(6),
  /**
   * The decompression-bomb guard: an image whose DECODED pixel count exceeds
   * this is refused before anything allocates a framebuffer for it.
   * `SiteSetting.max_image_megapixels` is 40 on the live instance; a 40 MP
   * image is ~160 MB decoded, and a 2 KB PNG can claim 100000x100000.
   */
  UPLOADS_MAX_IMAGE_MEGAPIXELS: z.coerce.number().positive().default(40),
  /**
   * Longest edge an image is allowed to keep, in pixels; larger ones are
   * scaled down (aspect preserved) on the way in. 0 DISABLES IT, which is the
   * default because Discourse did no such thing and a member's photo coming
   * back smaller than they uploaded it is a visible behaviour change nobody
   * asked for. Set it if bandwidth ever becomes the problem.
   */
  UPLOADS_MAX_IMAGE_DIMENSION: z.coerce.number().int().nonnegative().default(0),

  // Media: the access-controlled serving endpoint.
  /**
   * How PROTECTED bytes reach the browser once the request has been authorized.
   * (PUBLIC-tier bytes always take the CDN redirect when one is configured, and
   * the `local` driver always streams — there is nothing to redirect to.)
   *
   *   presign  Mint an S3 presigned GET and 302 to it. Keeps Node out of the
   *            data path, which is the whole point: on a 4-core box, proxying
   *            every image is an availability risk, not a cost.
   *   stream   Read the object and pipe it through this process. Correct
   *            everywhere and slower everywhere.
   *
   * DEFAULT IS `presign` AND IT IS UNVERIFIED AGAINST SEAWEEDFS. No S3 server
   * is reachable from the host this was written on, so presigning is exercised
   * against an S3-shaped fake and against the SDK's own signer, never against
   * the store production actually runs. If SeaweedFS turns out to reject
   * presigned GETs (it is a documented S3 gap in some builds), THIS SETTING IS
   * THE FIX: `MEDIA_PROTECTED_DELIVERY=stream`, no redeploy of anything else.
   */
  MEDIA_PROTECTED_DELIVERY: z.enum(["presign", "stream"]).default("presign"),
  /**
   * Lifetime of a presigned URL, in seconds.
   *
   * 300 (five minutes) is chosen, not inherited. It has to outlive: the page's
   * own image loads (~1 s), everything lazy-loaded as the member scrolls a long
   * feed (tens of seconds to a couple of minutes), one retry after a dropped
   * connection, and a phone waking a backgrounded tab. It has to be short
   * enough that a URL which escapes — through a `Referer` header, a screenshot
   * of devtools, a support-ticket paste — is dead before anyone can act on it.
   * Re-viewing costs nothing: the BYTES are cached by the browser under normal
   * HTTP caching, so a new presign is only minted on a cache miss.
   */
  MEDIA_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  /**
   * Lifetime of an HMAC media token, in days. Tokens are the session-free
   * credential for consumers that cannot hold a cookie — email being the only
   * one today, and today it embeds no images at all (see
   * `src/modules/mail/templates.ts`). 30 days: long enough that a digest read
   * three weeks late still renders, short enough that a forwarded mail stops
   * working within a billing cycle.
   */
  MEDIA_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /**
   * How long a PUBLIC-tier verdict may be reused from memory, in seconds.
   * 0 disables the cache and every request re-asks the database.
   *
   * The verdict "this upload is visible to the anonymous viewer" does not
   * depend on who is asking, so it caches perfectly — and it is the verdict
   * needed by the highest-volume request on the site by an order of magnitude
   * (avatars). THE COST IS A STALENESS WINDOW: a group flipped from public to
   * secret keeps serving its cover and its post images for up to this long.
   * 60 s is the trade; set it to 0 if that is unacceptable.
   */
  MEDIA_PUBLIC_CACHE_TTL_SECONDS: z.coerce.number().int().nonnegative().default(60),
  /**
   * D16's SIGNED-URL WINDOW, in seconds. This is a THIRD media credential and
   * it is deliberately not either of the two above:
   *
   *   MEDIA_SIGNED_URL_TTL_SECONDS (300)  the object store's own presign — a
   *                                       credential the STORE validates.
   *   MEDIA_TOKEN_TTL_DAYS (30)           the `?t=` email token — a credential
   *                                       minted per recipient, unrounded.
   *   this                                `?exp=&sig=` on every protected media
   *                                       URL a serializer emits, hour-rounded.
   *
   * The rounding, and why it is "at least" an hour. §1.11 wants every
   * viewer in the same hour to get a BYTE-IDENTICAL URL, so the browser image
   * cache and the CDN both keep working across page loads and across people.
   * Rounding the expiry down to the current hour would give a URL with
   * anywhere from one second to an hour of life left — an image fetched at
   * 10:59:59 dies mid-page. The expiry is therefore rounded UP past a full
   * window: `ceil((now + window) / window) * window`, which is 1–2 hours of
   * life and still identical for everyone inside the hour.
   *
   * Changing it changes the cache key for every protected image at once, which
   * is a stampede; it is a knob for an incident, not a tuning parameter.
   */
  MEDIA_SIGNED_WINDOW_SECONDS: z.coerce.number().int().positive().default(3600),

  // Video hosting (OSO-645: Bunny Stream for video, everything else local).
  /**
   * WHICH PIPELINE NEW VIDEO UPLOADS ENTER — decision V14's rollback flag.
   *
   *   local  the ffmpeg transcode pipeline that has always run: multipart
   *          bytes into `POST /uploads`, `theta.transcode`, one MP4.
   *   bunny  `POST /uploads/video` mints a Bunny Stream video and answers TUS
   *          credentials; the bytes never touch this service.
   *
   * It gates NEW uploads only. Existing rows keep the `host` they were written
   * with and keep serving through that host's arms, so flipping this back is a
   * rollback for the ingest path and nothing else — `host=bunny` rows written
   * meanwhile keep playing.
   */
  VIDEO_HOST: z.enum(["local", "bunny"]).default("local"),
  /**
   * OSO-1450 stage 2: with `VIDEO_HOST=local`, does `POST /uploads/video` hand
   * out a ticket for OUR OWN resumable TUS endpoint (`/api/v1/uploads/tus`)?
   * `GET /meta` says so as `uploads.videoTus`, and new clients then send video
   * there; with this off they use multipart `POST /uploads`, as installed
   * store builds always do in local mode. It is the lever for rolling back the
   * TUS path alone after stage 3 without going back to Bunny. No effect while
   * `VIDEO_HOST=bunny`.
   */
  VIDEO_LOCAL_TUS: booleanish.default(true),
  /**
   * The five Bunny settings, all required the moment `VIDEO_HOST=bunny` (the
   * boot guard below enforces it, same reasoning as the S3 one: a
   * half-configured video host must fail at boot, not at the first upload).
   *
   *   BUNNY_LIBRARY_ID        the Stream library id
   *   BUNNY_STREAM_API_KEY    the library's API key — creates videos, signs
   *                           TUS uploads (V4)
   *   BUNNY_READONLY_API_KEY  the library's READ-ONLY key. Not an arbitrary
   *                           secret: Bunny keys its webhook HMAC on exactly
   *                           this value (verified in the Phase 0 spike), so
   *                           the name states the coupling.
   *   BUNNY_CDN_HOST          the pull zone (vz-*.b-cdn.net) — Phase 2 signs
   *                           delivery URLs against it
   *   BUNNY_TOKEN_KEY         the pull zone's URL-token key (V7)
   */
  BUNNY_LIBRARY_ID: z.string().default(""),
  BUNNY_STREAM_API_KEY: z.string().default(""),
  BUNNY_READONLY_API_KEY: z.string().default(""),
  BUNNY_CDN_HOST: z.string().default(""),
  BUNNY_TOKEN_KEY: z.string().default(""),

  // Calls (OSO-1655).
  /**
   * LiveKit, for audio/video calls in DMs. All four, or `config().livekit` is
   * null and the call routes answer 422 `integrationNotConfigured`.
   *
   *   THETA_LIVEKIT_URL         the wss URL clients connect to
   *   THETA_LIVEKIT_API_URL     the in-cluster http URL the backend calls
   *   THETA_LIVEKIT_API_KEY     API key (signs tokens, verifies webhooks)
   *   THETA_LIVEKIT_API_SECRET  its secret
   */
  THETA_LIVEKIT_URL: z.string().optional(),
  THETA_LIVEKIT_API_URL: z.string().optional(),
  THETA_LIVEKIT_API_KEY: z.string().optional(),
  THETA_LIVEKIT_API_SECRET: z.string().optional(),
  /**
   * The APNs VoIP push credentials (token auth). All of key id, team id, the
   * PEM key and the topic, or `config().apnsVoip` is null. The URL is only
   * overridden by tests, which point it at a local stub.
   */
  THETA_APNS_KEY_ID: z.string().optional(),
  THETA_APNS_TEAM_ID: z.string().optional(),
  THETA_APNS_KEY: z.string().optional(),
  THETA_APNS_TOPIC: z.string().optional(),
  THETA_APNS_URL: z.string().default("https://api.push.apple.com"),
  /**
   * The apps that may register a VoIP token, comma-separated (the store
   * build's and the dev build's bundle ids). A token's bundle id is its APNs
   * topic prefix, so a free one would let a client pick the topic. Unset: no
   * bundle id is stored and every token rings on `THETA_APNS_TOPIC`.
   */
  THETA_APNS_BUNDLE_IDS: z.string().optional(),

  // Address search (OSO-1342).
  /**
   * The address search provider's settings, read by `GET /places/search`.
   * Without the token the route answers 503 `placesUnavailable` and the pin
   * picker falls back to the area. The token is a Dataforsyningen API key
   * with access to Bifrost (one made under an organisation lasts up to two
   * years, one under a personal account 14 days).
   */
  DATAFORSYNINGEN_TOKEN: z.string().optional(),
  BIFROST_URL: z.string().url().default("https://bifrost.dataforsyningen.dk"),

  // MitID (Criipto/Idura OIDC).
  /**
   * All three, or MitID verification is unavailable: `POST
   * /me/identity-verification` answers 422 `integrationNotConfigured` and the
   * boot check warns and reports it (OSO-567 — it used to be a 501 that
   * nothing logged, and production ran without MitID for five days unnoticed).
   * The plugin read them with `ENV.fetch` at the point of use
   * (`mitid_controller.rb:17,44,45`), so a missing one raised mid-request; a
   * service that cannot verify MitID should still boot and serve everything
   * else.
   */
  IDURA_DOMAIN: z.string().optional(),
  IDURA_CLIENT_ID: z.string().optional(),
  /** HMAC key over the MitID subject. The CPR itself is never stored. */
  IDURA_CPR_HMAC_SECRET: z.string().optional(),
  /**
   * SAYS THE ABSENCE ABOVE IS DELIBERATE, so this deployment stops paging.
   *
   * Without it, an environment that will never have Idura credentials — stage,
   * which has no Idura account and is not getting one — re-reports the OSO-567
   * alarm on every single redeploy, and Sentry counts each resolve-then-deploy
   * as a regression. That is a recurring false alarm, and a recurring false
   * alarm is how a real one stops being read.
   *
   * IT IS AN OPT-OUT, NOT A DEFAULT, and that is the whole design: an
   * environment nobody has thought about still shouts. OSO-567 happened
   * because production's missing configuration was indistinguishable from a
   * healthy one, and the guarantee that fixed it is "silence means configured".
   * This variable keeps that guarantee by making the exception explicit and
   * greppable, rather than by teaching the check to recognise the environments
   * we happen to know about today.
   *
   * It silences the report, NOT the behaviour: the boot log still warns, and
   * `POST /me/identity-verification` still answers 422
   * `integrationNotConfigured`. Setting it on a deployment that is supposed to
   * verify MitID buys back exactly the five-day outage it was written for.
   */
  MITID_OPTIONAL: booleanish.default(false),

  /**
   * MANDATORY VERIFICATION (OSO-1577): the ONE setting, a date `YYYY-MM-DD`.
   *
   *   unset     nothing changes.
   *   future    announced: the clients' nudge names the date.
   *   reached   enforced, from 00:00 Danish time that day: an account that is
   *             not verified (MitID, "Verificeret af Theta", or a bot) is
   *             read-only. See `src/modules/verification/policy.ts`.
   *
   * Clearing it, or moving it forward, is the rollback. Anything that is not
   * a real date is a boot failure, never "unset": a typo must not silently
   * switch enforcement off.
   */
  THETA_VERIFICATION_REQUIRED_FROM: z.string().optional(),
  /**
   * TOTRINSBEKRÆFTELSE (OSO-2223), the ONE rollout date, `YYYY-MM-DD`, read
   * like `THETA_VERIFICATION_REQUIRED_FROM` (00:00 Danish time, a bad value
   * refuses to boot). See `src/modules/two-step/policy.ts`.
   *
   *   unset or future   only staff may turn two-step on; no staff gate.
   *   reached           everyone may; staff powers need recent two-step.
   *
   * A session of an account WITH a factor is pending until it passes one,
   * whatever this says.
   */
  THETA_TWO_STEP_FROM: z.string().optional(),
  /**
   * PASSKEYS, SWITCHED (2026-12-12): `1` offers passkeys (setup, sign-in, the
   * second step); anything else, or unset, is v1's authenticator app only.
   * Niels chose the app for v1: a passkey made on the phone stranded its owner
   * in a desktop browser. Off, every passkey route answers `404` with
   * `passkeysOff` and `TwoStep.methods.passkey` is false; the web and the app
   * hide passkeys by their own `PASSKEYS` constant, kept in step with this.
   */
  THETA_PASSKEYS: z.string().optional(),
  /**
   * PASSKEYS FROM THE ANDROID APP (OSO-2224): the WebAuthn origins Android's
   * Credential Manager signs for an installed app, comma-separated,
   * `android:apk-key-hash:<base64url SHA-256 of the signing certificate>`.
   * The web origin (`FRONTEND_URL`) is always allowed, and the RP ID is its
   * host; iOS signs with the web origin (`webcredentials:`), so needs nothing.
   * From the fingerprints in next-app/lib/appLinks.ts:
   *
   *   dk.theta.app, Play signing   android:apk-key-hash:Lb4SHF5S6sKxQGNRmDHBGWT4u3j2BjBqo9mI6G2YxSo
   *   dk.theta.app, EAS upload     android:apk-key-hash:N2lT920zxR-lxLyhCGxI3s_FGJUCUSMuHM5u4-sHpLw
   *   dk.theta.app.dev (dev box)   android:apk-key-hash:848XHgD2OB4HEfKLqVLsGAREhd3hlwcxpAWIGsVi2sE
   *
   * Unset: passkeys work on the web and iOS only. A malformed entry refuses
   * to boot.
   */
  THETA_PASSKEY_ANDROID_ORIGINS: z
    .string()
    .default("")
    .transform((raw) => raw.split(",").map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^android:apk-key-hash:[A-Za-z0-9_-]{43}$/, "android:apk-key-hash:<base64url sha256>"))),
  /**
   * THE NEWEST APP IN EACH STORE (OSO-1682), `1.0.13`: `GET /meta` publishes
   * them as `latestApp`, and an app older than its platform's shows "Der er en
   * ny version af Theta" at the top of the feed. Per platform, because the two
   * stores go live on different days (Android is promoted from the internal
   * track by hand): set each when its release is LIVE, not when it is
   * submitted. Unset: no banner. The phone compares, so it sends nothing about
   * its own version. Not a version number is a boot failure.
   */
  THETA_LATEST_APP_IOS: z.string().trim().regex(/^(\d+(\.\d+)*)?$/, "a version like 1.0.13").optional(),
  THETA_LATEST_APP_ANDROID: z.string().trim().regex(/^(\d+(\.\d+)*)?$/, "a version like 1.0.13").optional(),
  /**
   * HMAC key over a CPR number an admin types into the "Verificeret af Theta"
   * grant. ITS OWN KEY, not `IDURA_CPR_HMAC_SECRET`: that one hashes the MitID
   * subject, and the two hashes are never compared. Without it a grant with a
   * CPR number answers 422 `integrationNotConfigured`; a note-only grant works.
   */
  THETA_VERIFICATION_CPR_HMAC_SECRET: z.string().optional(),

  /**
   * CONNECTED APPS AND EXTERNAL VERIFICATION (src/modules/interop). Off by
   * default: with it off none of the interop routes are registered and the web
   * shows none of its UI. Read through `isInteropEnabled()` only.
   */
  THETA_INTEROP: booleanish.default(false),

  /**
   * Where Theta's OIDC provider keeps its RS256 signing key (a private JWKS,
   * src/modules/interop/oidc/provider.ts). Generated on first boot when the
   * file is missing, written 0600, and read from then on — so ID tokens stay
   * verifiable across restarts (an app's logout sends one back as
   * `id_token_hint`). Mount it from a secret store in production. UNSET means
   * an in-memory key per process: fine for tests, wrong for any deployment.
   */
  THETA_OIDC_JWKS_FILE: z.string().min(1).optional(),
});

// Multi-provider mode must see the raw lists before scalar defaults/coercion.
// Keep the original scalar schema (and primary-only consumers) unchanged.
const providerSchema = z.object({
  UPLOADS_S3_ENDPOINT: z.string().refine((value) => {
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password &&
        !url.search && !url.hash && !/\s/.test(value);
    } catch { return false; }
  }),
  UPLOADS_S3_BUCKET: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  UPLOADS_S3_REGION: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*$/),
  UPLOADS_S3_ACCESS_KEY_ID: z.string().regex(/^\S+$/),
  UPLOADS_S3_SECRET_ACCESS_KEY: z.string().regex(/^\S+$/),
  UPLOADS_S3_FORCE_PATH_STYLE: booleanish,
});

function orderedProviders(env: NodeJS.ProcessEnv) {
  const fields = Object.keys(providerSchema.shape);
  if (env.UPLOADS_DRIVER !== "s3" || !fields.some((key) => env[key]?.includes(","))) return [];
  const columns = fields.map((key) => ({ key, values: env[key]?.split(",") ?? [] }));
  const count = Math.max(...columns.map(({ values }) => values.length));
  const ragged = columns.filter(({ values }) => values.length !== count);
  if (ragged.length) {
    throw new Error(`Expected ${count} entries in ${ragged.map(({ key }) => key).join(", ")}`);
  }
  return Array.from({ length: count }, (_, i) => {
    const row = Object.fromEntries(columns.map(({ key, values }) => [key, values[i]]));
    const result = providerSchema.safeParse(row);
    if (!result.success) {
      const names = result.error.issues.map((issue) => issue.path.join(".")).join(", ");
      throw new Error(`Invalid S3 provider ${i + 1}: ${names}`);
    }
    return result.data;
  });
}

export type Config = z.infer<typeof schema> & {
  s3Fallbacks: readonly z.infer<typeof providerSchema>[];
  /** `THETA_MASTER_KEYS`, parsed. Read it through src/crypto/keys.ts only. */
  masterKeys: ReadonlyMap<string, Buffer>;
  /** `THETA_ACTIVE_KEY_ID`, verified to be in the ring. */
  activeKeyId: string;
  /** `DM_LOCAL_KEK`, parsed. Read it through src/crypto/dm/kek.ts only. */
  dmLocalKek: Buffer;
  isProduction: boolean;
  cookieSecure: boolean;
  /** `THETA_MAIL_ALLOWED_DOMAINS`, lowercased; empty = every domain. */
  mailAllowedDomains: ReadonlySet<string>;
  corsOrigins: string[];
  /** `TRUST_PROXY`, parsed into the form Fastify's `trustProxy` takes. */
  trustProxy: TrustProxyOption;
  /** `FRONTEND_URL` with any trailing slash removed. Use this one. */
  frontendUrl: string;
  /** Push is only attempted when a VAPID public key is configured. */
  pushEnabled: boolean;
  /** `RATE_LIMIT_ENABLED`, defaulting to "on unless this is the test suite". */
  rateLimitEnabled: boolean;
  /** `UPLOADS_PUBLIC_BASE_URL` with any trailing slash removed, or null. */
  uploadsPublicBase: string | null;
  /** `OWN_IMAGE_LEGACY_ORIGINS`, split. */
  ownImageLegacyOrigins: string[];
  /** The extension allowlist as a lowercased set. */
  uploadsAuthorizedExtensions: ReadonlySet<string>;
  /** The five Bunny Stream settings, or null when `VIDEO_HOST` is `local`. */
  bunny: {
    libraryId: string;
    streamApiKey: string;
    readonlyApiKey: string;
    cdnHost: string;
    tokenKey: string;
  } | null;
  /** SMTP settings, or null when no `SMTP_HOST` is configured. */
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    requireTls: boolean;
    user: string | null;
    password: string | null;
  } | null;
  /** The four LiveKit settings, or null unless all are set. */
  livekit: { publicUrl: string; apiUrl: string; apiKey: string; apiSecret: string } | null;
  /** The APNs VoIP push credentials, or null unless all are set. */
  apnsVoip: {
    keyId: string;
    teamId: string;
    key: string;
    topic: string;
    url: string;
    /** `THETA_APNS_BUNDLE_IDS`, or null when unset (no bundle id is stored). */
    bundleIds: string[] | null;
  } | null;
  /** The three MitID settings, or null when the feature is not configured. */
  mitid: { domain: string; clientId: string; cprHmacSecret: string } | null;
  /**
   * `THETA_VERIFICATION_REQUIRED_FROM`: the date as written, and the instant
   * it starts (00:00 in Denmark). Both null when unset.
   */
  verificationRequired: { date: string; from: Date } | null;
  /** `THETA_TWO_STEP_FROM`, read the same way. Null when unset. */
  twoStepFrom: { date: string; from: Date } | null;
  /** `THETA_PASSKEYS=1`: passkeys are offered. Off by default (v1). */
  passkeys: boolean;
  /** `THETA_LATEST_APP_IOS` / `_ANDROID`, each null when unset (`GET /meta`). */
  latestApp: { ios: string | null; android: string | null };
  /** `THETA_VERIFICATION_CPR_HMAC_SECRET`, or null. */
  verificationCprHmacSecret: string | null;
  /** Linear settings, or null when the key or the team is missing. */
  linear: { apiKey: string; teamId: string; projectId: string | null } | null;
  /** syv.ai transcription settings, or null when no API key is configured. */
  transcription: {
    baseUrl: string;
    apiKey: string;
    model: string;
    /** Comma-separated; empty means no hints. */
    vocab: string;
  } | null;
  /** Error-tracking settings, or null when no `SENTRY_DSN` is configured. */
  sentry: { dsn: string; environment: string } | null;
  /** The group-bot LLM endpoint, or null when any of the three is missing. */
  llm: {
    baseUrl: string;
    apiKey: string;
    model: string;
    /** Tried once when `model` fails in a way a different model might survive. */
    fallbackModel: string | null;
    timeoutMs: number;
  } | null;
  /** Always set (has a default) — read regardless of whether `llm` is configured. */
  botReplyRateLimitPerHour: number;
};

/**
 * The VAPID contact is checked at boot and the other strings are not.
 *
 * `web-push`'s `validateSubject` requires an `https:` or `mailto:` URL and
 * THROWS on anything else. That throw happens inside `sendWebPush`, which
 * reports failure as a `PushResult` rather than an exception — deliberately,
 * because one dead endpoint must not cost a member their other devices — so a
 * contact like `Theta` or `ops@example.org` does not break loudly. It turns
 * every push on the site into a swallowed result and presents, weeks later, as
 * "push stopped working". The hand-rolled stack `4bbc067` replaced sent
 * whatever string it was given, so this is a constraint the code acquired
 * without anybody choosing it.
 *
 * Returns the reason it is unusable, or `null`.
 */
function vapidSubjectProblem(subject: string): string | null {
  let url: URL;
  try {
    url = new URL(subject);
  } catch {
    return "not a URL";
  }
  if (url.protocol !== "https:" && url.protocol !== "mailto:") {
    return `scheme is ${url.protocol} — only https: and mailto: are accepted`;
  }
  // `web-push` only warns here, but the warning is a delivery failure in
  // waiting: Apple's push service answers BadJwtToken for a localhost `sub`.
  if (url.hostname === "localhost") {
    return "points at localhost, which Apple's push service rejects";
  }
  return null;
}

/**
 * `YYYY-MM-DD` -> that date and the instant it begins in Denmark. Midnight
 * there is 23:00 or 22:00 UTC the day before, by the season: both are tried
 * and the one a Danish clock reads as 00 is taken.
 */
function danishDateFrom(
  name: string,
  value: string | null,
): { date: string; from: Date } | null {
  if (value === null) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const utc = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  if (Number.isNaN(utc) || new Date(utc).toISOString().slice(0, 10) !== value) {
    throw new Error(`${name} must be a date like 2027-01-15, got: ${value}`);
  }
  const danishHour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Copenhagen",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const from = [1, 2]
    .map((hours) => new Date(utc - hours * 3_600_000))
    .find((d) => danishHour.format(d) === "00");
  return { date: value, from: from ?? new Date(utc - 3_600_000) };
}

/**
 * THE DEV KEYS FAIL CLOSED. The dev ring and the dev KEK are in this
 * repository, which is public: a process running on them issues invite and
 * session tokens anybody can forge and wraps DM keys anybody can unwrap. The
 * production checks above only fire on `NODE_ENV=production`, and NODE_ENV
 * defaults to `development` — so without this, a staging box or a fork that
 * forgot the one variable would boot on published keys and say nothing.
 *
 * So outside production they need BOTH:
 *   - NODE_ENV set explicitly to development or test (the schema default
 *     does not count — an unset NODE_ENV is the forgetful deploy itself), and
 *   - a loopback HOST, or THETA_ALLOW_DEV_KEYS=1 for a container or VM you
 *     reach from your own machine.
 *
 * Why not flip the NODE_ENV default to production instead: it also turns on
 * secure cookies, the DB CA requirement and the mail checks, which would make
 * every ad-hoc tool run and fresh checkout fail on things that are not
 * secrets. This guards exactly the keys.
 *
 * A loopback HOST is not proof of being unreachable — a reverse proxy can
 * front it — which is why scripts/setup-dev-box.sh writes its own keys.
 */
function assertDevKeysAllowed(env: z.infer<typeof schema>, devMaterial: readonly string[]): void {
  if (devMaterial.length === 0) return;
  const nodeEnvExplicit = process.env.NODE_ENV !== undefined && process.env.NODE_ENV !== "";
  const local = isLoopbackHost(env.HOST) || env.THETA_ALLOW_DEV_KEYS;
  if (nodeEnvExplicit && local) return;
  const why = !nodeEnvExplicit
    ? "NODE_ENV is not set"
    : `HOST=${env.HOST} is not a loopback address`;
  throw new Error(
    `Refusing to boot on the published development keys (${why}):\n` +
      devMaterial.map((m) => `  ${m}\n`).join("") +
      "They are in the public source, so tokens signed with them can be forged. " +
      "Set the variables above, or — for local development only — set NODE_ENV=development " +
      "and bind HOST=127.0.0.1 (or set THETA_ALLOW_DEV_KEYS=1).",
  );
}

function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost") return true;
  if (isIP(h) === 4) return h.startsWith("127.");
  if (isIP(h) === 6) return h === "::1" || h === "0:0:0:0:0:0:0:1";
  return false;
}

let cached: Config | null = null;

export function config(): Config {
  if (cached) return cached;

  const [primary, ...s3Fallbacks] = orderedProviders(process.env);
  const parsed = schema.safeParse(primary ? { ...process.env, ...primary } : process.env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(
      `Invalid environment (see backend/.env.example):\n${detail}`,
    );
  }

  const env = parsed.data;
  const isProduction = env.NODE_ENV === "production";


  const masterKeys = parseMasterKeys(env.THETA_MASTER_KEYS);
  if (!masterKeys.has(env.THETA_ACTIVE_KEY_ID)) {
    throw new Error(`THETA_ACTIVE_KEY_ID=${env.THETA_ACTIVE_KEY_ID} is not in THETA_MASTER_KEYS`);
  }
  // The dev key is public (it is in this repository): refuse it ANYWHERE in a
  // production ring, not only as the whole value — "k1:<dev>,k2:<real>" would
  // otherwise verify tokens anybody with the source could forge.
  const devKey = parseMasterKeys(DEV_MASTER_KEYS).get("k1")!;
  const ringHasDevKey = [...masterKeys.values()].some((k) => k.equals(devKey));
  if (isProduction && ringHasDevKey) {
    throw new Error("THETA_MASTER_KEYS must be set in production (it contains the dev key)");
  }

  if (isProduction && !env.DATABASE_CA_FILE && !env.DATABASE_TLS_DISABLED) {
    throw new Error(
      "DATABASE_CA_FILE must be set in production (or DATABASE_TLS_DISABLED=1, test harness only)",
    );
  }

  const dmLocalKek = parseLocalKek(env.DM_LOCAL_KEK);
  if (isProduction && env.DM_KEY_PROVIDER === "local") {
    // E7: stage runs the local provider with its own key; production never.
    if (env.SENTRY_ENVIRONMENT !== "stage") {
      throw new Error(
        "DM_KEY_PROVIDER=local is refused in production (only stage, SENTRY_ENVIRONMENT=stage, may use it)",
      );
    }
    if (dmLocalKek.equals(parseLocalKek(DEV_DM_LOCAL_KEK))) {
      throw new Error("DM_LOCAL_KEK must be set on stage (it is the dev key)");
    }
  }
  if (env.DM_KEY_PROVIDER === "openbao" && env.OPENBAO_ADDR === "") {
    throw new Error("DM_KEY_PROVIDER=openbao requires OPENBAO_ADDR");
  }
  if (isProduction && env.DM_KEY_PROVIDER === "openbao" && env.OPENBAO_AUTH === "token") {
    throw new Error("OPENBAO_AUTH=token is for tests and development; production uses kubernetes auth");
  }
  // Production refuses all three above. Everything else gets them only when
  // it is demonstrably a development process — see assertDevKeysAllowed.
  if (!isProduction) {
    assertDevKeysAllowed(env, [
      ringHasDevKey && "THETA_MASTER_KEYS (set your own: k1:$(openssl rand -base64 32))",
      env.DM_KEY_PROVIDER === "local" && dmLocalKek.equals(parseLocalKek(DEV_DM_LOCAL_KEK)) &&
        "DM_LOCAL_KEK (set your own: $(openssl rand -base64 32))",
      env.DM_KEY_PROVIDER === "openbao" && env.OPENBAO_AUTH === "token" &&
        "OPENBAO_AUTH=token (use kubernetes auth)",
    ].filter((v): v is string => typeof v === "string"));
  }

  /**
   * Fail at BOOT, not at the first photo somebody uploads. A half-configured
   * S3 driver is the failure mode where the site looks fine until a member
   * tries to post an image and gets an opaque 500.
   */
  if (env.UPLOADS_DRIVER === "s3") {
    const missing = (
      [
        ["UPLOADS_S3_BUCKET", env.UPLOADS_S3_BUCKET],
        ["UPLOADS_S3_ENDPOINT", env.UPLOADS_S3_ENDPOINT],
        ["UPLOADS_S3_ACCESS_KEY_ID", env.UPLOADS_S3_ACCESS_KEY_ID],
        ["UPLOADS_S3_SECRET_ACCESS_KEY", env.UPLOADS_S3_SECRET_ACCESS_KEY],
      ] as const
    )
      .filter(([, value]) => value.trim() === "")
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new Error(
        `UPLOADS_DRIVER=s3 requires: ${missing.join(", ")}`,
      );
    }
  }

  /** Same rule as the S3 guard, same reasoning (OSO-652). */
  if (env.VIDEO_HOST === "bunny") {
    const missing = (
      [
        ["BUNNY_LIBRARY_ID", env.BUNNY_LIBRARY_ID],
        ["BUNNY_STREAM_API_KEY", env.BUNNY_STREAM_API_KEY],
        ["BUNNY_READONLY_API_KEY", env.BUNNY_READONLY_API_KEY],
        ["BUNNY_CDN_HOST", env.BUNNY_CDN_HOST],
        ["BUNNY_TOKEN_KEY", env.BUNNY_TOKEN_KEY],
      ] as const
    )
      .filter(([, value]) => value.trim() === "")
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new Error(`VIDEO_HOST=bunny requires: ${missing.join(", ")}`);
    }
  }

  const trimmed = (value: string | undefined): string | null => {
    const v = value?.trim();
    return v ? v : null;
  };
  const livekitUrl = trimmed(env.THETA_LIVEKIT_URL);
  const livekitApiUrl = trimmed(env.THETA_LIVEKIT_API_URL);
  const livekitKey = trimmed(env.THETA_LIVEKIT_API_KEY);
  const livekitSecret = trimmed(env.THETA_LIVEKIT_API_SECRET);
  const apnsKeyId = trimmed(env.THETA_APNS_KEY_ID);
  const apnsTeamId = trimmed(env.THETA_APNS_TEAM_ID);
  const apnsKey = trimmed(env.THETA_APNS_KEY);
  const apnsTopic = trimmed(env.THETA_APNS_TOPIC);
  const apnsBundleIds = (env.THETA_APNS_BUNDLE_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  const iduraDomain = trimmed(env.IDURA_DOMAIN);
  const iduraClientId = trimmed(env.IDURA_CLIENT_ID);
  const iduraCprHmacSecret = trimmed(env.IDURA_CPR_HMAC_SECRET);

  const sentryDsn = trimmed(env.SENTRY_DSN);
  const linearApiKey = trimmed(env.THETA_LINEAR_API_KEY);
  const linearTeamId = trimmed(env.THETA_LINEAR_TEAM_ID);
  const syvApiKey = trimmed(env.THETA_SYV_API_KEY);
  const llmBaseUrl = trimmed(env.THETA_LLM_BASE_URL);
  const llmApiKey = trimmed(env.THETA_LLM_API_KEY);
  const llmModel = trimmed(env.THETA_LLM_MODEL);
  const llmFallbackModel = trimmed(env.THETA_LLM_FALLBACK_MODEL);
  const smtpHost = trimmed(env.SMTP_HOST);
  const smtp = smtpHost
    ? {
        host: smtpHost,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        requireTls: env.SMTP_REQUIRE_TLS,
        user: trimmed(env.SMTP_USER),
        password: trimmed(env.SMTP_PASSWORD),
      }
    : null;

  if (env.THETA_MAIL_TRANSPORT === "smtp" && !smtp) {
    throw new Error("THETA_MAIL_TRANSPORT=smtp but SMTP_HOST is not set");
  }

  /**
   * The same rule as the mail guard below, for the same reason: a push stack
   * that cannot sign fails silently. Checked whenever push is CONFIGURED at
   * all — with no VAPID public key nothing is ever signed and the value is
   * inert, so an unconfigured dev box is not asked to hold a valid one.
   */
  if (env.THETA_VAPID_PUBLIC_KEY.length > 0) {
    const problem = vapidSubjectProblem(env.THETA_VAPID_CONTACT);
    if (problem) {
      throw new Error(
        `THETA_VAPID_CONTACT is unusable (${problem}): web-push requires an ` +
          "https: or mailto: URL and refuses to sign without one, which " +
          "disables push entirely. Accepted forms: mailto:drift@theta.dk or " +
          "https://theta.dk/kontakt — not a bare email address, not http:, " +
          "not localhost. To run without push at all, leave " +
          "THETA_VAPID_PUBLIC_KEY empty and this is not checked. " +
          `Got: ${env.THETA_VAPID_CONTACT}`,
      );
    }
  }

  /**
   * THE GUARD THAT MAKES "MAIL IS WIRED" CHECKABLE.
   *
   * The whole reason this module was rewritten is that mail could be enabled
   * and silently go nowhere, with a log line nobody reads as the only sign.
   * In production, `THETA_EMAILS_ENABLED=1` with no transport that can deliver
   * is never what anybody meant, so it is a boot failure rather than a
   * discovery three weeks later that no member ever got a password reset.
   * `THETA_MAIL_TRANSPORT=log` is the explicit way to say you meant it.
   */
  if (isProduction && env.THETA_EMAILS_ENABLED && !smtp && env.THETA_MAIL_TRANSPORT !== "log" && env.THETA_MAIL_TRANSPORT !== "resend-api") {
    throw new Error(
      "THETA_EMAILS_ENABLED is on but no mail transport can deliver: set SMTP_HOST, " +
        "or set THETA_MAIL_TRANSPORT=log to accept that mail is only logged.",
    );
  }

  const mailAllowedDomains: ReadonlySet<string> = new Set(
    env.THETA_MAIL_ALLOWED_DOMAINS.split(",")
      .map((s) => s.trim().toLowerCase().replace(/^@/, ""))
      .filter(Boolean),
  );
  /**
   * Stage's database is a migrated copy of real members' addresses: mail on
   * there without an allowlist would mail them. Refused at boot, where the env
   * is read exactly as the server reads it, so a restart cannot get past it.
   */
  if (env.SENTRY_ENVIRONMENT.trim() === "stage" && env.THETA_EMAILS_ENABLED && mailAllowedDomains.size === 0) {
    throw new Error(
      "THETA_EMAILS_ENABLED is on for stage without THETA_MAIL_ALLOWED_DOMAINS: " +
        "stage holds real addresses. Set the allowlist (e.g. osogdata.dk) or turn mail off.",
    );
  }

  cached = {
    ...env,
    s3Fallbacks,
    isProduction,
    masterKeys,
    activeKeyId: env.THETA_ACTIVE_KEY_ID,
    dmLocalKek,
    cookieSecure: env.COOKIE_SECURE ?? isProduction,
    mailAllowedDomains,
    corsOrigins: env.CORS_ORIGINS.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    frontendUrl: env.FRONTEND_URL.trim().replace(/\/+$/, ""),
    pushEnabled: env.THETA_VAPID_PUBLIC_KEY.length > 0,
    rateLimitEnabled: env.RATE_LIMIT_ENABLED ?? env.NODE_ENV !== "test",
    uploadsPublicBase: trimmed(env.UPLOADS_PUBLIC_BASE_URL)?.replace(/\/+$/, "") ?? null,
    ownImageLegacyOrigins: env.OWN_IMAGE_LEGACY_ORIGINS.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    uploadsAuthorizedExtensions: new Set(
      env.UPLOADS_AUTHORIZED_EXTENSIONS.split("|")
        .map((s) => s.trim().toLowerCase().replace(/^\./, ""))
        .filter(Boolean),
    ),
    // Non-null whenever the keys are present, NOT gated on VIDEO_HOST: V14's
    // rollback flips VIDEO_HOST back to `local` while `host=bunny` rows keep
    // serving and the sweep keeps polling them — both need the keys.
    bunny:
      [env.BUNNY_LIBRARY_ID, env.BUNNY_STREAM_API_KEY, env.BUNNY_READONLY_API_KEY,
       env.BUNNY_CDN_HOST, env.BUNNY_TOKEN_KEY].every((v) => v.trim() !== "")
        ? {
            libraryId: env.BUNNY_LIBRARY_ID.trim(),
            streamApiKey: env.BUNNY_STREAM_API_KEY.trim(),
            readonlyApiKey: env.BUNNY_READONLY_API_KEY.trim(),
            cdnHost: env.BUNNY_CDN_HOST.trim(),
            tokenKey: env.BUNNY_TOKEN_KEY.trim(),
          }
        : null,
    smtp,
    livekit:
      livekitUrl && livekitApiUrl && livekitKey && livekitSecret
        ? { publicUrl: livekitUrl, apiUrl: livekitApiUrl, apiKey: livekitKey, apiSecret: livekitSecret }
        : null,
    apnsVoip:
      apnsKeyId && apnsTeamId && apnsKey && apnsTopic
        ? {
            keyId: apnsKeyId,
            teamId: apnsTeamId,
            key: apnsKey,
            topic: apnsTopic,
            url: trimmed(env.THETA_APNS_URL) ?? "https://api.push.apple.com",
            bundleIds: apnsBundleIds.length > 0 ? apnsBundleIds : null,
          }
        : null,
    mitid:
      iduraDomain && iduraClientId && iduraCprHmacSecret
        ? {
            domain: iduraDomain,
            clientId: iduraClientId,
            cprHmacSecret: iduraCprHmacSecret,
          }
        : null,
    verificationRequired: danishDateFrom(
      "THETA_VERIFICATION_REQUIRED_FROM",
      trimmed(env.THETA_VERIFICATION_REQUIRED_FROM),
    ),
    twoStepFrom: danishDateFrom("THETA_TWO_STEP_FROM", trimmed(env.THETA_TWO_STEP_FROM)),
    passkeys: trimmed(env.THETA_PASSKEYS) === "1",
    latestApp: { ios: trimmed(env.THETA_LATEST_APP_IOS), android: trimmed(env.THETA_LATEST_APP_ANDROID) },
    verificationCprHmacSecret: trimmed(env.THETA_VERIFICATION_CPR_HMAC_SECRET),
    // Both, or neither: see the note on THETA_LINEAR_API_KEY.
    linear:
      linearApiKey && linearTeamId
        ? {
            apiKey: linearApiKey,
            teamId: linearTeamId,
            projectId: trimmed(env.THETA_LINEAR_PROJECT_ID) ?? null,
          }
        : null,
    transcription: syvApiKey
      ? {
          // A blank value set in a manifest must not beat the default: an
          // empty base URL would fail every request at fetch().
          baseUrl: (trimmed(env.THETA_SYV_API_URL) ?? SYV_API_URL).replace(/\/+$/, ""),
          apiKey: syvApiKey,
          model: trimmed(env.THETA_TRANSCRIPTION_MODEL) ?? TRANSCRIPTION_MODEL,
          // Blank IS meaningful here: it turns the hints off.
          vocab: env.THETA_TRANSCRIPTION_VOCAB.trim(),
        }
      : null,
    sentry: sentryDsn
      ? { dsn: sentryDsn, environment: trimmed(env.SENTRY_ENVIRONMENT) ?? env.NODE_ENV }
      : null,
    // All three, or none: see the note on THETA_LLM_BASE_URL.
    llm:
      llmBaseUrl && llmApiKey && llmModel
        ? {
            baseUrl: llmBaseUrl.replace(/\/+$/, ""),
            apiKey: llmApiKey,
            model: llmModel,
            // Only when it is actually a DIFFERENT model; the same name twice
            // would just spend a second round trip losing the same way.
            fallbackModel:
              llmFallbackModel && llmFallbackModel !== llmModel ? llmFallbackModel : null,
            timeoutMs: env.THETA_LLM_TIMEOUT_MS,
          }
        : null,
    botReplyRateLimitPerHour: env.THETA_BOT_REPLY_RATE_LIMIT_PER_HOUR,
  };
  return cached;
}

/** Test helper: forget the parsed config so the next call re-reads the env. */
export function resetConfig(): void {
  cached = null;
}
