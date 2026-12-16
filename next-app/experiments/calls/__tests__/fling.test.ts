import { describe, it, expect } from "vitest";
import { projectToEdge } from "../fling";

const bounds = { width: 400, height: 800 } as DOMRect;
const size = { w: 90, h: 160 };

describe("projectToEdge", () => {
  it("slow release snaps to nearest edge", () => {
    expect(projectToEdge({ x: 100, y: 200 }, { x: 100, y: 0 }, bounds, size)).toEqual({ x: 4, y: 200 });
    expect(projectToEdge({ x: 230, y: 200 }, { x: -100, y: 0 }, bounds, size)).toEqual({ x: 306, y: 200 });
  });

  it("fast rightward fling lands on right edge", () => {
    expect(projectToEdge({ x: 50, y: 200 }, { x: 2000, y: 0 }, bounds, size).x).toBe(306);
  });

  it("y clamps inside bounds", () => {
    expect(projectToEdge({ x: 100, y: 900 }, { x: 0, y: 0 }, bounds, size).y).toBe(636);
    expect(projectToEdge({ x: 100, y: -50 }, { x: 0, y: 0 }, bounds, size).y).toBe(4);
    expect(projectToEdge({ x: 100, y: 600 }, { x: 0, y: 3000 }, bounds, size).y).toBe(636);
  });
});
