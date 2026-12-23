package com.fieldnews.reader

import android.content.Context
import android.icu.text.BreakIterator
import android.util.AtomicFile
import android.util.Base64
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors

// Count user-perceived characters, including a family emoji or a letter plus accents, once.
internal fun String.editorCount(): Int {
    if (isEmpty()) return 0
    val it = BreakIterator.getCharacterInstance(Locale.ROOT)
    it.setText(this)
    var n = 0
    while (it.next() != BreakIterator.DONE) n++
    return n
}

internal enum class StoryTemplate(val code: String, val label: String, val limit: Int, val hint: String) {
    Brief("short", "Brief", 300, "What happened, where and when?"),
    Report("medium", "Report", 1000, "Describe the scene, explain what happened and cite your sources."),
    Feature("long", "Feature", 2000, "Lead with the news. Add context, responses and the impact on the people involved.")
}

internal data class EditorText(val title: String = "", val body: String = "") {
    val blank get() = title.isBlank() && body.isBlank()
    fun trimmed() = EditorText(title.trim(), body.trim())
    fun formatted(): EditorText {
        val spaces = Regex("[\\s\\p{Z}]+")
        val punctuation = Regex(" +(?=[，。、！？；：）》」】,;:!?)]|\\.(?:\\s|$))|(?<=[（《「【(]) +")
        fun line(s: String) = s.trim().replace(spaces, " ").replace(punctuation, "")
        return EditorText(line(title), body.splitToSequence(Regex("[\\r\\n\\u0085\\u2028\\u2029]"))
            .map(::line).filter(String::isNotEmpty).joinToString("\n"))
    }
}

internal data class EditorPhoto(val jpeg: ByteArray, val caption: String = "", val id: UUID = UUID.randomUUID())

internal data class EditorialDraft(
    val text: EditorText = EditorText(),
    val topic: String = "国际",
    val country: String = "",
    val format: StoryTemplate = StoryTemplate.Brief,
    val photos: List<EditorPhoto> = listOf(),
    val autoFormat: Boolean = true,
    val video: DraftVideo? = null
) {
    val finalText get() = if (autoFormat) text.formatted() else text.trimmed()
    val empty get() = text.blank && photos.isEmpty() && video == null
    val needsUpload get() = video != null && video.remote == null

    fun issue(): String? {
        val story = finalText
        val unsafe = Regex("[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F\\u202A-\\u202E\\u2066-\\u2069]")
        return when {
            story.title.isEmpty() -> "Add a headline."
            story.title.any { it in "\r\n\t\u2028\u2029" } -> "Remove line breaks and tabs from the headline."
            story.title.editorCount() > 120 -> "Keep the headline within 120 characters."
            story.body.isEmpty() -> "Add your story."
            story.body.editorCount() > format.limit -> "Your story exceeds the " + format.limit + "-character limit. Shorten it or choose a longer format."
            topic !in topics -> "Choose a topic."
            photos.size > 4 -> "Use up to 4 photos."
            photos.any { it.caption.editorCount() > 150 } -> "Keep photo captions within 150 characters."
            (photos.map { it.caption } + story.title + story.body).any(unsafe::containsMatchIn) -> "Remove hidden control characters from your text or captions."
            else -> null
        }
    }

    fun payload(): JSONObject {
        check(!needsUpload) { "Upload the video privately before submitting." }
        val content = finalText
        val pictures = JSONArray()
        photos.forEach { p ->
            pictures.put(JSONObject().put("caption", p.caption).put("data", Base64.encodeToString(p.jpeg, Base64.NO_WRAP)))
        }
        return JSONObject().put("format", format.code).put("country", country).put("topic", topic)
            .put("title", content.title).put("body", content.body).put("pictures", pictures)
            .put("videoID", video?.remote)
    }
}

