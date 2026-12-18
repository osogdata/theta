import { z } from "zod";
import { ProblemBodySchema } from "./problems.ts";
import { PointSchema } from "../schemas/places.ts";

/**
 * The envelope — spec §1.1 / D3.
 *
 * Every /api/v1 response body is one of these four, and nothing else:
 *
 *     { "data": {…},  "meta": {…} }                         a resource
 *     { "data": [ ], "page": {…}, "meta": {…} }             a collection
 *     { "data": null, "meta": { "unchanged": true, … } }    a conditional read
 *     { "error": {…}, "meta": {…} }                         any status >= 400
 *
 * An envelope at all, given that HTTP already has `Link`, `ETag` and
 * `Location`, because the BODY is the only part of a response that survives a
 * CDN, a service worker, CORS and React Native's fetch, and the only part
 * `openapi-typescript` turns into a type. `Link` is invisible to codegen and is
 * stripped by CORS unless every deployment remembers
 * `Access-Control-Expose-Headers`; `?ifChanged=` needs a body slot for `state`
 * that no header can safely occupy. §0.3 records this as the strongest losing
 * argument in the spec — a real cost, paid on purpose.
 *
 * Reserved keys: `data`, `page`, `meta`, `error`, `included`. `included` is
 * reserved and never emitted (sideloading was rejected, §0.3), so that adding
 * it later is additive rather than a break.
 *
 * The generated client UNWRAPS all of this: `getMe()` resolves to `Me | null`,
 * not to `{data: Me | null}`. No consumer types `.data`.
 */

/**
 * `meta` holds facts about the RESPONSE. Anything that is a fact about the
 * domain is a field on the resource — that rule is what keeps `meta` from
 * becoming the place where fields go when nobody wants to name them.
 *
 * Every member is OPTIONAL, and that is deliberately different from D14's
 * "an absent optional is `null`, never a missing key". D14 is about a
 * RESOURCE, where `null` and "absent" mean different things to a client that
 * renders a field. `meta` is a set of statements the server may or may not
 * make about this one response; `state: null` on a read that is not pollable
 * would be a statement, and a false one. Adding a member is always additive.
 */
