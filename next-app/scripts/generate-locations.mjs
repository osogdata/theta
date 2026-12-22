// Regenerates lib/data/locations.json from DAWA / Dataforsyningen (official
// Danish open data, no API key). Run: `node scripts/generate-locations.mjs`.
//
// Builds a single dataset spanning three administrative tiers so a profile or
// group can pick a base location at any granularity:
//   region:<kode>      e.g. region:1081      → "Region Nordjylland"
//   kommune:<kode>     e.g. kommune:0851     → "Aalborg" (municipality)
//   postnummer:<nr>    e.g. postnummer:9000  → "9000 Aalborg"
//
// Each entry keeps the visual-center coordinate (a point guaranteed to sit
// inside the area) for projecting a single pin on the map.
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const BASE = "https://api.dataforsyningen.dk";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "data", "locations.json");
// The backend's copy of the names: its image cannot read next-app/ (see
// backend/src/modules/groups/place-search.ts).
const BACKEND_NAMES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "backend", "src", "modules", "groups", "place-names.json");

async function fetchTier(path) {
  const res = await fetch(`${BASE}/${path}?format=json&struktur=mini`);
  if (!res.ok) {
    console.error(`DAWA ${path} failed: ${res.status} ${res.statusText}`);
    process.exit(1);
  }
  return res.json();
}

const round = (n) => Number(n.toFixed(5));
const map = {
  // Special nationwide option (not a DAWA entity). Coordinate ≈ the geographic
  // centre of Denmark, used as the map pin for landsdækkende groups.
  "land:dk": { type: "land", navn: "Danmark", lat: 56.25, lon: 9.6 },
  // The rest of the Realm, as whole countries only (OSO-1753). The pins sit on
  // the capitals: Greenland's middle is ice.
  "land:fo": { type: "land", navn: "Færøerne", lat: 62.01, lon: -6.77 },
  "land:gl": { type: "land", navn: "Grønland", lat: 64.18, lon: -51.72 },
};

function add(type, code, navn, x, y) {
  if (!code || x == null || y == null) return;
  map[`${type}:${code}`] = { type, navn, lat: round(y), lon: round(x) };
}

const [regioner, kommuner, postnumre] = await Promise.all([
  fetchTier("regioner"),
  fetchTier("kommuner"),
  fetchTier("postnumre"),
]);

for (const r of regioner) add("region", r.kode, r.navn, r.visueltcenter_x, r.visueltcenter_y);
for (const k of kommuner) add("kommune", k.kode, k.navn, k.visueltcenter_x, k.visueltcenter_y);

const livePostnumre = postnumre.filter((p) => !p.stormodtager); // skip synthetic bulk-recipient codes
for (const p of livePostnumre) add("postnummer", p.nr, p.navn, p.visueltcenter_x, p.visueltcenter_y);

// --- Offshore-pin correction -------------------------------------------------
// A postal district's `visueltcenter` is the visual centre of its *polygon*. For
// coastal and island districts that polygon includes large sea areas, so the
// centre can fall kilometres out to sea (e.g. 7752 Snedsted lands ~63 km into
// the North Sea). Detect those and snap the pin to a real on-land point in the
// same postcode: the matching town place (`steder`, type "by", disambiguated by
// the district bbox), or a representative address where no town matches (beach /
// island districts such as Blåvand, Rømø, Fanø). Only the postnummer tier is
// corrected; regions/kommuner are coarse and not user-reported.
const OFFSHORE_THRESHOLD_M = 3000; // pin >this from nearest address ⇒ likely in water

const haversine = (lat1, lon1, lat2, lon2) => {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};

async function dawa(path, attempt = 1) {
  const res = await fetch(`${BASE}/${path}`);
  if (!res.ok) {
    // DAWA occasionally returns a transient 5xx (e.g. 504) under load; retry a few times.
    if (res.status >= 500 && attempt < 4) {
      await new Promise((r) => setTimeout(r, 500 * attempt));
      return dawa(path, attempt + 1);
    }
    throw new Error(`DAWA ${path} → ${res.status} ${res.statusText}`);
  }
  return res.json();
}

