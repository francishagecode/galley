package com.francishage.galley

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Color
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.view.HapticFeedbackConstants
import android.view.WindowInsets
import android.webkit.JavascriptInterface
import android.webkit.WebView
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the page calls: `GalleyNative` in android/web/native.js. Commands that start
 * with "app." are for the phone and done here, all others are Rust's.
 */
class Bridge(private val activity: MainActivity, private val web: WebView) {
    private val app = activity.galley
    private val imports = Imports(activity)
    private val waiting = mutableMapOf<Int, (Intent?) -> Unit>() // by request code
    private var lastRequest = 0
    private var photo: File? = null // which the camera is writing to
    val voice = Voice(activity) { run, at, state ->
        activity.emit("speech") { put("run", run).put("at", at).put("state", state) }
    }

    // --- From the page, on a thread of the web view's ----------------------------

    @JavascriptInterface
    fun call(id: Int, command: String, args: String) {
        if (!command.startsWith("app.")) {
            return Native.call(id, command.toByteArray(), args.toByteArray())
        }
        activity.runOnUiThread {
            try {
                run(command, JSONObject(args), Reply(id))
            } catch (e: Exception) {
                Reply(id).fail(e)
            }
        }
    }

    @JavascriptInterface
    fun sync(command: String, args: String): String {
        if (!command.startsWith("app.")) {
            return String(Native.sync(command.toByteArray(), args.toByteArray()))
        }
        return try {
            val text = JSONObject(args).optString("text")
            val value = when (command) {
                "app.setup" -> app.setup()
                "app.encrypt" -> Vault.encrypt(text)
                "app.decrypt" -> Vault.decrypt(text)
                else -> throw IllegalArgumentException("unknown command: $command")
            }
            JSONObject().put("value", value).toString()
        } catch (e: Exception) {
            JSONObject().put("error", e.message ?: e.toString()).toString()
        }
    }

    /** Answers one call. */
    private inner class Reply(private val id: Int) {
        fun done(value: Any? = null) = send(JSONObject().put("value", value ?: JSONObject.NULL))

        fun fail(e: Throwable) = send(JSONObject().put("error", e.message ?: e.toString()))

        /** Answers with what `work` comes to, away from the main thread. */
        fun later(work: () -> Any?) = app.worker.execute {
            runCatching(work).fold(::done, ::fail)
        }

        private fun send(answer: JSONObject) = activity.runOnUiThread {
            app.page?.invoke(JSONArray().put(answer.put("id", id)).toString())
        }
    }

    // --- Commands ------------------------------------------------------------------

    private fun run(command: String, args: JSONObject, reply: Reply) {
        when (command) {
            "app.ready" -> return activity.pageIsReady { reply.done() }
            "app.pick" -> return pick(args.getString("kind"), args.optBoolean("multiple"), reply)
            "app.photo" -> return takePhoto(reply)
            "app.saveCopy" -> return saveCopy(File(args.getString("path")), reply)
            "app.unzip" -> return reply.later {
                val dir = File(imports.freshDir(), "archive")
                Imports.unzip(File(args.getString("path")), dir)
                dir.path
            }
            "app.zip" -> return reply.later {
                Imports.zip(File(args.getString("path")), File(args.getString("to")))
                null
            }
            "app.share" -> share(args.getJSONArray("paths").strings(), args.optString("title"))
            "app.print" -> print(File(args.getString("path")), args.optString("title"))
            "app.speak" -> return voice.speak(
                args.getInt("run"),
                args.getInt("first"),
                args.getJSONArray("sentences").strings(),
                args.getDouble("speed").toFloat(),
                args.optString("language").ifEmpty { null },
            ) { problem -> if (problem == null) reply.done() else reply.fail(problem) }
            "app.hush" -> voice.hush()
            "app.clipboard" -> return reply.done(clipboard())
            "app.openUrl" -> activity.openUrl(Uri.parse(args.getString("url")))
            "app.keyboard" -> keyboard(args.optBoolean("show"))
            "app.haptic" -> haptic(args.optString("kind"))
            "app.shortcuts" -> shortcuts(args.getJSONArray("list"))
            "app.leave" -> activity.moveTaskToBack(true)
            "app.restart" -> restart()
            "app.reveal" -> reveal()
            "app.colors" -> activity.paint(
                Color.parseColor(args.getString("top")),
                Color.parseColor(args.getString("bottom")),
            )
            else -> throw IllegalArgumentException("unknown command: $command")
        }
        reply.done()
    }