// Keep account drafts in private, non-OS-backup storage. Hosted accounts also use LibrarySync.
// A single I/O queue orders activity teardown, re-open, save and successful publish.
private val draftDispatcher = Executors.newSingleThreadExecutor { Thread(it, "newsman-draft") }.asCoroutineDispatcher()
private val pendingWrites = CoroutineScope(SupervisorJob() + draftDispatcher)
internal data class StoredDraft(val draft: EditorialDraft, val changeID: String? = null)

internal class EditorStorage(context: Context, service: String) {
    private val root = File(context.noBackupFilesDir, "composer/" + UUID.nameUUIDFromBytes(service.toByteArray()))
    private val index = AtomicFile(File(root, "draft.json"))

    suspend fun read(): EditorialDraft = record().draft

    suspend fun record(): StoredDraft = withContext(draftDispatcher) {
        if (!index.baseFile.exists() && !File(root, "draft.json.bak").exists())
            return@withContext StoredDraft(EditorialDraft())
        val json = JSONObject(index.readFully().decodeToString())
        val refs = json.getJSONArray("photos")
        val pics = List(refs.length()) { i ->
            val ref = refs.getJSONObject(i)
            val id = UUID.fromString(ref.getString("id"))
            EditorPhoto(File(root, id.toString() + ".jpg").readBytes(), ref.getString("caption"), id)
        }
        val video = json.optJSONObject("video")?.let {
            val key = UUID.fromString(it.getString("key"))
            val bytes = if (it.optBoolean("local")) File(root, "$key.mp4").readBytes() else null
            DraftVideo(it.opt("videoID") as? String, bytes, key)
        }
        StoredDraft(EditorialDraft(
            EditorText(json.getString("title"), json.getString("body")),
            json.getString("topic"), json.optString("country"),
            StoryTemplate.entries.first { it.code == json.getString("format") },
            pics, json.optBoolean("autoFormat", true), video
        ), json.str("changeID").takeIf { it.isNotBlank() })
    }

    fun save(draft: EditorialDraft, allowed: () -> Boolean = { true }, changeID: String? = null,
             afterSave: suspend () -> Unit = {}): Deferred<Unit> = pendingWrites.async {
        if (!allowed()) return@async
        // A locally cleared draft also needs a durable marker until its deletion is queued.
        if (draft.empty && changeID == null) {
            index.delete()
            check(!index.baseFile.exists())
            root.deleteRecursively()
        } else {
            check(root.isDirectory || root.mkdirs())
            val refs = JSONArray()
            val keep = mutableSetOf<String>()
            for (p in draft.photos) {
                val file = File(root, p.id.toString() + ".jpg")
                if (!file.exists()) AtomicFile(file).commit(p.jpeg)
                keep += file.name
                refs.put(JSONObject().put("id", p.id.toString()).put("caption", p.caption))
            }
            val json = JSONObject().put("title", draft.text.title).put("body", draft.text.body)
                .put("country", draft.country).put("topic", draft.topic).put("format", draft.format.code)
                .put("autoFormat", draft.autoFormat).put("photos", refs).put("changeID", changeID)
            draft.video?.let { clip ->
                val local = clip.bytes
                if (local != null) {
                    val file = File(root, "${clip.key}.mp4")
                    if (!file.exists()) AtomicFile(file).commit(local)
                    keep += file.name
                }
                json.put("video", JSONObject().put("key", clip.key.toString()).put("local", local != null)
                    .put("videoID", clip.remote))
            }
            index.commit(json.toString().toByteArray())
            root.listFiles()?.filter { it.extension in setOf("jpg", "mp4") && it.name !in keep }?.forEach { it.delete() }
        }
        afterSave()
    }

    fun afterWrites(block: () -> Unit) { pendingWrites.launch { block() } }

    private fun AtomicFile.commit(bytes: ByteArray) {
        val out = startWrite()
        try {
            out.write(bytes)
            finishWrite(out)
        } catch (err: Throwable) {
            failWrite(out)
            throw err
        }
    }
}

internal fun clearEditorialDraft(context: Context, base: String) {
    EditorStorage(context, base).save(EditorialDraft())
}
