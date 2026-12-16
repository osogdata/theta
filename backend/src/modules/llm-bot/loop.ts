import type { DataContext } from "../../data/index.ts";
import { currentLlmClient, LlmError, type ChatMessage } from "./client.ts";
import { BOT_TOOLS } from "./tools/index.ts";

/**
 * HOW THE LOOP REACHES THE DATABASE — one short transaction per tool call,
 * opened by the caller, and never one held across a model round-trip.
 *
 * This used to be a live `DataContext`, which meant the caller's transaction
 * stayed open for the whole loop: up to `MAX_ITERATIONS` model calls, each of
 * them two attempts (primary then `THETA_LLM_FALLBACK_MODEL`) of up to
 * `THETA_LLM_TIMEOUT_MS`. A flapping provider — the case the fallback model
 * exists for — therefore pinned a pooled connection idle-in-transaction for
 * minutes at a time, blocked VACUUM behind it, and on any deployment with
 * `idle_in_transaction_session_timeout` set had the transaction aborted out
 * from under it; with `retryLimit: 0` the reply was then simply lost.
 *
 * So the loop no longer owns a transaction at all. `job.ts` passes a runner
 * that opens one for the duration of a single tool call, and the model calls
 * happen with nothing held.
 */
export type DataRunner = <T>(fn: (ctx: DataContext) => Promise<T>) => Promise<T>;

/**
 * The loop asked for tool calls past `MAX_ITERATIONS` without ever settling
 * on a plain reply. Carries the transcript so far — `job.ts` writes it to
 * the debug trace even on this failure, not just on success.
 */
export class ToolLoopExhausted extends Error {
  readonly transcript: ChatMessage[];

  constructor(message: string, transcript: ChatMessage[]) {
    super(message);
    this.transcript = transcript;
  }
}

/**
 * The client failed on one of the loop's calls. Extends `LlmError` on purpose:
 * `job.ts` decides between "post the fallback reply" and "let the job fail" on
 * `instanceof LlmError`, and this is still exactly that failure — it just
 * carries the messages built before it, the same way `ToolLoopExhausted` does.
 *
 * WHY THIS EXISTS. A plain `LlmError` reached `job.ts` with nothing attached,
 * and `job.ts` wrote `transcript = []`. So every LLM-level failure produced a
 * trace with zero entries and no logged message: the member saw "noget gik
 * galt", and the debug log that exists precisely to explain that reply said
 * nothing at all. Four such traces (11, 12, 13, 21 on a test instance) could not be told
 * apart — a refused request, a dropped socket and a malformed response all
 * looked identical from the outside.
 */
export class LlmCallFailed extends LlmError {
  readonly transcript: ChatMessage[];

  constructor(cause: LlmError, transcript: ChatMessage[]) {
    super(cause.message);
    this.transcript = transcript;
  }
}

/** Small on purpose — a real conversation needs at most a couple of tool round-trips, and this bounds a model that never stops calling tools. */
const MAX_ITERATIONS = 6;

export interface ToolLoopResult {
  content: string;
  /**
   * The full message array the loop built — system prompt, history,
   * assistant/tool turns, final answer. `job.ts` dumps this verbatim into
   * `group_bot_traces` (the crude, after-the-fact debug log — see
   * `db/schema/bot-traces.ts` for why that exists instead of live
   * streaming). Nothing in this module reads it back; it exists for the
   * caller.
   */
  transcript: ChatMessage[];
}

/**
 * ============================================================================
 * THE TOOL-CALLING HARNESS
 * ============================================================================
 *
 * Built as a real loop from day one — not a single-shot completion — so
 * adding a fifth tool, or swapping `BOT_TOOLS` for a real MCP client later,
 * is additive. This function itself does not change for either.
 *
 * Each iteration: ask the model; if it called tools, run each one (by name,
 * against `BOT_TOOLS`) and feed the results back as `tool` messages; if it
 * answered in plain text, that IS the reply. `runOneTool` is the one place
 * an unexpected failure — an unknown tool name, malformed JSON arguments, a
 * thrown error from inside a tool — is caught and turned into a string tool
 * result, so one bad call degrades the conversation rather than aborting
 * the whole reply. An `LlmError` from the client itself is caught only to
 * re-throw it as `LlmCallFailed` with the transcript attached; deciding what
 * a member sees for it is still the job's job (the fallback "noget gik galt"
 * reply).
 */
export async function runToolLoop(
  runInData: DataRunner,
  input: { systemPrompt: string; history: ChatMessage[]; groupId: number },
): Promise<ToolLoopResult> {
  const client = currentLlmClient();
  const toolSchemas = BOT_TOOLS.map((t) => t.schema);
  const messages: ChatMessage[] = [
    { role: "system", content: input.systemPrompt },
    ...input.history,
  ];

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
    // The transcript so far is the whole diagnostic value of a failed reply —
    // which tool results the model had already seen when the call fell over.
    let result;
    try {
      result = await client.chatCompletion({ messages, tools: toolSchemas });
    } catch (err) {
      if (err instanceof LlmError) throw new LlmCallFailed(err, messages);
      throw err;
    }

    if (result.toolCalls.length === 0) {
      messages.push({ role: "assistant", content: result.content });
      return { content: result.content ?? "", transcript: messages };
    }

    messages.push({ role: "assistant", content: result.content, toolCalls: result.toolCalls });

    for (const call of result.toolCalls) {
      const content = await runOneTool(runInData, input.groupId, call.name, call.arguments);
      messages.push({ role: "tool", content, toolCallId: call.id });
    }
  }

  throw new ToolLoopExhausted(`did not converge after ${MAX_ITERATIONS} iterations`, messages);
}

/**
 * ONE TRANSACTION PER TOOL CALL, and it closes before the next model call.
 * The unknown-name and bad-JSON refusals are answered before opening one at
 * all — there is nothing to read for a call that never reaches a tool.
 */
async function runOneTool(
  runInData: DataRunner,
  groupId: number,
  name: string,
  rawArguments: string,
): Promise<string> {
  const tool = BOT_TOOLS.find((t) => t.schema.name === name);
  if (!tool) return `Ukendt værktøj: ${name}.`;

  let args: unknown;
  try {
    args = JSON.parse(rawArguments);
  } catch {
    return `Ugyldigt JSON i argumenter til ${name}.`;
  }

  try {
    return await runInData((ctx) => tool.execute(ctx, groupId, args));
  } catch (err) {
    return `${name} fejlede: ${err instanceof Error ? err.message : String(err)}`;
  }
}