    private fun JSONArray.strings() = (0 until length()).map(::getString)

    // --- Files from elsewhere --------------------------------------------------------

    /** Starts another app's window; `then` gets what comes of it, or null. */
    private fun ask(intent: Intent, then: (Intent?) -> Unit) {
        val request = ++lastRequest
        waiting[request] = then
        try {
            @Suppress("DEPRECATION")
            activity.startActivityForResult(intent, request)
        } catch (_: ActivityNotFoundException) {
            waiting.remove(request)
            throw IOException("There's no app for that on this device.")
        }
    }

    fun onResult(request: Int, result: Int, data: Intent?) {
        val succeeded = result == Activity.RESULT_OK
        val then = waiting.remove(request)
        if (then != null) return then(if (succeeded) data ?: Intent() else null)
        // The system ended the app while the camera was open. The page has started
        // over and isn't waiting any more, but the photo is worth keeping.
        val taken = photo ?: return
        photo = null
        if (succeeded && taken.length() > 0) {
            app.worker.execute {
                val file = imports.photo(taken)
                activity.runOnUiThread { activity.share(listOf(file)) }
            }
        }
    }

    fun save(state: Bundle) {
        state.putInt("requests", lastRequest)
        state.putString("photo", photo?.path)
    }

    fun restore(state: Bundle?) {
        lastRequest = state?.getInt("requests") ?: 0
        photo = state?.getString("photo")?.let(::File)
    }

    private fun pick(kind: String, multiple: Boolean, reply: Reply) {
        val intent = when {
            kind == "folder" -> Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            // The system's own picker, which shows only what's chosen to the app.
            kind == "images" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ->
                Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*").apply {
                    if (multiple) putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MOST_IMAGES)
                }
            else -> Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(if (kind == "images") "image/*" else "*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        }
        ask(intent) { data ->
            val clip = data?.clipData
            val uris = when {
                clip != null -> (0 until clip.itemCount).map { clip.getItemAt(it).uri }
                else -> listOfNotNull(data?.data)
            }
            if (uris.isEmpty()) return@ask reply.done()
            reply.later {
                val files = if (kind == "folder") {
                    listOf(imports.copyTree(uris[0]))
                } else {
                    val dir = imports.freshDir()
                    uris.mapIndexed { i, uri -> imports.copy(uri, File(dir, "$i").apply { mkdir() }) }
                }
                JSONArray(files.map(File::getPath))
            }
        }
    }

    private fun takePhoto(reply: Reply) {
        val name = java.text.SimpleDateFormat("yyyy-MM-dd-HHmmss", java.util.Locale.ROOT)
            .format(java.util.Date())
        val file = File(imports.freshDir(), "photo-$name.jpg")
        file.createNewFile()
        val uri = ShareProvider.uriOf(activity, file)
        val access = Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
            .putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(access)
        intent.clipData = ClipData.newRawUri(null, uri)
        photo = file
        ask(intent) { data ->
            photo = null
            if (data == null || file.length() == 0L) return@ask reply.done()
            reply.later { JSONArray(listOf(imports.photo(file).path)) }
        }
    }

    // --- Files to elsewhere -------------------------------------------------------------

