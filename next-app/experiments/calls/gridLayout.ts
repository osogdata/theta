import type { RemotePeer } from "./session";

/** The 6 who spoke last (ties: who joined first) get tiles, shown in join order; the rest go in the strip. */
export function pickTiles(remotes: RemotePeer[], max = 6): { grid: RemotePeer[]; overflow: RemotePeer[] } {
  const top = new Set(
    remotes
      .map((p, i) => ({ p, i }))
      .sort((a, b) => b.p.lastSpokeAt - a.p.lastSpokeAt || a.i - b.i)
      .slice(0, max)
      .map((e) => e.p),
  );
  return { grid: remotes.filter((p) => top.has(p)), overflow: remotes.filter((p) => !top.has(p)) };
}

/** Columns per row, two columns at most; a lone tile in its row is full width (§7.3). */
export function gridShape(n: number): { rows: number[] } {
  const rows: number[] = [];
  if (n === 2) return { rows: [1, 1] };
  for (let left = n; left > 0; left -= 2) rows.push(Math.min(2, left));
  return { rows };
}

/** The round picture of a tile without video. */
export function avatarSize(tileWidth: number): number {
  if (tileWidth > 180) return 112;
  if (tileWidth > 102) return 96;
  return tileWidth - 36;
}
