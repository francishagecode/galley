package com.francishage.galley

import android.database.Cursor
import android.database.MatrixCursor
import android.graphics.Point
import android.content.res.AssetFileDescriptor
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

/**
 * Puts the projects in the system's Files app, and with it in every app that opens
 * or saves files. A document's id is its path in the Projects folder ("" for that
 * folder itself, written as "/").
 */
class ProjectsProvider : DocumentsProvider() {
    private val projects by lazy { context!!.galley.dirs.projects.canonicalFile }
    private val authority by lazy { authority(context!!.packageName) }

    override fun onCreate() = true

    private fun fileOf(id: String): File {
        val file = File(projects, id).canonicalFile
        // Git does what its files say, so they aren't for others.
        val open = file.startsWith(projects) && ".git" !in file.relativeTo(projects).path.split('/')
        if (!open || !file.exists()) throw FileNotFoundException(id)
        return file
    }

    private fun idOf(file: File) = "/" + file.relativeTo(projects).path

    private fun typeOf(file: File) = when {
        file.isDirectory -> Document.MIME_TYPE_DIR
        // So that a text editor is offered for it.
        file.extension in setOf("typ", "bib", "toml", "yml", "yaml") -> "text/plain"
        else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
            ?: "application/octet-stream"
    }

    override fun queryRoots(projection: Array<String>?): Cursor =
        MatrixCursor(projection ?: ROOT_COLUMNS).apply {
            newRow()
                .add(Root.COLUMN_ROOT_ID, ROOT)
                .add(Root.COLUMN_DOCUMENT_ID, "/")
                .add(Root.COLUMN_TITLE, context!!.getString(R.string.app_name))
                .add(Root.COLUMN_SUMMARY, context!!.getString(R.string.projects))
                .add(Root.COLUMN_ICON, R.mipmap.ic_launcher)
                .add(
                    Root.COLUMN_FLAGS,
                    Root.FLAG_SUPPORTS_CREATE or Root.FLAG_SUPPORTS_IS_CHILD or
                        Root.FLAG_LOCAL_ONLY or Root.FLAG_SUPPORTS_SEARCH,
                )
        }

    private fun MatrixCursor.add(file: File) {
        val folder = Document.FLAG_DIR_SUPPORTS_CREATE
        val any = Document.FLAG_SUPPORTS_DELETE or Document.FLAG_SUPPORTS_RENAME or
            Document.FLAG_SUPPORTS_MOVE or Document.FLAG_SUPPORTS_COPY
        newRow()
            .add(Document.COLUMN_DOCUMENT_ID, idOf(file))
            .add(Document.COLUMN_DISPLAY_NAME, file.name)
            .add(Document.COLUMN_MIME_TYPE, typeOf(file))
            .add(Document.COLUMN_LAST_MODIFIED, file.lastModified())
            .add(Document.COLUMN_SIZE, if (file.isFile) file.length() else null)
            .add(
                Document.COLUMN_FLAGS,
                when {
                    file == projects -> folder
                    file.isDirectory -> folder or any
                    else -> Document.FLAG_SUPPORTS_WRITE or any or
                        if (file.extension.lowercase() in PICTURES) {
                            Document.FLAG_SUPPORTS_THUMBNAIL
                        } else {
                            0
                        }
                },
            )
    }

    override fun queryDocument(id: String, projection: Array<String>?): Cursor =
        MatrixCursor(projection ?: DOCUMENT_COLUMNS).apply { add(fileOf(id)) }

    override fun queryChildDocuments(
        parent: String,
        projection: Array<String>?,
        order: String?,
    ): Cursor = MatrixCursor(projection ?: DOCUMENT_COLUMNS).apply {
        fileOf(parent).listFiles()?.filter { it.name != ".git" }?.forEach { add(it) }
        setNotificationUri(context!!.contentResolver, childrenOf(parent))
    }

    override fun querySearchDocuments(
        root: String,
        query: String,
        projection: Array<String>?,
    ): Cursor = MatrixCursor(projection ?: DOCUMENT_COLUMNS).apply {
        projects.walkTopDown().onEnter { it.name != ".git" }
            .filter { it != projects && it.name.contains(query, ignoreCase = true) }
            .take(MOST_FOUND)
            .forEach { add(it) }
    }

