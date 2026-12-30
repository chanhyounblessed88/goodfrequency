package com.goodfrequency.meditation

import android.app.Application
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.Process
import androidx.core.content.ContextCompat
import java.lang.ref.WeakReference
import kotlin.system.exitProcess

class GoodFrequencyApp : Application() {
    companion object {
        private val mainHandler = Handler(Looper.getMainLooper())

        @Volatile
        var currentState: PlaybackState = PlaybackState()

        @Volatile
        var serviceRunning: Boolean = false

        @Volatile
        var isExiting: Boolean = false

        var activeActivityRef: WeakReference<MainActivity>? = null

        fun onWebStateChanged(context: Context, state: PlaybackState) {
            if (isExiting) {
                return
            }
            currentState = state
            val spec = NotificationSpecBuilder.build(state)
            AudioWebViewHost.setKeepActiveInBackground(spec.needsWakeLock)

            if (spec.needsWakeLock || serviceRunning) {
                syncService(context.applicationContext)
            }
        }

        fun ensureServiceStartedFromForeground(context: Context) {
            if (isExiting) {
                return
            }
            syncService(context.applicationContext)
        }

        fun syncService(context: Context) {
            if (isExiting) {
                return
            }
            val intent = Intent(context, MeditationForegroundService::class.java).apply {
                action = MeditationForegroundService.ACTION_SYNC_STATE
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: Throwable) {
                // Guard against background FGS launch restriction on API 31+
            }
        }

        fun exitApplication(context: Context) {
            if (isExiting) {
                return
            }
            isExiting = true
            val appCtx = context.applicationContext

            mainHandler.post {
                AudioWebViewHost.evalJs(
                    "window.__meditationApp && window.__meditationApp.forceShutdown();"
                )
                AudioWebViewHost.destroyAndReset()

                try {
                    appCtx.stopService(Intent(appCtx, MeditationForegroundService::class.java))
                } catch (_: Throwable) {
                    // Ignore
                }
                try {
                    val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    nm?.cancel(MeditationForegroundService.NOTIFICATION_ID)
                } catch (_: Throwable) {
                    // Ignore
                }

                activeActivityRef?.get()?.finishAndRemoveTask()
                activeActivityRef = null

                mainHandler.postDelayed({
                    Process.killProcess(Process.myPid())
                    exitProcess(0)
                }, 150L)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        isExiting = false
    }
}
