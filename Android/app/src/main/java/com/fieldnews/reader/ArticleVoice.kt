package com.fieldnews.reader

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import androidx.compose.runtime.*
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

private const val HZ = 16000
private const val BYTES_PER_SECOND = HZ * 2

// Matches Service/discussion.mjs. Only the PCM payload goes into the local speech model.
internal fun articleWave(pcm: ByteArray): ByteArray {
    require(pcm.size in 3200..(30 * BYTES_PER_SECOND) && pcm.size % 2 == 0)
    return ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN).apply {
        put("RIFF".toByteArray()); putInt(36 + pcm.size); put("WAVEfmt ".toByteArray())
        putInt(16); putShort(1); putShort(1); putInt(HZ); putInt(BYTES_PER_SECOND)
        putShort(2); putShort(16); put("data".toByteArray()); putInt(pcm.size); put(pcm)
    }.array()
}

internal class SpeechPackRequired: Exception("This device needs a speech language pack. Download it and record again.")

internal class ArticleVoice(private val scope: CoroutineScope) {
    var warning by mutableStateOf("")
        private set
    var playing by mutableStateOf("")
        private set
    var recording by mutableStateOf(false)
        private set
    var recognizing by mutableStateOf(false)
        private set
    var seconds by mutableIntStateOf(0)
        private set
    var transcript by mutableStateOf("")
        private set
    var draft by mutableStateOf<ByteArray?>(null)
        private set
    var missingPack by mutableStateOf(false)
        private set
    var downloading by mutableStateOf(false)
        private set
    private var job: Job? = null
    private var playback: Job? = null
    private var stop = AtomicBoolean(false)
    val ready get() = !recording && !recognizing

    fun reset() {
        job?.cancel()
        job = null
        stop.set(true)
        stopPlaying()
        draft = null
        transcript = ""
        warning = ""
        missingPack = false
        downloading = false
        recording = false
        recognizing = false
        seconds = 0
    }

    fun stopRecording() { stop.set(true) }

    fun requestPack(context: Context) {
        if (Build.VERSION.SDK_INT < 33 || downloading) return
        downloading = true
        job = scope.launch {
            try {
                warning = "Requesting an on-device speech pack…"
                warning = download(context)
                missingPack = false
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { warning = "Install the offline speech language in Android settings and try recording again." }
            finally { downloading = false }
        }
    }

    @RequiresApi(33)
    internal suspend fun download(context: Context): String {
        val provider = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        val options = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        val queued = "Check Android’s offline speech settings for download progress, then record again."
        return try {
            if (Build.VERSION.SDK_INT >= 34) {
                val result = CompletableDeferred<String>()
                provider.triggerModelDownload(options, context.mainExecutor, object: android.speech.ModelDownloadListener {
                    override fun onProgress(percent: Int) {
                        if (downloading) warning = "Downloading speech pack · $percent%"
                    }
                    override fun onError(error: Int) {
                        if (error == SpeechRecognizer.ERROR_CANNOT_LISTEN_TO_DOWNLOAD_EVENTS) result.complete(queued)
                        else result.completeExceptionally(IllegalStateException("Speech model download error $error"))
                    }
                    override fun onScheduled() { result.complete(queued) }
                    override fun onSuccess() { result.complete("Language pack ready. Record your comment again.") }
                })
                withTimeoutOrNull(150_000L) { result.await() } ?: queued
            } else {
                provider.triggerModelDownload(options)
                delay(2000)
                queued
            }
        } finally { provider.destroy() }
    }

    fun start(context: Context) {
        reset()
        if (Build.VERSION.SDK_INT < 33 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
            warning = "Voice comments need Android 13 or later and an on-device speech model. You can still type a comment."
            return
        }
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            warning = "Allow microphone access to record a voice comment."
            return
        }
        val signal = AtomicBoolean(false)
        stop = signal
        recording = true
        job = scope.launch {
            try {
                val pcm = record(context, signal)
                recording = false
                recognizing = true
                val words = withTimeoutOrNull(45000L) { recognize(context, pcm) }.orEmpty().trim()
                if (words.isBlank()) error("No transcript available. Check your on-device language pack or record again.")
                if (words.codePointCount(0, words.length) > 1000) error("The transcript is too long. Record a shorter comment.")
                draft = articleWave(pcm)
                transcript = words
            } catch (c: CancellationException) { throw c }
            catch (e: SpeechPackRequired) { missingPack = true; warning = e.message.orEmpty() }
            catch (e: Exception) { warning = e.message ?: "Unable to record. You can still type a comment." }
            finally {
                if (isActive) { recording = false; recognizing = false }
            }
        }
    }

