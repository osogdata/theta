// Ported from ios/Core/CallStrings.swift at 6dac27d9e
package dk.theta.calls.core

import java.util.Locale
import org.json.JSONObject

/** The native strings: `assets/CallStrings.json`, generated from src/i18n/messages/callsNative.ts (A5). The locale is the account's; an unknown one is Danish. */
class CallStrings(json: String, locale: String) {
    private val table: Map<String, String>
    private val fallback: Map<String, String>

    init {
        val all = try { JSONObject(json) } catch (_: Exception) { JSONObject() }
        fallback = table(all.optJSONObject("da"))
        table = if (all.optJSONObject(locale) != null) table(all.optJSONObject(locale)) else fallback
    }

    /** `%@` and `%n$@` become `%s` and `%n$s`. An unknown key returns the key. */
    operator fun invoke(key: String, vararg args: Any): String {
        val format = table[key] ?: fallback[key] ?: return key
        return if (args.isEmpty()) format else String.format(Locale.ROOT, format, *args)
    }

    /** "A", "A og B", "A, B og C", "A, B og 2 andre" (the web's `nameList`). */
    fun names(list: List<String>): String = when (list.size) {
        0 -> ""
        1 -> list[0]
        2 -> "${list[0]} ${this("and")} ${list[1]}"
        3 -> "${list[0]}, ${list[1]} ${this("and")} ${list[2]}"
        else -> "${list[0]}, ${list[1]} ${this("and")} ${this("andOthers", list.size - 2)}"
    }

    private companion object {
        val placeholder = Regex("%(\\d+\\$)?@")

        fun table(o: JSONObject?): Map<String, String> =
            o?.keys()?.asSequence()?.associateWith { placeholder.replace(o.getString(it), "%$1s") } ?: emptyMap()
    }
}
