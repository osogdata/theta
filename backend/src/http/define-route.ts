import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  HTTPMethods,
} from "fastify";
import { z } from "zod";
import { recordPollResponse } from "../lib/load-signals.ts";
import { jitterPollAfterMs, pollFloorMs } from "./adaptive-poll-floor.ts";
import { parkedMs } from "./request-metrics.ts";
import {
  envelope,
  ErrorSchema,
  finishEnvelope,
  isEnveloped,
  pageEnvelope,
  pollablePageEnvelope,
  type Enveloped,
} from "./envelope.ts";
import { enforceGroupScope } from "./group-scope.ts";
import { groupsRepo, organisationVouchesRepo } from "../data/index.ts";
import type { ScopeSubject } from "../data/organisation-vouches.ts";
import { parseGroupRef } from "../modules/groups/ref.ts";
import { verificationPolicy } from "../modules/verification/policy.ts";
import { Problem } from "./problems.ts";

/**
 * defineRoute — the only way to register an /api/v1 route
 *
 * Spec D20 / §1.9: **every route declares who may see it, and a route that
 * does not declare it must not compile.** This is the structural answer to the
 * PR #107 leak: there, group privacy was enforced in one controller while a
 * second set of proxied endpoints served the same content without ever
 * consulting it. Nobody wrote "ignore privacy here"; the endpoints were simply
 * OUTSIDE the check, and nothing in the code said they had to be inside it.
 *
 * So `visibility` is a required property of the options object. Omitting it is
 * a TypeScript error at the call site — not a lint rule, not a review
 * convention, and not a runtime assertion that only fires on the request that
 * already leaked. `test/api-v1.test.ts` pins that with a `@ts-expect-error`
 * assertion, which `pnpm typecheck` fails if the requirement ever weakens.
 *
 * The type system cannot say "and you must not call app.get() directly", so
 * there is one runtime backstop for that, and it fires at BOOT, not per
 * request: `installRouteGuard()` refuses to start a scope containing a route
 * that carries no visibility declaration. Between the two, being outside the
 * check is impossible rather than merely noticed in review.
 *
 * What defineRoute also does, so that no route has to remember it:
 *   - wraps the response schema in `envelope()` / `pageEnvelope()` (§3.1);
 *   - attaches the shared `ErrorSchema` to 400/401/403/404/409/422/429;
 *   - fills in `meta.requestId`;
 *   - sets the stability tier (D18, default `stable`);
 *   - publishes `x-theta-visibility` / `x-theta-tier` into the OpenAPI
 *     document, so the access declaration is auditable from the artefact
 *     rather than only from the source.
 */

// Visibility

/**
 * WHO MAY SEE THIS ROUTE.
 *
 * The vocabulary is deliberately small and closed. `group`, with its `exists` /
 * `content` rules, is §1.9's two survey rules; it was declared before Step 2
 * needed it so the vocabulary would not have to change under it.
 */
export type RouteVisibility =
  /**
   * Anonymous may read it, and the response does not depend on who is asking.
   * `GET /meta` is the archetype.
   */
  | { readonly kind: "public" }
  /**
   * Anonymous may call it, but the answer is SHAPED by the viewer: signed out
   * it is `null` or empty, never an error. `GET /me` is the archetype — §1.6:
   * "anonymous is a viewer", which is what removed the legacy
   * `fetchCurrentUser`'s try/catch and the always-mounted header polling a
   * signed-in-only endpoint.
   */
  | { readonly kind: "viewerScoped" }
  /** 401 `unauthenticated` unless there is a session. */
  | { readonly kind: "authenticated" }
  /**
   * Site staff only. NOT an ambient read bypass over groups (§1.9, ruling 3) —
   * it is the declaration used by `/admin/*`, where the URL says so and the
   * access is audited.
   */
  | { readonly kind: "staff" }
  /**
   * Scoped to the group named by the route's `:ref` parameter.
   *   `exists`  — the *page* rule: any live group (OSO-932). Governs
   *               `GET /groups/{ref}` itself. A legacy slug in `{ref}`
   *               resolves under the stricter LISTED rule instead.
   *   `content` — the *content* rule: public, or an active member. Governs
   *               everything beneath `/groups/{ref}/`.
   *   `people`  — the content rule, AND a session. Governs the reads that
   *               list the group's people: the roster, and the bot
   *               transcripts that quote it. OSO-695: a public group's posts
   *               are readable signed out, the people in it are not.
   * A private or Skjult group's shell is 200 and its posts are 404.
   */
  | { readonly kind: "group"; readonly rule: "exists" | "content" | "people" }
  /**
   * AUTHORIZED BY A URL SIGNATURE, NOT BY A SESSION — D16 / §1.11.
   *
   * `GET /media/{id}/{rendition}?exp=&sig=` is the archetype and, today, the
   * only member. An `<Image>` in React Native carries no `Authorization`
   * header and an `<img>` in an email carries no cookie, so the credential has
   * to be IN the URL; the tier decides whether one is required at all (public
   * media is unsigned and immutable).
   *
   * A kind rather than `public`, because `public` is the honest declaration for
   * "anonymous may call it" and by that reading the byte route qualifies. It
   * would then be indistinguishable, in the source AND in `openapi.json`, from
   * `GET /meta`: a route with genuinely nothing to authorize. This file exists
   * to make "a route that looks declared and is not" impossible, and a byte
   * route serving a secret group's document under the same label as the service
   * banner is exactly that failure with better manners.
   *
   * The guard is a deliberate no-op — see `visibilityGuard` for why.
   */
  | { readonly kind: "signed" }
  /**
   * AUTHORIZED BY A CONNECTED APP'S TOKEN, NOT BY A PERSON — contracts §4.
   *
   * The App API (`/api/v1/app/*`, src/routes/v1/app.ts): a client-credentials
   * token with scope `app`, checked by `requireAppToken` before the handler.
   * Its answers are bare JSON, not envelopes — it is the apps' contract
   * (docs/contracts.md), not this document's — so its routes are registered
   * by `appRoute` in that file and never through `defineRoute`, which refuses
   * the kind at boot (see `visibilityGuard`).
   */
  | { readonly kind: "app" };

