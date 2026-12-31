package com.goodfrequency.meditation

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream

object AudioWebViewHost {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var contextWrapper: MutableContextWrapper? = null
    private var webView: BackgroundAudioWebView? = null
    private var loadedOnce: Boolean = false

    @SuppressLint("SetJavaScriptEnabled")
    fun ensureCreated(appContext: Context): BackgroundAudioWebView {
        val existing = webView
        if (existing != null) {
            return existing
        }
        val app = appContext.applicationContext
        val wrapper = MutableContextWrapper(app)
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler(AppAssetConfig.ASSET_PREFIX, WebViewAssetLoader.AssetsPathHandler(app))
            .build()

        val wv = BackgroundAudioWebView(wrapper).apply {
            setBackgroundColor(Color.parseColor("#090d16"))
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = false
                allowContentAccess = false
                cacheMode = WebSettings.LOAD_NO_CACHE
            }
            addJavascriptInterface(NativeBridge(app), "AndroidNativeBridge")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    val response = assetLoader.shouldInterceptRequest(request.url)
                    if (response != null) {
                        return response
                    }
                    if (request.url.host.equals(AppAssetConfig.ASSET_HOST, ignoreCase = true)) {
                        return WebResourceResponse(
                            "text/plain",
                            "utf-8",
                            404,
                            "Not Found",
                            emptyMap(),
                            ByteArrayInputStream(ByteArray(0))
                        )
                    }
                    return null
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    super.onPageFinished(view, url)
                    view.evaluateJavascript(
                        "window.__meditationApp && window.__meditationApp.requestStateSync();",
                        null
                    )
                }
            }
        }

        contextWrapper = wrapper
        webView = wv
        if (!loadedOnce) {
            loadedOnce = true
            wv.loadUrl(AppAssetConfig.APP_URL)
        }
        return wv
    }

    fun attachTo(activity: Activity, container: ViewGroup) {
        val wv = ensureCreated(activity.applicationContext)
        contextWrapper?.baseContext = activity
        val currentParent = wv.parent
        if (currentParent === container) {
            return
        }
        if (currentParent is ViewGroup) {
            currentParent.removeView(wv)
        }
        container.addView(
            wv,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
    }

    fun detachFrom(activity: Activity) {
        val wv = webView ?: return
        val parent = wv.parent
        if (parent is ViewGroup) {
            parent.removeView(wv)
        }
        if (contextWrapper?.baseContext === activity) {
            contextWrapper?.baseContext = activity.applicationContext
        }
    }

    fun setKeepActiveInBackground(active: Boolean) {
        webView?.keepActiveInBackground = active
    }

    fun evalJs(script: String) {
        val runBlock = Runnable {
            val wv = webView ?: return@Runnable
            try {
                wv.evaluateJavascript(script, null)
            } catch (_: Throwable) {
                // Ignore JS dispatch errors during shutdown
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            runBlock.run()
        } else {
            mainHandler.post(runBlock)
        }
    }

    fun destroyAndReset() {
        val runBlock = Runnable {
            val wv = webView
            webView = null
            loadedOnce = false
            contextWrapper = null
            if (wv != null) {
                try {
                    (wv.parent as? ViewGroup)?.removeView(wv)
                    wv.stopLoading()
                    wv.removeJavascriptInterface("AndroidNativeBridge")
                    wv.destroy()
                } catch (_: Throwable) {
                    // Ignore teardown errors
                }
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            runBlock.run()
        } else {
            mainHandler.post(runBlock)
        }
    }
}
