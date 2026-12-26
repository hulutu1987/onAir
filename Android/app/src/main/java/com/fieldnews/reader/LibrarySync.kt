package com.fieldnews.reader

import android.app.Application
import android.content.Context
import android.util.AtomicFile
import androidx.compose.runtime.*
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.File
import java.util.Base64
import java.util.UUID

internal data class DraftBackup(val version: Long, val date: String, val document: JSONObject)
internal class IncomingDraft(val value: EditorialDraft)

// One instance for the active account. Only the main dispatcher mutates the journal and UI.
// EditorStorage serializes disk work even when the activity is leaving the foreground.
internal class LibrarySync(
    app: Application, private val scope: CoroutineScope, private val service: NewsService,
    private val endpoint: String, private val slot: String,
    private val oldSaves: List<JSONObject>, private val oldTopics: Set<String>?,
    private val oldSettings: Map<String, Boolean>, private val applyReader: (JSONObject) -> Unit
) {
    private val prefs = app.getSharedPreferences("library-"+slot.keyDigest(), Context.MODE_PRIVATE)
    private val deviceID = app.getSharedPreferences("library-identities", Context.MODE_PRIVATE).run {
        getString("device", null) ?: UUID.randomUUID().toString().also {
            edit().putString("device", it).apply()
        }
    }
    private val storage = EditorStorage(app, slot)
    private val images = File(app.noBackupFilesDir, "library/"+slot.keyDigest())
    private val journal = LibraryJournal(JSONObject(prefs.getString("journal", "{}")!!))
    val dismissedIDs get() = journal.dismissals.visible
    suspend fun suggest(request: GemmaEdit): EditorText {
        check(!closed && latest?.opt("gemmaEditorEnabled") == true)
        val reply = service.libraryCall(endpoint, slot, "editor/gemma", "POST", request.payload(consent = true))
        check(!closed)
        return request.suggestion(reply)
    }

    fun dismiss(id: String, hide: Boolean) {
        journal.dismissals.change(id, hide)
        if (journal.dismissals.supported) changed() else persist()
    }
    private var task: Job? = null
    private var retry: Job? = null
    private var connected = false
    private var inspected = false
    private var forceRead = false
    private var latest: JSONObject? = null
    private var target = -1L
    private var retryMs = 1_000L
    @Volatile private var closed = false
    @Volatile private var editing = false
    @Volatile private var editID = 0L
    @Volatile var publishing = false
        private set
    var incoming by mutableStateOf<IncomingDraft?>(null)
        private set
    var versions by mutableStateOf<List<DraftBackup>>(emptyList())
        private set
    var status by mutableStateOf(if (journal.dirty) "Pending sync" else "Connecting…")
        private set

    fun close() {
        closed = true
        task?.cancel()
        retry?.cancel()
    }

    suspend fun erase() {
        close()
        withContext(Dispatchers.IO) {
            check(prefs.edit().clear().commit())
            images.deleteRecursively()
        }
    }

    fun feed(revision: Long, feed: JSONObject) {
        if (feed.has("dismissedIDs")) {
            journal.dismissals.receive(feed, revision)
            persist()
        }
        connected = true
        val upgraded = feed.opt("supportsDismissals") == true && !journal.dismissals.supported
        signal(revision, (latest == null || upgraded) && task == null)
    }

    fun signal(revision: Long, force: Boolean = false) {
        if (closed) return
        target = maxOf(revision, target)
        forceRead = forceRead || force
        if (forceRead || journal.dirty || latest == null || target > latestRevision) start()
    }

    fun retryNow() = signal(-1, true)
    private val latestRevision get() = latest?.getLong("revision") ?: -1L
    private fun persist() = prefs.edit().putString("journal", journal.toString()).apply()
    private fun changed() {
        persist()
        status = "Pending sync"
        start()
    }

    fun interests(keys: Set<String>) { journal.interests(keys); changed() }
    fun alerts(value: WireAlerts) { journal.alerts(value); changed() }
    fun setting(key: String, value: Boolean) { journal.setting(key, value); changed() }
    fun bookmark(item: JSONObject, save: Boolean) { journal.bookmark(item, save); changed() }

    // Mark input synchronously. A slow photo download must never replace a keystroke
    // between a text change and the editor's debounced local save.
    fun edit() {
        editID++
        editing = true
        incoming = null
        status = "Saving…"
    }
    fun unchanged() {
        if (!editing) return
        editing = false
        start()
    }
    fun publish(active: Boolean) {
        publishing = active
        if (!active) start()
    }

    fun save(draft: EditorialDraft): Deferred<Unit> {
        val ticket = editID
        val changeID = UUID.randomUUID().toString()
        return storage.save(draft, allowed = { !closed }, changeID = changeID) {
            val document = stage(draft)
            withContext(Dispatchers.Main.immediate) {
                if (closed) return@withContext
                if (ticket == editID) editing = false
                if (draft.needsUpload) journal.holdForVideo(changeID) else journal.draft(document, changeID)
                inspected = true
                changed()
            }
        }
    }

    private fun start() {
        if (!connected || closed || task?.isActive == true) return
        retry?.cancel()
        task = scope.launch(start = CoroutineStart.LAZY) {
            status = "Syncing…"
            try {
                do {
                    if (forceRead || latest == null || (!journal.dirty && latestRevision < target)) {
                        forceRead = false
                        val expected = target
                        receive(service.libraryCall(endpoint, slot, "library"))
                        check(latestRevision >= expected) { "Waiting for a newer library" }
                    }
                    if (!journal.initialized || !inspected) {
                        val previous = storage.record()
                        val missed = !inspected && journal.missedChange(previous.changeID)
                        val document = if (missed || !journal.initialized)
                            withContext(Dispatchers.IO) { stage(previous.draft) } else null
                        // The process may have stopped between AtomicFile.finishWrite
                        // and persisting the journal. Replay only unrecorded local edits.
                        if (previous.draft.needsUpload) journal.holdForVideo(previous.changeID)
                        else if (missed && !inspected) journal.draft(document, previous.changeID)
                        journal.migrate(requireNotNull(latest), oldSaves, document, oldTopics, oldSettings)
                        inspected = true
                        persist()
                    }
                    while (journal.dirty) {
                        val patch = requireNotNull(journal.freeze(deviceID))
                        persist()
                        // Ensure the same idempotency key survives a lost response or process restart.
                        withContext(Dispatchers.IO) { check(prefs.edit().commit()) }
                        send(patch)
                        journal.acknowledge(requireNotNull(latest))
                        persist()
                    }
                    if (latestRevision >= target && !forceRead) applyLatest(requireNotNull(latest))
                } while (journal.dirty || latestRevision < target || forceRead)
                retryMs = 1_000L
                status = when {
                    editing -> "Saving…"
                    journal.waitingForVideo -> "Video on device"
                    journal.draftTooLong -> "Shorten draft to sync"
                    else -> "Synced"
                }
                pruneStaging()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                status = when ((e as? ServiceError)?.code) {
                    400, 413, 422 -> "Sync needs attention"
                    else -> if (journal.dirty) "Pending sync" else "Retrying…"
                }
                forceRead = true
                val wait = retryMs
                retry = scope.launch { delay(wait); retry = null; start() }
                retryMs = (retryMs * 2).coerceAtMost(60_000L)
            } finally { task = null }
        }.also { it.start() }
    }

    private fun receive(snapshot: JSONObject) {
        require(snapshot.getLong("revision") >= latestRevision && snapshot.getLong("draftVersion") >= 0)
        require(snapshot.has("draft") && snapshot.has("topics"))
        snapshot.getJSONObject("settings")
        snapshot.getJSONArray("bookmarks")
        snapshot.getJSONArray("history")
        journal.dismissals.supported = snapshot.opt("supportsDismissals") == true && snapshot.optJSONArray("dismissedIDs") != null
        journal.dismissals.receive(snapshot, snapshot.getLong("revision"))
        persist()
        latest = snapshot
    }

    private fun JSONObject.referenced(): Set<String> =
        (optJSONObject("draft").photoHashes() + getJSONArray("history").objects()
            .flatMap { it.getJSONObject("draft").photoHashes() }).toSet()

    private suspend fun send(patch: JSONObject) {
        val hashes = patch.optJSONObject("draft").photoHashes().toSet()
        val known = requireNotNull(latest).referenced()
        for (hash in hashes - known) upload(hash)
        try {
            receive(service.libraryCall(endpoint, slot, "library", "POST", patch))
        } catch (e: ServiceError) {
            if (e.code != 409 || hashes.isEmpty()) throw e
            for (hash in hashes) upload(hash)
            receive(service.libraryCall(endpoint, slot, "library", "POST", patch))
        }
    }

    private suspend fun applyLatest(snapshot: JSONObject) {
        applyReader(snapshot)
        versions = snapshot.getJSONArray("history").objects().map {
            DraftBackup(it.getLong("version"), it.instant("updatedAt")?.formatLocal("MMM d, HH:mm")
                ?: it.str("updatedAt"), it.getJSONObject("draft"))
        }
        val version = snapshot.getLong("draftVersion")
        if (editing || publishing || journal.waitingForVideo || journal.draftTooLong || version == journal.draftVersion) return
        val ticket = editID
        fun allowed() = !closed && !editing && !publishing && ticket == editID
        val draft = download(snapshot.optJSONObject("draft"))
        if (!allowed() || journal.dirty || latestRevision < target) return
        storage.save(draft, ::allowed).await()
        if (allowed()) {
            journal.installed(version)
            persist()
            incoming = IncomingDraft(draft)
        }
    }

    suspend fun recover(version: DraftBackup) = download(version.document)

    private suspend fun download(document: JSONObject?): EditorialDraft = withContext(Dispatchers.IO) {
        document.toEditorialDraft { hash ->
            val file = File(images, hash)
            val cached = if (file.isFile) file.readBytes().takeIf { it.libraryHash() == hash } else null
            cached ?: run {
                val response = service.libraryCall(endpoint, slot, "library/photos/$hash")
                Base64.getDecoder().decode(response.getString("data")).also {
                    require(it.libraryHash() == hash)
                    storeImage(file, it)
                }
            }
        }
    }

    private suspend fun upload(hash: String) = withContext(Dispatchers.IO) {
        require(hash.matches(Regex("[0-9a-f]{64}")))
        val bytes = File(images, hash).readBytes()
        require(bytes.libraryHash() == hash)
        val body = JSONObject().put("data", Base64.getEncoder().encodeToString(bytes))
        check(service.libraryCall(endpoint, slot, "library/photos/$hash", "PUT", body).getBoolean("ok"))
    }

    private fun stage(draft: EditorialDraft): JSONObject? {
        val document = draft.libraryDocument()
        document.photoHashes().forEachIndexed { index, hash ->
            val file = File(images, hash)
            if (!file.isFile) storeImage(file, draft.photos[index].jpeg)
        }
        return document
    }

    private fun pruneStaging() {
        if (editing || journal.dirty || journal.draftTooLong) return
        val ticket = editID
        val keep = requireNotNull(latest).referenced() + journal.pendingPhotos
        storage.afterWrites {
            if (!closed && ticket == editID) {
                images.listFiles()?.filter { it.name.length == 64 && it.name !in keep }?.forEach { it.delete() }
            }
        }
    }

    @Synchronized private fun storeImage(file: File, bytes: ByteArray) {
        if (closed) return
        check(images.isDirectory || images.mkdirs())
        val target = AtomicFile(file)
        val out = target.startWrite()
        try {
            out.write(bytes)
            target.finishWrite(out)
        } catch (e: Throwable) {
            target.failWrite(out)
            throw e
        }
    }
}
