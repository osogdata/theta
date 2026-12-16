import {
  AccessToken,
  DataPacket_Kind,
  RoomServiceClient,
  WebhookReceiver,
  type WebhookEvent,
} from "livekit-server-sdk";
import { config, type Config } from "../../config.ts";
import { Problem } from "../../http/problems.ts";
import {
  CALL_MAX_PARTICIPANTS,
  CALL_ROOM_EMPTY_TIMEOUT_SECONDS,
  CALL_SIGNAL_TOPIC,
  CALL_TOKEN_TTL_SECONDS,
} from "./constants.ts";

export type CallSignal = { type: "declined" | "busy" | "expired" | "cancelled" };

/** Test seam: replaces the room operations so tests need no server. */
export interface LivekitFake {
  createRoom?: (callId: number, kind: "direct" | "group") => Promise<void> | void;
  deleteRoom?: (callId: number) => Promise<void> | void;
  sendCallSignal?: (callId: number, signal: CallSignal) => Promise<void> | void;
  listRoomNames?: (names: string[]) => Promise<Set<string> | null> | Set<string> | null;
}

let override: LivekitFake | null = null;

export function setLivekitForTest(fake: LivekitFake | null): void {
  override = fake;
}

export function requireLivekit(): NonNullable<Config["livekit"]> {
  const lk = config().livekit;
  if (!lk) throw new Problem("integrationNotConfigured", { message: "LiveKit is not configured." });
  return lk;
}

export function roomName(callId: number): string {
  return `call_${callId}`;
}

function client(): RoomServiceClient {
  const lk = requireLivekit();
  return new RoomServiceClient(lk.apiUrl, lk.apiKey, lk.apiSecret);
}

export async function mintCallToken(input: {
  callId: number;
  userPublicId: string;
  name: string;
  roomName: string;
}): Promise<string> {
  const lk = requireLivekit();
  const token = new AccessToken(lk.apiKey, lk.apiSecret, {
    identity: input.userPublicId,
    name: input.name,
    ttl: CALL_TOKEN_TTL_SECONDS,
  });
  token.addGrant({
    roomJoin: true,
    room: input.roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });
  return token.toJwt();
}

export async function createRoom(callId: number, kind: "direct" | "group"): Promise<void> {
  if (override?.createRoom) return void (await override.createRoom(callId, kind));
  await client().createRoom({
    name: roomName(callId),
    emptyTimeout: CALL_ROOM_EMPTY_TIMEOUT_SECONDS,
    maxParticipants: kind === "direct" ? 2 : CALL_MAX_PARTICIPANTS,
  });
}

export async function deleteRoom(callId: number): Promise<void> {
  if (override?.deleteRoom) return void (await override.deleteRoom(callId));
  try {
    await client().deleteRoom(roomName(callId));
  } catch (err) {
    // The room already ended (empty timeout) or never existed: nothing to do.
    if ((err as { status?: number }).status === 404 || /not found/i.test(String((err as Error).message))) return;
    throw err;
  }
}

export async function sendCallSignal(callId: number, signal: CallSignal): Promise<void> {
  if (override?.sendCallSignal) return void (await override.sendCallSignal(callId, signal));
  await client().sendData(
    roomName(callId),
    new TextEncoder().encode(JSON.stringify(signal)),
    DataPacket_Kind.RELIABLE,
    { topic: CALL_SIGNAL_TOPIC },
  );
}

/**
 * Which of these rooms LiveKit still has, in one request (the sweep's check
 * for an `active` call whose `room_finished` never reached us). `null` when
 * LiveKit is not configured: nobody can say, so nothing may be ended on it.
 */
export async function listRoomNames(names: string[]): Promise<Set<string> | null> {
  if (override?.listRoomNames) return override.listRoomNames(names);
  if (!config().livekit) return null;
  // An empty list would ask for every room on the server.
  if (names.length === 0) return new Set();
  const rooms = await client().listRooms(names);
  return new Set(rooms.map((r) => r.name));
}

export async function receiveWebhook(rawBody: string, authHeader: string | undefined): Promise<WebhookEvent> {
  const lk = requireLivekit();
  return new WebhookReceiver(lk.apiKey, lk.apiSecret).receive(rawBody, authHeader);
}
