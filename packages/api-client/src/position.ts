/**
 * THE FURTHEST DATABASE POSITION THIS CLIENT HAS SEEN — OSO-1924.
 *
 * Every API answer carries `X-Theta-Position`: how far the database instance
 * that answered had got (backend/src/db/position.ts). Sending the furthest one
 * back on every request means no instance behind it answers, so the reader
 * never sees the database go backwards: a message just sent, or one that just
 * arrived, cannot vanish on the next poll and come back on the one after.
 *
 * Held per client, in memory. A reload starts from nothing, which is what a
 * reload always was. Native has its own copy of these few lines
 * (mobile/src/auth/position.ts): it does not depend on this package.
 */
export const POSITION_HEADER = "X-Theta-Position";

const POSITION_PATTERN = /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i;

/** Is `a` further than `b`? Each half fits a number; no BigInt needed. */
function isFurther(a: string, b: string): boolean {
  const [aHi = 0, aLo = 0] = a.split("/").map((h) => parseInt(h, 16));
  const [bHi = 0, bLo = 0] = b.split("/").map((h) => parseInt(h, 16));
  return aHi !== bHi ? aHi > bHi : aLo > bLo;
}

export interface PositionTracker {
  /** The value to send, or null before any answer has said one. */
  current(): string | null;
  /** Keep `seen` if it is further than what is held; anything malformed is ignored. */
  note(seen: string | null | undefined): void;
}

export function createPositionTracker(): PositionTracker {
  let furthest: string | null = null;
  return {
    current: () => furthest,
    note(seen) {
      if (!seen || !POSITION_PATTERN.test(seen)) return;
      if (furthest === null || isFurther(seen, furthest)) furthest = seen;
    },
  };
}
