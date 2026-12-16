import { sql, type SQL } from "drizzle-orm";
import { config } from "../config.ts";
import { isSealed } from "../crypto/dm/cipher.ts";
import { keyProvider } from "../crypto/dm/kek.ts";
import { ensureConversationKey, newConversationKey } from "../crypto/dm/keys.ts";
import { notificationsRepo, type DataContext } from "../data/index.ts";
import { excerpt, excerptCutAnywhere, NOTIFICATION_EXCERPT_LENGTH } from "../modules/content/excerpt.ts";
import {
  excerptRef,
  isSealedJson,
  messageRef,
  openText,
  sealJson,
  sealName,
  sealStoredResponseWith,
  sealText,
  snapshotRef,
  transcriptRef,
} from "../modules/dms/sealed.ts";
import { NOTIFICATION_TYPES } from "../modules/notifications/types.ts";

/**
 * THE DM ENCRYPTION ONE-SHOTS, on the OWNER connection (spec §4).
 *
 * BACKFILL (Release A, once, as a Kubernetes Job — infra Task I4): per
 * conversation, in ONE transaction that first locks the conversation row, give
 * it a key and seal its name, messages, notification excerpts, report
 * snapshots, DM bot transcripts and the stored answers of its idempotent
 * POSTs. Idempotent (a sealed value is skipped — `isSealed`, a structural
 * test, decides per value, so plaintext that merely starts `dm1.` is sealed),
 * resumable (every conversation commits on its own), logs progress, and
 * ends by COUNTING what is still plaintext — the Job fails unless it is zero.
 *
 * PLACEHOLDER (development boxes, theta-internal/scripts/sync-from-stage.sh): stage's keys
 * do not open here, so every DM text is REPLACED — never read — by
 * "[krypteret besked]" under a fresh local key. Refused anywhere but the
 * local provider outside production.
 *
 * REWRAP (monthly CronJob, OpenBao role theta-dm-rotate): re-wrap every
 * `dek_wrapped` under the newest `theta-dm` version. The data keys do not
 * change, so no message is touched. Afterwards an operator may raise
 * `min_decryption_version` (theta-kube-setup README, DM keys).
 *
 * Only prefix tests (`LIKE 'dm1.%'`, `? 'enc'`) look at DM text in SQL; the
 * backfill reads plaintext into TypeScript and never processes it in SQL.
 * (Telling a DM answer in `idempotency_keys` from any other looks at its KEYS
 * and its conversation id — never at its text. See `DM_ANSWER`.)
 */
export interface DmBackfillCounts {
  names: number;
  messageFields: number;
  excerpts: number;
  stamped: number;
  snapshots: number;
  traces: number;
  replays: number;
}

/**
 * The same list `test/dm-no-plaintext.test.ts` writes through every path and
 * then looks for: message bodies, edits and system lines; names; excerpts;
 * report snapshots; DM bot transcripts; idempotent DM answers.
 */
export interface DmPlaintextCount {
  messages: number;
  /** DM pictures' descriptions (OSO-1339): born sealed, so only ever 0. */
  altTexts: number;
  names: number;
  excerpts: number;
  snapshots: number;
  traces: number;
  replays: number;
}

export const DM_PLACEHOLDER = "[krypteret besked]";
const PLACEHOLDER_BLOCKS = [{ type: "paragraph", content: [{ type: "text", text: DM_PLACEHOLDER }] }];

interface MessageRow {
  id: string | number;
  author_id: string | number | null;
  body_raw: string | null;
  body_html: string | null;
  body_blocks: unknown;
  action_text: string | null;
}

const zero = (): DmBackfillCounts => ({
  names: 0,
  messageFields: 0,
  excerpts: 0,
  stamped: 0,
  snapshots: 0,
  traces: 0,
  replays: 0,
});
const plain = (value: unknown): value is string => typeof value === "string" && value !== "" && !isSealed(value);
const plainBlocks = (value: unknown): boolean =>
  value != null && !isSealedJson(value) && !(Array.isArray(value) && value.length === 0);
