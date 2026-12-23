package com.fieldnews.reader

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.*
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer

// Fail before copying into a durable draft. File extensions and picker MIME
// hints alone cannot establish container, codec or running time.
internal fun mp4Header(bytes: ByteArray): Boolean {
    if (bytes.size < 16 || String(bytes, 4, 4, Charsets.US_ASCII) != "ftyp") return false
    val brand = String(bytes, 8, 4, Charsets.US_ASCII)
    return brand in setOf("isom", "mp41", "mp42", "avc1", "M4V ") || brand.matches(Regex("iso[2-6]"))
}

internal fun supportedTracks(tracks: List<Pair<String, Long>>) =
    tracks.count { it.first == "video/avc" } == 1 && tracks.count { it.first.startsWith("audio/") } <= 1 &&
        tracks.all { (mime, time) -> mime in setOf("video/avc", "audio/mp4a-latm") && time in 1..30_000_000L }

private suspend fun importVideo(context: Context, uri: Uri): DraftVideo = withContext(Dispatchers.IO) {
    if (uri.scheme != "content") throw IOException()
    val temp = File.createTempFile("clip-", ".mp4", context.cacheDir)
    try {
        val input = context.contentResolver.openInputStream(uri) ?: throw IOException()
        input.use { source -> temp.outputStream().buffered().use { source.copyVideo(it) } }
        ensureActive()
        DraftVideo(bytes = prepareVideoCopy(temp, context.cacheDir))
    } finally { temp.delete() }
}

// Ignore timed metadata and captions, but never silently drop or replace an
// unsupported audio or video stream. Track indices refer to the source file.
internal fun videoTrackIndices(tracks: List<Pair<String, Long>>): List<Int> {
    val keep = tracks.indices.filter { i ->
        val mime = tracks[i].first
        !mime.startsWith("application/") && !mime.startsWith("text/")
    }
    return if (supportedTracks(keep.map { tracks[it] })) keep else emptyList()
}

private inline fun <T> File.inspectTracks(block: (MediaExtractor, List<MediaFormat>, List<Int>) -> T): T {
    if (length() !in 16L..videoLimit.toLong()) throw IOException()
    val header = ByteArray(16)
    java.io.DataInputStream(inputStream()).use { it.readFully(header) }
    if (!mp4Header(header)) throw IOException()
    val extractor = MediaExtractor()
    try {
        extractor.setDataSource(absolutePath)
        val formats = List(extractor.trackCount) { extractor.getTrackFormat(it) }
        val selected = videoTrackIndices(formats.map { track ->
            track.getString(MediaFormat.KEY_MIME).orEmpty() to
                if (track.containsKey(MediaFormat.KEY_DURATION)) track.getLong(MediaFormat.KEY_DURATION) else 0L
        })
        if (selected.isEmpty()) throw IOException()
        return block(extractor, formats, selected)
    } finally { extractor.release() }
}

