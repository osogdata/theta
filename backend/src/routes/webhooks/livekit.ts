import type { FastifyInstance } from "fastify";
import type { WebhookEvent } from "livekit-server-sdk";
import { receiveWebhook } from "../../experiments/calls/livekit.ts";
import { applyCallEvent, type CallEventKind } from "../../modules/notifications/call-events.ts";

/**
 * LIVEKIT WEBHOOK — OSO-1655 (experiment `calls`, spec §2.1).
 *
 * LiveKit POSTs every room event here, server to server on the in-cluster
 * Service (no Next rewrite, no Traefik). `participant_joined`,
 * `participant_left` and `room_finished` of a `call_<id>` room drive the
 * call's state (`applyCallEvent`); every other event and room is
 * acknowledged and ignored.
 *
 * WHY A ROOT ROUTE WITH ITS OWN PARSER, as the Bunny webhook: no session, no
 * envelope, and the credential is a JWT signed with the LiveKit API secret
 * whose `sha256` claim is the digest of the RAW body (`receiveWebhook`). The
 * body is kept as bytes so the digest sees what LiveKit sent.
 * `src/auth/plugin.ts` exempts the path from `X-Theta-Client` for that reason.
 *
 * ANSWERS. 401 when the signature does not verify (or LiveKit is not
 * configured, so nothing can be verified); otherwise 200 once handled. A
 * failure while applying the event is a 500, and LiveKit's retry is safe:
 * `applyCallEvent` is idempotent.
 */

const HANDLED = new Set<string>(["participant_joined", "participant_left", "room_finished"]);

/**
 * `DisconnectReason.DUPLICATE_IDENTITY` (@livekit/protocol, which
 * livekit-server-sdk does not re-export): the session was dropped because the
 * same identity joined again, a reconnect rather than a leave.
 */
const DUPLICATE_IDENTITY = 2;

/** `call_<id>` → the id; any other room → null. */
function callIdOf(room: string | undefined): number | null {
  const m = /^call_([1-9]\d*)$/.exec(room ?? "");
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) ? id : null;
}

export async function livekitWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.addContentTypeParser(
    ["application/webhook+json", "application/json"],
    { parseAs: "string" },
    (_request, body, done) => done(null, body),
  );

  app.post("/hooks/livekit", async (request, reply) => {
    const raw = typeof request.body === "string" ? request.body : "";
    const auth = request.headers.authorization;

    let event: WebhookEvent;
    try {
      event = await receiveWebhook(raw, auth);
    } catch {
      return reply.code(401).send({ ok: false });
    }

    const callId = callIdOf(event.room?.name);
    if (callId != null && HANDLED.has(event.event)) {
      const seconds = Number(event.createdAt);
      await applyCallEvent({
        kind: event.event as CallEventKind,
        callId,
        ...(event.participant
          ? {
              userPublicId: event.participant.identity,
              ...(event.participant.sid ? { participantSid: event.participant.sid } : {}),
              replaced: event.participant.disconnectReason === DUPLICATE_IDENTITY,
            }
          : {}),
        at: seconds > 0 ? new Date(seconds * 1000) : new Date(),
      });
    }
    return reply.code(200).send({ ok: true });
  });
}
