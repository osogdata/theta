package dk.theta.calls

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import dk.theta.calls.core.CallApi
import dk.theta.calls.core.CallLog
import dk.theta.calls.core.Outcome
import dk.theta.calls.core.Request
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * Sends `CallApi` requests: 10 s to connect and 10 s to read, then it counts as a transport failure. The
 * outcome is posted to the main thread. Polls and the like go one at a time on one thread; [urgent] ones
 * (answer, decline, cancel, hang-up) on a second, so they never wait behind a hung poll (A22's cap).
 */
object HttpClient {
    private const val TIMEOUT_MS = 10_000
    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "theta-calls-http").apply { isDaemon = true } }
    private val urgentExecutor = Executors.newSingleThreadExecutor { r -> Thread(r, "theta-calls-http-urgent").apply { isDaemon = true } }
    private val main = Handler(Looper.getMainLooper())

    /** With [log], the outcome goes into the call's log as `api:<tag>:<status|transport>`. */
    fun <T> send(
        request: Request,
        parse: (JSONObject) -> T,
        urgent: Boolean = false,
        tag: String? = null,
        log: CallLog? = null,
        done: (Outcome<T>) -> Unit,
    ) {
        (if (urgent) urgentExecutor else executor).execute {
            var status: Int? = null
            val o = perform(request, parse) { status = it }
            main.post {
                if (log != null && tag != null) log.add("api:$tag:${status ?: "transport"}")
                done(o)
            }
        }
    }

    private fun <T> perform(request: Request, parse: (JSONObject) -> T, seen: (Int) -> Unit): Outcome<T> {
        var c: HttpURLConnection? = null
        return try {
            c = URL(request.url).openConnection() as HttpURLConnection
            c.connectTimeout = TIMEOUT_MS
            c.readTimeout = TIMEOUT_MS
            c.requestMethod = request.method
            c.useCaches = false
            request.headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
            request.body?.let { body ->
                c.doOutput = true
                c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = c.responseCode
            seen(status)
            val stream = if (status >= 400) c.errorStream else c.inputStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            CallApi.decode(status, text, parse)
        } catch (_: Exception) {
            Outcome.Transport
        } finally {
            c?.disconnect()
        }
    }

    @Volatile private var agent: String? = null
    @Volatile private var version: String? = null

    /** The app's `versionName` (the stats' `appVersion`); null when unknown. */
    fun appVersion(ctx: Context): String? = version ?: try {
        ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName?.also { version = it }
    } catch (_: Exception) {
        null
    }

    /** `Theta-app/<version> (android <release>)`, as the JS side names itself in "Mine aktive logins". */
    fun userAgent(ctx: Context): String =
        agent ?: "Theta-app/${appVersion(ctx) ?: "0"} (android ${Build.VERSION.RELEASE})".also { agent = it }
}
