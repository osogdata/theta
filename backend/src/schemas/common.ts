import { z } from "zod";
import { t } from "../lib/i18n.ts";
import authMessages from "../messages/auth.ts";

/**
 * Shared schema pieces.
 *
 * `src/schemas/` is the SOURCE OF TRUTH for the wire (§3.1). A response schema
 * is not documentation of a serializer — it IS the serializer: the Zod
 * serializerCompiler strips every key the schema does not name, which is the
 * mechanical property that makes a Drizzle row unable to leak a column the
 * contract never declared. That is what replaces the 130 hand-maintained field
 * names in `CONVENTIONS.md §2.5`, where the survey found every naming drift.
 *
 * Rules, from §1.2 / D2 / D14, applied in every file here:
 *   - fields are `camelCase`; enum VALUES are the Postgres labels
 *     (`lower_snake_case`); nothing is named after Discourse;
 *   - timestamps are `…At`, ISO-8601 with an offset; counts end in `Count`;
 *     booleans start with `is`/`has`/`can`;
 *   - an absent optional is `null`, never a missing key — so nullable, not
 *     optional, on anything a client renders.
 *
 * Every reusable schema carries `.meta({ id: "…" })`. That is not decoration:
 * Zod 4's `id` is what makes `@fastify/swagger` emit
 * `components/schemas/Group` and a `$ref` at each use, which is what gives the
 * generated client a NAMED `Group` type instead of forty anonymous structural
 * blobs. Leave it off and the client is unusable.
 */

/**
 * A numeric entity id, tagged so the client generator can brand it.
 *
 * §0.3: prefixed opaque ids (`grp_1487`) were rejected — they cost every psql
 * session and every curl a decoding step. What was worth keeping from that
 * argument is recovered here for free: `x-theta-entity` travels into
 * `openapi.json`, and `packages/api-client/scripts/generate.ts` maps it to
 * `EntityId<"group">`, so passing a post id where a group id belongs is a
 * COMPILE error in both consumers, with nothing on the wire.
 */
export function entityId(entity: string): z.ZodNumber {
  return z.number().int().positive().meta({ "x-theta-entity": entity });
}

/** ISO-8601 with an offset. `new Date(x)` on the client, always (D14). */
export const timestamp = (): z.ZodISODateTime => z.iso.datetime({ offset: true });

/**
 * `SiteSetting.min_password_length` is 10 and `User.max_password_length` is
 * 200 on the live instance, and the frontend enforces the minimum in three
 * places. Carried verbatim: a shorter password only ever arrives from a
 * non-browser client, and it must still be refused here.
 *
 * The MAXIMUM is not cosmetic. argon2id hashes whatever it is given, so an
 * unbounded password field is an unbounded amount of KDF work per request —
 * a denial of service with the memory-hard parameters doing the attacker's
 * work for them.
 */
export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;

/**
 * "Jeg er fyldt 18 år", ticked on every sign-up form: Theta is for adults
 * (vilkår for brug). The proof is MitID's birthdate at verification; this is
 * the person's own word at the door, and nothing of it is stored. OPTIONAL
 * WHILE APPS THAT DO NOT SEND IT ARE STILL INSTALLED; to be made required.
 */
export const confirmedAdultField = () => z.literal(true).optional();

export const passwordField = (): z.ZodString =>
  z
    .string()
    .min(MIN_PASSWORD, { error: () => t(authMessages).passwordTooShort(MIN_PASSWORD) })
    .max(MAX_PASSWORD, { error: () => t(authMessages).passwordTooLong });
