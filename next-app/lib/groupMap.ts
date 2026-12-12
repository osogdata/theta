/**
 * The parts of the groups map that are plain arithmetic, kept out of the
 * Leaflet component so they can be tested without a map.
 */

/** The shape of `L.MarkerCluster` this file reads — private fields, see below. */
export interface ClusterNode {
  _zoom: number;
  _childClusters: ClusterNode[];
  _markers: unknown[];
}

/**
 * THE ZOOM WHERE A CLUSTER FIRST BREAKS INTO TWO OR MORE.
 *
 * markercluster's own click fits the cluster's bounds, and at that zoom two
 * places a few pixels apart are still one cluster — a click that zoomed and
 * changed nothing. Each cluster holds its children one zoom further in, so the
 * first level with more than one child is where it splits. There is no public
 * API for the tree; these are the library's own fields.
 */
export function splitZoom(cluster: ClusterNode): number {
  let node = cluster;
  while (node._childClusters.length === 1 && node._markers.length === 0) {
    node = node._childClusters[0]!;
  }
  return node._zoom + 1;
}

/**
 * Every cluster in the brand's violet, whatever it holds (2026-12-10): the
 * number says how many groups are under it, so markercluster's three colour
 * steps (green, yellow, orange) by size said nothing the number did not.
 * Without a `marker-cluster-small|medium|large` class its default stylesheet
 * keeps the shape and drops the colours, which `GroupExploreMapInner` sets.
 */
export const BUBBLE_CLASS = "marker-cluster gm-cluster";

export type PopoverSide = "above" | "below" | "right" | "left";

/** The least room between a popover and the map's edge: it never touches it. */
export const POPOVER_MARGIN = 12;

export interface PopoverPlace {
  left: number;
  top: number;
  side: PopoverSide;
  /** Where the tip points from, along the edge that faces the point. */
  tip: number;
}

/**
 * WHERE A POPOVER GOES SO THE MAP'S EDGE NEVER CUTS IT (Thea, 2026-10-26).
 * Above the point if it fits, else below, else to the right, else to the
 * left; if nothing fits, the side with the most room. Slid along that side to
 * stay inside the map, and the tip keeps pointing at the point.
 *
 * `gap` is the point's radius plus the tip: the popover never covers the
 * point it belongs to while there is room.
 */
export function placePopover(
  map: { x: number; y: number },
  point: { x: number; y: number },
  size: { w: number; h: number },
  gap = 26,
  margin = POPOVER_MARGIN,
): PopoverPlace {
  const room: Record<PopoverSide, number> = {
    above: point.y - gap - margin,
    below: map.y - point.y - gap - margin,
    right: map.x - point.x - gap - margin,
    left: point.x - gap - margin,
  };
  const fits = (side: PopoverSide) => room[side] >= (side === "above" || side === "below" ? size.h : size.w);
  const order: PopoverSide[] = ["above", "below", "right", "left"];
  const side = order.find(fits) ?? order.reduce((best, s) => (room[s] > room[best] ? s : best));
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

  if (side === "above" || side === "below") {
    const left = clamp(point.x - size.w / 2, margin, map.x - size.w - margin);
    const top = side === "above" ? point.y - gap - size.h : point.y + gap;
    return { left, top: clamp(top, margin, map.y - size.h - margin), side, tip: clamp(point.x - left, 16, size.w - 16) };
  }
  const top = clamp(point.y - size.h / 2, margin, map.y - size.h - margin);
  const left = side === "right" ? point.x + gap : point.x - gap - size.w;
  return { left: clamp(left, margin, map.x - size.w - margin), top, side, tip: clamp(point.y - top, 16, size.h - 16) };
}

/**
 * HOW TALL A PLACE'S LIST OPENS, from the count on its point — so it opens at
 * its full height at once, not short and then growing as the groups arrive.
 * Up to five rows whole; from six, five and a half, the half row saying there
 * is more to scroll to (Thea, 2026-10-26).
 */
export function placeListHeight(groupCount: number, rowHeight: number): number {
  const rows = groupCount <= 5 ? Math.max(groupCount, 1) : 5.5;
  return Math.round(rows * rowHeight);
}

/**
 * WHERE ON THE MAP'S EDGE AN ARROW POINTS TOWARD `to`, seen from the middle
 * (Thea, 2026-10-26): the ray from the centre to the point, cut where it
 * meets the edge `inset` px in. `angle` is the ray's, in degrees, 0 = right.
 */
export function edgeArrow(map: { x: number; y: number }, to: { x: number; y: number }, inset = 28) {
  const cx = map.x / 2, cy = map.y / 2;
  const dx = to.x - cx, dy = to.y - cy;
  const scale = Math.min(
    dx === 0 ? Infinity : (cx - inset) / Math.abs(dx),
    dy === 0 ? Infinity : (cy - inset) / Math.abs(dy),
  );
  return { x: cx + dx * scale, y: cy + dy * scale, angle: (Math.atan2(dy, dx) * 180) / Math.PI };
}
