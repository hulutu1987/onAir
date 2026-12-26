package com.fieldnews.reader

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

internal val readerSettings = listOf("preferEnglish", "autoRefresh", "autoTranslate",
    "showComments", "enableVoice", "showShareTools", "personalizedNews")

// A missing preference means enabled. A missing capability means that sending
// the preference would block the entire outbox on an older service.
internal fun JSONObject.accountPersonalization(): Boolean? =
    if (opt("supportsPersonalizedNews") == true) getJSONObject("settings").optBoolean("personalizedNews", true)
    else null

// Compare acknowledged snapshots, not optimistic UI values. A library edit can
// change the account order without advancing the public news revision.
internal class LibraryRanking {
    private data class Inputs(val enabled: Boolean, val topics: Set<String>, val bookmarks: List<String>, val dismissed: Set<String> = emptySet())
    private var previous: Inputs? = null
    var feedRevision = -1L

    fun needsRefresh(snapshot: JSONObject): Boolean {
        val enabled = snapshot.accountPersonalization() ?: return false
        val selected = snapshot.optJSONArray("topics")
        val current = if (enabled) Inputs(true,
            selected?.let { ids -> (0 until ids.length()).map { ids.getString(it) }.toSet() } ?: topics.keys,
            snapshot.getJSONArray("bookmarks").objects().map { it.str("id") }, snapshot.dismissedSet().orEmpty())
        else Inputs(false, emptySet(), emptyList())
        val changed = previous != current
        previous = current
        return changed && snapshot.getLong("revision") > feedRevision
    }
}

private const val hexDigits = "0123456789abcdef"
internal fun ByteArray.libraryHash(): String = buildString(64) {
    for (byte in MessageDigest.getInstance("SHA-256").digest(this@libraryHash)) {
        val n = byte.toInt() and 0xff
        append(hexDigits[n ushr 4])
        append(hexDigits[n and 15])
    }
}

internal fun EditorialDraft.libraryDocument(): JSONObject? {
    if (empty || needsUpload) return null
    return JSONObject().put("title", text.title).put("body", text.body).put("topic", topic)
        .put("format", format.code).put("country", country).put("autoFormat", autoFormat)
        .put("videoID", video?.remote)
        .put("pictures", JSONArray(photos.map {
            JSONObject().put("hash", it.jpeg.libraryHash()).put("caption", it.caption)
        }))
}

internal fun JSONObject?.photoHashes() = this?.optJSONArray("pictures").objects().map { it.getString("hash") }

internal suspend fun JSONObject?.toEditorialDraft(load: suspend (String) -> ByteArray): EditorialDraft {
    if (this == null) return EditorialDraft()
    val refs = getJSONArray("pictures")
    require(refs.length() <= 4)
    val photos = List(refs.length()) { i ->
        val ref = refs.getJSONObject(i)
        val hash = ref.getString("hash")
        require(hash.matches(Regex("[0-9a-f]{64}")))
        val bytes = load(hash)
        require(bytes.libraryHash() == hash)
        EditorPhoto(bytes, ref.getString("caption"))
    }
    return EditorialDraft(EditorText(getString("title"), getString("body")), getString("topic"),
        getString("country"), StoryTemplate.entries.first { it.code == getString("format") },
        photos, getBoolean("autoFormat"), if (isNull("videoID")) null else DraftVideo(getString("videoID")))
}

// JSONObject order differs across clients. Compare the wire fields, never local photo UUIDs.
internal fun JSONObject?.sameDraft(other: JSONObject?): Boolean {
    if (this == null || other == null) return this == other
    if (listOf("title","body","country","topic","format","autoFormat").any { opt(it) != other.opt(it) }) return false
    fun pictures(obj: JSONObject) = obj.optJSONArray("pictures").objects().map { it.str("hash") to it.str("caption") }
    return str("videoID") == other.str("videoID") && pictures(this) == pictures(other)
}

// One journal per account. The in-flight patch is immutable, including its operation ID.
// New local changes are coalesced separately while the request is in transit, even on retry.
internal class LibraryJournal(private val state: JSONObject = JSONObject()) {
    private val pending get() = state.objectFor("pending")
    private val flight get() = state.optJSONObject("flight")
    private fun JSONObject.objectFor(name: String) = optJSONObject(name) ?: JSONObject().also { put(name, it) }
    private val migration get() = state.optJSONObject("migration")
    val dismissals = Dismissals(state.objectFor("dismissals"))
    val dirty get() = flight != null || migration != null || pending.length() > 0 || dismissals.dirty
    val initialized get() = state.optBoolean("ready")
    val waitingForVideo get() = state.optBoolean("waitingForVideo")
    val draftTooLong get() = state.optBoolean("tooLong")
    fun missedChange(changeID: String?) = changeID != null && state.str("changeID") != changeID
    val draftVersion get() = state.optLong("draftVersion", 0)
    val pendingPhotos get() = pending.optJSONObject("draft").photoHashes() + flight?.optJSONObject("draft").photoHashes() + migration?.optJSONObject("draft").photoHashes()
    override fun toString() = state.toString()

