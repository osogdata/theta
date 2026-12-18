import PLACE_NAMES from "../groups/place-names.json" with { type: "json" };
import { t } from "../../lib/i18n.ts";
import eventMessages from "../../messages/events.ts";
import { areasAt, areaTier, type Point } from "./areas.ts";

const NAMES = PLACE_NAMES as Record<string, string>;

/**
 * OSO-2357: an area as a person reads it, the way the web's `locationLabel`
 * writes it: "8000 Aarhus C" for a postnummer, "Aarhus Kommune" for a
 * kommune. Null for the coarser tiers and for a token with no name: a region
 * is too wide to stand for a point to search around.
 */
export function areaLabel(token: string): string | null {
  const name = Object.hasOwn(NAMES, token) ? NAMES[token] : undefined;
  if (!name) return null;
  const code = token.split(":")[1] ?? "";
  if (token.startsWith("postnummer:")) return `${code} ${name}`;
  if (token.startsWith("kommune:")) return t(eventMessages).municipality(name);
  return null;
}

/** True for an area narrow enough to search "10 km around": a postnummer or a kommune. */
export function areaIsNarrow(token: string): boolean {
  return areaTier(token) <= 1;
}

/** The most specific area at `p` that has a label, or null outside Denmark. */
export function labelAt(p: Point): string | null {
  for (const token of areasAt(p)) {
    const label = areaLabel(token);
    if (label) return label;
  }
  return null;
}
