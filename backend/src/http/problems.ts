import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from "fastify-type-provider-zod";
import { z } from "zod";
import {
  ApiError,
  isPolicyRefusal,
  type ErrorCode as LegacyErrorCode,
} from "./errors.ts";
import { DmKeysUnavailableError } from "../crypto/dm/errors.ts";
import { HeldBackError } from "../data/identity-verification.ts";
import { t } from "../lib/i18n.ts";
import problemMessages from "../messages/problems.ts";
import { checkViolationConstraint } from "../lib/pg-errors.ts";
import { entityId } from "../schemas/common.ts";
import { reportError } from "../sentry.ts";

/**
 * The /api/v1 error vocabulary, in one place.
 *
 * Spec §1.1 / D5: every failure is a non-2xx with exactly this body —
 *
 *     {
 *       "error": { "code": "membershipRequired",
 *                  "message": "Du skal være medlem af gruppen …",
 *                  "fields": [ { "path": "attachments.1.uploadId",
 *                                "code": "notOwned",
 *                                "message": "Filen tilhører en anden bruger." } ] },
 *       "meta":  { "requestId": "req_…" }
 *     }
 *
 * `code` is the CONTRACT and the thing a client switches on. `message` is
 * human, in the request's language (Danish by default), and never switched on (§1.13). `fields` is present only when
 * the failure is per-field.
 *
 * This is not `src/http/errors.ts`, and both are live. `errors.ts` is the
 * `/theta/*` shape (`{error, errors, error_code}`, snake_case codes, "not
 * signed in" answered as 403 because two frontend pages read it that way), and
 * it stays as it is until §4.1 Step 4 deletes those routes. The two are bridged
 * in ONE direction only: `toProblem()` below translates a thrown legacy
 * `ApiError` — which shared code like `request.requireUser()` still throws —
 * into a problem. Nothing translates the other way.
 *
 * OPEN ENUM, WITH TEETH (D15). A client must tolerate a code it has never seen,
 * so `code` is documented as an open enum and the generated client widens it to
 * `ProblemCode | (string & {})`. On the SERVER side it is closed on purpose:
 * `PROBLEM_CODES` below is the only list, the response schema validates against
 * it, and a code that is not here fails serialization in the tests rather than
 * reaching a client that has no branch for it. One place, as §3.1 says.
 */

/**
 * Every code the service can emit, with the status it means. Its default
 * sentence, in each language, is in src/messages/problems.ts. The status is a DEFAULT — a call site may raise
 * a `notFound` at 404 or a `forbidden` at 403 but never invent a code — and
 * the message is a fallback the call site may replace with something specific.
 *
 * The 404 rule (D7) is why `notFound` and `forbidden` read the way they do: a
 * denied READ is a 404 whose body is byte-identical to a genuinely missing
 * resource, so `notFound`'s message must never hint that something exists.
 */