    private suspend fun record(context: Context, finish: AtomicBoolean): ByteArray = withContext(Dispatchers.IO) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            error("Microphone permission required.")
        }
        val minimum = AudioRecord.getMinBufferSize(HZ, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minimum <= 0) error("This microphone cannot record a voice comment.")
        val recorder = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, HZ,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(6400, minimum * 2))
        val data = ByteArray(BYTES_PER_SECOND * 30)
        var cursor = 0
        try {
            recorder.startRecording()
            if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) error("Microphone unavailable.")
            while (isActive && !finish.get() && cursor < data.size) {
                val n = recorder.read(data, cursor, minOf(data.size - cursor, 3200))
                if (n <= 0) error("Recording stopped unexpectedly.")
                cursor += n
                val elapsed = cursor / BYTES_PER_SECOND
                if (seconds != elapsed) withContext(Dispatchers.Main) { seconds = elapsed }
            }
            ensureActive()
            if (cursor < 3200) error("Hold the recording a little longer.")
            data.copyOf(cursor)
        } finally {
            runCatching { recorder.stop() }
            recorder.release()
        }
    }

    @RequiresApi(33)
    internal suspend fun recognize(context: Context, pcm: ByteArray): String = coroutineScope {
        // Only use the on-device provider. A failed transcript leaves the audio unpublished.
        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        val result = CompletableDeferred<String>()
        val pieces = mutableListOf<String>()
        val pipe = ParcelFileDescriptor.createPipe()
        try {
            recognizer.setRecognitionListener(object : RecognitionListener {
                private fun words(bundle: Bundle?) = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull().orEmpty()
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEndOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
                override fun onResults(results: Bundle?) {
                    result.complete(words(results).ifBlank { pieces.joinToString(" ") })
                }
                override fun onSegmentResults(segmentResults: Bundle) {
                    words(segmentResults).takeIf { it.isNotBlank() }?.let { pieces.add(it) }
                }
                override fun onEndOfSegmentedSession() { result.complete(pieces.joinToString(" ")) }
                override fun onError(error: Int) {
                    when (error) {
                        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> result.completeExceptionally(SpeechPackRequired())
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> result.completeExceptionally(
                            IllegalStateException("Offline speech is unavailable for this language. You can type a comment instead."))
                        else -> result.complete("")
                    }
                }
            })
            recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
                putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, HZ)
                putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
            })
            launch(Dispatchers.IO) {
                try { ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { it.write(pcm) } }
                catch (_: Exception) { result.complete("") }
            }
            result.await()
        } finally {
            runCatching { recognizer.cancel() }
            recognizer.destroy()
            pipe.forEach { runCatching { it.close() } }
        }
    }

    fun stopPlaying() {
        playback?.cancel()
        playback = null
        playing = ""
    }

    fun play(key: String, wave: ByteArray) {
        val same = key == playing
        stopPlaying()
        if (same || !ready) return
        warning = ""
        playback = scope.launch {
            var track: AudioTrack? = null
            try {
                require(wave.size in 3244..960044 && String(wave, 0, 4, Charsets.US_ASCII) == "RIFF" &&
                    String(wave, 8, 4, Charsets.US_ASCII) == "WAVE")
                val size = wave.size - 44
                val output = AudioTrack.Builder()
                    .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setAudioFormat(AudioFormat.Builder().setSampleRate(HZ).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(size).build()
                track = output
                check(output.write(wave, 44, size) == size)
                output.play()
                playing = key
                delay(size * 1000L / BYTES_PER_SECOND + 200L)
            } catch (c: CancellationException) { throw c }
            catch (_: Exception) { warning = "Could not play this recording." }
            finally {
                runCatching { track?.stop() }
                track?.release()
                if (playing == key) playing = ""
            }
        }
    }
}
