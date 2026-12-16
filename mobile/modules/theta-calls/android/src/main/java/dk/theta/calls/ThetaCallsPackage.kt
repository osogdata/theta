package dk.theta.calls

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/**
 * Found by Expo's autolinking (a `*Package.kt` that imports `expo.modules.core.interfaces.Package`): native Sentry
 * starts in the app's `Application.onCreate`, before React Native and before any call push is handled.
 */
class ThetaCallsPackage : Package {
    override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
        listOf(object : ApplicationLifecycleListener {
            override fun onCreate(application: Application) = SentryBoot.start(application)
        })
}
