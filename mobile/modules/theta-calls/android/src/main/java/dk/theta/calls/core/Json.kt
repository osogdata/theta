// Ported from ios/Core/Models.swift (the decoding helpers) at 6dac27d9e
package dk.theta.calls.core

import org.json.JSONObject

// Only has, isNull, getLong, getString, getBoolean, getJSONObject, optJSONObject and getJSONArray are used:
// they behave the same in Android's org.json and org.json:json. Ids are Long (15-digit public ids).

/** The string at [k]; null when absent or JSON null. */
internal fun JSONObject.str(k: String): String? = if (!has(k) || isNull(k)) null else getString(k)

internal fun JSONObject.long(k: String): Long = getLong(k)

internal fun JSONObject.longOrNull(k: String): Long? = if (!has(k) || isNull(k)) null else getLong(k)

internal fun JSONObject.bool(k: String): Boolean = getBoolean(k)

/** The object at [k]; null when absent or JSON null. */
internal fun JSONObject.obj(k: String): JSONObject? = if (!has(k) || isNull(k)) null else optJSONObject(k) ?: throw IllegalArgumentException("$k is not an object")

internal fun JSONObject.arr(k: String): List<JSONObject> {
    val a = getJSONArray(k)
    return List(a.length()) { a.getJSONObject(it) }
}

/** `{"a":1,"b":null}` with the keys sorted, as the Swift encoder's `.sortedKeys`: org.json's own order is not stable. */
internal fun sortedJson(m: Map<String, Any?>): String = sortedJsonValue(m)

/** A value as JSON, nested maps (keys sorted) and lists included (the stats' `log`). */
internal fun sortedJsonValue(v: Any?): String = when (v) {
    null -> "null"
    is String -> JSONObject.quote(v)
    is Boolean -> v.toString()
    is Number -> JSONObject.numberToString(v)
    is Map<*, *> -> v.entries.map { (k, x) -> (k as String) to x }.sortedBy { it.first }
        .joinToString(",", "{", "}") { (k, x) -> JSONObject.quote(k) + ":" + sortedJsonValue(x) }
    is List<*> -> v.joinToString(",", "[", "]") { sortedJsonValue(it) }
    else -> throw IllegalArgumentException("unsupported ${v::class}")
}
