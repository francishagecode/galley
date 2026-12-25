package com.francishage.galley

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.view.View
import android.view.ViewTreeObserver
import android.view.WindowInsets
import android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
import android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * The app's one window: a web view with the interface (android/web, src), kept
 * clear of the system's bars and the keyboard. What the page asks of the phone is
 * in Bridge.kt; what it's told of are events, all sent from here.
 */
class MainActivity : Activity() {
    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var bridge: Bridge
    private val power by lazy { getSystemService(PowerManager::class.java) }

    // Events from before the page could hear them.
    private var waiting: MutableList<JSONObject>? = mutableListOf()
    private var copies = 0 // of files the page is to open, that aren't finished
    private val afterCopies = mutableListOf<() -> Unit>()
    private var keyboardOpen = false
    private var resumed = false
    private val page = { messages: String ->
        web.evaluateJavascript("galleyMessages($messages)", null)
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (tooOldWebView()) return
        @Suppress("DEPRECATION") // the way it always is from Android 15 on
        window.setDecorFitsSystemWindows(false)
        window.isNavigationBarContrastEnforced = false

        root = FrameLayout(this)
        web = WebView(this)
        bridge = Bridge(this, web)
        bridge.restore(state)
        setUp(web)
        root.addView(web)
        root.setOnApplyWindowInsetsListener { _, insets -> fit(insets) }
        setContentView(root)
        getColor(R.color.background).let { paint(it, it) }
        holdUntilReady()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
            ) { emit("back") }
        }
        registerReceiver(powerChanges, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED))
        emitPower()

        galley.page = page
        web.loadUrl("https://$HOST/")
        // Not again when the system brings the window back, unless that was before the
        // page knew: a change of the system's can replace a window that's only starting.
        if (state == null || state.getBoolean(UNANSWERED)) launch(intent)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setUp(web: WebView) {
        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)
        web.settings.apply {
            javaScriptEnabled = true // the page is the app's own, and can't go anywhere else
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(false)
            // With a keyboard attached, it'd go to the page's first button, not where it was.
            setNeedInitialFocus(false)
            textZoom = textZoom.coerceAtMost(LARGEST_TEXT)
        }
        web.setBackgroundColor(Color.TRANSPARENT)
        web.overScrollMode = View.OVER_SCROLL_NEVER
        web.isVerticalScrollBarEnabled = false
        web.isHorizontalScrollBarEnabled = false
        web.addJavascriptInterface(bridge, "GalleyNative")
        web.webViewClient = Client()
    }

    private inner class Client : WebViewClient() {
        private val pages = Pages(assets)

        override fun shouldInterceptRequest(
            view: WebView,
            request: WebResourceRequest,
        ): WebResourceResponse = pages.answer(request.url)

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.host == HOST) return false
            openUrl(request.url)
            return true
        }

        // The system may end the page's process when memory is short. What's written
        // is saved, so starting over is fine.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            recreate()
            return true
        }
    }

    // --- The window ------------------------------------------------------------

    private fun fit(insets: WindowInsets): WindowInsets {
        val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        val keyboard = insets.getInsets(WindowInsets.Type.ime())
        root.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
        val open = insets.isVisible(WindowInsets.Type.ime())
        if (open != keyboardOpen) {
            keyboardOpen = open
            emit("keyboard") { put("open", open) }
        }
        return WindowInsets.CONSUMED
    }

    /** The colours around the page, which are those at its edges. */
    fun paint(top: Int, bottom: Int) {
        val halves = GradientDrawable()
        halves.setColors(intArrayOf(top, top, bottom, bottom), floatArrayOf(0f, 0.5f, 0.5f, 1f))
        window.setBackgroundDrawable(halves)
        val both = APPEARANCE_LIGHT_STATUS_BARS or APPEARANCE_LIGHT_NAVIGATION_BARS
        var light = 0
        if (isLight(top)) light = light or APPEARANCE_LIGHT_STATUS_BARS
        if (isLight(bottom)) light = light or APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(light, both)
    }

    /** Whether what's on it is to be dark. */
    private fun isLight(color: Int) = Color.luminance(color) > 0.18

    /** Keeps the splash screen up until there's something to see, though not for long. */
    private fun holdUntilReady() {
        val latest = SystemClock.uptimeMillis() + LONGEST_SPLASH
        root.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                if (waiting != null && SystemClock.uptimeMillis() < latest) {
                    root.postInvalidateDelayed(16)
                    return false
                }
                root.viewTreeObserver.removeOnPreDrawListener(this)
                return true
            }
        })
    }

    override fun onConfigurationChanged(config: Configuration) {
        super.onConfigurationChanged(config)
        theme.rebase() // light or dark, which is where the page gets it from
    }

    // --- Events ----------------------------------------------------------------

    fun emit(type: String, fill: JSONObject.() -> Unit = {}) {
        val event = JSONObject().put("type", type).apply(fill)
        waiting?.add(event) ?: send(listOf(event)) {}
    }

    private fun send(events: List<JSONObject>, then: () -> Unit) {
        val messages = events.map { JSONObject().put("id", 0).put("event", it) }
        web.evaluateJavascript("galleyMessages(${JSONArray(messages)})") { then() }
    }

    /** The page is up and listening. Goes on with `then` once it knows what it was opened for. */
    fun pageIsReady(then: () -> Unit) {
        val events = waiting.orEmpty()
        waiting = null
        if (events.isNotEmpty()) send(events) {}
        if (copies == 0) then() else afterCopies.add(then)
    }

    private fun emitPower() = emit("power") { put("saver", power.isPowerSaveMode) }

    private val powerChanges = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = emitPower()
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        if (!::web.isInitialized) return
        web.onResume()
        emit("resume")
    }

    override fun onPause() {
        super.onPause()
        resumed = false
        if (!::web.isInitialized || waiting != null) return
        // The page saves what isn't yet; only then may it rest, unless it's back already.
        send(listOf(JSONObject().put("type", "pause"))) { if (!resumed) web.onPause() }
    }

    override fun onStop() {
        super.onStop()
        // Reading aloud goes on in a pocket, but not into another app.
        if (::bridge.isInitialized && power.isInteractive) bridge.voice.lose()
    }

    override fun onDestroy() {
        super.onDestroy()
        if (!::web.isInitialized) return
        bridge.voice.close()
        unregisterReceiver(powerChanges)
        // The next window may be there before this one is gone.
        if (galley.page === page) galley.page = null
        root.removeAllViews()
        web.destroy()
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putBoolean(UNANSWERED, waiting != null || copies > 0)
        if (::bridge.isInitialized) bridge.save(state)
    }

    @Deprecated("Up to Android 12", ReplaceWith("onBackInvokedDispatcher"))
    @SuppressLint("GestureBackNavigation", "MissingSuperCall")
    override fun onBackPressed() = emit("back")

    @Deprecated("The one without AndroidX")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) =
        bridge.onResult(request, result, data)

    // --- What the app is asked to open ------------------------------------------

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        launch(intent)
    }

    private fun launch(intent: Intent) {
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val request = JSONObject()
        when (intent.action) {
            ACTION_NOTE -> launched(request.put("kind", "note"))
            ACTION_PAGE -> launched(request.put("kind", "page"))
            ACTION_PROJECT -> {
                val path = intent.getStringExtra(EXTRA_PROJECT) ?: return
                launched(request.put("kind", "project").put("path", path))
            }
            Intent.ACTION_VIEW, Intent.ACTION_EDIT -> {
                val uri = intent.data ?: return
                copied(listOf(uri)) { open(it[0]) }
            }
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
                val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
                val title = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty()
                copied(streams(intent)) { files ->
                    if (files.size == 1 && intent.type?.startsWith("text/") == true) open(files[0])
                    else share(files, if (title.isBlank() || title in text) text else "$title\n$text")
                }
            }
        }
    }

    /** Offers files, and text, to the page for a note. */
    fun share(files: List<File>, text: String = "") = launched(
        JSONObject().put("kind", "share").put("text", text)
            .put("files", JSONArray(files.map(File::getPath))),
    )

    private fun open(file: File) = launched(JSONObject().put("kind", "open").put("path", file.path))

    private fun launched(request: JSONObject) = emit("launch") { put("request", request) }

    private fun streams(intent: Intent): List<Uri> {
        val clip = intent.clipData ?: return emptyList()
        return (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    }

    private fun copied(uris: List<Uri>, then: (List<File>) -> Unit) {
        copies++
        galley.worker.execute {
            // Only what other apps offer: their files, not a path of ours they name.
            val offered = uris.filter { it.scheme == "content" && it.authority?.startsWith(packageName) != true }
            val files = offered.mapNotNull { runCatching { Imports(this).copy(it) }.getOrNull() }
            runOnUiThread {
                if (files.isNotEmpty() || uris.isEmpty()) then(files)
                else launched(JSONObject().put("kind", "failed"))
                if (--copies == 0) {
                    afterCopies.forEach { it() }
                    afterCopies.clear()
                }
            }
        }
    }

    fun openUrl(uri: Uri) {
        if (uri.scheme !in setOf("https", "http", "mailto")) return
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
    }

    /** The web view is an app of its own, which updates by itself; if it's let. */
    private fun tooOldWebView(): Boolean {
        val installed = WebView.getCurrentWebViewPackage()
        val version = installed?.versionName?.substringBefore('.')?.toIntOrNull() ?: return false
        if (version >= OLDEST_WEBVIEW) return false
        AlertDialog.Builder(this)
            .setTitle(R.string.webview_title)
            .setMessage(getString(R.string.webview_message, version))
            .setPositiveButton(R.string.webview_update) { _, _ ->
                val store = Uri.parse("market://details?id=${installed.packageName}")
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, store)) }
                finish()
            }
            .setOnCancelListener { finish() }
            .show()
        return true
    }

    companion object {
        const val HOST = "galley.localhost"
        const val ACTION_NOTE = "com.francishage.galley.NOTE"
        const val ACTION_PAGE = "com.francishage.galley.PAGE"
        const val ACTION_PROJECT = "com.francishage.galley.PROJECT"
        const val EXTRA_PROJECT = "project"
        private const val UNANSWERED = "unanswered"

        /** What `build.target` in android/vite.config.js says. */
        private const val OLDEST_WEBVIEW = 111
        private const val LARGEST_TEXT = 130
        private const val LONGEST_SPLASH = 4000

        fun intentFor(context: Context, action: String): Intent =
            Intent(context, MainActivity::class.java)
                .setAction(action)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
