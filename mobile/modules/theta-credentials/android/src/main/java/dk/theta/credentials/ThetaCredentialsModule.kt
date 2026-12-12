package dk.theta.credentials

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import androidx.credentials.CreateCredentialResponse
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPasswordOption
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PasswordCredential
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executor

/** Android's sheet of saved logins, and passkeys: see modules/theta-credentials/index.ts. */
class ThetaCredentialsModule : Module() {
  // The answer only resolves a promise: it runs on whichever thread brings it.
  private val direct = Executor { it.run() }
  // The sheet up now, to close it when the login screen goes. Touched on the
  // main thread only (the sheet starts there; cancelPick posts to it).
  private var pending: CancellationSignal? = null

  private fun failure(kind: String, message: String?): Map<String, String> = mapOf("error" to kind, "message" to (message ?: ""))

  /**
   * Google Play services is there and working, which passkeys need before
   * Android 14 (Credential Manager's provider). Read by reflection: the class
   * comes with the credentials library's own dependencies, not ours to name,
   * and a phone where it cannot be read is let try (true).
   */
  private fun playServicesReady(context: Context?): Boolean {
    if (context == null) return true
    return try {
      val availability = Class.forName("com.google.android.gms.common.GoogleApiAvailability")
      val instance = availability.getMethod("getInstance").invoke(null)
      val status = availability.getMethod("isGooglePlayServicesAvailable", Context::class.java).invoke(instance, context) as Int
      status == 0
    } catch (e: Throwable) {
      true
    }
  }

  /**
   * The login screen's sheet: the saved passwords, and with `passkeyRequest`
   * (the server's WebAuthn request options, JSON) the account's passkeys in
   * the same sheet (OSO-2226, "autofill only"). Resolves { id, password },
   * { passkey: <the credential's JSON> }, or null.
   */
  private fun pick(passkeyRequest: String?, promise: Promise) {
    val activity = appContext.currentActivity
    if (activity == null) {
      promise.resolve(null)
      return
    }
    val builder = GetCredentialRequest.Builder().addCredentialOption(GetPasswordOption())
    if (passkeyRequest != null) builder.addCredentialOption(GetPublicKeyCredentialOption(passkeyRequest))
    // No saved login: no sheet at all (not one offering to add an account).
    val request = builder.setPreferImmediatelyAvailableCredentials(true).build()
    pending?.cancel()
    val signal = CancellationSignal()
    pending = signal
    CredentialManager.create(activity).getCredentialAsync(
      activity,
      request,
      signal,
      direct,
      object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
        override fun onResult(result: GetCredentialResponse) {
          when (val credential = result.credential) {
            is PasswordCredential -> promise.resolve(mapOf("id" to credential.id, "password" to credential.password))
            is PublicKeyCredential -> promise.resolve(mapOf("passkey" to credential.authenticationResponseJson))
            else -> promise.resolve(null)
          }
        }

        override fun onError(e: GetCredentialException) {
          promise.resolve(null)
        }
      },
    )
  }

  override fun definition() = ModuleDefinition {
    Name("ThetaCredentials")

    // Passkeys need Android 9 (API 28) and, before Android 14, Google Play services (OSO-2226).
    Function("passkeysSupported") {
      when {
        Build.VERSION.SDK_INT < 28 -> false
        Build.VERSION.SDK_INT >= 34 -> true
        else -> playServicesReady(appContext.reactContext)
      }
    }

    // The way this phone unlocks a passkey, for the setup's button ("Brug
    // fingeraftryk"): "fingerprint" on a phone with a fingerprint reader, else
    // null (the button then says "Brug adgangsnøgle"). The reader alone, not
    // whether a finger is enrolled: that would need the USE_BIOMETRIC permission.
    Function("biometry") {
      if (appContext.reactContext?.packageManager?.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT) == true) "fingerprint" else null
    }

    // Resolves { id, password } for the login picked, or null: none saved,
    // the sheet dismissed, or the phone without Credential Manager. On the
    // main thread: the sheet is an activity of its own.
    AsyncFunction("pickSavedLogin") { promise: Promise ->
      pick(null, promise)
    }.runOnQueue(Queues.MAIN)

    // The same sheet with the account's passkeys in it too (OSO-2226).
    AsyncFunction("pickSavedLoginOrPasskey") { passkeyRequest: String, promise: Promise ->
      pick(passkeyRequest, promise)
    }.runOnQueue(Queues.MAIN)

    Function("cancelPick") {
      Handler(Looper.getMainLooper()).post {
        pending?.cancel()
        pending = null
      }
    }

    // A new passkey (OSO-2226): the server's creation options in, the
    // credential's JSON out ({ json }), or { error: "cancelled" | "failed" }.
    AsyncFunction("createPasskey") { requestJson: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve(failure("failed", "no activity"))
      } else {
        CredentialManager.create(activity).createCredentialAsync(
          activity,
          CreatePublicKeyCredentialRequest(requestJson),
          null,
          direct,
          object : CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException> {
            override fun onResult(result: CreateCredentialResponse) {
              if (result is CreatePublicKeyCredentialResponse) {
                promise.resolve(mapOf("json" to result.registrationResponseJson))
              } else {
                promise.resolve(failure("failed", result.type))
              }
            }

            override fun onError(e: CreateCredentialException) {
              val kind = if (e is CreateCredentialCancellationException) "cancelled" else "failed"
              promise.resolve(failure(kind, "${e.type}: ${e.errorMessage ?: ""}"))
            }
          },
        )
      }
    }.runOnQueue(Queues.MAIN)

    // A passkey for a challenge (the two-step screen, a step-up): the
    // server's request options in, { json } out, or { error: "cancelled" |
    // "none" | "failed" }.
    AsyncFunction("getPasskey") { requestJson: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve(failure("failed", "no activity"))
      } else {
        val request = GetCredentialRequest.Builder().addCredentialOption(GetPublicKeyCredentialOption(requestJson)).build()
        CredentialManager.create(activity).getCredentialAsync(
          activity,
          request,
          null,
          direct,
          object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
            override fun onResult(result: GetCredentialResponse) {
              val credential = result.credential
              if (credential is PublicKeyCredential) {
                promise.resolve(mapOf("json" to credential.authenticationResponseJson))
              } else {
                promise.resolve(failure("failed", credential.type))
              }
            }

            override fun onError(e: GetCredentialException) {
              val kind = when (e) {
                is GetCredentialCancellationException -> "cancelled"
                is NoCredentialException -> "none"
                else -> "failed"
              }
              promise.resolve(failure(kind, "${e.type}: ${e.errorMessage ?: ""}"))
            }
          },
        )
      }
    }.runOnQueue(Queues.MAIN)
  }
}