export const PUBLIC: RouteVisibility = { kind: "public" };
export const VIEWER_SCOPED: RouteVisibility = { kind: "viewerScoped" };
export const AUTHENTICATED: RouteVisibility = { kind: "authenticated" };
export const STAFF: RouteVisibility = { kind: "staff" };
export const SIGNED: RouteVisibility = { kind: "signed" };
export const groupExists: RouteVisibility = { kind: "group", rule: "exists" };
export const groupVisible: RouteVisibility = { kind: "group", rule: "content" };
export const groupPeople: RouteVisibility = { kind: "group", rule: "people" };
export const APP_TOKEN: RouteVisibility = { kind: "app" };

/** D18. `internal` operations are excluded from the public client namespace. */
export type Tier = "stable" | "beta" | "internal";

declare module "fastify" {
  interface FastifyContextConfig {
    /** Set by `defineRoute`. Read by `installRouteGuard` and the OpenAPI dump. */
    thetaVisibility?: RouteVisibility;
    thetaTier?: Tier;
    /** Set by `defineRoute` from `unverified`. Read by `test/verification-required.test.ts`. */
    thetaUnverified?: "allowed";
    /**
     * Set by `defineRoute` on every WRITE: `gated` when the verification gate
     * runs in front of it, `open` when it declared `unverified: "allowed"`. A
     * write route WITHOUT it was registered some other way (`app.route`), so
     * no gate runs; the same test holds each such route to an explicit list.
     */
    thetaWriteGate?: "gated" | "open";
    /**
     * Set by `defineRoute` on every WRITE from `vouched` and its default.
     * Read by `test/organisation-vouches.test.ts`, which lists every write.
     */
    thetaVouched?: VouchedRule;
    /** Set by `defineRoute` from `freshSession`. Read by `resolveSession`. */
    thetaFreshSession?: true;
    /** Set by `defineRoute` from `twoStepPending`. Read by the auth plugin's pending gate. */
    thetaTwoStepPending?: TwoStepPendingRule;
  }
}

/** See `twoStepPending` on the route definition. */
export type TwoStepPendingRule = "allowed" | "anonymous";

/** A one-word label for the document and for logs. */
export function visibilityLabel(v: RouteVisibility): string {
  return v.kind === "group" ? `group:${v.rule}` : v.kind;
}

// The options object

type MaybeSchema = z.ZodType | undefined;
type Infer<T extends MaybeSchema> = T extends z.ZodType ? z.infer<T> : unknown;

/** The request, typed from the route's own Zod schemas. */
export type TypedRequest<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
> = FastifyRequest<{
  Params: Infer<P>;
  Querystring: Infer<Q>;
  Body: Infer<B>;
}>;

