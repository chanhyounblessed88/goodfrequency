package com.goodfrequency.meditation

import android.content.Context
import android.view.View
import android.webkit.WebView

class BackgroundAudioWebView(context: Context) : WebView(context) {
    @Volatile
    var keepActiveInBackground: Boolean = false

    override fun onWindowVisibilityChanged(visibility: Int) {
        if (keepActiveInBackground && visibility != View.VISIBLE) {
            super.onWindowVisibilityChanged(View.VISIBLE)
        } else {
            super.onWindowVisibilityChanged(visibility)
        }
    }
}
