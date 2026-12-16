package dk.theta.calls

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Avatars for the ring notification and the call screen: `HttpURLConnection` + `BitmapFactory` + an
 * `LruCache` (no Coil). On its own thread, so a slow poll never holds up a ring's picture.
 */
object AvatarLoader {
    /** The longest side kept: the notification's and the screen's circles are smaller. */
    private const val MAX_SIDE = 256
    private val executor = Executors.newFixedThreadPool(2) { r -> Thread(r, "theta-calls-avatar").apply { isDaemon = true } }
    private val main = Handler(Looper.getMainLooper())
    private val cache = object : LruCache<String, Bitmap>(4 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    /** The picture at [url], or null (none, a failure, or not within [capMs]: A20). [done] runs once, on the main thread. */
    fun load(url: String?, capMs: Long, done: (Bitmap?) -> Unit) {
        if (url == null) return done(null)
        cache.get(url)?.let { return done(it) }
        val once = AtomicBoolean(false)
        val finish = { b: Bitmap? -> if (once.compareAndSet(false, true)) done(b) }
        main.postDelayed({ finish(null) }, capMs)
        executor.execute {
            val b = fetch(url, capMs.toInt())
            if (b != null) cache.put(url, b)
            main.post { finish(b) }
        }
    }

    private fun fetch(url: String, timeoutMs: Int): Bitmap? {
        var c: HttpURLConnection? = null
        return try {
            c = URL(url).openConnection() as HttpURLConnection
            c.connectTimeout = timeoutMs
            c.readTimeout = timeoutMs
            if (c.responseCode != 200) return null
            val raw = c.inputStream.use { BitmapFactory.decodeStream(it) } ?: return null
            val side = maxOf(raw.width, raw.height)
            if (side <= MAX_SIDE) raw else {
                val s = MAX_SIDE.toFloat() / side
                Bitmap.createScaledBitmap(raw, (raw.width * s).toInt().coerceAtLeast(1), (raw.height * s).toInt().coerceAtLeast(1), true)
            }
        } catch (_: Exception) {
            null
        } finally {
            c?.disconnect()
        }
    }
}
