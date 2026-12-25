package com.francishage.galley

import android.content.res.AssetManager
import android.net.Uri
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream

/** Answers the page's requests: the interface from the app's assets, pictures from Rust. */
class Pages(private val assets: AssetManager) {
    fun answer(url: Uri): WebResourceResponse {
        if (url.host != MainActivity.HOST) return missing()
        val path = url.path.orEmpty().trimStart('/').ifEmpty { "index.html" }
        if (path.startsWith("native/")) return picture(url.toString().substringAfter("/native/"))
        val type = TYPES[path.substringAfterLast('.')] ?: return missing()
        return try {
            respond(assets.open("web/$path"), type, mapOf("Content-Security-Policy" to POLICY))
        } catch (_: IOException) {
            missing()
        }
    }

    private fun picture(path: String): WebResourceResponse {
        val png = Native.picture(path.toByteArray()) ?: return missing()
        // Their addresses have a version in them, but for those of commits.
        val lasts = if (path.startsWith("version?")) "no-store" else "max-age=31536000, immutable"
        return respond(ByteArrayInputStream(png), "image/png", mapOf("Cache-Control" to lasts))
    }

    private fun respond(body: InputStream, type: String, headers: Map<String, String>) =
        WebResourceResponse(type, if (type.startsWith("text")) "utf-8" else null, 200, "OK", headers, body)

    private fun missing() = WebResourceResponse(
        "text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)),
    )

    companion object {
        private val TYPES = mapOf(
            "html" to "text/html",
            "js" to "text/javascript",
            "css" to "text/css",
            "svg" to "image/svg+xml",
            "png" to "image/png",
            "woff" to "font/woff",
            "woff2" to "font/woff2",
        )

        /** The page can load what's in the app, and nothing else. */
        private val POLICY = listOf(
            "default-src 'none'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'", // CodeMirror styles elements inline
            "img-src 'self' data: blob:",
            "font-src 'self' data:",
            "connect-src 'self'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-ancestors 'none'",
        ).joinToString("; ")
    }
}