const system = notificationsRepo.withSystemData;
/**
 * AN IDEMPOTENT DM ANSWER IN `idempotency_keys.body` (src/http/idempotency.ts,
 * `sealUnder`), told apart by its shape: POST /conversations stores a
 * `Conversation` — the only answer with `participants` — and POST
 * /conversations/{id}/messages a `Message`, the only one with both
 * `bodyFormat` and `conversationId`. These rows live 24 hours; the ones from
 * before Release A sealed them are still plaintext for that long.
 */
const DM_ANSWER = sql`(jsonb_typeof(body) = 'object' AND NOT body ? 'enc'
  AND (body ? 'participants' OR (body ? 'bodyFormat' AND body ? 'conversationId')))`;
const answerConversation = (id: number) => sql`(body ? 'participants' AND body->>'id' = ${String(id)})
  OR (body ? 'bodyFormat' AND body->>'conversationId' = ${String(id)})`;

const rowsOf = async <T>(ctx: DataContext, query: SQL): Promise<T[]> =>
  [...(await ctx.tx.execute<T & Record<string, unknown>>(query))] as T[];

async function assertOwnerConnection(): Promise<void> {
  const [role] = await system((ctx) =>
    rowsOf<{ bypass: boolean }>(
      ctx,
      sql`SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user`,
    ),
  );
  if (!role?.bypass) {
    throw new Error(
      "dm-jobs: this connection's role does not bypass RLS — run it with DATABASE_ADMIN_URL (theta_owner)",
    );
  }
}

async function conversationIds(): Promise<number[]> {
  return system(async (ctx) =>
    (await rowsOf<{ id: string | number }>(ctx, sql`SELECT id FROM conversations ORDER BY id`)).map((r) => Number(r.id)),
  );
}

async function loadConversation(ctx: DataContext, id: number) {
  const [conversation] = await rowsOf<{ name: string | null }>(
    ctx,
    sql`SELECT name FROM conversations WHERE id = ${id} FOR UPDATE`,
  );
  const messages = await rowsOf<MessageRow>(
    ctx,
    sql`SELECT id, author_id, body_raw, body_html, body_blocks, action_text
          FROM messages WHERE conversation_id = ${id} ORDER BY id`,
  );
  const notifications = await rowsOf<{ id: string | number; actor_id: string | number | null; data: Record<string, unknown> }>(
    ctx,
    sql`SELECT id, actor_id, data FROM notifications
         WHERE notification_type = ${NOTIFICATION_TYPES.directMessage}
           AND data->>'conversation_id' = ${String(id)} ORDER BY id`,
  );
  const reports = await rowsOf<{ id: string | number; messages_snapshot: { created_at: string; text: string; pictures?: string[] }[] }>(
    ctx,
    sql`SELECT id, messages_snapshot FROM dm_reports WHERE conversation_id = ${id} ORDER BY id`,
  );
  const traces = await rowsOf<{ id: string | number; transcript: unknown }>(
    ctx,
    sql`SELECT t.id, t.transcript FROM group_bot_traces t
          JOIN messages m ON m.id = t.message_id
         WHERE t.kind = 'dm' AND m.conversation_id = ${id} ORDER BY t.id`,
  );
  const replays = await rowsOf<{ user_id: string | number; key: string; body: unknown }>(
    ctx,
    sql`SELECT user_id, key, body FROM idempotency_keys
         WHERE ${DM_ANSWER} AND (${answerConversation(id)}) ORDER BY user_id, key`,
  );
  return { conversation, messages, notifications, reports, traces, replays };
}

