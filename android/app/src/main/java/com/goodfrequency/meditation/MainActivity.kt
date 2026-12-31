package com.goodfrequency.meditation

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference

class MainActivity : AppCompatActivity() {

    private lateinit var webContainer: FrameLayout

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
            GoodFrequencyApp.onActivityForegrounded(applicationContext)
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        GoodFrequencyApp.isExiting = false
        GoodFrequencyApp.keepPausedWidgetInBackground = false
        GoodFrequencyApp.activeActivityRef = WeakReference(this)

        webContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#090d16"))
        }
        ViewCompat.setOnApplyWindowInsetsListener(webContainer) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(webContainer)

        requestNotificationPermissionIfNeeded()

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val spec = NotificationSpecBuilder.build(GoodFrequencyApp.currentState)
                    if (spec.needsWakeLock) {
                        moveTaskToBack(true)
                    } else {
                        GoodFrequencyApp.exitApplication(applicationContext)
                    }
                }
            }
        )
    }

    override fun onStart() {
        super.onStart()
        GoodFrequencyApp.activeActivityRef = WeakReference(this)
        AudioWebViewHost.attachTo(this, webContainer)
        AudioWebViewHost.evalJs(
            "window.__meditationApp && window.__meditationApp.setUiVisible(true);"
        )
        GoodFrequencyApp.onActivityForegrounded(applicationContext)
    }

    override fun onStop() {
        AudioWebViewHost.evalJs(
            "window.__meditationApp && window.__meditationApp.setUiVisible(false);"
        )
        if (!isChangingConfigurations) {
            GoodFrequencyApp.onActivityBackgrounded(applicationContext)
        }
        super.onStop()
    }

    override fun onDestroy() {
        if (!GoodFrequencyApp.isExiting) {
            if (isFinishing && !isChangingConfigurations &&
                !NotificationSpecBuilder.build(GoodFrequencyApp.currentState).needsWakeLock
            ) {
                GoodFrequencyApp.exitApplication(applicationContext)
            } else {
                AudioWebViewHost.detachFrom(this)
            }
        }
        if (GoodFrequencyApp.activeActivityRef?.get() === this) {
            GoodFrequencyApp.activeActivityRef = null
        }
        super.onDestroy()
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }
}