    fun setting(key: String, value: Boolean) {
        require(key in readerSettings)
        pending.objectFor("settings").put(key, value)
    }

    fun interests(keys: Set<String>) { pending.put("topics", JSONArray(keys.sorted())) }
    fun alerts(value: WireAlerts) { pending.put("push", value.json()) }

    fun bookmark(item: JSONObject, save: Boolean) {
        val id = item.getString("id")
        val mutations = pending.objectFor("saves")
        mutations.remove(id)
        mutations.put(id, if (save) item else JSONObject.NULL)
    }

    // Keep this whole draft local until the authenticated upload commits.
    // A draft without its clip must never replace the cloud version.
    fun holdForVideo(changeID: String?) {
        state.put("waitingForVideo", true).put("changeID", changeID).remove("tooLong")
        pending.remove("draft")
        pending.remove("baseDraftVersion")
    }

    fun draft(value: JSONObject?, changeID: String? = null) {
        state.remove("waitingForVideo")
        if (changeID != null) state.put("changeID", changeID)
        // Draft storage allows large working text. Never jam the immutable outbox
        // or truncate a manuscript when a paste exceeds the server's field limits.
        val tooLong = value != null && (value.str("title").length > 4096 || value.str("body").length > 64000 ||
            value.optJSONArray("pictures").objects().any { it.str("caption").length > 4096 })
        state.put("tooLong", tooLong)
        if (tooLong) {
            pending.remove("draft")
            pending.remove("baseDraftVersion")
        } else pending.put("draft", value ?: JSONObject.NULL).put("baseDraftVersion", draftVersion)
    }

    // Empty new installs have nothing to upload. Only seed preferences the reader explicitly
    // set before upgrading and only if those fields don't already exist on the account.
    fun migrate(snapshot: JSONObject, existingSaves: List<JSONObject>, localDraft: JSONObject?,
                localTopics: Set<String>?, localSettings: Map<String, Boolean>) {
        if (initialized) return
        val legacy = LibraryJournal()
        val saved = snapshot.getJSONArray("bookmarks").objects().mapTo(hashSetOf()) { it.str("id") }
        for (item in existingSaves.asReversed()) {
            if (item.str("id") !in saved && pending.optJSONObject("saves")?.has(item.str("id")) != true)
                legacy.bookmark(item, true)
        }
        if (localTopics != null && snapshot.isNull("topics") && !pending.has("topics")) legacy.interests(localTopics)
        for ((key, value) in localSettings) {
            // This account-only choice did not exist before sync. Only explicit edits
            // can send it, so a legacy server never receives it in a migration.
            if (key == "personalizedNews") continue
            if (snapshot.optJSONObject("settings")?.has(key) != true &&
                pending.optJSONObject("settings")?.has(key) != true) legacy.setting(key, value)
        }
        if (!waitingForVideo && !draftTooLong && localDraft != null && !pending.has("draft") && !localDraft.sameDraft(snapshot.optJSONObject("draft"))) {
            legacy.draft(localDraft)
            if (legacy.draftTooLong) state.put("tooLong", true)
        }
        if (legacy.dirty) state.put("migration", legacy.pending)
        state.put("ready", true)
    }

    fun freeze(deviceID: String): JSONObject? {
        flight?.let { return it }
        if (migration == null && pending.length() == 0) return dismissals.freeze(deviceID)
        val changes = migration ?: pending
        val patch = JSONObject().put("operationID", UUID.randomUUID().toString()).put("deviceID", deviceID)
        if (migration != null) patch.put("migrate", true)
        for (field in listOf("topics","settings","push","draft","baseDraftVersion")) {
            if (changes.has(field)) patch.put(field, changes.remove(field))
        }
        changes.optJSONObject("saves")?.let { saves ->
            // Take old batches first. Within a batch the API wants newest additions first.
            val add = mutableListOf<JSONObject>()
            val remove = mutableListOf<String>()
            val fixed = if (migration == null) 2 else 3
            var size = patch.toString().toByteArray().size
            for (id in saves.keys().asSequence().toList()) {
                val value = saves.optJSONObject(id)
                size += (value?.toString() ?: id).toByteArray().size + 10
                if ((size > 1_000_000 && patch.length() + add.size + remove.size > fixed) ||
                    add.size + remove.size >= 40) break
                if (value != null) add.add(value) else remove.add(id)
                saves.remove(id)
            }
            if (add.isNotEmpty()) patch.put("add", JSONArray(add.asReversed()))
            if (remove.isNotEmpty()) patch.put("remove", JSONArray(remove))
            if (saves.length() == 0) changes.remove("saves")
        }
        if (changes.length() == 0) state.remove("migration")
        state.put("flight", patch)
        return patch
    }

    fun acknowledge(snapshot: JSONObject) {
        val sent = flight ?: return dismissals.acknowledge()
        if (sent.has("draft") && sent.optJSONObject("draft").sameDraft(snapshot.optJSONObject("draft"))) {
            installed(snapshot.getLong("draftVersion"))
            if (pending.has("draft")) pending.put("baseDraftVersion", draftVersion)
        }
        state.remove("flight")
    }

    fun installed(version: Long) { state.put("draftVersion", version) }
}
