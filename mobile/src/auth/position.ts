/**
 * THE FURTHEST DATABASE POSITION THE APP HAS SEEN — OSO-1924.
 *
 * Every API answer carries `X-Theta-Position`: how far the database instance
 * that answered had got (backend/src/db/position.ts). The app sends the
 * furthest one back on every request, so no instance behind it answers: a
 * message just sent, or one that just arrived, cannot vanish on the next poll
 * and come back on the one after.
 *
 * In memory: a cold start begins from nothing. The web's copy of these lines is
 * packages/api-client/src/position.ts; the app does not depend on that package.
 */
export const POSITION_HEADER = "X-Theta-Position";

const POSITION_PATTERN = /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i;

/** Is `a` further than `b`? Each half fits a number; no BigInt needed. */
function isFurther(a: string, b: string): boolean {
  const [aHi = 0, aLo = 0] = a.split("/").map((h) => parseInt(h, 16));
  const [bHi = 0, bLo = 0] = b.split("/").map((h) => parseInt(h, 16));
  return aHi !== bHi ? aHi > bHi : aLo > bLo;
}

let furthest: string | null = null;

/** The value to send, or null before any answer has said one. */
export function currentPosition(): string | null {
  return furthest;
}

/** Keep `seen` if it is further than what is held; anything malformed is ignored. */
export function notePosition(seen: string | null | undefined): void {
  if (!seen || !POSITION_PATTERN.test(seen)) return;
  if (furthest === null || isFurther(seen, furthest)) furthest = seen;
}