interface CommonDefinition<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
> {
  method: HTTPMethods;
  /** Relative to the `/api/v1` prefix: `/groups/:ref`, not `/api/v1/groups/:ref`. */
  url: string;
  /** REQUIRED. Omitting it is a compile error — that is the whole point. */
  visibility: RouteVisibility;
  tier?: Tier;
  /**
   * MANDATORY VERIFICATION (OSO-1577): this write is open to a signed-in
   * account that is NOT verified.
   *
   * Once `THETA_VERIFICATION_REQUIRED_FROM` is reached, an unverified account
   * is read-only, and that is the DEFAULT, decided here and not in each
   * handler: every route whose method is not GET/HEAD is refused for it with
   * `403 identityVerificationRequired`. So a new write route is closed unless
   * it says otherwise, which is the same argument `visibility` makes.
   *
   * `"allowed"` is the declared exception, and it is one of four kinds:
   * getting verified and signing in or out; the person's OWN account, profile
   * and private state (settings, read markers, push tokens, leaving a group,
   * export, deletion); reporting content, which anybody must be able to do;
   * and a join or a launch-page group, which the handler KEEPS until the
   * person is verified rather than refusing (`modules/verification/held.ts`).
   * `test/verification-required.test.ts` lists every route that carries it, so
   * adding one is a line in that test too.
   *
   * Meaningless on a GET, and refused there at registration.
   */
  unverified?: "allowed";
  /**
   * ORGANISATION VOUCHES (drizzle/0217, OSO-2344): what this write is for an
   * account whose ONLY verification is an organisation's vouch
   * (`request.authVerification === "organisation"`). Such an account counts as
   * verified inside the groups a vouching organisation runs and is read-only
   * everywhere else, like an unverified one. Deny by default, as `unverified`:
   *
   *   "subject"   (the default for a gated write) the thing the URL names
   *               decides: `/groups/:ref`, `/posts/:id`, `/events/:id`,
   *               `/conversations/:id`, `/messages/:id`, `/calls/:id`,
   *               `/documents/:id`, `/flags/:id`, `/invites/:id`,
   *               `/invite-links/:id`, `/messenger-imports/:id`
   *               (`vouchedSubjectOf`). It must belong to a group in scope, or
   *               be a direct conversation with people who share one
   *               (`app_vouched_may_write`). A URL naming none of these is
   *               REFUSED: creating a group, a personal invitation link, …
   *   "organiser" an event's organisers' write (editing it, calling it off,
   *               its editors, its list): EVERY group of the event in scope,
   *               where "subject" asks for any one (answering it, its
   *               discussion).
   *   "anywhere"  (the default for `unverified: "allowed"`) the person's own
   *               state, stepping back, reporting: as for anybody signed in.
   *   "handler"   the handler confines it itself (a token's group, a body's).
   *   "refused"   never, whatever it names.
   *
   * Refused is `403 organisationScopeOnly`. `test/organisation-vouches.test.ts`
   * lists every write route with its rule, so a new one is a line there too.
   */
  vouched?: VouchedRule;
  /**
   * §1.10. Set on the nine pollable reads, and only there. It declares the
   * `{data: null, meta: {unchanged: true}}` arm in the response schema — which
   * is what lets the route's own `unchanged()` answer serialize at all — and
   * it is the flag a reviewer greps for to check the list against the spec.
   */
  pollable?: true;
  /**
   * Resolve the caller's session from the database even on a GET, never from
   * the session cache (src/auth/session-cache.ts). For the read a client
   * trusts to say who it is right now: `GET /me`, which has to show a MitID
   * verification the moment the flow ends, whichever pod handled it.
   */
  freshSession?: true;
  /**
   * TOTRINSBEKRÆFTELSE (OSO-2223, D4): what this route does for a PENDING
   * session, one whose account has two-step and which has not passed it yet.
   * `"allowed"`: answers it as itself (the two-step routes, `GET /me/two-step`,
   * signing out). `"anonymous"`: answers it as nobody (signing in again).
   * Without it a safe PUBLIC read answers as nobody too, and every other
   * route refuses with `403 twoStepRequired` (`src/auth/plugin.ts`), so a new
   * route is closed unless it says so. `test/two-step.test.ts` lists both.
   * Published as `x-theta-two-step-pending`.
   */
  twoStepPending?: TwoStepPendingRule;
  /**
   * §1.9's SECOND DECLARED CARVE-OUT, published into the OpenAPI document as
   * `x-theta-aggregate-scope`.
   *
   * Some responses count content the viewer may not read — a group's member
   * total on a private group, `/admin/stats` over every group on the site.
   * That is allowed, and it is allowed ONLY when it is declared: §1.9 says an
   * aggregate that crosses the viewer predicate "says so here and in the
   * OpenAPI". The runtime half is `meta.scope: "administrative"` on the
   * envelope; this is the half a reviewer can grep the ARTEFACT for, which is
   * the same reason `x-theta-visibility` is published rather than only
   * commented.
   *
   * Set it on the route AND emit `meta.scope` from the handler. They are two
   * statements of one fact on purpose: the extension is what an auditor reads
   * without running anything, the meta field is what a client reads to know
   * the number in front of it is not a number about them.
   */
  aggregateScope?: "administrative";
  /** One line, shown in the document and in the generated client's JSDoc. */
  summary: string;
  description?: string;
  /** Success status. 200 unless the route creates (201) or accepts (202). */
  status?: number;
  schema?: {
    params?: P;
    /**
     * MUST be a `z.strictObject` (or otherwise strict). §1.4 makes an unknown
     * query parameter a `400 unknownParameter` — "silently ignoring
     * `?statuss=pending` on a member list is how a moderation queue shows every
     * member" — and a permissive object would accept it silently. Omitting the
     * field gets the strict EMPTY object, so a route that declares no
     * parameters refuses all of them.
     */
    querystring?: Q;
    body?: B;
  };
}

interface SingleDefinition<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
  D extends z.ZodType,
> extends CommonDefinition<P, Q, B> {
  /** The RESOURCE schema. `defineRoute` wraps it in `envelope()`. */
  response: { data: D };
  handler: (
    request: TypedRequest<P, Q, B>,
    reply: FastifyReply,
  ) => Promise<Enveloped<z.infer<D>>>;
}

interface CollectionDefinition<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
  D extends z.ZodType,
