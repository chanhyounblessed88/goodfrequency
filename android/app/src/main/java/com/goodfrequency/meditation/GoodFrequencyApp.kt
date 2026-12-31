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
        var serviceStartPending: Boolean = false

        @Volatile
        var isActivityInForeground: Boolean = false

        @Volatile
        var keepPausedWidgetInBackground: Boolean = false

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

            if (state.sustainActive || state.intervalActive || (state.hasActiveAudio && !state.stopping)) {
                keepPausedWidgetInBackground = false
            }

            val keepRunning = NotificationSpecBuilder.shouldKeepServiceRunning(
                state = state,
                isActivityInForeground = isActivityInForeground,
                keepPausedWidgetInBackground = keepPausedWidgetInBackground
            )
            if (keepRunning) {
                syncService(context.applicationContext)
            } else if (serviceRunning || serviceStartPending) {
                stopServiceAndClearNotification(context.applicationContext)
            }
        }

        fun onActivityForegrounded(context: Context) {
            if (isExiting) {
                return
            }
            isActivityInForeground = true
            keepPausedWidgetInBackground = false
            val spec = NotificationSpecBuilder.build(currentState)
            AudioWebViewHost.setKeepActiveInBackground(spec.needsWakeLock)

            if (spec.needsWakeLock) {
                syncService(context.applicationContext)
            } else if (serviceRunning || serviceStartPending) {
                stopServiceAndClearNotification(context.applicationContext)
            }
        }

        fun onActivityBackgrounded(context: Context) {
            isActivityInForeground = false
            if (isExiting) {
                return
            }
            val keepRunning = NotificationSpecBuilder.shouldKeepServiceRunning(
                state = currentState,
                isActivityInForeground = false,
                keepPausedWidgetInBackground = keepPausedWidgetInBackground
            )
            if (keepRunning) {
                syncService(context.applicationContext)
            } else if (serviceRunning || serviceStartPending) {
                stopServiceAndClearNotification(context.applicationContext)
            }
        }

        fun syncService(context: Context) {
            if (isExiting) {
                return
            }
            val appCtx = context.applicationContext
            val intent = Intent(appCtx, MeditationForegroundService::class.java).apply {
                action = MeditationForegroundService.ACTION_SYNC_STATE
            }
            try {
                if (serviceRunning) {
                    appCtx.startService(intent)
                } else {
                    serviceStartPending = true
                    ContextCompat.startForegroundService(appCtx, intent)
                }
            } catch (_: Throwable) {
                serviceStartPending = false
                // Guard against background FGS launch restriction on API 31+
            }
        }

        fun stopServiceAndClearNotification(context: Context) {
            val appCtx = context.applicationContext
            AudioWebViewHost.setKeepActiveInBackground(false)
            if (!serviceStartPending) {
                if (serviceRunning) {
                    try {
                        appCtx.stopService(Intent(appCtx, MeditationForegroundService::class.java))
                    } catch (_: Throwable) {
                        // Ignore
                    }
                }
                try {
                    val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    nm?.cancel(MeditationForegroundService.NOTIFICATION_ID)
                } catch (_: Throwable) {
                    // Ignore
                }
            }
        }

        fun exitApplication(context: Context) {
            if (isExiting) {
                return
            }
            isExiting = true
            keepPausedWidgetInBackground = false
            val appCtx = context.applicationContext

            mainHandler.post {
                AudioWebViewHost.evalJs(
                    "window.__meditationApp && window.__meditationApp.forceShutdown();"
                )
                AudioWebViewHost.destroyAndReset()

                if (!serviceStartPending) {
                    if (serviceRunning) {
                        try {
                            appCtx.stopService(Intent(appCtx, MeditationForegroundService::class.java))
                        } catch (_: Throwable) {
                            // Ignore
                        }
                    }
                    try {
                        val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                        nm?.cancel(MeditationForegroundService.NOTIFICATION_ID)
                    } catch (_: Throwable) {
                        // Ignore
                    }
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
        isActivityInForeground = false
        keepPausedWidgetInBackground = false
        serviceRunning = false
        serviceStartPending = false
    }
}
