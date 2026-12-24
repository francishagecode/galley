package com.francishage.galley

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.IOException
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream
import kotlin.math.max

/** Files on their way in and out: copies in the cache, which the page moves from there. */
class Imports(private val context: Context) {
    private val resolver = context.contentResolver

    /** A new, empty folder. */
    fun freshDir(): File {
        val dir = File(context.cacheDir, "picked/${System.nanoTime()}")
        if (!dir.mkdirs()) throw IOException("There's no room for the file.")
        return dir
    }

    /** Copies the file at `uri`, under the name it has; photos to a size for a page. */
    fun copy(uri: Uri, dir: File = freshDir()): File {
        val type = resolver.getType(uri).orEmpty()
        val file = File(dir, nameOf(uri, type))
        resolver.openInputStream(uri).use { from ->
            from ?: throw IOException("That file can't be opened.")
            file.outputStream().use(from::copyTo)
        }
        return if (type in PHOTOS) photo(file) else file
    }

    /** Copies the folder at `tree` with everything in it. */
    fun copyTree(tree: Uri): File {
        val root = DocumentsContract.getTreeDocumentId(tree)
        val name = nameOf(DocumentsContract.buildDocumentUriUsingTree(tree, root), "")
        val dir = File(freshDir(), name)
        copyFolder(tree, root, dir)
        return dir
    }

    private fun copyFolder(tree: Uri, id: String, to: File) {
        to.mkdirs()
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id)
        val columns = arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
        )
        resolver.query(children, columns, null, null, null)?.use { row ->
            while (row.moveToNext()) {
                val child = File(to, plainName(row.getString(1)))
                if (row.getString(2) == Document.MIME_TYPE_DIR) {
                    copyFolder(tree, row.getString(0), child)
                    continue
                }
                val uri = DocumentsContract.buildDocumentUriUsingTree(tree, row.getString(0))
                resolver.openInputStream(uri)?.use { from ->
                    child.outputStream().use(from::copyTo)
                }
            }
        }
    }

    private fun nameOf(uri: Uri, type: String): String {
        val given = runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        }.getOrNull()
        val name = plainName(given ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file")
        if (name.contains('.')) return name
        val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(type)
        return if (extension == null) name else "$name.$extension"
    }

    /**
     * A photo as a document can use it: upright, a JPEG, and no larger than fills a
     * page sharply. It doesn't say any more where it was taken, either.
     */
    fun photo(file: File): File {
        val bitmap = runCatching {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val scale = PHOTO_EDGE / max(info.size.width, info.size.height).toDouble()
                if (scale < 1) {
                    val fit = { edge: Int -> max(1, (edge * scale).toInt()) }
                    decoder.setTargetSize(fit(info.size.width), fit(info.size.height))
                }
            }
        }.getOrNull() ?: return file
        val jpeg = File(file.parentFile, "${file.nameWithoutExtension}.jpg")
        val whole = File(file.parentFile, ".photo")
        whole.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 88, it) }
        bitmap.recycle()
        file.delete()
        whole.renameTo(jpeg)
        return jpeg
    }

    companion object {
        /** Enough for 300 dots per inch across an A4 page. */
        private const val PHOTO_EDGE = 2480
        private val PHOTOS = setOf("image/jpeg", "image/heic", "image/heif", "image/avif")

        /** A name that is just that: no folders in it, nor characters that aren't for names. */
        fun plainName(name: String): String =
            name.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1f]+"), " ").trim().trimStart('.')
                .ifEmpty { "file" }

        fun unzip(archive: File, to: File) {
            val root = to.canonicalFile
            ZipInputStream(archive.inputStream().buffered()).use { zip ->
                generateSequence { zip.nextEntry }.forEach { entry ->
                    val file = File(root, entry.name.replace('\\', '/')).canonicalFile
                    // "../" in a name would lead out of the folder.
                    val inside = file.toPath().startsWith(root.toPath())
                    if (!inside || entry.name.startsWith("__MACOSX/")) return@forEach
                    if (entry.isDirectory) {
                        file.mkdirs()
                    } else {
                        file.parentFile?.mkdirs()
                        file.outputStream().use(zip::copyTo)
                    }
                }
            }
            if (root.list().isNullOrEmpty()) throw IOException("There's nothing in that archive.")
        }

        /** Everything in `dir` but Git's own files, in a folder named like it. */
        fun zip(dir: File, to: File) {
            ZipOutputStream(to.outputStream().buffered()).use { zip ->
                dir.walkTopDown().onEnter { it.name != ".git" }.filter(File::isFile).forEach {
                    zip.putNextEntry(ZipEntry("${dir.name}/${it.relativeTo(dir).path}"))
                    it.inputStream().use { from -> from.copyTo(zip) }
                    zip.closeEntry()
                }
            }
        }
    }
}
