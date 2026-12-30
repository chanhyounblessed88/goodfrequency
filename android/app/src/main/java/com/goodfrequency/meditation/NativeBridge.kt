package com.goodfrequency.meditation

import android.content.Context
import android.webkit.JavascriptInterface

class NativeBridge(private val appContext: Context) {
    @JavascriptInterface
    fun onStateChanged(json: String) {
        val state = PlaybackState.fromJson(json)
        GoodFrequencyApp.onWebStateChanged(appContext, state)
    }
}
