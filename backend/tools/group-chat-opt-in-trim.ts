/**
 * THE ONE-TIME TRIM OF GROUP CHAT SEATS (drizzle/0194), run once in prod
 * AFTER the deploy that brings 0193/0194. A seat the old rule (0097) gave a
 * member who never wrote in that chat is taken, and its member gets the
 * "Chatten i X er nu frivillig" bell row; the rules are in 0194's header.
 *
 *   node --experimental-strip-types tools/group-chat-opt-in-trim.ts --dry-run
 *   node --experimental-strip-types tools/group-chat-opt-in-trim.ts
 *
 * in the backend pod (`kubectl -n theta exec deploy/theta-backend -c backend
 * -- …`). It connects as the OWNER: DATABASE_ADMIN_URL, or DATABASE_URL when
 * that is not set (the functions are not granted to `theta_app`), with TLS
 * when DATABASE_CA_FILE is set, as the service does.
 *
 * `--dry-run` counts what would go, chat by chat, and changes nothing.
 * Otherwise it calls `app_group_chat_keep_writers(chat, batch)` until it
 * takes nothing more, each call in its own short transaction, with a short
 * pause between them: a member's own write to a seat (a mark-read) waits for
 * one batch at most. A seat the serving build had locked is skipped, not
 * waited on; the tool counts again at the end and goes back for those.
 *
 * SAFE TO STOP AND RUN AGAIN. Every batch commits on its own and a taken
 * seat's notice is written in the same statement, so a run that crashed is
 * resumed by running it again, and a second complete run takes nothing and
 * tells nobody twice. Seats taken after the deploy (a "Deltag" since) are
 * never candidates: 0194's cutoff guard.
 *
 * Exits 0 when nothing is left to trim, 1 on an error or if seats are still
 * left after three passes.
 */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { databaseSsl } from "../src/db/tls.ts";

export interface ChatPlan {
  conversationId: number;
  seats: number;
  notices: number;
}

/** What the trim would take now, per group chat with anything to take. */
export async function trimPlan(sql: postgres.Sql): Promise<ChatPlan[]> {
  const rows = await sql<{ id: string; seats: string; notices: string }[]>`
    SELECT c.id, count(*) AS seats, count(*) FILTER (WHERE t.notify) AS notices
      FROM conversations c
     CROSS JOIN LATERAL app_group_chat_trim_candidates(c.id) t
     WHERE c.group_id IS NOT NULL
     GROUP BY c.id
     ORDER BY c.id`;
  return rows.map((r) => ({ conversationId: Number(r.id), seats: Number(r.seats), notices: Number(r.notices) }));
}

export interface TrimResult {
  chats: number;
  seats: number;
  notices: number;
  dismissed: number;
  /** Milliseconds per batch transaction, in the order they ran. */
  batchMs: number[];
  /** Candidates still there after the last pass (seats locked every time). */
  left: number;
}

export interface TrimOptions {
  batchSize?: number;
  pauseMs?: number;
  passes?: number;
  log?: (line: string) => void;
}

// A batch that met a deadlock or the lock timeout rolled back whole: try again.
const RETRYABLE = new Set(["40P01", "55P03", "40001"]);