async function backfillConversation(ctx: DataContext, id: number): Promise<DmBackfillCounts> {
  const counts = zero();
  const { conversation, messages, notifications, reports, traces, replays } = await loadConversation(ctx, id);
  if (!conversation) return counts;

  const needsWork =
    plain(conversation.name) ||
    messages.some((m) => plain(m.body_raw) || plain(m.body_html) || plain(m.action_text) || plainBlocks(m.body_blocks)) ||
    notifications.some((n) => plain(n.data["excerpt"])) ||
    reports.some((r) => r.messages_snapshot.some((line) => plain(line.text))) ||
    traces.some((t) => !isSealedJson(t.transcript)) ||
    replays.length > 0;
  // A conversation with nothing in plaintext gets no key it does not need —
  // which also leaves a crypto-shredded conversation shredded.
  if (!needsWork) return counts;

  const key = await ensureConversationKey(ctx, id);

  if (plain(conversation.name)) {
    await ctx.tx.execute(sql`UPDATE conversations SET name = ${sealName(key, id, conversation.name)} WHERE id = ${id}`);
    counts.names += 1;
  }

  // Which message does an unnamed notification quote? Decided while both
  // sides are still words: the producer's own excerpt of each body.
  const byQuote = new Map<string, number>();
  for (const m of messages) {
    if (m.author_id == null || m.body_raw == null) continue;
    // Plaintext as it is; already sealed opens (Release B's openText refuses plaintext).
    const words = plain(m.body_raw) ? m.body_raw : openText(key, messageRef(Number(m.id), id, "body_raw"), m.body_raw);
    if (words === "") continue;
    // Both cuts: a row written before OSO-1140 may quote a mention cut in half.
    for (const cut of [excerpt, excerptCutAnywhere]) {
      const quote = `${Number(m.author_id)}\u0000${cut(words, NOTIFICATION_EXCERPT_LENGTH)}`;
      if (!byQuote.has(quote)) byQuote.set(quote, Number(m.id));
    }
  }
  for (const n of notifications) {
    const text = n.data["excerpt"];
    if (!plain(text)) continue;
    let data = n.data;
    if (!("message_id" in data) && n.actor_id != null) {
      const messageId = byQuote.get(`${Number(n.actor_id)}\u0000${text}`);
      if (messageId !== undefined) {
        data = { ...data, message_id: messageId };
        counts.stamped += 1;
      }
    }
    data = { ...data, excerpt: sealText(key, excerptRef(Number(n.id), id), text) };
    await ctx.tx.execute(sql`UPDATE notifications SET data = ${JSON.stringify(data)}::jsonb WHERE id = ${Number(n.id)}`);
    counts.excerpts += 1;
  }

  // Raw SQL on purpose: `updated_at` is the thread fingerprint, and nothing
  // a reader sees has changed.
  for (const m of messages) {
    const mid = Number(m.id);
    const sets: SQL[] = [];
    if (plain(m.body_raw)) sets.push(sql`body_raw = ${sealText(key, messageRef(mid, id, "body_raw"), m.body_raw)}`);
    if (plain(m.body_html)) sets.push(sql`body_html = ${sealText(key, messageRef(mid, id, "body_html"), m.body_html)}`);
    if (plain(m.action_text)) {
      sets.push(sql`action_text = ${sealText(key, messageRef(mid, id, "action_text"), m.action_text)}`);
    }
    if (plainBlocks(m.body_blocks)) {
      sets.push(sql`body_blocks = ${JSON.stringify(sealJson(key, messageRef(mid, id, "body_blocks"), m.body_blocks))}::jsonb`);
    }
    if (sets.length === 0) continue;
    await ctx.tx.execute(sql`UPDATE messages SET ${sql.join(sets, sql`, `)} WHERE id = ${mid}`);
    counts.messageFields += sets.length;
  }

  for (const r of reports) {
    if (!r.messages_snapshot.some((line) => plain(line.text))) continue;
    const rid = Number(r.id);
    const snapshot = r.messages_snapshot.map((line, n) => ({
      ...line,
      text: plain(line.text) ? sealText(key, snapshotRef(rid, n, id), line.text) : line.text,
    }));
    await ctx.tx.execute(sql`UPDATE dm_reports SET messages_snapshot = ${JSON.stringify(snapshot)}::jsonb WHERE id = ${rid}`);
    counts.snapshots += 1;
  }

  for (const t of traces) {
    if (isSealedJson(t.transcript)) continue;
    const tid = Number(t.id);
    const sealed = sealJson(key, transcriptRef(tid, id), t.transcript);
    await ctx.tx.execute(sql`UPDATE group_bot_traces SET transcript = ${JSON.stringify(sealed)}::jsonb WHERE id = ${tid}`);
    counts.traces += 1;
  }

  for (const r of replays) {
    const where = { userId: Number(r.user_id), key: r.key, conversationId: id };
    await ctx.tx.execute(sql`
      UPDATE idempotency_keys SET body = ${JSON.stringify(sealStoredResponseWith(key, where, r.body))}::jsonb
       WHERE user_id = ${where.userId} AND key = ${where.key}`);
    counts.replays += 1;
  }

  return counts;
}

