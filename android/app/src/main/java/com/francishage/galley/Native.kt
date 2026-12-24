package com.francishage.galley

/** The Rust side (android/native/src/jni.rs). Text goes across as UTF-8. */
object Native {
    init {
        System.loadLibrary("galley_android")
    }

    /** Has to be the first call. `dirs` is JSON: `Dirs` in android/native/src/lib.rs. */
    @JvmStatic external fun start(dirs: ByteArray)

    /** Runs a command. Doesn't wait for it: the reply is among the `messages`. */
    @JvmStatic external fun call(id: Int, command: ByteArray, args: ByteArray)

    /** Runs one of the few commands that are waited for. */
    @JvmStatic external fun sync(command: ByteArray, args: ByteArray): ByteArray

    /** Waits for messages for the page, a minute at most: a JSON array. */
    @JvmStatic external fun messages(): ByteArray

    /** A picture the page loads by URL, as PNG. */
    @JvmStatic external fun picture(path: ByteArray): ByteArray?
}
