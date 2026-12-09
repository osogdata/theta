import { config } from "../../config.ts";
import { Problem } from "../../http/problems.ts";
import { PointSchema } from "../../schemas/places.ts";
import { roundPoint, type Point } from "./areas.ts";

/**
 * Address search for the pin picker: Klimadatastyrelsen's Bifrost, `POST
 * /resolve`. GSearch, which this used before, closed with Dataforsyningen's
 * move to a new platform on 2026-11-30 (THETA-APP-2D). Docs:
 * https://bifrost.dataforsyningen.dk/docs/da/ (`llms-full.txt` there is all of it).
 *
 * The answer is `{ matches: [{ result, point }] }`: `result` is the display
 * text, and `point` a GeoJSON `Point` in EPSG:25832 (UTM zone 32N, metres),
 * the only system Bifrost answers in. `test/fixtures/bifrost-resolve.json` is a
 * real answer. Bifrost is not a type-ahead: a half-typed word gets the closest
 * whole names, and the field waits for a pause in typing.
 *
 * The query and the key go in the body and a header, never the URL. The
 * user's query is personal data (an address): it is never logged here.
 */

const TIMEOUT_MS = 5_000;
const MAX_HITS = 8;
const PIN_KINDS = ["entrance", "unit", "street"];

// UTM zone 32N on GRS80 (ETRS89, within a metre of WGS84 here) back to
// degrees: Krüger's series to the third order, far finer than a pin's six decimals.
const N = 1 / 298.257222101 / (2 - 1 / 298.257222101);
const A = (6_378_137 / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);
const BETA = [N / 2 - (2 * N ** 2) / 3 + (37 * N ** 3) / 96, N ** 2 / 48 + N ** 3 / 15, (17 * N ** 3) / 480];
const DELTA = [2 * N - (2 * N ** 2) / 3 - 2 * N ** 3, (7 * N ** 2) / 3 - (8 * N ** 3) / 5, (56 * N ** 3) / 15];
const K0 = 0.9996;

/** EPSG:25832 easting and northing to a point in Denmark; null outside it. */
export function fromUtm32(value: unknown): Point | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const [easting, northing] = value as unknown[];
  if (typeof easting !== "number" || typeof northing !== "number") return null;
  const xi = northing / (K0 * A);
  const eta = (easting - 500_000) / (K0 * A);
  let xiP = xi;
  let etaP = eta;
  BETA.forEach((b, i) => {
    const j = 2 * (i + 1);
    xiP -= b * Math.sin(j * xi) * Math.cosh(j * eta);
    etaP -= b * Math.cos(j * xi) * Math.sinh(j * eta);
  });
  const chi = Math.asin(Math.sin(xiP) / Math.cosh(etaP));
  const lat = chi + DELTA.reduce((sum, d, i) => sum + d * Math.sin(2 * (i + 1) * chi), 0);
  const lng = 9 * (Math.PI / 180) + Math.atan(Math.sinh(etaP) / Math.cos(xiP));
  const parsed = PointSchema.safeParse({ lat: (lat * 180) / Math.PI, lng: (lng * 180) / Math.PI });
  return parsed.success ? parsed.data : null;
}

/**
 * The reason goes to the log and Sentry as the problem's cause (THETA-APP-2D:
 * thousands of "virker ikke lige nu" and no way to tell a 429 from a timeout).
 * Built from the status or the error's name only: never the request, which
 * carries the key and the typed address.
 */
function unavailable(why: string): Problem {
  return new Problem("placesUnavailable", { cause: new Error(why) });
}

export type PlaceHit = { label: string; point: Point };

export async function searchPlaces(q: string, fetchImpl: typeof fetch = fetch): Promise<PlaceHit[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  const { DATAFORSYNINGEN_TOKEN: token, BIFROST_URL: base } = config();
  // Unconfigured is a deployment choice (one boot warning says so), not a fault to page about.
  if (!token) throw new Problem("placesUnavailable", { expected: true });

  let res: Response;
  try {
    res = await fetchImpl(`${base.replace(/\/+$/, "")}/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ input: term, limit: MAX_HITS }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const code = (e as { cause?: { code?: unknown } }).cause?.code;
    throw unavailable(`Bifrost unreachable: ${(e as Error).name}${typeof code === "string" ? ` ${code}` : ""}`);
  }
  if (!res.ok) throw unavailable(`Bifrost ${res.status}`);
  // The timeout covers the body too: a stalled one is a TimeoutError, not a bad answer.
  const body: unknown = await res.json().catch((e: Error) => e);
  if (body instanceof Error) throw unavailable(`Bifrost ${res.status}: body ${body.name}`);
  const matches = (body as { matches?: unknown } | null)?.matches;
  if (!Array.isArray(matches)) throw unavailable(`Bifrost ${res.status}: no matches list`);

  const hits: PlaceHit[] = [];
  for (const raw of matches) {
    // An address (`entrance`, `unit`) or a road, whose point is its middle: a
    // town or an area would be a pin anywhere inside it, and the pin picker
    // offers areas as areas already.
    const refs = (raw as { refs?: Record<string, unknown> } | null)?.refs ?? {};
    if (!PIN_KINDS.some((kind) => kind in refs)) continue;
    const label = (raw as { result?: unknown } | null)?.result;
    const coordinates = (raw as { point?: { coordinates?: unknown } } | null)?.point?.coordinates;
    // Six decimals, as a stored pin is (roundPoint): a picked hit then equals what is saved.
    const point = roundPoint(fromUtm32(coordinates));
    if (typeof label === "string" && label !== "" && point) hits.push({ label, point });
    if (hits.length === MAX_HITS) break;
  }
  return hits;
}