export const ResponseMetaSchema = z
  .object({
    /** Always present. Echoed in every log line for this request. */
    requestId: z.string(),
    /**
     * §1.10. The opaque token a pollable read hands back and accepts again as
     * `?ifChanged=`. Present on the nine pollable reads and nowhere else.
     */
    state: z.string().optional(),
    /** Set only on the `data: null` answer to an `?ifChanged=` that matched. */
    unchanged: z.literal(true).optional(),
    /** The server's cadence hint. `useLivePolling` reads it, D12. */
    pollAfterMs: z.number().int().positive().optional(),
    /** D13: this response is the stored replay of an earlier identical POST. */
    idempotentReplay: z.literal(true).optional(),
    /**
     * §1.9's second declared carve-out: this response counts content the
     * viewer may not read (a group's stats). Never silent — an aggregate that
     * crosses the viewer predicate says so here and in the OpenAPI.
     */
    scope: z.literal("administrative").optional(),
    /** Seconds until a rate-limited caller may retry (D19). */
    retryAfter: z.number().int().optional(),
    /**
     * WHAT ELSE THIS MUTATION DID, when the caller could not have known it
     * would (§2.10 #87 is the archetype: sending the first message to a pending
     * conversation ACCEPTS it, and the inbox has to move the row out of the
     * requests tab without a second read).
     *
     * Declared here rather than per route because the Zod serializer strips
     * every key the schema does not name — a side effect announced from a
     * handler and not declared here vanishes silently, and no test that
     * asserts on the response body would notice.
     *
     * Keys are added as effects are built. Each is optional; the whole object
     * is absent when a mutation did exactly and only what it said.
     */
    sideEffects: z
      .object({
        /** §2.10 #87. The first message to a pending conversation accepts it. */
        conversationAccepted: z.literal(true).optional(),
        /**
         * `POST /admin/feedbacks/sync-linear`: how many issues this batch asked
         * Linear about, and how many it could not read.
         *
         * The operation answers 200 with a page of the rows it MOVED. A row
         * whose Linear issue could not be read is SKIPPED rather than failing
         * the sync (one deleted issue must not lose a bulk run), so a partial
         * failure and a clean run are the same status and the same shape.
         * Without these two numbers "0 rows moved" would mean both "nothing was
         * finished" and "Linear was down for every one of them".
         *
         * They are a fact about what the MUTATION did rather than about any row
         * it returned, which is why they are here and not on `AdminFeedback`.
         */
        linearIssuesChecked: z.number().int().nonnegative().optional(),
        linearIssuesSkipped: z.number().int().nonnegative().optional(),
      })
      .optional(),
    /**
     * OSO-2357, `GET /events` with a place (`lat`/`lng` or `near=profile`):
     * where `distanceKm` is measured from. `label` names the area it lies in
     * ("8000 Aarhus C"); `approximate` when it is the centre of the caller's
     * profile area. `null`: `near=profile` and no usable profile area, so the
     * list was not narrowed by place. Absent when no place was asked for.
     */
    origin: z
      .object({ point: PointSchema, label: z.string().nullable(), approximate: z.boolean() })
      .nullable()
      .optional(),
    /**
     * OSO-2357, the first page of `GET /events` with a place: how many events
     * matching the other filters have no map point and so are not in it
     * (`placed=false` lists them). Counted to 100 and no further, so never a
     * total (D4): `unplacedMore` says there are more than 100.
     */
    unplacedCount: z.number().int().min(0).max(100).optional(),
    unplacedMore: z.boolean().optional(),
    /**
     * OSO-2360, `GET /events/map`: the map may not hold every event in the
     * window: there were more than 2,000, or it read the first 4,000 with a
     * point (in its order) before finding them.
     */
    capped: z.boolean().optional(),
    /** §1.13. Populated when a route carries a `Sunset`. */
    deprecations: z
      .array(z.object({ operation: z.string(), sunsetAt: z.string() }))
      .optional(),
  })
  .meta({ id: "ResponseMeta" });

export type ResponseMeta = z.infer<typeof ResponseMetaSchema>;

/** §1.3. No `total`: a count that is product-visible is a domain field. */
export const PageSchema = z
  .object({
    /** Opaque, signed, fingerprinted. `null` when this is the last page. */
    nextCursor: z.string().nullable(),
    /** Only where the domain pages backwards (DM history). `null` otherwise. */
    prevCursor: z.string().nullable(),
    /** Honest: computed by fetching `limit + 1`, never by a second COUNT. */
    hasMore: z.boolean(),
    limit: z.number().int().positive(),
  })
  .meta({ id: "Page" });

export type PageInfo = z.infer<typeof PageSchema>;

/** A single resource. `T` may be `.nullable()` — `GET /me` signed out is `null`. */
export function envelope<T extends z.ZodType>(
  data: T,
): z.ZodObject<{ data: T; meta: typeof ResponseMetaSchema }> {
  return z.object({ data, meta: ResponseMetaSchema });
}

/** A collection. Always cursor-paged, even at twelve rows (D4). */
export function pageEnvelope<T extends z.ZodType>(
  item: T,
): z.ZodObject<{
  data: z.ZodArray<T>;
  page: typeof PageSchema;
  meta: typeof ResponseMetaSchema;
}> {
  return z.object({
    data: z.array(item),
    page: PageSchema,
    meta: ResponseMetaSchema,
  });
}

/**
 * The same collection, for a POLLABLE read.
 *
 * `?ifChanged=` answers `{data: null, meta: {unchanged: true, …}}` with no
 * `page` at all (§1.10) — there is no page, because there is no document. The
 * response schema IS the serializer here (§3.2), so a pollable collection has
 * to declare that arm or its own conditional answer fails serialization.
 *
 * It is a SEPARATE function rather than a permanent widening of `pageEnvelope`
 * so that the ~40 collections which are not pollable keep publishing
 * `data: PostCard[]`, not `PostCard[] | null`, in the document a client is
 * generated from. A nullable array every consumer has to narrow, to describe a
 * state most of them can never observe, is a cost paid by every screen.
 */