    private fun share(paths: List<String>, title: String) {
        val uris = paths.map { ShareProvider.uriOf(activity, File(it)) }
        val types = paths.map(ShareProvider::typeOf).distinct()
        val intent = if (uris.size == 1) {
            Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, uris[0])
        } else {
            Intent(Intent.ACTION_SEND_MULTIPLE)
                .putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
        }
        intent.type = types.singleOrNull() ?: "*/*"
        intent.putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TITLE, title)
        // This, not the extra, is what the permission to read goes with.
        intent.clipData = ClipData(title, types.toTypedArray(), ClipData.Item(uris[0])).apply {
            uris.drop(1).forEach { addItem(ClipData.Item(it)) }
        }
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.startActivity(Intent.createChooser(intent, null))
    }

    /** Asks where to, and copies the file there; answers with whether it did. */
    private fun saveCopy(file: File, reply: Reply) {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            // As it is: for text the system would put ".txt" after ".typ".
            .setType(
                if (file.extension == "typ") {
                    "application/octet-stream"
                } else {
                    ShareProvider.typeOf(file.name)
                },
            )
            .putExtra(Intent.EXTRA_TITLE, file.name)
        ask(intent) { data ->
            val to = data?.data ?: return@ask reply.done(false)
            reply.later {
                activity.contentResolver.openOutputStream(to, "wt").use { out ->
                    out ?: throw IOException("Nothing can be saved there.")
                    file.inputStream().use { it.copyTo(out) }
                }
                true
            }
        }
    }

    private fun print(pdf: File, title: String) {
        val adapter = object : PrintDocumentAdapter() {
            override fun onLayout(
                old: PrintAttributes?,
                new: PrintAttributes?,
                signal: CancellationSignal?,
                callback: LayoutResultCallback,
                extras: Bundle?,
            ) = callback.onLayoutFinished(
                PrintDocumentInfo.Builder("${title.ifBlank { "document" }}.pdf")
                    .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                    .build(),
                old != new,
            )

            override fun onWrite(
                pages: Array<PageRange>?,
                to: ParcelFileDescriptor,
                signal: CancellationSignal?,
                callback: WriteResultCallback,
            ) = try {
                FileInputStream(pdf).use { it.copyTo(FileOutputStream(to.fileDescriptor)) }
                callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
            } catch (e: IOException) {
                callback.onWriteFailed(e.message)
            }
        }
        activity.getSystemService(PrintManager::class.java).print(title, adapter, null)
    }

    /** Opens the projects in the system's Files app. */
    private fun reveal() {
        val root = DocumentsContract.buildRootUri(
            ProjectsProvider.authority(activity.packageName),
            ProjectsProvider.ROOT,
        )
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(root, DocumentsContract.Root.MIME_TYPE_ITEM)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            activity.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            throw IOException("Open the system's Files app and look for Galley in its menu.")
        }
    }

    // --- The phone itself ------------------------------------------------------------------

    private fun clipboard(): String {
        val clip = activity.getSystemService(ClipboardManager::class.java).primaryClip
        if (clip == null || clip.itemCount == 0) return ""
        return clip.getItemAt(0).coerceToText(activity).toString()
    }

    private fun keyboard(show: Boolean) {
        val controller = web.windowInsetsController ?: return
        if (!show) return controller.hide(WindowInsets.Type.ime())
        web.requestFocus()
        // Once the page's focus has reached the system.
        web.post { controller.show(WindowInsets.Type.ime()) }
    }

    private fun haptic(kind: String) {
        web.performHapticFeedback(
            when (kind) {
                "hold" -> HapticFeedbackConstants.LONG_PRESS
                "move" -> HapticFeedbackConstants.TEXT_HANDLE_MOVE
                "key" -> HapticFeedbackConstants.KEYBOARD_TAP
                else -> HapticFeedbackConstants.CLOCK_TICK
            },
        )
    }

    /** The latest projects, behind a long press of the app's icon. */
    private fun shortcuts(list: JSONArray) {
        val manager = activity.getSystemService(ShortcutManager::class.java)
        val icon = Icon.createWithResource(activity, R.drawable.shortcut_project)
        manager.dynamicShortcuts = (0 until list.length()).map(list::getJSONObject).map {
            ShortcutInfo.Builder(activity, it.getString("id"))
                .setShortLabel(it.getString("name").ifBlank { "Galley" })
                .setIcon(icon)
                .setIntent(
                    MainActivity.intentFor(activity, MainActivity.ACTION_PROJECT)
                        .putExtra(MainActivity.EXTRA_PROJECT, it.getString("id")),
                )
                .build()
        }
    }

    /** From nothing: Typst looks for fonts only once. */
    private fun restart() {
        val intent = Intent(activity, MainActivity::class.java)
        activity.startActivity(Intent.makeRestartActivityTask(intent.component))
        Runtime.getRuntime().exit(0)
    }

    companion object {
        private const val MOST_IMAGES = 20
    }
}
