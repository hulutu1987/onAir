package com.fieldnews.reader

import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okio.BufferedSink
import org.json.JSONObject
import java.io.File
import java.io.FilterOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.Base64
import java.util.UUID

internal const val videoLimit = 12 * 1024 * 1024
internal val videoID = Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
internal data class VideoSource(val kind: String, val url: String, val source: String)
internal data class DraftVideo(val remote: String? = null, val bytes: ByteArray? = null, val key: UUID = UUID.randomUUID()) {
    init {
        require(remote == null || videoID.matches(remote))
        require(remote != null || bytes != null)
        require(bytes == null || bytes.size in 1..videoLimit)
    }
}

private val youtube = Regex("https://www[.]youtube-nocookie[.]com/embed/[A-Za-z0-9_-]{11}")
private val mediaHosts = setOf("video.euronews.com", "videous.cgtn.com", "video.cgtn.com")
internal fun HttpUrl.mediaOrigin() = isHttps && host in mediaHosts && port == 443 &&
    username.isEmpty() && password.isEmpty() && fragment == null

internal fun JSONObject.storyVideo(): VideoSource? {
    if (!safe() || correction()?.str("verdict") == "no" || optBoolean("linkShared")) return null
    val value = optJSONObject("video") ?: return null
    val kind = value.str("kind")
    val url = value.str("url")
    val credit = value.str("source")
    if (credit.isBlank() || credit.length > 160 || credit.any(Char::isISOControl) ||
        url.length !in 1..4096 || url.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) return null
    val media = canonical().startsWith("feed-") && isNull("author") &&
        optJSONObject("review")?.str("sourceStatus") == "matched"
    val allowed = when (kind) {
        "upload" -> canonical().startsWith("post-") && !isNull("author") &&
            url.startsWith("/videos/") && videoID.matches(url.removePrefix("/videos/"))
        "youtube" -> media && youtube.matches(url)
        "mp4", "hls" -> media && url.startsWith("https://") &&
            '@' !in url.removePrefix("https://").substringBefore('/') &&
            url.toHttpUrlOrNull()?.mediaOrigin() == true
        else -> false
    }
    return if (allowed) VideoSource(kind, url, credit) else null
}

internal fun InputStream.copyVideo(output: OutputStream, received: (Int) -> Unit = {}) {
    val block = ByteArray(DEFAULT_BUFFER_SIZE)
    var size = 0
    while (true) {
        val count = read(block)
        if (count == -1) break
        size += count
        if (size > videoLimit) throw IOException("Choose a video no larger than 12 MB.")
        output.write(block, 0, count)
        received(size)
    }
    if (size == 0) throw IOException("The video is empty.")
}

// Stream JSON rather than retaining multiple 16 MB copies. Never replay a video write.
internal class VideoBody(private val bytes: ByteArray) : RequestBody() {
    init { require(bytes.size in 1..videoLimit) }
    override fun contentType() = "application/json".toMediaType()
    override fun isOneShot() = true
    override fun contentLength() = 11L + 4L * ((bytes.size + 2) / 3)
    override fun writeTo(sink: BufferedSink) {
        sink.writeUtf8("""{"data":"""")
        val output = object : FilterOutputStream(sink.outputStream()) {
            override fun write(b: ByteArray, off: Int, len: Int) = out.write(b, off, len)
            override fun close() = Unit
        }
        Base64.getEncoder().wrap(output).use { it.write(bytes) }
        sink.writeUtf8("\"}")
    }
}

internal fun validateUpload(result: JSONObject): String {
    val id = result.str("id")
    require(videoID.matches(id) && result.str("url") == "/videos/$id")
    return id
}

internal data class VideoProgress(val received: Int, val total: Long) {
    val percent get() = if (total > 0) (received * 100L / total).toInt().coerceIn(0, 100) else null
    val label get() = percent?.let { "Downloading video · $it%" }
        ?: "Downloading video · ${received / 1024} KB"
}

internal fun Response.copyPrivateVideo(file: File, progress: (VideoProgress) -> Unit = {}) {
    val payload = body ?: throw IOException()
    if (code != 200 || payload.contentType()?.let { it.type == "video" && it.subtype == "mp4" } != true ||
        payload.contentLength() > videoLimit) throw IOException("Video unavailable.")
    val size = payload.contentLength()
    var last = 0
    file.outputStream().buffered().use { output ->
        payload.byteStream().copyVideo(output) { n ->
            if (n - last >= 32 * 1024 || n.toLong() == size) {
                progress(VideoProgress(n, size))
                last = n
            }
        }
    }
    if (payload.contentLength() >= 0 && file.length() != payload.contentLength()) throw IOException("Incomplete video.")
}
