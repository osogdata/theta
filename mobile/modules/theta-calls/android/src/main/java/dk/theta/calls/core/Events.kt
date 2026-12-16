// Android's own (RF1): no Swift twin (Swift's Int is 64-bit already).
package dk.theta.calls.core

/**
 * The JS `callState` event's body (index.ts `CallStateEvent`). Ids stay `Long`: Expo hands a Long to JS as
 * a double, exact for the 15-digit public ids (< 2^53); an `Int` would overflow them.
 */
fun callStateMap(callId: Long, conversationId: Long, state: String, answeredOutside: Boolean): Map<String, Any> =
    mapOf("callId" to callId, "conversationId" to conversationId, "state" to state, "answeredOutside" to answeredOutside)