> extends CommonDefinition<P, Q, B> {
  /** The ITEM schema. `defineRoute` wraps it in `pageEnvelope()`. */
  response: { collection: D };
  /**
   * `Enveloped<…[] | null>` and not just `…[]`: a POLLABLE collection answers
   * `?ifChanged=` with `unchanged()`, which is `{data: null}` (§1.10). Without
   * the `null` arm a conditional read cannot be written on a collection at
   * all, which would leave the most expensive reads in the surface — the
   * feeds — as the only ones that cannot use the mechanism built for them.
   */
  handler: (
    request: TypedRequest<P, Q, B>,
    reply: FastifyReply,
  ) => Promise<Enveloped<z.infer<D>[] | null>>;
}

/**
 * A route that answers 204 and NO BODY.
 *
 * §1.5: a delete answers `204 No Content`. That is the one success shape the
 * envelope cannot carry — an envelope is a body, and 204 forbids one — so it is
 * an arm here rather than a `{data: null}` 200 pretending to be one. Deletes
 * are the largest single group of operations left in the port (documents,
 * custom emoji, events, RSVPs, DM blocks, memberships), so the alternative was
 * that shape being reinvented per domain.
 */
interface NoContentDefinition<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
> extends CommonDefinition<P, Q, B> {
  response: { noContent: true };
  handler: (
    request: TypedRequest<P, Q, B>,
    reply: FastifyReply,
  ) => Promise<void>;
}

/**
 * A route that answers BYTES, or a REDIRECT to them — spec §1.11 / D16.
 *
 * `GET /media/{id}/{rendition}` and `GET /uploads/{id}/content` are the two.
 * Neither has an envelope to build: the first sends an image (or 302s to the
 * CDN, or 206s a video range), the second 302s to the current signed URL.
 *
 * Not `noContent`: a byte route declaring 204 would publish, in the contract,
 * the one thing it never does. A generated client would type the body as `void`
 * and every consumer that wanted the image would be working against the
 * document instead of with it. This arm publishes a 200 or a 302, with a
 * `format: binary` body the client fetches rather than parses.
 *
 * The handler answers through `reply` and returns it. That path already existed
 * as the `if (reply.sent) return reply` ESCAPE below, reachable from a `{data}`
 * route that lied about its response schema; naming it makes the lie
 * unnecessary.
 *
 * `contentType` is documentation, not enforcement: the handler sets the real
 * header per object (an image is `image/png`, a video is `video/mp4`), and
 * `application/octet-stream` is the honest default for "whatever this file
 * turns out to be".
 */
interface BytesDefinition<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
> extends CommonDefinition<P, Q, B> {
  response: {
    bytes: true;
    /** What the document ADVERTISES. Default `application/octet-stream`. */
    contentType?: string;
  };
  handler: (
    request: TypedRequest<P, Q, B>,
    reply: FastifyReply,
  ) => Promise<unknown>;
}

/**
 * A route that answers a TEXT document — `text/csv` today, and only that.
 *
 * §2.4's group member export is the caller: an admin asks for the membership
 * list as a spreadsheet, and a CSV wrapped in a JSON envelope is not a CSV.
 *
 * Not folded into `bytes`, because a byte route is opaque — the client hands
 * the URL to an `<img>` or a download and never looks inside. A raw text route
 * has a MEDIA TYPE that is part of the contract: a consumer generating a fetch
 * wrapper needs to know it will get text back and which kind, and an auditor
 * needs to see in `openapi.json` that this operation emits rows of member data.
 * Folding them together would publish `application/octet-stream` for a CSV.
 */
interface RawDefinition<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
> extends CommonDefinition<P, Q, B> {
  response: {
    /** The media type. Sent verbatim as `Content-Type`. */
    raw: string;
    /**
     * `Content-Disposition: attachment; filename=…`, when the answer is a file
     * a person saves rather than a document a program reads. Built per request
     * from the handler's own result would be the alternative; a static name is
     * enough for the one caller and keeps the disposition out of handler code.
     */
    filename?: string;
  };
  handler: (
    request: TypedRequest<P, Q, B>,
    reply: FastifyReply,
  ) => Promise<string>;
}

/**
 * The failing statuses every route answers in the one error shape. Listed
 * explicitly rather than as a `default` response because the generated client
 * narrows on status, and because a document that says "any error looks like
 * this" is what makes `ThetaError` a single type in the client.
 *
 * 413 and 415 are here for one operation, on purpose. `POST /uploads` is the
 * only route in the whole surface that can answer either: §1.5 maps an
 * oversized file to `413 payloadTooLarge` and a disallowed extension to
 * `415 unsupportedMediaType`, where the legacy endpoint answered 422 for both.
 * They are on the SHARED list rather than declared per route because a
 * per-route `errorStatuses` option gives a list that varies per operation,
 * which every client then has to narrow separately — exactly what `ThetaError`
 * being one type prevents. The cost is two statuses in the document for
 * operations that cannot produce them, as is already true of 409 and 422 on
 * every read.
 *
 * 502 IS HERE FOR THE FOUR ADMIN-FEEDBACK INTEGRATIONS, AND WITHOUT IT THE
 * CONTRACT WAS BROKEN IN A WAY REGENERATION COULD NOT FIX. `ErrorDetail.code`
 * carries `linearUnavailable`, `mediaUnreadable`, `audioTranscodeFailed` and
 * `transcriptionUnavailable`, and the routes really answer 502 on the wire —
 * but no operation DECLARED a 502 response, so a consumer generating its
 * handling from the document had four documented codes and no status that could
 * ever deliver them (review batch 6, minor finding on this line).
 *
 * 503 is `dmUnavailable`: any route that reads or writes DM text answers it
 * while OpenBao is unreachable (DM encryption).
 */
