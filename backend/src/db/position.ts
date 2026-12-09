import { sql } from "drizzle-orm";
import { db } from "./client.ts";

/**
 * HOW FAR THE DATABASE HAD GOT — OSO-1924.
 *
 * GET bodies run on the read pool, which is any instance of the cluster: the
 * primary or one of the replicas, each at its own point in replaying the
 * primary's WAL (src/data/context.ts `withReplicaData`). Two reads in a row
 * can therefore land on instances that disagree, and on launch evening they
 * disagreed for seconds: a message somebody had just sent showed, vanished
 * when the next poll hit a replica that had not replayed it, and came back on
 * the one after — on the sender's screen and the reader's alike. The same
 * goes for a comment, a reply, a reaction: anything read on a poll.
 *
 * Postgres numbers every change it makes: the WAL position (an LSN, written
 * `16/B374D848`). The primary knows how far it has written, a replica how far
 * it has replayed. So every response says the position it was read at
 * (`X-Theta-Position`), the client sends back the furthest it has seen, and a
 * replica that has not replayed that far does not answer: the primary does.
 * The client then never sees the database go backwards, its own writes
 * included, wherever the reads land.
 *
 * A HEADER, NOT `meta`, against the rule in src/http/envelope.ts, because the
 * clients' transports have to read it on every response without parsing the
 * body, and send it on every request. Nothing breaks if a proxy drops it: the
 * client sends nothing back, and reads land where they did before.
 *
 * The position is over-stated rather than under-stated wherever there is a
 * choice — read at the END of a transaction, and after the COMMIT of a write —
 * because a client told "you have seen up to here" must really have seen no
 * further. Over-stating only sends a read to the primary that a replica could
 * have answered.
 */
export const POSITION_HEADER = "x-theta-position";

/** `16/B374D848`: two hex halves of a 64-bit LSN, as Postgres prints them. */
const POSITION_PATTERN = /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i;

/** The header as a client sent it, or `null` when it is missing or not a position. */
export function parsePosition(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) return null;
  const trimmed = value.trim();
  return POSITION_PATTERN.test(trimmed) ? trimmed.toUpperCase() : null;
}

/** Is `a` further than `b`? Each half fits a number. */
function isFurther(a: string, b: string): boolean {
  const [aHi = 0, aLo = 0] = a.split("/").map((h) => parseInt(h, 16));
  const [bHi = 0, bLo = 0] = b.split("/").map((h) => parseInt(h, 16));
  return aHi !== bHi ? aHi > bHi : aLo > bLo;
}

/** The further of two positions; `null` counts as nothing seen. */
export function laterPosition(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return isFurther(b, a) ? b : a;
}

/**
 * Where the instance this runs on stands: on a replica, how far it has
 * replayed; on the primary, how far it has written. One expression for both,
 * because the read pool may hand a "replica" transaction to the primary.
 */
export const INSTANCE_POSITION = sql`(CASE WHEN pg_is_in_recovery()
  THEN pg_last_wal_replay_lsn() ELSE pg_current_wal_lsn() END)`;

/** The primary's position now: asked AFTER a write commits, so it covers the write. */
export async function primaryPosition(): Promise<string | null> {
  const rows = await db.execute<{ position: string | null }>(
    sql`SELECT pg_current_wal_lsn()::text AS position`,
  );
  return [...rows][0]?.position ?? null;
}

/**
 * A replica transaction refused before it read anything: the instance has not
 * replayed as far as the client has already seen. `withReplicaData` runs the
 * body on the primary instead (outcome `behind`).
 */
export class ReplicaBehindError extends Error {
  readonly code = "THETA_REPLICA_BEHIND";
  constructor() {
    super("replica has not replayed as far as the client has seen");
  }
}