export function pollablePageEnvelope<T extends z.ZodType>(
  item: T,
): z.ZodObject<{
  data: z.ZodNullable<z.ZodArray<T>>;
  page: z.ZodOptional<typeof PageSchema>;
  meta: typeof ResponseMetaSchema;
}> {
  return z.object({
    data: z.array(item).nullable(),
    page: PageSchema.optional(),
    meta: ResponseMetaSchema,
  });
}

/**
 * The error envelope. Attached by `defineRoute` to every failing status of
 * every route, so "what does this endpoint return when it says no" is answered
 * once, in the document, for all of them.
 */
export const ErrorSchema = z
  .object({
    error: ProblemBodySchema,
    meta: ResponseMetaSchema,
  })
  .meta({ id: "Error" });

// What a handler returns

/**
 * A handler returns the RESOURCE, wrapped in one of the three helpers below —
 * never a hand-built `{data, meta}`. `defineRoute` fills in `meta.requestId`
 * and hands the result to the serializer.
 *
 * The brand is a symbol so that "did the handler wrap its answer" is a
 * question with a yes/no answer at runtime rather than a duck-type guess: a
 * resource that happens to have a `data` field would otherwise be
 * indistinguishable from an envelope.
 */
const ENVELOPE = Symbol("theta.envelope");

export interface Enveloped<T> {
  readonly [ENVELOPE]: true;
  readonly data: T;
  readonly page?: PageInfo;
  readonly meta: Omit<ResponseMeta, "requestId">;
}

/** Extra `meta` a handler may add. `requestId` is not the handler's business. */
export type ExtraMeta = Omit<ResponseMeta, "requestId">;

/** A resource (or `null`). */
export function ok<T>(data: T, meta: ExtraMeta = {}): Enveloped<T> {
  return { [ENVELOPE]: true, data, meta };
}

/** A page of a collection. */
export function okPage<T>(
  items: T[],
  page: PageInfo,
  meta: ExtraMeta = {},
): Enveloped<T[]> {
  return { [ENVELOPE]: true, data: items, page, meta };
}

/**
 * The answer to an `?ifChanged=` whose token still matches (§1.10, D12).
 *
 * It is a 200 with `data: null`, NOT a 304, because React Native's fetch can
 * service a conditional request before the JS layer ever sees it. The `state`
 * comes back even though it did not change, so a client that persists only the
 * last response still has the token for the next poll.
 */
export function unchanged(state: string, pollAfterMs?: number): Enveloped<null> {
  return {
    [ENVELOPE]: true,
    data: null,
    meta: {
      unchanged: true,
      state,
      ...(pollAfterMs === undefined ? {} : { pollAfterMs }),
    },
  };
}

export function isEnveloped(value: unknown): value is Enveloped<unknown> {
  return typeof value === "object" && value !== null && ENVELOPE in value;
}

/**
 * The cadence a response advertises: the route's own, raised to the operator's
 * floor (THETA_POLL_AFTER_FLOOR_MS, src/config.ts). A response with no cadence
 * keeps none — broadcasts drop `pollAfterMs` to tell the client to STOP, and a
 * floor must not turn that into "poll again later".
 */
export function advertisedPollAfterMs(
  pollAfterMs: number | undefined,
  floorMs: number,
): number | undefined {
  return pollAfterMs === undefined ? undefined : Math.max(pollAfterMs, floorMs);
}

/**
 * Fills in `meta.requestId`, and lifts `meta.pollAfterMs` to the floor. Called
 * by `defineRoute`, nowhere else — which is why the floor lives here: every
 * envelope passes through, so a route added later cannot forget it.
 */
export function finishEnvelope(
  result: Enveloped<unknown>,
  requestId: string,
  pollAfterFloorMs = 0,
): Record<string, unknown> {
  const pollAfterMs = advertisedPollAfterMs(result.meta.pollAfterMs, pollAfterFloorMs);
  const body: Record<string, unknown> = {
    data: result.data,
    meta: {
      requestId,
      ...result.meta,
      ...(pollAfterMs === undefined ? {} : { pollAfterMs }),
    },
  };
  if (result.page) body.page = result.page;
  return body;
}