/**
 * What is still plaintext, by prefix only — the same test Release B's CHECKs
 * make. It cannot tell plaintext that starts `dm1.` from ciphertext (see
 * `isSealed`); the backfill above, which decides per value in TypeScript,
 * is what seals those.
 */
export async function countDmPlaintext(ctx: DataContext): Promise<DmPlaintextCount> {
  const [row] = await rowsOf<DmPlaintextCount>(
    ctx,
    sql`SELECT
      (SELECT count(*)::int FROM messages
        WHERE (body_raw <> '' AND body_raw NOT LIKE 'dm1.%')
           OR (body_html <> '' AND body_html NOT LIKE 'dm1.%')
           OR (action_text <> '' AND action_text NOT LIKE 'dm1.%')
           OR (body_blocks IS NOT NULL AND body_blocks <> '[]'::jsonb AND NOT body_blocks ? 'enc')) AS messages,
      (SELECT count(*)::int FROM message_attachments
        WHERE alt_text IS NOT NULL AND alt_text NOT LIKE 'dm1.%') AS "altTexts",
      (SELECT count(*)::int FROM conversations WHERE name IS NOT NULL AND name NOT LIKE 'dm1.%') AS names,
      (SELECT count(*)::int FROM notifications
        WHERE notification_type = ${NOTIFICATION_TYPES.directMessage}
          AND coalesce(data->>'excerpt', '') <> '' AND data->>'excerpt' NOT LIKE 'dm1.%') AS excerpts,
      (SELECT count(*)::int FROM dm_reports r, jsonb_array_elements(r.messages_snapshot) AS line
        WHERE (coalesce(line->>'text', '') <> '' AND line->>'text' NOT LIKE 'dm1.%')
           OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(line->'pictures', '[]'::jsonb)) AS p
                       WHERE p NOT LIKE 'dm1.%')) AS snapshots,
      (SELECT count(*)::int FROM group_bot_traces
        WHERE kind = 'dm' AND NOT (jsonb_typeof(transcript) = 'object' AND transcript ? 'enc')) AS traces,
      (SELECT count(*)::int FROM idempotency_keys WHERE ${DM_ANSWER}) AS replays`,
  );
  return row!;
}

