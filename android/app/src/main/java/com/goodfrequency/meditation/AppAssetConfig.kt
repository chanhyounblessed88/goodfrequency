package com.goodfrequency.meditation

object AppAssetConfig {
    const val ASSET_HOST = "appassets.androidplatform.net"
    const val ASSET_PREFIX = "/assets/"
    const val APP_ASSET_PATH = "www/index.html"
    const val APP_URL = "https://$ASSET_HOST$ASSET_PREFIX$APP_ASSET_PATH"

    private const val FULL_PREFIX = "https://$ASSET_HOST$ASSET_PREFIX"

    fun resolveAssetRelativePath(url: String): String? {
        if (!url.startsWith(FULL_PREFIX)) {
            return null
        }
        val clean = url.removePrefix(FULL_PREFIX)
            .substringBefore('?')
            .substringBefore('#')
        if (clean.isEmpty() || clean.startsWith("/") || clean.contains("..")) {
            return null
        }
        return clean
    }
}
