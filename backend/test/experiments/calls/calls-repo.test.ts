import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { callsRepo, notificationsRepo, withData, type DataContext } from "../../../src/data/index.ts";
import { Problem } from "../../../src/http/problems.ts";
import { admin, closeFactories, createUser } from "../../factories.ts";

/**
 * The calls repository (OSO-1655): who can see a call, one live call per
 * conversation, the first answering device wins, and a call never un-ends.
 * Run as real viewers through `withData`, so RLS is part of every answer.
 */

const app = postgres(process.env.DATABASE_URL!, { max: 2, prepare: false, onnotice: () => {} });

afterAll(async () => {
  await app.end();
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

const as = <T>(userId: number, fn: (ctx: DataContext) => Promise<T>): Promise<T> =>
  withData({ id: userId, isStaff: false }, fn);

/** A conversation between `userIds`, every seat accepted. */
async function conversation(...userIds: number[]): Promise<number> {
  const [row] = await admin<{ id: number }[]>`
    INSERT INTO conversations (created_by_id) VALUES (${userIds[0]!}) RETURNING id`;
  for (const userId of userIds) {
    await admin`INSERT INTO conversation_participants (conversation_id, user_id, state)
                VALUES (${row!.id}, ${userId}, 'accepted')`;
  }
  return Number(row!.id);
}

async function directCall(callerId: number, calleeId: number): Promise<{ conversationId: number; callId: number }> {
  const conversationId = await conversation(callerId, calleeId);
  const callId = await as(callerId, (ctx) =>
    callsRepo.createCall(ctx, {
      conversationId,
      createdBy: callerId,
      media: "audio",
      kind: "direct",
      ringMode: "ring",
      participantUserIds: [callerId, calleeId],
    }),
  );
  return { conversationId, callId };
}

describe("calls repository", () => {
  it("a participant sees the call; a non-participant gets null", async () => {
    const [caller, callee, stranger] = await Promise.all([createUser(), createUser(), createUser()]);
    const { callId } = await directCall(caller.id, callee.id);

    const seen = await as(callee.id, (ctx) => callsRepo.getCall(ctx, callId));
    expect(seen).toMatchObject({ id: callId, state: "ringing", media: "audio", kind: "direct", createdBy: caller.id });
    expect(seen!.participants.map((p) => [p.userId, p.state]).sort()).toEqual(
      [
        [caller.id, "joined"],
        [callee.id, "invited"],
      ].sort(),
    );
    expect(seen!.participants.every((p) => p.joinedAt === null)).toBe(true);

    expect(await as(stranger.id, (ctx) => callsRepo.getCall(ctx, callId))).toBeNull();
  });

  it("a second live call in the same conversation throws callInProgress", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    const { conversationId } = await directCall(caller.id, callee.id);

    const second = as(callee.id, (ctx) =>
      callsRepo.createCall(ctx, {
        conversationId,
        createdBy: callee.id,
        media: "video",
        kind: "direct",
        ringMode: "ring",
        participantUserIds: [callee.id, caller.id],
      }),
    );
    await expect(second).rejects.toBeInstanceOf(Problem);
    await expect(second).rejects.toMatchObject({ code: "callInProgress", statusCode: 409 });
  });

  it("answer: first device wins, second returns alreadyAnswered", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    const { callId } = await directCall(caller.id, callee.id);

    // Two transactions open at the same time. The first answers and holds its
    // transaction open; the second answers while it is still open, so it has
    // to wait on the call row's lock and then see the first one's answer.
    let firstAnswered!: () => void;
    const answeredGate = new Promise<void>((resolve) => (firstAnswered = resolve));
    const first = as(callee.id, async (ctx) => {
      const result = await callsRepo.answer(ctx, callId, callee.id, "device-1");
      firstAnswered();
      await new Promise((resolve) => setTimeout(resolve, 300));
      return result;
    });
    const second = (async () => {
      await answeredGate;
      const started = Date.now();
      const result = await as(callee.id, (ctx) => callsRepo.answer(ctx, callId, callee.id, "device-2"));
      return { result, waited: Date.now() - started };
    })();

    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe("ok");
    expect(b.result).toBe("alreadyAnswered");
    expect(b.waited).toBeGreaterThanOrEqual(200);

    const call = await as(caller.id, (ctx) => callsRepo.getCall(ctx, callId));
    expect(call!.participants.find((p) => p.userId === callee.id)).toMatchObject({
      state: "joined",
      answeredDevice: "device-1",
    });
  });

  it("endCall is idempotent and returns false the second time", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    const { callId, conversationId } = await directCall(caller.id, callee.id);

    expect(await as(caller.id, (ctx) => callsRepo.endCall(ctx, callId, "cancelled"))).toBe(true);
    expect(await as(callee.id, (ctx) => callsRepo.endCall(ctx, callId, "completed"))).toBe(false);

    const call = await as(caller.id, (ctx) => callsRepo.getCall(ctx, callId));
    expect(call).toMatchObject({ state: "ended", endReason: "cancelled" });
    expect(call!.endedAt).toBeInstanceOf(Date);
    expect(await as(caller.id, (ctx) => callsRepo.liveCallForConversation(ctx, conversationId))).toBeNull();
    expect(await as(callee.id, (ctx) => callsRepo.answer(ctx, callId, callee.id, "device-1"))).toBe("notRinging");
  });

  it("rls: theta_app cannot read calls of a conversation it left", async () => {
    const [caller, callee] = await Promise.all([createUser(), createUser()]);
    const { callId, conversationId } = await directCall(caller.id, callee.id);
    await admin`UPDATE conversation_participants SET state = 'left'
                 WHERE conversation_id = ${conversationId} AND user_id = ${callee.id}`;

    const count = (viewerId: number, table: "calls" | "call_participants") =>
      app.begin(async (tx) => {
        await tx`select set_config('app.user_id', ${String(viewerId)}, true)`;
        const column = table === "calls" ? tx`id` : tx`call_id`;
        const [row] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM ${tx(table)} WHERE ${column} = ${callId}`;
        return row!.n;
      });

    // NEGATIVE: the person who left.
    expect(await count(callee.id, "calls")).toBe(0);
    expect(await count(callee.id, "call_participants")).toBe(0);
    // POSITIVE: the one still in the conversation.
    expect(await count(caller.id, "calls")).toBe(1);
    expect(await count(caller.id, "call_participants")).toBe(2);
  });

  it("a VoIP token keeps its bundle id, which the push job reads back", async () => {
    const user = await createUser();
    const token = `voip-${user.id}`;
    await as(user.id, (ctx) =>
      callsRepo.upsertVoipToken(ctx, { token, env: "sandbox", bundleId: "dk.theta.app.dev" }),
    );
    const tokens = await notificationsRepo.withSystemData((ctx) => callsRepo.voipTokensForJob(ctx, user.id));
    expect(tokens).toEqual([{ id: expect.any(Number), token, env: "sandbox", bundleId: "dk.theta.app.dev" }]);
  });
});