const CATALOGUE = {
  // 400: the request is malformed.
  badRequest: 400,
  /** §1.4: a mistyped filter must not silently mean "no filter". */
  unknownParameter: 400,
  /** §1.3: a cursor presented against a different sort or filter set. */
  cursorMismatch: 400,
  /** §1.4: a listing that is never a screen without a scope. */
  scopeRequired: 400,
  /** §1.7: a PATCH that names a server-owned field. */
  readOnlyField: 400,

  // 401 / 403.
  /** D7: not signed in. `WWW-Authenticate: Bearer`, never `Basic`. */
  unauthenticated: 401,
  /** Signed in, known to exist, not permitted. Reads use `notFound` instead. */
  forbidden: 403,
  membershipRequired: 403,
  /**
   * OSO-1452 (D9): a members-only sub-group, and the caller is not a member
   * of its parent. Raised by the invite-link join and sign-up, invitations,
   * and an admin trying to make a group members-only of a parent they are
   * not in; also the mapping of the database guard
   * (`memberships_parent_required`).
   */
  parentMembershipRequired: 403,
  /**
   * An invite-only event, and the caller is not on its list: an RSVP goes
   * through the organisers (`PUT /events/{id}/attendance-request`) instead.
   * Its own code so a client can turn the refusal into that button.
   */
  approvalRequired: 403,
  /**
   * Contracts §6: the group has a `require` rule over an external
   * verification the caller does not hold (or whose claims do not match).
   * The body's `provider` names where to get it, so a client can offer the
   * provider's own buttons rather than a dead end.
   */
  verificationRequired: 403,
  /**
   * Contracts §4: an app asked to post AS a person who has not consented to
   * it, or who is not an active member of the group. The app may post as
   * itself instead.
   */
  /**
   * OSO-1577: verification is mandatory and the caller is not verified
   * (MitID, "Verificeret af Theta"). Every write but the declared few answers
   * this (`defineRoute`'s `unverified`); a client opens its verification
   * sheet on it. NOT `verificationRequired`, which is a GROUP's rule over an
   * external provider.
   */
  identityVerificationRequired: 403,
  /**
   * OSO-1577: the same refusal for a JOIN, which was REMEMBERED: the caller
   * becomes a member (or an applicant) once verified, without asking again.
   */
  joinHeld: 403,
  /** OSO-1577: the same for a group asked for on the launch page: created once verified. */
  groupCreationHeld: 403,
  userNotEligible: 403,
  invalidCredentials: 401,
  /**
   * FIELD-LEVEL ONLY, under `invalidCredentials` (2026-12-08): why open
   * sign-up's code was refused (`fields: [{ path: "code", code }]`,
   * routes/v1/signup-requests.ts), so the page can say what to do. Read from
   * the key's own requests and the address's daily count alone, never from
   * accounts or other keys. A client that knows none of them still has the 401.
   */
  signupCodeWrong: 401,
  signupCodeExpired: 401,
  signupCodeTooManyTries: 401,
  /** D6: cookie-authenticated mutation with no `X-Theta-Client` / bad Origin. */
  clientHeaderRequired: 403,
  /**
   * OSO-2223 (D4): the session belongs to an account with two-step and has
   * not passed it. Every route but the two-step ones answers this
   * (`src/auth/plugin.ts`); a client shows its two-step screen.
   */
  twoStepRequired: 403,
  /**
   * OSO-2223 (D6): the act needs a second factor within 15 minutes (step-up).
   * The client asks for one (`POST /two-step/verify`), then sends the request
   * again.
   */
  twoStepStepUpRequired: 403,
  /**
   * OSO-2223 (D13): an installed app too old for two-step tried to sign into
   * an account that has it. No session was made; the message says to update.
   */
  appUpdateRequired: 403,

  // 404 / 409 / 410 / 412.
  notFound: 404,
  conflict: 409,
  alreadyMember: 409,
  lastAdmin: 409,
  /**
   * OSO-1452 (D5): `PATCH /groups/{ref}` would make a sub-group members-only
   * and that removes people. Nothing was written; read
   * `GET /groups/{ref}/audience-preview`, then send `confirmRemovals: true`.
   */
  audienceChangeRemovesMembers: 409,
  shortcodeTaken: 409,
  eventAtCapacity: 409,
  /**
   * OSO-1655 (experiment `calls`): the conversation already has a live call
   * (`calls_one_live_per_conversation`). The client joins that one instead:
   * the body's `callId` names it.
   */
  callInProgress: 409,
  /** OSO-1655: the caller is already in another live call (spec §5.2 step 2). */
  alreadyInCall: 409,
  /** OSO-1655: another of the person's devices answered first. */
  callAlreadyAnswered: 409,
  /** OSO-1655: the call has as many people as it can hold (`CALL_MAX_PARTICIPANTS`). */
  callFull: 409,
  idempotencyKeyReused: 409,
  /**
   * Another request is already creating this feedback's Linear issue — the
   * answer "one issue per feedback" owes the LOSER of a race. A distinct code
   * rather than the generic `conflict` because it is the only 409 on this
   * surface that is RETRYABLE WITHOUT CHANGING ANYTHING: the same request, sent
   * again in a moment, succeeds and returns the issue the winner created.
   * `message` is never switched on (§1.13), so a client that wants to retry
   * rather than show a red toast can only tell from the code.
   *
   * It covers both shapes of the condition — a concurrent tap under a DIFFERENT
   * key (what a double-click sends, since the generated client mints a key per
   * POST), and a repeat under the SAME key while the first is still talking to
   * Linear.
   */
  linearIssueInFlight: 409,
  cprAlreadyBound: 409,
  /**
   * Contracts §4.2: a connected app answered a card button with a refusal
   * (its own 4xx and its own sentence, e.g. "Allerede godkendt af …"). The
   * status is the app's when it is one this surface declares (400, 403, 404,
   * 409, 422), else 409; the card is left as it was.
   */
  appRefused: 409,
  gone: 410,
  /** OSO-1655: the call is over; it never comes back. */
  callEnded: 410,
  versionMismatch: 412,

  // 413 / 415.
  payloadTooLarge: 413,
  unsupportedMediaType: 415,

  // 422: schema-valid, semantically refused.
  validationFailed: 422,
  /** OSO-1375: the tree would be deeper than `maxGroupDepth` (`GET /meta`). */
  groupTooDeep: 422,
  /** OSO-1361: a group cannot be placed under itself or its own sub-group. */
  groupCycle: 422,
  bodyEmpty: 422,
  attachmentNotOwned: 422,
  anonymousNotAllowed: 422,
  /** A pin (group or event) outside Denmark; field `point`. */
  pinOutsideDenmark: 422,
  /** Field-level only: this id exists but is not yours. */
  notOwned: 422,
  /**
   * The operation is built; this deployment has no credentials for it. 422 and
   * deliberately NOT 501: `notImplemented` is a statement about the CONTRACT —
   * nobody wrote the code — and is the same answer on every host forever. This
   * is a statement about ONE ENVIRONMENT, and a staff user reading it needs to
   * hear "ask an operator to configure it", not "this feature does not exist".
   */
  integrationNotConfigured: 422,
  /** The submission carries no voice memo, so there is nothing to transcribe. */
  nothingToTranscribe: 422,
  /** There is no address to answer: the submitter's account carries none. */
  noRecipientAddress: 422,
  /**
   * The mail kill switch is off. Said HERE, at the point the admin can still
   * do something about it, rather than leaving the message to be composed,
   * queued and silently dropped by `deliverEmail`.
   */
  emailDisabled: 422,

  // 502: a named upstream gave way.
  /**
   * Four of these rather than one `badGateway`, because
   * `POST /admin/feedbacks/{id}/transcribe` reaches THREE upstreams in a row —
   * the upload store, ffmpeg, and the transcription service — and one opaque
   * 502 for all three is not an answer a staff user can act on. "The audio is
   * missing" is a data problem, "ffmpeg is not installed" is a deploy problem,
   * and "syv.ai is down" is somebody else's outage. `message` is Danish and
   * is never switched on (§1.13), so the CODE is the only place that
   * distinction can live.
   *
   * None of these is a `notFound`: the resource exists and the caller is
   * entitled to it. The failure is downstream of the decision, which is
   * exactly what 502 is for.
   */
  linearUnavailable: 502,
  /** The upload store did not hand back the bytes the row points at. */
  mediaUnreadable: 502,
  /** ffmpeg — missing, or it refused the audio. See modules/feedback/audio.ts. */
  audioTranscodeFailed: 502,
  /** The transcription service refused or could not be reached. */
  transcriptionUnavailable: 502,
  /**
   * Bunny Stream refused the video-create call (OSO-645 V15). The member is
   * still looking at the composer, so this is the "upload failed, try again"
   * path — not a lost post. The bytes never left their device.
   */
  videoHostUnavailable: 502,
  /**
   * Contracts §4.2: a connected app did not answer a card button — a timeout
   * (5 s), a 5xx, or an answer that is not a valid card. The message names
   * the app ("Vores DN svarede ikke. Prøv igen.").
   */
  appUnavailable: 502,

  // 503: something this operation cannot run without is down.
  /**
   * DM ENCRYPTION (theta-internal/plans/superpowers/specs/2026-09-25-dm-encryption-design.md
   * §5): the conversation keys cannot be had — OpenBao unreachable and the
   * 5-minute key cache run dry. Reads AND sends refuse; there is never a
   * plaintext fallback. Nothing outside direct messages raises it.
   */
  dmUnavailable: 503,
  /**
   * A SEARCH THAT HIT ITS 30-SECOND CEILING (OSO-1117). The answer is not
   * "nothing matched" — it is unknown — so it must not read as an empty list.
   * Not retried by the clients: the same search would take as long again.
   */
  searchTimedOut: 503,
  /**
   * ADDRESS SEARCH (OSO-1342): no Dataforsyningen token is configured, or
   * Bifrost answered non-2xx, failed or did not answer within 5 s. The answer
   * is unknown, not "no addresses"; the pin picker offers the area instead.
   */
  placesUnavailable: 503,

  // The rest.
  rateLimited: 429,
  internalError: 500,
  notImplemented: 501,
} as const satisfies Record<string, number>;