async function batch(
  sql: postgres.Sql,
  conversationId: number,
  batchSize: number,
): Promise<{ removed: number; told: number; dismissed: number; ms: number }> {
  for (let attempt = 1; ; attempt++) {
    const start = performance.now();
    try {
      // READ COMMITTED, whatever the role's default: the batch's second
      // statement must see messages committed after its first (0194).
      const [row] = await sql.begin("isolation level read committed", async (tx) => {
        // Never queue long behind the serving build while holding seats.
        await tx`SET LOCAL lock_timeout = '2s'`;
        return tx<{ removed: number; told: number; dismissed: number }[]>`
          SELECT removed, told, dismissed FROM app_group_chat_keep_writers(${conversationId}, ${batchSize})`;
      });
      return { ...row!, ms: performance.now() - start };
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (attempt >= 5 || !code || !RETRYABLE.has(code)) throw err;
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
  }
}

export async function trimGroupChats(sql: postgres.Sql, opts: TrimOptions = {}): Promise<TrimResult> {
  const { batchSize = 500, pauseMs = 50, passes = 3, log = () => {} } = opts;
  const result: TrimResult = { chats: 0, seats: 0, notices: 0, dismissed: 0, batchMs: [], left: 0 };
  let plan = await trimPlan(sql);
  for (let pass = 1; plan.length > 0 && pass <= passes; pass++) {
    const total = plan.reduce((n, c) => n + c.seats, 0);
    log(`pass ${pass}: ${plan.length} chats, ${total} seats to take`);
    let lastLog = performance.now();
    for (const [i, chat] of plan.entries()) {
      for (;;) {
        const b = await batch(sql, chat.conversationId, batchSize);
        result.batchMs.push(b.ms);
        result.seats += b.removed;
        result.notices += b.told;
        result.dismissed += b.dismissed;
        if (b.removed === 0) break;
        if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
      }
      if (pass === 1) result.chats++;
      if (performance.now() - lastLog > 5000 || i === plan.length - 1) {
        lastLog = performance.now();
        log(
          `  chats ${i + 1}/${plan.length}, seats taken ${result.seats}, ` +
            `notices ${result.notices}, 1016s read ${result.dismissed}`,
        );
      }
    }
    plan = await trimPlan(sql);
  }
  result.left = plan.reduce((n, c) => n + c.seats, 0);
  return result;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      batch: { type: "string", default: "500" },
      "pause-ms": { type: "string", default: "50" },
    },
  });
  const batchSize = Number(values.batch);
  const pauseMs = Number(values["pause-ms"]);
  if (!Number.isInteger(batchSize) || batchSize < 1 || !Number.isInteger(pauseMs) || pauseMs < 0) {
    console.error("usage: group-chat-opt-in-trim.ts [--dry-run] [--batch 500] [--pause-ms 50]");
    return 1;
  }
  const url = process.env["DATABASE_ADMIN_URL"] || process.env["DATABASE_URL"];
  if (!url) {
    console.error("group-chat-opt-in-trim: set DATABASE_ADMIN_URL (the owner) or DATABASE_URL");
    return 1;
  }
  const sql = postgres(url, { max: 1, onnotice: () => {}, ssl: databaseSsl() });
  try {
    const [cutoff] = await sql<{ at: Date }[]>`SELECT app_group_chat_opt_in_cutoff() AS at`;
    if (!cutoff?.at) {
      console.error("group-chat-opt-in-trim: 0194's cutoff is not set (a database that ran an earlier 0194, or 0194 applied by hand without its last statement)");
      return 1;
    }
    console.log(`group-chat-opt-in-trim: seats from before ${cutoff.at.toISOString()} (0194's cutoff)`);
    if (values["dry-run"]) {
      const plan = await trimPlan(sql);
      const seats = plan.reduce((n, c) => n + c.seats, 0);
      const notices = plan.reduce((n, c) => n + c.notices, 0);
      const biggest = plan.reduce((m, c) => Math.max(m, c.seats), 0);
      console.log(`  dry run: would take ${seats} seats in ${plan.length} chats (most in one chat: ${biggest})`);
      console.log(`  and write ${notices} notices; nothing changed`);
      return 0;
    }
    const start = performance.now();
    const r = await trimGroupChats(sql, { batchSize, pauseMs, log: (line) => console.log(line) });
    console.log(
      `  done in ${((performance.now() - start) / 1000).toFixed(1)} s: ${r.seats} seats taken in ${r.chats} chats, ` +
        `${r.notices} notices, ${r.dismissed} message notifications marked read`,
    );
    console.log(
      `  ${r.batchMs.length} batches: max ${percentile(r.batchMs, 100).toFixed(0)} ms, ` +
        `p95 ${percentile(r.batchMs, 95).toFixed(0)} ms`,
    );
    if (r.left > 0) {
      console.error(`  ${r.left} seats still left (locked by the app every time): run it again`);
      return 1;
    }
    return 0;
  } finally {
    await sql.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error("group-chat-opt-in-trim failed:", err);
      process.exit(1);
    },
  );
}
