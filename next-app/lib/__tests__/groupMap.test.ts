import { describe, it, expect } from "vitest";
import { BUBBLE_CLASS, splitZoom, placePopover, placeListHeight, edgeArrow, type ClusterNode } from "../groupMap";

const node = (zoom: number, children: ClusterNode[] = [], markers = 0): ClusterNode => ({
  _zoom: zoom,
  _childClusters: children,
  _markers: Array.from({ length: markers }),
});

describe("splitZoom", () => {
  it("is the first zoom with more than one child, however deep", () => {
    const deep = node(7, [node(8, [node(9, [node(10, [], 1), node(10, [], 1)])])]);
    expect(splitZoom(deep)).toBe(10);
  });

  it("a cluster holding a place and a sub-cluster splits one zoom in", () => {
    expect(splitZoom(node(7, [node(8, [], 2)], 1))).toBe(8);
  });
});

describe("BUBBLE_CLASS", () => {
  it("is one look for every cluster, not markercluster's colour steps by size", () => {
    expect(BUBBLE_CLASS).not.toMatch(/marker-cluster-(small|medium|large)/);
  });
});

describe("placePopover", () => {
  const map = { x: 800, y: 600 };
  const size = { w: 240, h: 150 };
  it("opens above the point when it fits, centred on it", () => {
    expect(placePopover(map, { x: 400, y: 400 }, size)).toEqual({ left: 280, top: 224, side: "above", tip: 120 });
  });
  it("opens below a point near the top", () => {
    expect(placePopover(map, { x: 400, y: 60 }, size)).toMatchObject({ side: "below", top: 86 });
  });
  it("slides along the edge near a side, the tip still on the point", () => {
    expect(placePopover(map, { x: 30, y: 400 }, size)).toMatchObject({ side: "above", left: 12, tip: 18 });
  });
  it("opens to the side when neither above nor below has room", () => {
    expect(placePopover({ x: 800, y: 300 }, { x: 100, y: 150 }, { w: 240, h: 200 })).toMatchObject({ side: "right", left: 126 });
    expect(placePopover({ x: 800, y: 300 }, { x: 700, y: 150 }, { w: 240, h: 200 })).toMatchObject({ side: "left", left: 434 });
  });
});

describe("placeListHeight", () => {
  it("fits up to five groups whole, and shows half of a sixth beyond that", () => {
    expect(placeListHeight(3, 52)).toBe(156);
    expect(placeListHeight(5, 52)).toBe(260);
    expect(placeListHeight(6, 52)).toBe(286);
    expect(placeListHeight(498, 52)).toBe(286);
  });
});

describe("edgeArrow", () => {
  const map = { x: 800, y: 600 };
  it("sits on the edge the results lie beyond, pointing at them", () => {
    expect(edgeArrow(map, { x: 2000, y: 300 })).toEqual({ x: 772, y: 300, angle: 0 });
    expect(edgeArrow(map, { x: 400, y: -900 })).toEqual({ x: 400, y: 28, angle: -90 });
  });
  it("meets the nearer edge first going diagonally", () => {
    const a = edgeArrow(map, { x: 1400, y: 1300 });
    expect(a.y).toBeCloseTo(572);
    expect(a.angle).toBeCloseTo(45);
  });
});
