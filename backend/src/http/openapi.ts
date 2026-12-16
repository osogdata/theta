import swagger from "@fastify/swagger";
import type { FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
} from "fastify-type-provider-zod";

/**
 * The OpenAPI document — §3.3.
 *
 * `@fastify/swagger` collects every route's Zod schema (converted by
 * `fastify-type-provider-zod`) into an OpenAPI 3.1 document, which
 * `scripts/dump-openapi.ts` writes to `backend/openapi.json` and commits. That
 * file is the contract: it is what the client is generated from, what CI
 * diffs, and what a human reads when they want to know what the API does.
 *
 * Registered on the root and still only documenting /api/v1:
 * `@fastify/swagger` is wrapped in `fastify-plugin`, so registering it inside
 * the `/api/v1` scope would attach it to the PARENT anyway — its `onRoute`
 * hook sees the whole route table no matter where it is registered. Rather
 * than pretend otherwise, it is registered here, on the root, and the
 * transform below marks everything outside `/api/v1` as `hide: true`.
 *
 * That is not cosmetic. The ~148 `/theta/*` routes carry no Fastify schema at
 * all (they parse with Zod by hand inside the handler), so documenting them
 * would produce ~148 operations with no parameters, no bodies and no
 * responses — a document that looks complete and describes nothing. The
 * contract covers the surface that HAS a contract.
 *
 * The paths drop the prefix and `servers` carries it.
 * D1: the same route table answers at `/api/v1` (same-origin, for web) and at
 * `https://api.theta.dk/v1` (for Expo). One document with `paths: {"/me": …}`
 * and two servers says exactly that. The alternative — baking `/api/v1` into
 * every path — would make the Expo base URL a second, contradicting statement.
 */

/** Bumped when the DOCUMENT's own shape changes, not per deploy (D17). */
const DOCUMENT_VERSION = "1.0.0";

export async function installOpenapi(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Theta API",
        version: DOCUMENT_VERSION,
        description:
          "The Theta platform API. Every response is enveloped " +
          "(`{data, page?, meta}`), every collection is cursor-paged, every " +
          "error is `{error: {code, message, fields?}}` with a Danish " +
          "`message` and a machine-readable `code`, and a denied read is a " +
          "404 that is byte-identical to a missing one. " +
          "See theta-internal/port/api-design/20-SPEC.md.",
      },
      servers: [
        { url: "/api/v1", description: "Same-origin (web)" },
        { url: "https://api.theta.dk/v1", description: "Expo / native" },
      ],
      tags: [
        { name: "meta", description: "Platform constants and session identity" },
      ],
    },
    transform: (args) => {
      // Everything that is not the new surface is hidden — see the note above.
      if (!args.url.startsWith("/api/v1")) {
        return { schema: { ...args.schema, hide: true }, url: args.url };
      }
      const transformed = jsonSchemaTransform(args);
      return {
        ...transformed,
        url: transformed.url.replace(/^\/api\/v1/, "") || "/",
      };
    },
    // Lifts every schema carrying `.meta({id})` into components/schemas and
    // leaves a $ref behind. Without it the generated client has no `Me` type,
    // only an anonymous object repeated at every use (§3.2, rule 1).
    transformObject: (args) => optionalBodies(nullableAsAnyOf(jsonSchemaTransformObject(args))),
  });
}

type Operation = { requestBody?: { required?: boolean; content?: Record<string, { schema?: { anyOf?: { type?: string }[] } }> } };

/**
 * `@fastify/swagger` marks every request body `required`, because Fastify
 * refuses a missing one when a route declares a body schema. A schema that
 * accepts `null` (`.nullish()`) is the exception: Fastify hands an empty POST
 * to the validator as `null`, so that body really is optional. The document
 * has to say so, or adding one to a route that had none reads as a breaking
 * change (oasdiff `request-body-added-required`), and a client generated from
 * it would have to send one.
 */
function optionalBodies<T>(doc: T): T {
  const paths = (doc as { paths?: Record<string, Record<string, Operation>> }).paths ?? {};
  for (const operations of Object.values(paths)) {
    for (const { requestBody } of Object.values(operations)) {
      const schema = requestBody?.content?.["application/json"]?.schema;
      if (requestBody && schema?.anyOf?.some((s) => s.type === "null")) requestBody.required = false;
    }
  }
  return doc;
}

/**
 * zod 4.6 started emitting a nullable primitive as `type: ["string", "null"]`
 * where 4.4 wrote `anyOf: [{type: "string"}, {type: "null"}]`. Both mean the
 * same in JSON Schema 2020-12, but oasdiff reads the switch as "list-of-types
 * narrowed by removing null" on every such request property (a false
 * breaking change), and it churned ~200 places in openapi.json for nothing.
 * So the document keeps the `anyOf` spelling: every multi-type `type` array
 * (`[T, "null"]`, and the odd primitive union) is rewritten back to one
 * `anyOf` branch per type, in place, everywhere in the doc. Only bare type
 * arrays are produced this way; zod still writes `anyOf` itself whenever a
 * branch carries more than a `type`.
 */
function nullableAsAnyOf<T>(doc: T): T {
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const type = record.type;
    if (Array.isArray(type) && type.length > 1 && !("anyOf" in record)) {
      delete record.type;
      record.anyOf = type.map((t) => ({ type: t }));
    }
    Object.values(record).forEach(visit);
  };
  visit(doc);
  return doc;
}
