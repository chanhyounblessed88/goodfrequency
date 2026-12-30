package com.goodfrequency.meditation

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

class MeditationForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "meditation_playback_channel"
        const val NOTIFICATION_ID = 1001

        const val ACTION_SYNC_STATE = "com.goodfrequency.meditation.action.SYNC_STATE"
        const val ACTION_PLAY = "com.goodfrequency.meditation.action.PLAY"
        const val ACTION_STOP_GENTLE = "com.goodfrequency.meditation.action.STOP_GENTLE"
        const val ACTION_EXIT = "com.goodfrequency.meditation.action.EXIT"

        private const val WAKE_LOCK_TAG = "GoodFrequency::AudioWakeLock"
        private const val WAKE_LOCK_MAX_MS = 12L * 60L * 60L * 1000L
        private const val HEARTBEAT_INTERVAL_MS = 1000L
    }

    private val handler = Handler(Looper.getMainLooper())
    private var wakeLock: PowerManager.WakeLock? = null
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var hasAudioFocus: Boolean = false
    private var heartbeatRunning: Boolean = false

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                AudioWebViewHost.evalJs(
                    "window.__meditationApp && window.__meditationApp.gentleStopFromNotification();"
                )
            }
        }
    }

    private val intervalHeartbeat = object : Runnable {
        override fun run() {
            if (!heartbeatRunning) {
                return
            }
            AudioWebViewHost.evalJs(
                "window.__meditationApp && window.__meditationApp.tickIntervalFromNative();"
            )
            handler.postDelayed(this, HEARTBEAT_INTERVAL_MS)
        }
    }

    override fun onCreate() {
        super.onCreate()
        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        ensureNotificationChannel()
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
            setReferenceCounted(false)
        }
        GoodFrequencyApp.serviceRunning = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action ?: ACTION_SYNC_STATE
        if (action == ACTION_EXIT) {
            promoteForeground(GoodFrequencyApp.currentState)
            GoodFrequencyApp.exitApplication(applicationContext)
            return START_NOT_STICKY
        }

        if (action == ACTION_PLAY) {
            val st = GoodFrequencyApp.currentState
            if (st.canPlayFromNotification) {
                AudioWebViewHost.setKeepActiveInBackground(true)
                requestAudioFocus()
                acquireWakeLock()
                AudioWebViewHost.evalJs(
                    "window.__meditationApp && window.__meditationApp.playFromNotification();"
                )
            }
        } else if (action == ACTION_STOP_GENTLE) {
            AudioWebViewHost.evalJs(
                "window.__meditationApp && window.__meditationApp.gentleStopFromNotification();"
            )
        }

        val state = GoodFrequencyApp.currentState
        val spec = NotificationSpecBuilder.build(state)
        promoteForeground(state)
        applyResourcePolicies(spec)

        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        val spec = NotificationSpecBuilder.build(GoodFrequencyApp.currentState)
        if (!spec.needsWakeLock) {
            GoodFrequencyApp.exitApplication(applicationContext)
        }
    }

    override fun onDestroy() {
        heartbeatRunning = false
        handler.removeCallbacks(intervalHeartbeat)
        releaseWakeLock()
        abandonAudioFocus()
        GoodFrequencyApp.serviceRunning = false
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java) ?: return
            val existing = nm.getNotificationChannel(CHANNEL_ID)
            if (existing == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.notification_channel_name),
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = getString(R.string.notification_channel_desc)
                    setShowBadge(false)
                    enableVibration(false)
                    setSound(null, null)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun promoteForeground(state: PlaybackState) {
        val notification = buildNotification(state)
        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType)
    }

    private fun buildNotification(state: PlaybackState): Notification {
        val spec = NotificationSpecBuilder.build(state)
        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tuning_fork)
            .setContentTitle(spec.title)
            .setContentText(spec.contentText)
            .setContentIntent(contentIntent)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOnlyAlertOnce(true)
            .setOngoing(spec.ongoing)
            .setSilent(true)
            .setShowWhen(false)
            .setAllowSystemGeneratedContextualActions(false)

        spec.actions.forEachIndexed { idx, actionSpec ->
            val (serviceAction, iconRes) = when (actionSpec.kind) {
                NotificationActionKind.PLAY -> ACTION_PLAY to R.drawable.ic_action_play
                NotificationActionKind.STOP_GENTLE -> ACTION_STOP_GENTLE to R.drawable.ic_action_stop
                NotificationActionKind.EXIT -> ACTION_EXIT to R.drawable.ic_action_close
            }
            val actionIntent = Intent(this, MeditationForegroundService::class.java).apply {
                action = serviceAction
            }
            val pending = PendingIntent.getService(
                this,
                100 + idx,
                actionIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            builder.addAction(iconRes, actionSpec.label, pending)
        }

        return builder.build()
    }

    private fun applyResourcePolicies(spec: NotificationUiSpec) {
        AudioWebViewHost.setKeepActiveInBackground(spec.needsWakeLock)
        if (spec.needsWakeLock) {
            acquireWakeLock()
            requestAudioFocus()
        } else {
            releaseWakeLock()
            abandonAudioFocus()
        }

        if (spec.needsIntervalHeartbeat) {
            if (!heartbeatRunning) {
                heartbeatRunning = true
                handler.postDelayed(intervalHeartbeat, HEARTBEAT_INTERVAL_MS)
            }
        } else {
            heartbeatRunning = false
            handler.removeCallbacks(intervalHeartbeat)
        }
    }

    private fun acquireWakeLock() {
        val wl = wakeLock ?: return
        try {
            if (!wl.isHeld) {
                wl.acquire(WAKE_LOCK_MAX_MS)
            }
        } catch (_: Throwable) {
            // Ignore WakeLock errors on restricted devices
        }
    }

    private fun releaseWakeLock() {
        val wl = wakeLock ?: return
        try {
            if (wl.isHeld) {
                wl.release()
            }
        } catch (_: Throwable) {
            // Ignore release errors
        }
    }

    private fun requestAudioFocus() {
        if (hasAudioFocus) {
            return
        }
        val am = audioManager ?: return
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
            .build()
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attrs)
            .setOnAudioFocusChangeListener(audioFocusListener, handler)
            .setWillPauseWhenDucked(false)
            .build()
        audioFocusRequest = req
        val res = am.requestAudioFocus(req)
        hasAudioFocus = res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun abandonAudioFocus() {
        if (!hasAudioFocus) {
            return
        }
        val am = audioManager ?: return
        audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
        audioFocusRequest = null
        hasAudioFocus = false
    }
}
