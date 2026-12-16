// Ported from ios/Core/EffectApi.swift at 6dac27d9e
package dk.theta.calls.core

// The half of the glue that needs no Android: which request an `Effect.Api` is, and which `Event` its
// answer feeds back. (Swift's CallKit handle has no Android twin: the notification uses RingPayload.displayName.)

/** The request for [api]; null for `Stats` (built from the sampler) and for a call with no id yet. */
fun CallMachine.endpoint(api: ApiCall, deviceId: String, ifChanged: String?, idempotencyKey: String): Endpoint? {
    if (api is ApiCall.Create) return Endpoint.Create(state.conversationId, state.media, api.ring, idempotencyKey)
    if (api == ApiCall.Join) (joinCallId ?: state.callId)?.let { return Endpoint.Join(it) }
    val id = state.callId ?: return null
    return when (api) {
        ApiCall.Answer -> Endpoint.Answer(id, deviceId)
        ApiCall.Decline -> Endpoint.Decline(id, deviceId)
        ApiCall.Cancel -> Endpoint.Cancel(id)
        ApiCall.Get -> Endpoint.Get(id, ifChanged, deviceId)
        is ApiCall.Create, ApiCall.Join, ApiCall.Stats -> null
    }
}

/** What a create, join or answer feeds back. */
fun ApiCall.event(o: Outcome<CallJoin>): Event = when (o) {
    is Outcome.Ok -> if (this == ApiCall.Answer) Event.Answered(o.value) else Event.Created(o.value)
    is Outcome.Problem -> Event.ApiFailed(this, o.problem)
    Outcome.Unchanged, Outcome.Unauthorized, Outcome.Transport -> Event.ApiFailed(this, null)
}

/** What a poll feeds back: anything but a call polls again. */
fun polled(o: Outcome<Call>): Event = if (o is Outcome.Ok) Event.Polled(o.value) else Event.ApiFailed(ApiCall.Get, null)
