package com.francishage.galley

import android.app.Application
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.system.Os
import java.io.File
import java.util.concurrent.Executors
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/** What lives as long as the app does: its folders, the Rust side and its messages. */
class GalleyApp : Application() {
    val dirs by lazy { Dirs(this) }

    /** For work that takes a moment, such as copying files. */
    val worker = Executors.newCachedThreadPool()!!
    private val main = Handler(Looper.getMainLooper())

    /** Where messages for the page go, while there is one. Only for the main thread. */
    var page: ((String) -> Unit)? = null

    private val native by lazy {
        val env = programEnvironment()
        val settings = JSONObject()
            .put("data", dirs.data.path)
            .put("cache", dirs.cache.path)
            .put("fonts", JSONArray(listOf(dirs.fonts.path, "/system/fonts", "/product/fonts")))
            .put("env", JSONObject(env))
        Native.start(settings.toString().toByteArray())
        thread(name = "messages") {
            while (true) {
                val messages = String(Native.messages())
                if (messages.length > 2) main.post { page?.invoke(messages) }
            }
        }
        env
    }

    /** What the page is told of the app: `setup` in android/web/native.js. */
    fun setup(): JSONObject = JSONObject()
        .put("dirs", dirs.toJson())
        .put("env", JSONObject(native))
        .put("version", packageManager.getPackageInfo(packageName, 0).versionName)

    /**
     * What Git needs to know. Android runs only programs that were installed with
     * the app, from the folder for its libraries and named like them; a folder of
     * links gives them the names Git looks for. That folder of libraries moves with
     * every update, so the links are made again each time.
     */
    private fun programEnvironment(): Map<String, String> {
        val libraries = applicationInfo.nativeLibraryDir
        val bin = File(noBackupFilesDir, "bin")
        bin.deleteRecursively()
        bin.mkdirs()
        val programs = mapOf(
            "git" to "libgit.so",
            "git-lfs" to "libgit-lfs.so",
            "git-remote-http" to "libgit-remote-http.so",
            "git-remote-https" to "libgit-remote-http.so",
        )
        for ((name, library) in programs) {
            val file = File(libraries, library)
            if (file.exists()) Os.symlink(file.path, File(bin, name).path)
        }
        val config = File(noBackupFilesDir, "gitconfig")
        assets.open("gitconfig").use { from -> config.outputStream().use(from::copyTo) }
        return mapOf(
            "HOME" to dirs.home.path,
            "PATH" to "$bin:/system/bin",
            "TMPDIR" to dirs.cache.path,
            "XDG_DATA_HOME" to File(dirs.home, ".local/share").path,
            "XDG_CACHE_HOME" to File(dirs.home, ".cache").path,
            "GIT_EXEC_PATH" to bin.path,
            "GIT_CONFIG_SYSTEM" to config.path,
            "GIT_TEMPLATE_DIR" to "",
        )
    }
}

val Context.galley get() = applicationContext as GalleyApp

/** The app's folders. All are its own; `projects` other apps reach through the
 *  system's Files app (ProjectsProvider). */
class Dirs(context: Context) {
    val data: File = context.filesDir
    val cache: File = context.cacheDir
    val home = File(data, "home")
    val projects = File(data, "Projects")
    val trash = File(data, "Trash")
    val fonts = File(data, "Fonts")

    init {
        for (dir in listOf(home, projects, trash, fonts)) dir.mkdirs()
    }

    fun toJson(): JSONObject = JSONObject()
        .put("data", data.path)
        .put("cache", cache.path)
        .put("home", home.path)
        .put("projects", projects.path)
        .put("trash", trash.path)
        .put("fonts", fonts.path)
}