export async function runDmBackfill(
  log: (line: string) => void = (line) => console.log(line), // eslint-disable-line no-console
): Promise<{
  conversations: number;
  sealed: DmBackfillCounts;
  orphanTracesDeleted: number;
  orphanExcerptsCleared: number;
  orphanReplaysDeleted: number;
  plaintextLeft: DmPlaintextCount;
}> {
  await assertOwnerConnection();
  // Written before 0036 named replies: no conversation to seal under, and
  // 0065's policy already lets nobody read them.
  const orphanTracesDeleted = await system(async (ctx) =>
    (await rowsOf<{ id: string }>(ctx, sql`DELETE FROM group_bot_traces WHERE kind = 'dm' AND message_id IS NULL RETURNING id`))
      .length,
  );
  // DM text whose CONVERSATION IS GONE (rows from before the cutover import
  // whose conversation was never carried over, or was removed by hand): with no
  // conversation there is no key to seal under, and no participant left to
  // read it. A notification keeps its row and loses its excerpt, as
  // `app_scrub_deleted_message` does; a stored DM answer (24 hours) is deleted.
  // Found on stage 2026-10-13: eight 2026-08-07 excerpts kept the count above
  // zero forever.
  const orphanExcerptsCleared = await system(async (ctx) =>
    (
      await rowsOf<{ id: string }>(
        ctx,
        sql`UPDATE notifications n SET data = n.data - 'excerpt'
             WHERE n.notification_type = ${NOTIFICATION_TYPES.directMessage}
               AND coalesce(n.data->>'excerpt', '') <> '' AND n.data->>'excerpt' NOT LIKE 'dm1.%'
               AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id::text = n.data->>'conversation_id')
           RETURNING n.id`,
      )
    ).length,
  );
  const orphanReplaysDeleted = await system(async (ctx) =>
    (
      await rowsOf<{ key: string }>(
        ctx,
        sql`DELETE FROM idempotency_keys
             WHERE ${DM_ANSWER}
               AND NOT EXISTS (SELECT 1 FROM conversations c
                                WHERE c.id::text = coalesce(body->>'conversationId', body->>'id'))
           RETURNING key`,
      )
    ).length,
  );
  const ids = await conversationIds();
  const sealed = zero();
  for (const [i, id] of ids.entries()) {
    const counts = await system((ctx) => backfillConversation(ctx, id));
    for (const field of Object.keys(sealed) as (keyof DmBackfillCounts)[]) sealed[field] += counts[field];
    if ((i + 1) % 100 === 0 || i + 1 === ids.length) log(`[dm-backfill] ${i + 1}/${ids.length} conversations`);
  }
  const plaintextLeft = await system(countDmPlaintext);
  const orphans = { orphanTracesDeleted, orphanExcerptsCleared, orphanReplaysDeleted };
  log(`[dm-backfill] done: ${JSON.stringify({ sealed, ...orphans, plaintextLeft })}`);
  return { conversations: ids.length, sealed, ...orphans, plaintextLeft };
}

async function placeholderConversation(ctx: DataContext, id: number): Promise<void> {
  const { conversation, messages, notifications, reports, traces } = await loadConversation(ctx, id);
  if (!conversation) return;
  const { key, wrapped } = await newConversationKey();
  const replace = (value: string | null, words: string, seal: (w: string) => string) =>
    value === null || value === "" ? value : seal(words);

  await ctx.tx.execute(sql`
    UPDATE conversations
       SET dek_wrapped = ${wrapped},
           name = ${conversation.name === null ? null : sealName(key, id, DM_PLACEHOLDER)}
     WHERE id = ${id}`);

  for (const m of messages) {
    const mid = Number(m.id);
    const blocks =
      m.body_blocks == null || (Array.isArray(m.body_blocks) && m.body_blocks.length === 0)
        ? m.body_blocks
        : sealJson(key, messageRef(mid, id, "body_blocks"), PLACEHOLDER_BLOCKS);
    await ctx.tx.execute(sql`
      UPDATE messages
         SET body_raw = ${replace(m.body_raw, DM_PLACEHOLDER, (w) => sealText(key, messageRef(mid, id, "body_raw"), w))},
             body_html = ${replace(m.body_html, `<p>${DM_PLACEHOLDER}</p>`, (w) => sealText(key, messageRef(mid, id, "body_html"), w))},
             action_text = ${replace(m.action_text, DM_PLACEHOLDER, (w) => sealText(key, messageRef(mid, id, "action_text"), w))},
             body_blocks = ${blocks == null ? null : JSON.stringify(blocks)}::jsonb
       WHERE id = ${mid}`);
  }
  // A picture's description (OSO-1339) has no stand-in that would describe
  // the picture, so it is dropped: the picture keeps its bare name.
  await ctx.tx.execute(sql`
    UPDATE message_attachments a SET alt_text = NULL
      FROM messages m
     WHERE m.id = a.message_id AND m.conversation_id = ${id} AND a.alt_text IS NOT NULL`);
  for (const n of notifications) {
    const text = n.data["excerpt"];
    if (typeof text !== "string" || text === "") continue;
    const data = { ...n.data, excerpt: sealText(key, excerptRef(Number(n.id), id), DM_PLACEHOLDER) };
    await ctx.tx.execute(sql`UPDATE notifications SET data = ${JSON.stringify(data)}::jsonb WHERE id = ${Number(n.id)}`);
  }
  for (const r of reports) {
    const rid = Number(r.id);
    // A line's picture descriptions are dropped, as the messages' are.
    const snapshot = r.messages_snapshot.map(({ pictures: _pictures, ...line }, n) => ({
      ...line,
      text: line.text === "" ? "" : sealText(key, snapshotRef(rid, n, id), DM_PLACEHOLDER),
    }));
    await ctx.tx.execute(sql`UPDATE dm_reports SET messages_snapshot = ${JSON.stringify(snapshot)}::jsonb WHERE id = ${rid}`);
  }
  for (const t of traces) {
    const tid = Number(t.id);
    const sealed = sealJson(key, transcriptRef(tid, id), []);
    await ctx.tx.execute(sql`UPDATE group_bot_traces SET transcript = ${JSON.stringify(sealed)}::jsonb WHERE id = ${tid}`);
  }
}