// Some Android recorders add zero-duration "mett" tracks that MediaExtractor
// can hide entirely. Always remux the selected streams to a new private file,
// preserving compressed samples, timing and rotation without copying metadata.
internal suspend fun prepareVideoCopy(source: File, cache: File): ByteArray {
    val output = File.createTempFile("upload-", ".mp4", cache)
    try {
        val expected = source.inspectTracks { extractor, formats, selected ->
            val video = formats.first { it.getString(MediaFormat.KEY_MIME) == "video/avc" }
            if (video.getInteger(MediaFormat.KEY_WIDTH) !in 1..4096 ||
                video.getInteger(MediaFormat.KEY_HEIGHT) !in 1..4096) throw IOException()
            val muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            try {
                if (video.containsKey(MediaFormat.KEY_ROTATION)) muxer.setOrientationHint(video.getInteger(MediaFormat.KEY_ROTATION))
                val ids = selected.associateWith { i ->
                    extractor.selectTrack(i)
                    muxer.addTrack(formats[i])
                }
                muxer.start()
                val info = MediaCodec.BufferInfo()
                var buffer = ByteBuffer.allocateDirect(64 * 1024)
                val counts = IntArray(formats.size)
                val end = LongArray(formats.size) { -1L }
                var remaining = videoLimit
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val index = extractor.sampleTrackIndex
                    if (index < 0) break
                    val target = ids[index] ?: throw IOException()
                    val size = extractor.sampleSize
                    val flags = extractor.sampleFlags
                    val time = extractor.sampleTime
                    if (size !in 1L..remaining.toLong() || ++counts[index] > 12_000 ||
                        time !in 0L until 30_000_000L ||
                        flags and (MediaExtractor.SAMPLE_FLAG_ENCRYPTED or MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME) != 0) throw IOException()
                    if (size > buffer.capacity()) buffer = ByteBuffer.allocateDirect(maxOf(size.toInt(), minOf(videoLimit, buffer.capacity() * 2)))
                    buffer.clear()
                    if (extractor.readSampleData(buffer, 0) != size.toInt()) throw IOException()
                    val sync = flags and MediaExtractor.SAMPLE_FLAG_SYNC != 0
                    info.set(0, size.toInt(), time, if (sync) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
                    muxer.writeSampleData(target, buffer, info)
                    remaining -= size.toInt()
                    end[index] = maxOf(end[index], time)
                    if (!extractor.advance()) break
                }
                for ((index, target) in ids) {
                    if (counts[index] == 0) throw IOException()
                    // Supply the end of the last sample for variable-rate screen recordings.
                    val duration = formats[index].getLong(MediaFormat.KEY_DURATION)
                    if (duration > end[index]) {
                        info.set(0, 0, duration, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        muxer.writeSampleData(target, buffer, info)
                    }
                }
                muxer.stop()
            } finally { muxer.release() }
            selected.map { formats[it].getString(MediaFormat.KEY_MIME) }.toSet()
        }
        currentCoroutineContext().ensureActive()
        output.inspectTracks { _, formats, selected ->
            if (formats.size != selected.size || formats.map { it.getString(MediaFormat.KEY_MIME) }.toSet() != expected)
                throw IOException()
        }
        return output.readBytes()
    } finally { output.delete() }
}

@Composable
internal fun DraftPlayer(vm: NewsVM, clip: DraftVideo) {
    val url = clip.remote?.let { "/videos/$it" }.orEmpty()
    VideoPanel(vm, VideoSource("upload", url, "Your draft"), clip.bytes)
}

@Composable
internal fun VideoEditor(vm: NewsVM, clip: DraftVideo?, uploading: Boolean, uploadFailed: Boolean,
                         retry: () -> Unit, change: (DraftVideo?) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var reading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { uri ->
        if (uri != null) scope.launch {
            reading = true
            error = false
            try {
                change(importVideo(context, uri))
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { error = true }
            finally { reading = false }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Video", Modifier.weight(1f), fontWeight = FontWeight.SemiBold, color = Ink, fontSize = 16.sp)
            if (clip == null) OutlinedButton(onClick = { picker.launch(PickVisualMediaRequest(PickVisualMedia.VideoOnly)) },
                enabled = !reading, modifier = Modifier.testTag("composer.video.add")) {
                Icon(Icons.Outlined.VideoLibrary, null, Modifier.size(17.dp), tint = Signal)
                Text(if (reading) "  Checking…" else "  Add video", color = Signal)
            } else TextButton(onClick = { change(null) }, modifier = Modifier.testTag("composer.video.remove")) {
                Text("Remove video", color = Signal)
            }
        }
        if (error) SmallNote("Couldn’t add this clip. Choose an MP4 with H.264 video and optional AAC audio.")
        if (clip != null) DraftPlayer(vm, clip)
        if (uploading) LinearProgressIndicator(Modifier.fillMaxWidth(), color = Signal)
        SmallNote(when {
            clip == null -> "MP4 · H.264 · Up to 30 seconds and 12 MB. Verified creators’ clips upload privately for draft sync."
            clip.remote != null -> "Uploaded privately. A moderator reviews every video before publication."
            !vm.verified -> "Saved on this device. Verify your profile to upload and sync this draft."
            !vm.contributionAllowed -> "Saved on this device. Review your permissions to upload and sync the clip."
            !vm.online || !vm.community -> "Saved on this device. Reconnect to your onAir account to sync the video."
            uploadFailed -> "Upload failed. This draft and its video are saved on this device."
            else -> "Uploading privately for draft sync…"
        })
        if (clip != null && clip.remote == null && vm.verified && !vm.contributionAllowed) {
            TextButton(onClick = { vm.allowContribution() }) { Text("Review permissions", color = Signal) }
        } else if (clip != null && clip.remote == null && uploadFailed && vm.verified && vm.online && vm.community) {
            TextButton(onClick = retry, enabled = !uploading) { Text("Retry upload", color = Signal) }
        }
    }
}
