import { describe, expect, it } from "vitest";
import { avatarSize, gridShape, pickTiles } from "../gridLayout";
import type { RemotePeer } from "../session";

const peer = (i: number, lastSpokeAt = 0): RemotePeer => ({
  userId: i, identity: String(i), video: null, audioOn: true, hasMedia: true, speaking: false, lastSpokeAt, joinedAt: i,
});

describe("gridShape", () => {
  it.each([
    [1, [1]],
    [2, [1, 1]],
    [3, [2, 1]],
    [4, [2, 2]],
    [5, [2, 2, 1]],
    [6, [2, 2, 2]],
  ])("%i tiles", (n, rows) => expect(gridShape(n).rows).toEqual(rows));
});

describe("pickTiles", () => {
  it("pickTiles keeps the 6 latest speakers in join order", () => {
    const remotes = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => peer(i, i === 2 || i === 5 ? 0 : i * 10));
    const { grid, overflow } = pickTiles(remotes);
    expect(grid.map((p) => p.userId)).toEqual([1, 3, 4, 6, 7, 8]);
    expect(overflow.map((p) => p.userId)).toEqual([2, 5]);
  });

  it("15 remotes give 6 in the grid and 9 in the overflow", () => {
    const { grid, overflow } = pickTiles(Array.from({ length: 15 }, (_, i) => peer(i + 1, i)));
    expect(grid).toHaveLength(6);
    expect(overflow).toHaveLength(9);
  });

  it("fewer than the maximum all go in the grid", () => {
    expect(pickTiles([peer(1), peer(2)]).overflow).toEqual([]);
  });
});

describe("avatarSize", () => {
  it("follows the tile width", () => {
    expect(avatarSize(300)).toBe(112);
    expect(avatarSize(181)).toBe(112);
    expect(avatarSize(180)).toBe(96);
    expect(avatarSize(103)).toBe(96);
    expect(avatarSize(102)).toBe(66);
    expect(avatarSize(80)).toBe(44);
  });
});
