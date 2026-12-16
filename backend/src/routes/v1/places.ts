import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { defineRoute, AUTHENTICATED, PUBLIC } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { areaShape } from "../../modules/places/areas.ts";
import { searchPlaces } from "../../modules/places/search.ts";
import { AreaShapeSchema, PlaceHitSchema } from "../../schemas/places.ts";

const SearchQuery = z.strictObject({ q: z.string().max(200) });
const ShapeParams = z.strictObject({ token: z.string().max(40) });

/** The shapes are vendored (boundaries.json): they change with a deploy, not with time. */
const SHAPE_CACHE = "public, max-age=604800";

export async function placesRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/places/search",
    visibility: AUTHENTICATED,
    summary: "Søg efter en adresse til et kortpunkt.",
    description:
      "Address search for the pin picker (OSO-1342): a proxy for Klimadatastyrelsen's " +
      "Bifrost `/resolve`. At most 8 hits, each a display `label` and a `point`. " +
      "A `q` under 2 characters (trimmed) is `[]`. 503 `placesUnavailable` when no " +
      "token is configured or the provider fails or takes over 5 s. Signed in only.",
    schema: { querystring: SearchQuery },
    response: { data: z.array(PlaceHitSchema) },
    handler: async (request) => ok(await searchPlaces(request.query.q)),
  });

  defineRoute(app, {
    method: "GET",
    url: "/places/areas/:token/shape",
    // Public data (the DAGI boundaries), the same for every reader.
    visibility: PUBLIC,
    summary: "Omridset af et område til kortet.",
    description:
      "The outline the \"Placering\" field draws for a chosen area (OSO-1329): the " +
      "simplified polygons of one region, kommune or postnummer token, as `[lat, lng]` " +
      "rings, and their box. 404 for `land:dk` and any token without a shape (some " +
      "Copenhagen postnumre); the client then centres on the place instead. Cached for a week.",
    schema: { params: ShapeParams },
    response: { data: AreaShapeSchema },
    handler: async (request, reply) => {
      const shape = areaShape(request.params.token);
      if (!shape) throw new Problem("notFound");
      reply.header("cache-control", SHAPE_CACHE);
      return ok(shape);
    },
  });
}
