package dk.theta.calls

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/**
 * The module's own copy of the session (A4, iOS R1): a ring push can answer before React loads. JS writes it
 * (`setSession`) only while `calls` is on and clears it at sign-out. The JSON is AES/GCM-encrypted with an
 * AndroidKeyStore key that needs no user auth, in `SharedPreferences("theta_calls")` (credential-encrypted
 * storage: readable while locked, after the first unlock). No androidx.security (deprecated). Also this
 * install's `deviceId` for the call routes. Safe from any thread.
 */
object SessionStore {
    /** [avatar]: the person's own picture path, for the camera-off self-PiP. */
    data class Session(val token: String, val apiBase: String, val locale: String, val haptics: Boolean, val avatar: String? = null) {
        internal fun toJson(): String = JSONObject()
            .put("token", token).put("apiBase", apiBase).put("locale", locale).put("haptics", haptics).put("avatar", avatar).toString()

        companion object {
            /** What JS passes; null without a token or an apiBase. */
            fun from(m: Map<String, Any?>?): Session? {
                if (m == null) return null
                val token = m["token"] as? String ?: return null
                val base = m["apiBase"] as? String ?: return null
                if (token.isEmpty() || base.isEmpty()) return null
                return Session(token, base, m["locale"] as? String ?: "da", m["haptics"] as? Boolean ?: true, (m["avatar"] as? String)?.takeIf { it.isNotEmpty() })
            }

            internal fun parse(json: String): Session? = try {
                val o = JSONObject(json)
                Session(
                    o.getString("token"), o.getString("apiBase"), o.optString("locale", "da"), o.optBoolean("haptics", true),
                    o.optString("avatar").takeIf { it.isNotEmpty() },
                )
            } catch (_: Exception) {
                null
            }
        }
    }

    private const val TAG = "ThetaCalls"
    const val PREFS = "theta_calls"
    private const val KEY_ALIAS = "dk.theta.calls.session"

    private val lock = Any()
    /** The decrypted session, read once per process; `loaded` tells a cached null from a not-yet-read one. */
    private var cached: Session? = null
    private var loaded = false

    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun session(ctx: Context): Session? = synchronized(lock) {
        if (loaded) return cached
        val stored = prefs(ctx).getString("session", null)
        if (stored != null) {
            // A keystore that failed now may not later: not cached, the next read tries again.
            val plain = decrypt(stored) ?: return null
            cached = Session.parse(plain)
        } else {
            cached = null
        }
        loaded = true
        cached
    }

    /** null clears it. */
    fun save(ctx: Context, s: Session?): Unit = synchronized(lock) {
        if (loaded && s == cached) return
        val p = prefs(ctx).edit()
        val sealed = s?.let { encrypt(it.toJson()) }
        if (sealed == null) p.remove("session") else p.putString("session", sealed)
        p.apply()
        // A session the keystore would not seal is no session: nothing rings rather than a stale account.
        cached = if (sealed == null) null else s
        loaded = true
    }

    /** `android-<UUID>`, the same for every call from this install. */
    fun deviceId(ctx: Context): String = synchronized(lock) {
        val p = prefs(ctx)
        p.getString("device", null)?.let { return it }
        val id = "android-${UUID.randomUUID()}"
        p.edit().putString("device", id).apply()
        id
    }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .build(),
        )
        return gen.generateKey()
    }

    /** `<iv>:<ciphertext>`, both base64; null when the keystore refuses. */
    private fun encrypt(plain: String): String? = try {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val out = c.doFinal(plain.toByteArray(Charsets.UTF_8))
        Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(out, Base64.NO_WRAP)
    } catch (e: Exception) {
        Log.w(TAG, "could not seal the session", e)
        null
    }

    private fun decrypt(sealed: String): String? = try {
        val (iv, data) = sealed.split(":", limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        String(c.doFinal(data), Charsets.UTF_8)
    } catch (e: Exception) {
        Log.w(TAG, "could not open the session", e)
        null
    }
}
