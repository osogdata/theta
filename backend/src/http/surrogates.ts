import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * HALF AN EMOJI NEVER REACHES THE DRIVER (Sentry THETA-APP-8V, 2026-12-11).
 *
 * An emoji outside the Basic Multilingual Plane is two UTF-16 code units, a
 * surrogate pair. Cut one in half (a paste that ends mid-emoji, an editor that
 * trims by code unit) and the JSON body carries `"\ud83d"` on its own. JSON.parse
 * accepts it; Postgres does not: a `text` column gets U+FFFD from the encoder,
 * but a `jsonb` column (`posts.body_blocks`, `notifications.data`, ...) answers
 * "invalid input syntax for type json", the insert fails and the member's post
 * is lost with a 500.
 *
 * REPAIR, NOT REJECT, unlike the NUL guard next door (nul.ts): a lone
 * surrogate is something a member's own device produced while typing, not a
 * probe, and the rest of the post is fine. Each one becomes U+FFFD, which is
 * what every browser already shows for it. A well-formed pair is untouched.
 *
 * The body and the query string only. Path parameters are percent-decoded by
 * Fastify, and a lone surrogate cannot be percent-encoded as UTF-8, so one
 * never arrives there.
 */

/** A high surrogate with no low after it, or a low with no high before it. */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const ANY_SURROGATE = /[\uD800-\uDFFF]/;
const REPLACEMENT = "�";

/** Depth cap: rich-text blocks nest, but not this far. Deeper values are left as they are. */
const MAX_DEPTH = 32;

/** `text` with every lone surrogate replaced by U+FFFD. Exported for the test. */
export function wellFormed(text: string): string {
  return ANY_SURROGATE.test(text) ? text.replace(LONE, REPLACEMENT) : text;
}

/**
 * Repairs `value` IN PLACE (arrays and objects) and returns it (or the
 * repaired string). Exported for the test; the hook is the only production
 * caller.
 */
export function repairLoneSurrogates(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return wellFormed(value);
  if (depth > MAX_DEPTH || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = repairLoneSurrogates(value[i], depth + 1);
    return value;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const repaired = repairLoneSurrogates(record[key], depth + 1);
    const fixedKey = wellFormed(key);
    if (fixedKey !== key) {
      delete record[key];
      record[fixedKey] = repaired;
    } else if (repaired !== record[key]) {
      record[key] = repaired;
    }
  }
  return record;
}

/**
 * Registered beside the NUL guard, after the body parsers and before the
 * routes, so the handlers and their schemas only ever see well-formed text.
 */
export function installSurrogateRepair(app: FastifyInstance): void {
  app.addHook("preValidation", async (request: FastifyRequest) => {
    if (request.body != null) request.body = repairLoneSurrogates(request.body);
    if (request.query != null && typeof request.query === "object") {
      repairLoneSurrogates(request.query);
    }
  });
}