const ERROR_STATUSES = [
  400, 401, 403, 404, 409, 413, 415, 422, 429, 502, 503,
] as const;

/** "This route takes no query parameters, and means it." */
const NO_QUERY = z.strictObject({});

function errorResponses(): Record<string, typeof ErrorSchema> {
  return Object.fromEntries(
    ERROR_STATUSES.map((s) => [String(s), ErrorSchema]),
  );
}

// Registration

export function defineRoute<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
  D extends z.ZodType,
>(app: FastifyInstance, definition: CollectionDefinition<P, Q, B, D>): void;
export function defineRoute<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
>(app: FastifyInstance, definition: BytesDefinition<P, Q, B>): void;
export function defineRoute<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
>(app: FastifyInstance, definition: RawDefinition<P, Q, B>): void;
export function defineRoute<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
>(app: FastifyInstance, definition: NoContentDefinition<P, Q, B>): void;
/**
 * `SingleDefinition` IS DELIBERATELY THE LAST OVERLOAD. DO NOT REORDER.
 * The five arms are structurally disjoint (`data` / `collection` / `noContent`
 * / `bytes` / `raw`), so order does not affect which one a valid call
 * resolves to. It affects what TypeScript says when NONE of them match — and
 * one such call is a TEST.
 *
 * `test/api-v1.test.ts#neverCalled` is the compile-time proof of D20: a route
 * with no `visibility` must not compile, asserted with a single
 * `@ts-expect-error` sitting on the object literal. With more than three
 * overloads TypeScript stops emitting one generic error at the argument and
 * instead elaborates the LAST candidate against each PROPERTY. Against
 * `NoContentDefinition` or `RawDefinition` that lands on `response:` and
 * `handler:` — two lines the directive does not cover — so the directive
 * becomes "unused", `pnpm typecheck` goes red, and the failure has nothing to
 * do with D20.
 *
 * Against `SingleDefinition` the elaboration is "missing `visibility`",
 * reported on the literal itself, which is exactly what that directive is
 * there to catch. It is also the most useful message for a human, since
 * `{data}` is what nine routes in ten declare.
 */
export function defineRoute<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
  D extends z.ZodType,
>(app: FastifyInstance, definition: SingleDefinition<P, Q, B, D>): void;
export function defineRoute<
  P extends MaybeSchema,
  Q extends MaybeSchema,
  B extends MaybeSchema,
  D extends z.ZodType,
