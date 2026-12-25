package com.francishage.galley

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.io.IOException
import java.util.Locale

/**
 * Reads aloud, with the voice the phone has: "app.speak" in android/web/host.js.
 * `tell` gets which run it's about, how far it is, and what happened there. Only for
 * the main thread, which is where it tells, too.
 */
class Voice(private val context: Context, private val tell: (Int, Int, String) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private val audio = context.getSystemService(AudioManager::class.java)
    private val speech = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    /**
     * Music makes way while it reads. It holds for a message or a call, and goes on
     * after; when something else is to be heard from now on, it stops.
     */
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(speech)
        .setWillPauseWhenDucked(true)
        .setOnAudioFocusChangeListener {
            when (it) {
                AudioManager.AUDIOFOCUS_GAIN -> goOn()
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK,
                -> hold()
                else -> lose()
            }
        }
        .build()

    /** Headphones came off: the rest of the train needn't hear it. */
    private val unplugged = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = lose()
    }

    private var engine: TextToSpeech? = null // once it's ready
    private var run = 0
    private var sentences = emptyList<String>()
    private var first = 0 // the number of the first of those
    private var at = 0
    private var speaking = false
    private var held = false // for a moment
    private var closed = false

    /** Says `sentences`, of which the first is number `first`; `then` once it's begun, or can't. */
    fun speak(
        run: Int,
        first: Int,
        sentences: List<String>,
        speed: Float,
        language: String?,
        then: (Exception?) -> Unit,
    ) {
        this.run = run
        this.sentences = sentences
        this.first = first
        at = first
        ready { engine ->
            if (this.run != run) return@ready then(null) // hushed since
            if (engine == null) return@ready then(IOException(NONE))
            val wanted = language?.let(Locale::forLanguageTag) ?: Locale.getDefault()
            if (engine.setLanguage(wanted) < TextToSpeech.LANG_AVAILABLE) {
                engine.defaultVoice?.let { engine.voice = it }
            }
            engine.setSpeechRate(speed)
            if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                return@ready then(IOException("Something else is being heard right now."))
            }
            if (!speaking) {
                val noisy = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
                context.registerReceiver(unplugged, noisy)
            }
            speaking = true
            held = false
            engine.stop()
            if (say(engine)) return@ready then(null)
            forget()
            then(IOException("The voice stopped working. Try it once more."))
        }
    }

    /** Has the voice say what's left, from sentence `at`. Says whether it does. */
    private fun say(engine: TextToSpeech): Boolean {
        val longest = TextToSpeech.getMaxSpeechInputLength()
        val said = (at - first until sentences.size).map {
            val text = sentences[it].take(longest)
            engine.speak(text, TextToSpeech.QUEUE_ADD, null, "$run ${first + it}")
        }
        // It's an app of its own, which may have been ended or updated.
        if (TextToSpeech.ERROR in said) hush()
        return speaking
    }

    private fun hold() {
        if (!speaking) return
        held = true
        engine?.stop()
    }

    /** From the start of the sentence it was in. */
    private fun goOn() {
        if (!speaking || !held) return
        held = false
        val before = run
        if (engine?.let(::say) != true) {
            hush()
            forget()
            tell(before, at, "failed")
        }
    }

    fun hush() {
        run = 0
        engine?.stop()
        rest()
    }

    private fun rest() {
        if (!speaking) return
        speaking = false
        context.unregisterReceiver(unplugged)
        audio.abandonAudioFocusRequest(focus)
    }

    /** Stops, for something else, and says so. */
    fun lose() {
        if (!speaking) return
        val before = run
        hush()
        tell(before, at, "lost")
    }

    fun close() {
        closed = true
        hush()
        forget()
    }

    private fun forget() {
        engine?.shutdown()
        engine = null
    }

    /** The voice, which takes a moment to start the first time; or null, if there's none. */
    private fun ready(then: (TextToSpeech?) -> Unit) {
        engine?.let { return then(it) }
        lateinit var starting: TextToSpeech
        starting = TextToSpeech(context) { status ->
            // Not before the line above is done, whoever calls this.
            main.post {
                if (closed) return@post starting.shutdown()
                if (status != TextToSpeech.SUCCESS) return@post then(null)
                starting.setAudioAttributes(speech)
                starting.setOnUtteranceProgressListener(Progress())
                engine = starting
                then(starting)
            }
        }
    }

    private companion object {
        const val NONE = "This phone has no voice to read with. " +
            "There may be one in its settings, under text-to-speech."
    }

    /** What the voice says of each sentence, on a thread of its own. */
    private inner class Progress : UtteranceProgressListener() {
        override fun onStart(id: String) = here(id) { tell(run, at, "start") }

        override fun onDone(id: String) = here(id) {
            if (at < first + sentences.size - 1) return@here
            rest()
            tell(run, at, "end")
        }

        @Deprecated("The one below has the reason")
        override fun onError(id: String) = onError(id, TextToSpeech.ERROR)

        override fun onError(id: String, code: Int) = here(id) {
            val before = run
            hush()
            tell(before, at, "failed")
        }

        private fun here(id: String, then: () -> Unit) {
            val (its, number) = id.split(' ').map(String::toInt)
            main.post {
                if (its != run) return@post
                at = number
                then()
            }
        }
    }
}