    override fun isChildDocument(parent: String, id: String) =
        runCatching { fileOf(id).startsWith(fileOf(parent)) }.getOrDefault(false)

    override fun getDocumentType(id: String) = typeOf(fileOf(id))

    override fun openDocument(
        id: String,
        mode: String,
        signal: CancellationSignal?,
    ): ParcelFileDescriptor =
        ParcelFileDescriptor.open(fileOf(id), ParcelFileDescriptor.parseMode(mode))

    override fun openDocumentThumbnail(
        id: String,
        size: Point,
        signal: CancellationSignal?,
    ): AssetFileDescriptor {
        val file = ParcelFileDescriptor.open(fileOf(id), ParcelFileDescriptor.MODE_READ_ONLY)
        return AssetFileDescriptor(file, 0, AssetFileDescriptor.UNKNOWN_LENGTH)
    }

    override fun createDocument(parent: String, type: String, name: String): String {
        val file = freeFile(fileOf(parent), Imports.plainName(name))
        val made = if (type == Document.MIME_TYPE_DIR) file.mkdir() else file.createNewFile()
        if (!made) throw FileNotFoundException(name)
        changed(parent)
        return idOf(file)
    }

    override fun renameDocument(id: String, name: String): String {
        val file = fileOf(id)
        val to = freeFile(file.parentFile!!, Imports.plainName(name))
        if (!file.renameTo(to)) throw FileNotFoundException(name)
        changed(idOf(file.parentFile!!))
        return idOf(to)
    }

    override fun moveDocument(id: String, from: String, to: String): String {
        val file = fileOf(id)
        val moved = freeFile(fileOf(to), file.name)
        if (!file.renameTo(moved)) throw FileNotFoundException(id)
        changed(from)
        changed(to)
        return idOf(moved)
    }

    override fun copyDocument(id: String, to: String): String {
        val file = fileOf(id)
        val copy = freeFile(fileOf(to), file.name)
        // Into itself, there would be no end to it.
        if (copy.startsWith(file)) throw FileNotFoundException(id)
        file.copyRecursively(copy)
        changed(to)
        return idOf(copy)
    }

    override fun deleteDocument(id: String) {
        val file = fileOf(id)
        if (file == projects || !file.deleteRecursively()) throw FileNotFoundException(id)
        revokeDocumentPermission(id)
        changed(idOf(file.parentFile!!))
    }

    override fun removeDocument(id: String, parent: String) = deleteDocument(id)

    override fun findDocumentPath(parent: String?, id: String): DocumentsContract.Path {
        val top = if (parent == null) projects else fileOf(parent)
        val path = generateSequence(fileOf(id)) { if (it == top) null else it.parentFile }
        val ids = path.map(::idOf).toList().reversed()
        return DocumentsContract.Path(if (parent == null) ROOT else null, ids)
    }

    /** `name`, or with a number after it if there's one already. */
    private fun freeFile(dir: File, name: String): File {
        val whole = File(name)
        val extension = if (whole.extension.isEmpty()) "" else ".${whole.extension}"
        return generateSequence(1) { it + 1 }
            .map { if (it == 1) name else "${whole.nameWithoutExtension} $it$extension" }
            .map { File(dir, it) }
            .first { !it.exists() }
    }

    private fun childrenOf(id: String) = DocumentsContract.buildChildDocumentsUri(authority, id)

    private fun changed(parent: String) {
        context!!.contentResolver.notifyChange(childrenOf(parent), null)
    }

    companion object {
        const val ROOT = "projects"
        private const val MOST_FOUND = 100
        private val PICTURES = setOf("png", "jpg", "jpeg", "gif", "webp")

        fun authority(packageName: String) = "$packageName.projects"

        private val ROOT_COLUMNS = arrayOf(
            Root.COLUMN_ROOT_ID,
            Root.COLUMN_DOCUMENT_ID,
            Root.COLUMN_TITLE,
            Root.COLUMN_SUMMARY,
            Root.COLUMN_ICON,
            Root.COLUMN_FLAGS,
        )
        private val DOCUMENT_COLUMNS = arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_LAST_MODIFIED,
            Document.COLUMN_SIZE,
            Document.COLUMN_FLAGS,
        )
    }
}