>(
  app: FastifyInstance,
  definition:
    | SingleDefinition<P, Q, B, D>
    | CollectionDefinition<P, Q, B, D>
    | NoContentDefinition<P, Q, B>
    | BytesDefinition<P, Q, B>
    | RawDefinition<P, Q, B>,
): void {
  const tier: Tier = definition.tier ?? "stable";
  const noContent = "noContent" in definition.response;
  const bytes = "bytes" in definition.response;
  const raw = "raw" in definition.response ? definition.response : null;
  const status = definition.status ?? (noContent ? 204 : 200);
  const responseSchema = responseSchemaFor(definition);

  const guard = visibilityGuard(definition.visibility);
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(String(definition.method));
  if (definition.unverified && !isWrite) {
    throw new Error(
      `${String(definition.method)} ${definition.url} declares \`unverified\`, which only a write can`,
    );
  }
  const gate = isWrite && !definition.unverified ? verificationGate : null;
  const vouched: VouchedRule | null = isWrite
    ? (definition.vouched ?? (definition.unverified ? "anywhere" : "subject"))
    : null;
  if (definition.vouched && !isWrite) {
    throw new Error(`${String(definition.method)} ${definition.url} declares \`vouched\`, which only a write can`);
  }
  const subject = vouched === "subject" || vouched === "organiser" ? vouchedSubjectOf(definition.url) : null;
  if (vouched === "organiser" && subject?.kind !== "event") {
    throw new Error(`${String(definition.method)} ${definition.url}: \`vouched: "organiser"\` is for /events/:id writes`);
  }
  const scopeGate =
    vouched === "subject" || vouched === "organiser" || vouched === "refused"
      ? organisationScopeGate(
          subject && vouched === "organiser" ? { kind: "event_organiser", param: subject.param } : subject,
        )
      : null;
  const preHandler = [guard, gate, scopeGate].filter((h) => h !== null);

  app.route({
    method: definition.method,
    url: definition.url,
    config: {
      thetaVisibility: definition.visibility,
      thetaTier: tier,
      ...(definition.unverified ? { thetaUnverified: definition.unverified } : {}),
      ...(isWrite ? { thetaWriteGate: gate ? ("gated" as const) : ("open" as const) } : {}),
      ...(vouched ? { thetaVouched: vouched } : {}),
      ...(definition.freshSession ? { thetaFreshSession: true as const } : {}),
      ...(definition.twoStepPending ? { thetaTwoStepPending: definition.twoStepPending } : {}),
    },
    schema: {
      summary: definition.summary,
      ...(definition.description
        ? { description: definition.description }
        : {}),
      ...(definition.schema?.params
        ? { params: definition.schema.params }
        : {}),
      // The default is STRICT AND EMPTY, not absent: with no querystring schema
      // Fastify validates nothing and every unknown parameter is silently
      // ignored, which is the failure §1.4 is written against.
      querystring: definition.schema?.querystring ?? NO_QUERY,
      ...(definition.schema?.body ? { body: definition.schema.body } : {}),
      response: {
        [status]: responseSchema,
        ...errorResponses(),
      },
      // Vendor extensions land in the operation object, so the access
      // declaration and the stability tier are readable from openapi.json —
      // which is what lets a reviewer audit "which operations are public"
      // against the artefact instead of against 40 source files.
      "x-theta-visibility": visibilityLabel(definition.visibility),
      "x-theta-tier": tier,
      ...(definition.aggregateScope
        ? { "x-theta-aggregate-scope": definition.aggregateScope }
        : {}),
      // OSO-1577: which writes an unverified account may still make, readable
      // from the artefact like the two declarations above.
      ...(definition.unverified ? { "x-theta-unverified": definition.unverified } : {}),
      ...(definition.twoStepPending
        ? { "x-theta-two-step-pending": definition.twoStepPending }
        : {}),
    },
    ...(preHandler.length > 0 ? { preHandler } : {}),
    handler: async (request, reply) => {
      const result = await (
        definition.handler as (
          r: FastifyRequest,
          y: FastifyReply,
        ) => Promise<Enveloped<unknown> | string | void>
      )(request, reply);

      // A handler that answered through `reply` itself (a 301 on a stale slug,
      // a 302 to signed media, a streamed image) has nothing left to send.
      if (reply.sent) return reply;

      // 204 is the absence of a body. Nothing to envelope, nothing to finish.
      if (noContent) return reply.code(status).send();

      /**
       * Bytes: the handler owns the response completely — the real content type
       * per object, 206 for a `Range`, a 302 to the CDN. Reaching here means it
       * neither sent nor threw, which is a bug in the handler rather than a
       * state to paper over: an empty 200 with a declared binary body is a
       * broken image with no error attached.
       */
      if (bytes) {
        if (result === undefined || result === null) {
          /**
           * Unless the caller hung up, which is not a bug in the handler. A
           * reader who scrolls past an image mid-download, or a proxy that
           * gives up, aborts the request; the stream ends early and the handler
           * has nothing left to return. Raising here turned that ordinary event
           * into a 500 on a reply already committed to `image/*`, and the error
           * handler's attempt to put a JSON problem document on top of it used
           * to take the process with it (see the guard in problems.ts).
           */
          if (!reply.raw.writable || request.raw.destroyed) return reply;
          throw new Error(
            `${definition.method} ${definition.url} declared bytes and sent nothing`,
          );
        }
        return result;
      }

      /**
       * Raw text: one media type, set from the declaration rather than from
       * whatever the handler happened to return, so a CSV cannot be served as
       * `text/plain` because somebody forgot the header.
       */
      if (raw) {
        if (typeof result !== "string") {
          throw new Error(
            `${definition.method} ${definition.url} declared raw and returned a non-string`,
          );
        }
        if (raw.filename) {
          reply.header(
            "content-disposition",
            `attachment; filename*=UTF-8''${encodeURIComponent(raw.filename)}`,
          );
        }
        return reply.code(status).type(raw.raw).send(result);
      }

      if (!isEnveloped(result)) {
        // Reachable only by defeating the types on purpose. Loud, because the
        // alternative is a response that silently is not an envelope.
        throw new Error(
          `${definition.method} ${definition.url} returned a bare value; use ok()/okPage()/unchanged()`,
        );
      }

      void reply.code(status);
      const body = finishEnvelope(result, String(request.id), pollFloorMs());
      const meta = body.meta as { pollAfterMs?: number };
      if (meta.pollAfterMs !== undefined) {
        meta.pollAfterMs = jitterPollAfterMs(meta.pollAfterMs);
        // A poll's own time, for the adaptive floor (src/lib/load-signals.ts),
        // without a long-poll's parked wait: 25 s held is not a slow poll.
        recordPollResponse(Math.max(0, reply.elapsedTime - parkedMs(request)));
      }
      return body;
    },
  });
}

/**
 * The success-response schema for whichever of the three arms this is.
 *
 * Split out so the narrowing happens in one place: `noContent` has no
 * `collection` key and TypeScript is right to say so.
 */