export async function runDmPlaceholder(
  log: (line: string) => void = (line) => console.log(line), // eslint-disable-line no-console
): Promise<{ conversations: number; plaintextLeft: DmPlaintextCount }> {
  if (config().isProduction || keyProvider().name !== "local") {
    throw new Error(
      "dm-placeholder rewrites every DM on this database under a local key — development boxes only " +
        "(NODE_ENV not production, DM_KEY_PROVIDER=local)",
    );
  }
  await assertOwnerConnection();
  await system(async (ctx) => {
    await ctx.tx.execute(sql`DELETE FROM group_bot_traces WHERE kind = 'dm' AND message_id IS NULL`);
    // A stored answer is a copy of a DM, under a key this box does not have.
    await ctx.tx.execute(sql`DELETE FROM idempotency_keys`);
  });
  const ids = await conversationIds();
  for (const [i, id] of ids.entries()) {
    await system((ctx) => placeholderConversation(ctx, id));
    if ((i + 1) % 500 === 0 || i + 1 === ids.length) log(`[dm-placeholder] ${i + 1}/${ids.length} conversations`);
  }
  return { conversations: ids.length, plaintextLeft: await system(countDmPlaintext) };
}

export async function runDmRewrap(
  log: (line: string) => void = (line) => console.log(line), // eslint-disable-line no-console
  batchSize = 100,
): Promise<{ rewrapped: number }> {
  await assertOwnerConnection();
  let after = 0;
  let rewrapped = 0;
  for (;;) {
    const page = await system((ctx) =>
      rowsOf<{ id: string | number; dek_wrapped: string }>(
        ctx,
        sql`SELECT id, dek_wrapped FROM conversations
             WHERE dek_wrapped IS NOT NULL AND id > ${after} ORDER BY id LIMIT ${batchSize}`,
      ),
    );
    if (page.length === 0) break;
    const next = await keyProvider().rewrap(page.map((r) => r.dek_wrapped));
    rewrapped += await system(async (ctx) => {
      let changed = 0;
      for (const [i, r] of page.entries()) {
        // Guarded on the value read: a conversation shredded meanwhile stays shredded.
        const rows = await rowsOf<{ id: string }>(
          ctx,
          sql`UPDATE conversations SET dek_wrapped = ${next[i]!}
               WHERE id = ${Number(r.id)} AND dek_wrapped = ${r.dek_wrapped} RETURNING id`,
        );
        changed += rows.length;
      }
      return changed;
    });
    after = Number(page[page.length - 1]!.id);
    log(`[dm-rewrap] ${rewrapped} rewrapped (through conversation ${after})`);
  }
  return { rewrapped };
}