// Bounded-concurrency map so we can reverse-geocode ~1k postcodes politely.
async function pMap(items, worker, concurrency = 10) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await worker(items[idx], idx);
      }
    }),
  );
  return out;
}

// An on-land point inside the postcode: matching town first, else a sample address.
async function onLandPoint(p) {
  const full = await dawa(`postnumre/${p.nr}?format=json`); // full struktur carries bbox
  const bbox = full.bbox; // [minLon, minLat, maxLon, maxLat]
  const inBbox = ([x, y]) =>
    Array.isArray(bbox) && x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3];

  // Town place named like the postcode (e.g. "Snedsted"); fall back to the first
  // word to handle administrative suffixes ("Bedsted Thy" → town "Bedsted"). The
  // bbox filter disambiguates duplicate town names across the country.
  for (const name of [p.navn, p.navn.split(" ")[0]]) {
    const steder = await dawa(`steder?prim%C3%A6rtnavn=${encodeURIComponent(name)}&undertype=by`);
    const hit = steder.find((s) => Array.isArray(s.visueltcenter) && inBbox(s.visueltcenter));
    if (hit) return { x: hit.visueltcenter[0], y: hit.visueltcenter[1], src: `by:${hit.primærtnavn}` };
  }

  // No town match (beach/island districts): any address is on land and in-postcode.
  const addr = await dawa(`adgangsadresser?postnr=${p.nr}&per_side=1&struktur=mini`);
  if (addr[0]) return { x: addr[0].x, y: addr[0].y, src: "adresse" };
  return null;
}

const corrections = await pMap(livePostnumre, async (p) => {
  const x = p.visueltcenter_x;
  const y = p.visueltcenter_y;
  let near;
  try {
    near = await dawa(`adgangsadresser/reverse?x=${x}&y=${y}&struktur=mini`);
  } catch (e) {
    console.warn(`  ! ${p.nr} ${p.navn}: reverse failed (${e.message}); keeping visueltcenter`);
    return null;
  }
  const dist = haversine(y, x, near.y, near.x);
  if (dist <= OFFSHORE_THRESHOLD_M) return null; // pin is on/near land — leave it

  let point;
  try {
    point = await onLandPoint(p);
  } catch (e) {
    console.warn(`  ! ${p.nr} ${p.navn}: lookup failed (${e.message}); keeping visueltcenter`);
    return null;
  }
  if (!point) {
    console.warn(`  ! ${p.nr} ${p.navn}: no on-land point found; keeping visueltcenter`);
    return null;
  }
  map[`postnummer:${p.nr}`] = { type: "postnummer", navn: p.navn, lat: round(point.y), lon: round(point.x) };
  return { nr: p.nr, navn: p.navn, dist: Math.round(dist), src: point.src };
});

const applied = corrections.filter(Boolean).sort((a, b) => b.dist - a.dist);
console.log(`Corrected ${applied.length} offshore postcode pins (>${OFFSHORE_THRESHOLD_M} m from land):`);
for (const c of applied) console.log(`  ${c.nr} ${c.navn} — was ${c.dist} m offshore → ${c.src}`);

// Stable key order so the committed file diffs cleanly on refresh.
const sorted = {};
for (const key of Object.keys(map).sort()) sorted[key] = map[key];

await writeFile(OUT, JSON.stringify(sorted, null, 0) + "\n");
await writeFile(
  BACKEND_NAMES,
  JSON.stringify(Object.fromEntries(Object.entries(sorted).map(([k, e]) => [k, e.navn])), null, 0) + "\n",
);
const counts = Object.values(sorted).reduce((a, e) => ((a[e.type] = (a[e.type] || 0) + 1), a), {});
console.log(`Wrote ${Object.keys(sorted).length} locations to ${OUT}`);
console.log(`  regions: ${counts.region}, kommuner: ${counts.kommune}, postnumre: ${counts.postnummer}`);