export type ProblemCode = keyof typeof CATALOGUE;

/** The default sentence for `code`, in the current locale. */
function defaultMessage(code: ProblemCode): string {
  return t(problemMessages)[code];
}

/**
 * The list the response schema validates against, and the list the OpenAPI
 * document publishes. Derived from the catalogue so the two cannot drift.
 */
export const PROBLEM_CODES = Object.keys(CATALOGUE) as [
  ProblemCode,
  ...ProblemCode[],
];

/** The status a code means when the call site does not override it. */
export function statusForProblem(code: ProblemCode): number {
  return CATALOGUE[code];
}

/** `verificationRequired`'s pointer to the verification provider (contracts §6). */
export interface ProblemProvider {
  slug: string;
  name: string;
  verifyLabel: string;
  signupLabel: string | null;
}

/**
 * `cprAlreadyBound`'s offer (OSO-1606): the MitID verifies another account,
 * and the person who just proved it may move the verification here. See
 * src/modules/auth/mitid-takeover.ts.
 */
export interface ProblemTakeover {
  maskedEmail: string;
  token: string;
}

/** One bad field. `path` is dotted and camelCase, e.g. `attachments.1.uploadId`. */
export interface ProblemField {
  path: string;
  code: ProblemCode;
  message: string;
}

/**
 * The one thing an /api/v1 route throws. Everything else that reaches the
 * error handler — a legacy `ApiError`, a Zod failure, a bug — is converted
 * into one of these, so there is exactly one body shape below 2xx.
 */