function responseSchemaFor(definition: {
  response:
    | { data: z.ZodType }
    | { collection: z.ZodType }
    | { noContent: true }
    | { bytes: true; contentType?: string }
    | { raw: string; filename?: string };
  pollable?: boolean | undefined;
}): z.ZodType {
  const { response } = definition;
  // An empty schema, not an absent one: the document must still SAY the
  // operation answers 204, or the generated client types the body as unknown.
  if ("noContent" in response) return z.void();
  /**
   * `format: binary` is the OpenAPI 3.1 way to say "this is a file";
   * `openapi-typescript` maps it to `string` and the generated wrapper hands
   * the caller the URL rather than a parsed body. It must NOT be `z.void()` —
   * that is the 204 shape and would tell a client there is nothing to fetch.
   *
   * Passing it through the Zod serializer would be wrong twice over (it would
   * try to validate a Buffer, and it would strip it), which is why the runtime
   * branch above returns before the envelope path — this schema is here for
   * the DOCUMENT, and the byte route never reaches the serializer.
   */
  if ("bytes" in response) {
    return mediaTyped(response.contentType ?? "application/octet-stream", {
      type: "string",
      format: "binary",
    });
  }
  /** Raw text: a string body with a declared media type. */
  if ("raw" in response) {
    return mediaTyped(response.raw, { type: "string" });
  }
  if ("data" in response) return envelope(response.data);
  return definition.pollable
    ? pollablePageEnvelope(response.collection)
    : pageEnvelope(response.collection);
}

/**
 * A RESPONSE WITH A MEDIA TYPE THAT IS NOT `application/json`, for exactly the
 * ONE status the byte and raw arms succeed with.
 *
 * The obvious lever is Fastify's route-level `produces`, and it is the wrong
 * one: `@fastify/swagger` applies it to EVERY response, so declaring
 * `image/png` on the media route would publish the shared `Error` envelope as
 * an image on all nine failing statuses. An error is JSON on every route in
 * this surface, including these two.
 *
 * So the media type is carried by the SUCCESS schema itself.
 * `@fastify/swagger` uses a per-status `content` verbatim when it finds one
 * (`lib/spec/openapi/utils.js#resolveResponse`), and Zod 4's `.meta()` passes
 * unknown keys straight into the generated JSON Schema — so this one status
 * gets `image/png` and the error statuses keep `application/json`.
 *
 * The Zod schema underneath is never executed: both arms answer through
 * `reply` and return before the envelope path, and Fastify does not serialize
 * a Buffer or a string. It exists so the DOCUMENT is right.
 */
function mediaTyped(
  contentType: string,
  jsonSchema: Record<string, unknown>,
): z.ZodType {
  return z
    .string()
    .meta({ content: { [contentType]: { schema: jsonSchema } } });
}

/**
 * The runtime half of a visibility declaration.
 *
 * A declaration that nothing enforces is a comment, so each kind either has a
 * guard here or is explicitly a no-op for a stated reason. `group` has no
 * guard YET — it needs the group ref out of the route's own params and the
 * `access.ts` predicates, which is Step 2 work — so a route that declares it
 * today FAILS CLOSED with a 501 rather than quietly being unguarded. That is
 * the only honest placeholder: the failure mode this file exists to prevent is
 * precisely a route that looks declared and is not.
 */
function visibilityGuard(
  visibility: RouteVisibility,
): ((request: FastifyRequest) => Promise<void>) | null {
  switch (visibility.kind) {
    case "public":
    case "viewerScoped":
      // Nothing to enforce: anonymous is a viewer (§1.6). What the viewer may
      // SEE inside the response is the repository's job, under RLS.
      return null;

    case "signed":
      /**
       * The only declared no-op in this switch, and not the placeholder kind
       * the header warns about.
       *
       * The credential is `?exp=&sig=`, an HMAC over `(id, rendition, expiry)`
       * — see `src/modules/media/sign-url.ts`. Verifying it here would mean
       * re-parsing the path to learn which id and which rendition, one route
       * away from the handler that already resolved them: the second statement
       * of a rule this whole file exists to prevent. The handler verifies, and
       * answers 404 — never 403 — for a bad or expired one.
       *
       * What the declaration buys is the AUDIT: `x-theta-visibility: signed`
       * in `openapi.json` distinguishes "authorized by the URL" from `public`,
       * which is "nothing to authorize". `test/media-matrix.test.ts` is the
       * behavioural half.
       */
      return null;

    case "app":
      /**
       * Not a request-time guard but a registration-time refusal: an app-token
       * route answers bare JSON and is registered by `appRoute`
       * (src/routes/v1/app.ts), which runs `requireAppToken` itself. Declared
       * here it would be a route that looks guarded and is not.
       */
      throw new Error(
        "an app-token route is registered by appRoute() in src/routes/v1/app.ts, not defineRoute()",
      );

    case "authenticated":
      return async (request) => {
        if (!request.optionalUser()) throw new Problem("unauthenticated");
      };

    case "staff":
      return async (request) => {
        if (!request.optionalUser()) throw new Problem("unauthenticated");
        if (!request.viewer.isStaff) throw new Problem("forbidden");
      };

    case "group":
      // Step 2 (§4.2) supplied this. It resolves `:ref` — an id OR a slug
      // (D8) — applies the existence or content rule, and stashes the one
      // `GroupAccessRow` the handler then makes every decision from. See
      // src/http/group-scope.ts for why a denied read is a 404 here and a
      // denied WRITE is a 403 from the handler.
      return async (request) => {
        /**
         * `people` asks for the session FIRST, before the ref is resolved, so
         * an anonymous caller gets one answer — 401 — for a public, a secret
         * and a missing group alike. Resolving first would answer 404 for the
         * last two and turn the refusal into an existence probe.
         */
        if (visibility.rule === "people") {
          if (!request.optionalUser()) throw new Problem("unauthenticated");
          await enforceGroupScope(request, "content");
          return;
        }
        await enforceGroupScope(request, visibility.rule);
      };
  }
}

