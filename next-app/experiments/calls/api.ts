import type { Pollable, components } from "@theta/api-client";
import { dataOf, pollableOf, thetaApi, unwrapV1 } from "@/lib/api/theta";
import { callDeviceId } from "./deviceId";

export type Call = components["schemas"]["Call"];
export type CallJoin = components["schemas"]["CallJoin"];
export type CallStatsInput = components["schemas"]["CallStatsInput"];

/** A 204 answer: nothing to unwrap, but a non-2xx still has to throw. */
function throwIfFailed(result: { error?: unknown; response: Response }): void {
  if (result.error !== undefined || !result.response.ok) {
    unwrapV1<never>({ ...result, data: undefined });
  }
}

/** Ring op (or, in a group, start the lobby's call). A fresh Idempotency-Key per user action. */
export async function startCall(
  conversationId: number,
  media: "audio" | "video",
  ring?: boolean,
): Promise<CallJoin> {
  return dataOf<CallJoin>(
    await thetaApi.http.POST("/conversations/{id}/calls", {
      params: { path: { id: conversationId } },
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { media, ...(ring === undefined ? {} : { ring }) },
    }),
  );
}

export function getCall(callId: number, ifChanged?: string): Promise<Pollable<Call | null>> {
  return thetaApi.http
    .GET("/calls/{id}", {
      params: {
        path: { id: callId },
        query: { deviceId: callDeviceId(), ...(ifChanged ? { ifChanged } : {}) },
      },
    })
    .then((r) => pollableOf<Call | null>(r));
}

export function getIncomingCall(ifChanged?: string): Promise<Pollable<Call | null>> {
  return thetaApi.http
    .GET("/me/incoming-call", {
      params: { query: { deviceId: callDeviceId(), ...(ifChanged ? { ifChanged } : {}) } },
    })
    .then((r) => pollableOf<Call | null>(r));
}

export async function answerCall(callId: number): Promise<CallJoin> {
  return dataOf<CallJoin>(
    await thetaApi.http.POST("/calls/{id}/answer", {
      params: { path: { id: callId } },
      body: { deviceId: callDeviceId() },
    }),
  );
}

export async function joinCall(callId: number): Promise<CallJoin> {
  return dataOf<CallJoin>(
    await thetaApi.http.POST("/calls/{id}/join", { params: { path: { id: callId } } }),
  );
}

export async function declineCall(callId: number): Promise<void> {
  throwIfFailed(
    await thetaApi.http.POST("/calls/{id}/decline", {
      params: { path: { id: callId } },
      body: { deviceId: callDeviceId() },
    }),
  );
}

export async function cancelCall(callId: number): Promise<void> {
  throwIfFailed(
    await thetaApi.http.POST("/calls/{id}/cancel", { params: { path: { id: callId } } }),
  );
}

export async function sendCallStats(callId: number, stats: CallStatsInput): Promise<void> {
  throwIfFailed(
    await thetaApi.http.POST("/calls/{id}/stats", {
      params: { path: { id: callId } },
      body: stats,
    }),
  );
}