export class Problem extends Error {
  readonly code: ProblemCode;
  readonly statusCode: number;
  readonly fields: ProblemField[] | undefined;
  readonly retryAfter: number | undefined;
  readonly provider: ProblemProvider | undefined;
  readonly takeover: ProblemTakeover | undefined;
  /** `callInProgress` only (OSO-1655): the conversation's live call. */
  readonly callId: number | undefined;
  /** An expected refusal the operator already knows about: answered, but not logged or reported as a fault. */
  readonly expected: boolean;

  constructor(
    code: ProblemCode,
    options: {
      message?: string;
      status?: number;
      fields?: ProblemField[];
      retryAfter?: number;
      provider?: ProblemProvider;
      takeover?: ProblemTakeover;
      callId?: number;
      expected?: boolean;
      /** What went wrong underneath, for the log and Sentry only: never sent to the client. */
      cause?: unknown;
    } = {},
  ) {
    super(options.message ?? defaultMessage(code), options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "Problem";
    this.code = code;
    this.statusCode = options.status ?? statusForProblem(code);
    this.fields = options.fields;
    this.retryAfter = options.retryAfter;
    this.provider = options.provider;
    this.takeover = options.takeover;
    this.callId = options.callId;
    this.expected = options.expected ?? false;
  }
}

/** `throw problem("membershipRequired")`, optionally with a better sentence. */
export function problem(
  code: ProblemCode,
  options?: ConstructorParameters<typeof Problem>[1],
): Problem {
  return new Problem(code, options);
}

/**
 * The wire shape, declared as Zod so it is a real `components/schemas/Error` in
 * the OpenAPI document and a real type in the generated client — the client's
 * `ThetaError` is built from THIS, not from a hand-written mirror of it.
 */
export const ProblemFieldSchema = z
  .object({
    /** Dotted path into the request body, camelCase: `attachments.1.uploadId`. */
    path: z.string(),
    code: z.enum(PROBLEM_CODES),
    message: z.string(),
  })
  .meta({ id: "ErrorField" });

export const ProblemBodySchema = z
  .object({
    code: z.enum(PROBLEM_CODES).meta({
      // D15. The server may add a value in any deploy; a client that
      // switches on it needs a default branch. The generated client widens
      // this to `ProblemCode | (string & {})` for exactly that reason.
      "x-theta-open-enum": true,
    }),
    /** Human, in the request's language (Danish by default), never switched on (§1.13). */
    message: z.string(),
    fields: z.array(ProblemFieldSchema).nullable(),
    /** Seconds. Set on 429 only; mirrors the `Retry-After` header (D19). */
    retryAfter: z.number().int().nullable(),
    /**
     * `verificationRequired` only (contracts §6): the provider whose
     * verification the group requires, with its own button labels. ABSENT
     * on every other problem, rather than `null`, so the error shape every
     * client already parses is unchanged.
     */
    provider: z
      .object({
        slug: z.string(),
        name: z.string(),
        verifyLabel: z.string(),
        signupLabel: z.string().nullable(),
      })
      .meta({ id: "ErrorProvider" })
      .optional(),
    /**
     * `cprAlreadyBound` from the MitID routes only (OSO-1606), and only when
     * the verification may be moved: a masked address of the account that
     * holds it, and the token `POST /me/identity-verification/takeover`
     * redeems. ABSENT otherwise, as `provider` is.
     */
    takeover: z
      .object({ maskedEmail: z.string(), token: z.string() })
      .meta({ id: "ErrorTakeover" })
      .optional(),
    /**
     * `callInProgress` only (OSO-1655, experiment `calls`): the live call the
     * conversation already has, so the client can join it instead. ABSENT
     * otherwise, as `provider` is.
     */
    callId: entityId("call").optional(),
  })
  .meta({ id: "ErrorDetail" });

/**
 * Translation of a legacy `/theta/*` `ApiError` into a problem.
 *
 * It exists because the shared plumbing every route inherits —
 * `request.requireUser()`, the repositories, `src/auth/*` — throws `ApiError`
 * and will keep doing so until `/theta/*` is deleted. Rewriting all of it now
 * would mean touching the live surface to build the new one.
 *
 * One mapping is not a rename, and is the point: legacy `not_signed_in` is a
 * 403 (errors.ts documents the two frontend pages that depend on it); here it
 * becomes **401 `unauthenticated`**, which is what D7 and §1.6 require. That
 * divergence is why the two surfaces get two error handlers instead of one.
 */
const LEGACY_TO_PROBLEM: Record<LegacyErrorCode, ProblemCode> = {
  bad_request: "badRequest",
  not_signed_in: "unauthenticated",
  invalid_credentials: "invalidCredentials",
  forbidden: "forbidden",
  bad_csrf: "clientHeaderRequired",
  not_found: "notFound",
  conflict: "conflict",
  unprocessable: "validationFailed",
  rate_limited: "rateLimited",
  internal_error: "internalError",
  /**
   * Deliberately NOT a new catalogue entry. `bad_gateway` is thrown only by
   * the legacy admin feedback routes, which never reach this converter — the
   * legacy handler answers them directly with 502. Adding `badGateway` to the
   * catalogue would publish it in `openapi.json` as a problem an /api/v1
   * client might receive, which no route can produce. If a v1 route ever does
   * need to say "an upstream failed", add the code THEN, with the route.
   */
  bad_gateway: "internalError",
  not_implemented: "notImplemented",
};

export function fromApiError(err: ApiError): Problem {
  const code = LEGACY_TO_PROBLEM[err.code];
  // Spec D19 and §1's status table put the retry hint IN THE BODY, and the
  // envelope has a `retryAfter` field for it. The limiter's refusal arrives here
  // as an ApiError carrying the seconds (installRateLimit attaches them), and
  // without this it was dropped: the header said `retry-after: 60` while the
  // body said `"retryAfter": null`, leaving the documented field permanently
  // empty for any client reading the contract instead of the headers.
  const retryAfter = readRetryAfterSeconds(err);
  return new Problem(code, {
    message: err.messages.join(" "),
    // The legacy status is DROPPED in favour of the code's own, because the
    // two disagree on purpose (403 not_signed_in -> 401 unauthenticated) and
    // the new contract is the one this surface answers to.
    status: statusForProblem(code),
    ...(retryAfter == null ? {} : { retryAfter }),
  });
}

/**
 * The seconds a 429 wants the caller to wait, if the error carries them.
 *
 * `installRateLimit` attaches `retryAfterSeconds` to the refusal it builds.
 * @fastify/rate-limit also sets a `Retry-After` header, but a header is not the
 * contract on this surface and the error object is what reaches these mappers.
 */
function readRetryAfterSeconds(e: unknown): number | undefined {
  const n = (e as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return typeof n === "number" && Number.isFinite(n) && n >= 0
    ? Math.ceil(n)
    : undefined;
}

/**
 * One failed field, normalised.
 *
 * There are two sources and they do NOT agree on shape: a `ZodError` thrown by
 * hand carries `{path, code, message}` issues, while the type provider's
 * request validation flattens each issue into Fastify's AJV-ish
 * `{keyword, instancePath, message, params}` before the error handler ever
 * sees it. Normalising here means the mapping below is written once against
 * one shape, rather than twice against two that will drift.
 */
interface FieldIssue {
  /** Dotted, camelCase. Empty string for an issue on the root. */
  path: string;
  /** The Zod issue code, e.g. `unrecognized_keys`, `invalid_type`. */
  code: string;
  message: string;
  /** For `unrecognized_keys`: the offending keys, which name the parameter. */
  keys: string[];
}

function issuesFromZod(issues: readonly z.core.$ZodIssue[]): FieldIssue[] {
  return issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    code: issue.code,
    message: issue.message,
    keys: (issue as { keys?: string[] }).keys ?? [],
  }));
}