/**
 * THE WRITE GATE (OSO-1577). Runs after the visibility guard, so an anonymous
 * caller still gets that guard's 401 and a hidden group its 404.
 *
 * Refuses a write from a signed-in account that is not verified, once the
 * date is reached. An anonymous caller passes: what it may write is the
 * route's own business (signing in, signing up, a guest's event sign-up).
 * Staff are not excepted; a bot is verified by definition
 * (`verificationMethodOf`, src/db/verified.ts).
 */
async function verificationGate(request: FastifyRequest): Promise<void> {
  if (!request.authUser || request.authVerification !== null) return;
  if (!verificationPolicy().enforced) return;
  throw new Problem("identityVerificationRequired");
}

/** See `vouched` on the route definition. */
export type VouchedRule = "subject" | "organiser" | "anywhere" | "handler" | "refused";

const VOUCHED_SUBJECTS: Readonly<Record<string, ScopeSubject>> = {
  groups: "group",
  posts: "post",
  events: "event",
  conversations: "conversation",
  messages: "message",
  calls: "call",
  documents: "document",
  flags: "flag",
  invites: "invite",
  "invite-links": "invite_link",
  "messenger-imports": "messenger_import",
};

/** The thing a write's URL names first (`/posts/:id/…` → a post), or null. */
export function vouchedSubjectOf(url: string): { kind: ScopeSubject; param: string } | null {
  const match = /^\/([a-z-]+)\/:([A-Za-z]+)(?:\/|$)/.exec(url);
  const kind = match ? VOUCHED_SUBJECTS[match[1]!] : undefined;
  return match && kind ? { kind, param: match[2]! } : null;
}

/** The refusal, for the handlers that confine a write themselves (`vouched: "handler"`). */
export function organisationScopeRefusal(): Problem {
  return new Problem("organisationScopeOnly");
}

/**
 * THE SCOPE GATE (drizzle/0217, OSO-2344). Runs after the verification gate,
 * and only for an account whose one verification is a vouch: everybody else
 * passes without a query. `subject` null refuses outright.
 */
function organisationScopeGate(subject: { kind: ScopeSubject; param: string } | null) {
  return async (request: FastifyRequest): Promise<void> => {
    if (request.authVerification !== "organisation") return;
    if (subject) {
      const raw = (request.params as Record<string, unknown> | undefined)?.[subject.param];
      let id: number | null = null;
      if (subject.kind === "group") {
        const ref = typeof raw === "string" ? parseGroupRef(raw) : null;
        id =
          request.groupScope?.access.groupId ??
          (ref ? ((await request.data((ctx) => groupsRepo.loadGroupAccessByRef(ctx, ref)))?.groupId ?? null) : null);
      } else {
        const n = Number(raw);
        id = Number.isSafeInteger(n) && n > 0 ? n : null;
      }
      if (id != null && (await request.data((ctx) => organisationVouchesRepo.viewerMayWrite(ctx, subject.kind, id)))) {
        return;
      }
    }
    throw organisationScopeRefusal();
  };
}

/**
 * The boot-time backstop: a scope where every route must carry a visibility
 * declaration.
 *
 * `onRoute` fires at REGISTRATION, so a route added with a bare `app.get()`
 * inside `/api/v1` takes the process down on start-up — caught by
 * `test/boot-smoke.test.ts` and by the first `pnpm dev`, never by a user.
 * Fastify's auto-generated HEAD routes inherit the config of their GET, so
 * they pass without a special case.
 */
export function installRouteGuard(scope: FastifyInstance): void {
  scope.addHook("onRoute", (route) => {
    const visibility = route.config?.thetaVisibility;
    if (!visibility) {
      throw new Error(
        `route ${String(route.method)} ${route.url} has no visibility declaration — ` +
          "register it through defineRoute() (src/http/define-route.ts)",
      );
    }
    // A `group` rule names a subject the route has to be able to find. A URL
    // with no `:ref` would send `enforceGroupScope` looking for a parameter
    // that is not there — caught here, at BOOT, rather than on the first
    // request to a route that looks guarded.
    if (visibility.kind === "group" && !route.url.includes(":ref")) {
      throw new Error(
        `route ${String(route.method)} ${route.url} declares a group visibility ` +
          "rule but has no :ref path parameter to apply it to",
      );
    }
  });
}
