package dk.theta.calls.core

import java.io.File
import org.json.JSONObject

/** The Swift tests' fixtures, shared in place (the `fixtures` system property, see build.gradle.kts). */
fun fixture(name: String): String = File(System.getProperty("fixtures"), name).readText()

/** The generated strings, shared with iOS (`strings` system property). */
fun stringsJson(): String = File(System.getProperty("strings")).readText()

/** `{data, meta}` as the server wraps it: the `data` object. */
fun dataOf(body: String): JSONObject = JSONObject(body).getJSONObject("data")