function issuesFromFastify(
  validation: readonly {
    keyword?: string;
    instancePath?: string;
    message?: string;
    params?: Record<string, unknown>;
  }[],
): FieldIssue[] {
  return validation.map((entry) => ({
    path: (entry.instancePath ?? "")
      .replace(/^\//, "")
      .split("/")
      .filter(Boolean)
      .join("."),
    code: entry.keyword ?? "invalid",
    message: entry.message ?? t(problemMessages).invalidValue,
    keys: (entry.params?.keys as string[] | undefined) ?? [],
  }));
}

/**
 * A validation failure -> a problem with per-field detail.
 *
 * Two kinds are singled out because the contract names them:
 *   - `unrecognized_keys` on the QUERYSTRING is §1.4's `400 unknownParameter`
 *     ("silently ignoring ?statuss=pending on a member list is how a
 *     moderation queue shows every member"), and the message NAMES the
 *     parameter, because a 400 that does not say which one is a 400 nobody can
 *     act on;
 *   - everything on a body is `422 validationFailed`, which is what
 *     "schema-valid or not" means in the status table.
 * A malformed PATH parameter is `400 badRequest` — a wrong id type is
 * malformed, not semantically rejected.
 */
function fromIssues(
  issues: FieldIssue[],
  where: "params" | "querystring" | "body" | "headers" | "response",
): Problem {
  const fields: ProblemField[] = issues.map((issue) => ({
    path: issue.path,
    code:
      issue.code === "unrecognized_keys"
        ? "unknownParameter"
        : "validationFailed",
    message: issue.message,
  }));

  const unknownKey = issues.find((i) => i.code === "unrecognized_keys");
  if (where === "querystring" && unknownKey) {
    return new Problem("unknownParameter", {
      message:
        unknownKey.keys.length > 0
          ? t(problemMessages).unknownParameterNamed(unknownKey.keys.join(", "))
          : defaultMessage("unknownParameter"),
      fields,
    });
  }

  if (where === "params" || where === "querystring" || where === "headers") {
    return new Problem("badRequest", { fields });
  }

  return new Problem("validationFailed", { fields });
}

/** A hand-thrown `ZodError` (a repository or a helper parsing by hand). */
export function fromZodError(err: z.ZodError): Problem {
  return fromIssues(issuesFromZod(err.issues), "body");
}

/**
 * Anything at all -> a problem. The single funnel the /api/v1 error handler
 * uses, so a route that throws a string, a driver error or a Fastify 4xx still
 * produces the one shape.
 */
export function toProblem(err: unknown): Problem {
  if (err instanceof Problem) return err;
  if (err instanceof ApiError) return fromApiError(err);
  if (err instanceof DmKeysUnavailableError) return new Problem("dmUnavailable");
  // OSO-1577: the membership writers' backstop (src/data/identity-verification.ts).
  if (err instanceof HeldBackError) return new Problem("identityVerificationRequired");

  // Request validation, from the Zod type provider. `err.validation` carries
  // the issues; `err.validationContext` says which part of the request failed.
  if (hasZodFastifySchemaValidationErrors(err)) {
    const context = err.validationContext as
      "params" | "querystring" | "body" | "headers" | undefined;
    return fromIssues(issuesFromFastify(err.validation), context ?? "body");
  }

  // A RESPONSE that does not match its own schema is OUR bug, always a 500,
  // and must never leak the offending payload — the whole point of the
  // serializer rule (§3.2) is that a column the contract does not have cannot
  // reach a client, including through an error body.
  if (isResponseSerializationError(err)) {
    return new Problem("internalError");
  }

  if (err instanceof z.ZodError) {
    return fromZodError(err);
  }

  /**
   * SQLSTATE 42501 — a row-level-security refusal, or an explicit
   * `RAISE ... ERRCODE = '42501'` from one of the `app_assert_*_admin()`
   * functions. It is a PERMISSION ANSWER and must not surface as a 500; see the
   * note over `isPolicyRefusal` in src/http/errors.ts for why 403 is right here
   * and why it is not an enumeration oracle (a READ denied by RLS returns zero
   * rows and never raises, so everything reaching this line is a write or an
   * assertion the route already decided to make against a resolved target).
   *
   * `new Problem("forbidden")` takes its message from the catalogue, so the
   * Postgres text — which names the table and usually the policy — is dropped
   * rather than forwarded. The handler below logs the original with its stack.
   */
  if (isPolicyRefusal(err)) return new Problem("forbidden");

  /**
   * SQLSTATE 23514 — a CHECK violation, or one of the tree and members-only
   * guards that raise as one (drizzle/0135). Schema-valid and refused, so 422
   * (D7: never the 500 the depth trigger used to be), with the guard named
   * where it has a code of its own. The Postgres text is never forwarded.
   */
  const constraint = checkViolationConstraint(err);
  if (constraint !== undefined) return fromCheckViolation(constraint);

  const raw = err as {
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
  };
  const status = typeof raw.statusCode === "number" ? raw.statusCode : 500;

  if (status === 413) return new Problem("payloadTooLarge");
  if (status === 415) return new Problem("unsupportedMediaType");
  // A 429 that did NOT come through ApiError (nothing produces one today) still
  // gets its retry hint if the error carries one.
  if (status === 429) {
    const seconds = readRetryAfterSeconds(err);
    return new Problem(
      "rateLimited",
      seconds == null ? {} : { retryAfter: seconds },
    );
  }
  if (status >= 400 && status < 500) {
    return new Problem("badRequest", {
      status,
      ...(typeof raw.message === "string" && raw.message
        ? { message: raw.message }
        : {}),
    });
  }

  return new Problem("internalError");
}

/** A named CHECK violation -> its problem. Exported for the unit test. */
export function fromCheckViolation(constraint: string | null): Problem {
  switch (constraint) {
    case "groups_max_depth":
      return new Problem("groupTooDeep", {
        fields: [{ path: "parentGroupId", code: "groupTooDeep", message: defaultMessage("groupTooDeep") }],
      });
    case "groups_no_cycle":
      return new Problem("groupCycle", {
        fields: [{ path: "parentGroupId", code: "groupCycle", message: defaultMessage("groupCycle") }],
      });
    case "memberships_parent_required":
      return new Problem("parentMembershipRequired");
    case "groups_parent_live":
      return new Problem("validationFailed", {
        fields: [{ path: "parentGroupId", code: "notFound", message: defaultMessage("notFound") }],
      });
    default:
      return new Problem("validationFailed");
  }
}

/** A client that hung up: a reset socket, a stream closed early, an aborted request. */
function isClientAbort(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  if (e?.code === "ECONNRESET" || e?.code === "ERR_STREAM_PREMATURE_CLOSE") return true;
  const message = typeof e?.message === "string" ? e.message.toLowerCase() : "";
  return message.includes("premature close") || message === "aborted";
}

/**
 * Installs the /api/v1 error and not-found handlers on a Fastify SCOPE.
 *
 * Called from inside the `/api/v1` plugin, never on the root: Fastify resolves
 * an error handler from the innermost scope outward, so this one answers for
 * the new surface while `/theta/*` keeps the handler in `errors.ts`. Two
 * surfaces, two shapes, no flag day.
 */
export function installProblemHandler(scope: FastifyInstance): void {
  const body = (
    request: FastifyRequest,
    p: Problem,
  ): Record<string, unknown> => ({
    error: {
      code: p.code,
      message: p.message,
      fields: p.fields ?? null,
      retryAfter: p.retryAfter ?? null,
      ...(p.provider ? { provider: p.provider } : {}),
      ...(p.takeover ? { takeover: p.takeover } : {}),
      ...(p.callId != null ? { callId: p.callId } : {}),
    },
    meta: { requestId: String(request.id) },
  });

  scope.setNotFoundHandler((request, reply) => {
    // An unrouted path under /api/v1 is a 404 in the same shape as a denied
    // read, which is the point of D7: a client cannot tell them apart.
    const p = new Problem("notFound");
    return reply.code(p.statusCode).send(body(request, p));
  });

  scope.setErrorHandler((error, request, reply) => {
    /**
     * A RESPONSE THAT HAS ALREADY STARTED CANNOT BE REPLACED WITH A PROBLEM
     * DOCUMENT, AND TRYING KILLS THE PROCESS.
     *
     * Observed on stage: a client aborted `GET /api/v1/media/:id/:rendition`
     * mid-stream, the byte route's own guard threw, and this handler answered
     * by sending a JSON object onto a reply whose content type was already
     * `image/*` and whose headers were already on the wire. Fastify raised
     * FST_ERR_REP_INVALID_PAYLOAD_TYPE, this handler ran again on THAT, and the
     * resulting ERR_HTTP_HEADERS_SENT escaped `writeHead` as an uncaught
     * exception — so one aborted image download took the whole backend down and
     * systemd restarted it. `NRestarts=11` over one afternoon of e2e runs.
     *
     * Once the head is sent the only honest signal left is an incomplete body,
     * which is exactly what destroying the socket produces: the client sees a
     * truncated response rather than an image with JSON stapled to the end.
     * The error is still logged — that is the half that matters here.
     */
    if (reply.raw.headersSent || reply.sent) {
      request.log.error(
        { err: error },
        "error raised after the response had already begun; destroying the connection",
      );
      // A client hanging up mid-download is the usual cause and not our fault:
      // logged, never reported, so it cannot drown the OSO-650 alerts.
      if (!isClientAbort(error)) {
        reportError(error, { requestId: request.id, where: "api-v1-after-response" });
      }
      reply.raw.destroy();
      return reply;
    }

    let p = toProblem(error);

    // Belt and braces for the 429 retry hint (spec D19, §1's status table).
    // The primary path is `fromApiError`, which reads `retryAfterSeconds` off
    // the refusal `installRateLimit` builds; @fastify/rate-limit throws that
    // object verbatim, so it normally arrives intact. This reads the
    // `Retry-After` header back as a fallback, so a future limiter that builds
    // its own error still fills the documented field instead of publishing
    // `"retryAfter": null` next to a correct header.
    if (p.statusCode === 429 && p.retryAfter == null) {
      const header = reply.getHeader("retry-after");
      const seconds = Number(Array.isArray(header) ? header[0] : header);
      if (Number.isFinite(seconds) && seconds >= 0) {
        p = new Problem(p.code, {
          message: p.message,
          status: p.statusCode,
          ...(p.fields ? { fields: p.fields } : {}),
          retryAfter: Math.ceil(seconds),
        });
      }
    }

    // 5xx is ours and gets logged with the stack; 501 is a route nobody has
    // written yet and is not a fault (same rule as errors.ts). Logged AND
    // reported: Loki alone is where nobody looks until a member complains.
    if (p.statusCode >= 500 && p.statusCode !== 501 && !p.expected) {
      request.log.error({ err: error }, "api/v1 error");
      reportError(error, { requestId: request.id, where: "api-v1" });
    }

    // A 42501 answers 403 rather than 500, but it is still a BUG: the route
    // gate said yes and the database said no. Nothing else would ever say so,
    // because a 403 is not logged.
    if (isPolicyRefusal(error)) {
      request.log.error(
        { err: error },
        "database policy refused what the route gate allowed (SQLSTATE 42501)",
      );
      reportError(error, { requestId: request.id, where: "api-v1-rls-refusal" });
    }

    if (p.statusCode === 401) {
      // §1.6: `Bearer`, never `Basic` — a `Basic` challenge makes the browser
      // pop its own login dialog over the app.
      void reply.header("WWW-Authenticate", "Bearer");
    }
    if (p.retryAfter != null) {
      void reply.header("Retry-After", String(p.retryAfter));
    }

    return reply.code(p.statusCode).send(body(request, p));
  });
}
