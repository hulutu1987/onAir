package com.fieldnews.reader

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal fun JSONObject.dismissibleIn(page: String): Boolean =
    (page == "interests" || page == "search") && (isNull("kind") || str("kind") == "media") &&
        wireAlertID.matches(str("id")) && isNull("author") && isNull("forwardedBy") &&
        isNull("originalID") && isNull("submittedBy") && isNull("owner") && isNull("parent") && !optBoolean("linkShared")

internal fun JSONObject.dismissedSet(): Set<String>? {
    val ids = optJSONArray("dismissedIDs") ?: return null
    return (0 until ids.length()).mapNotNullTo(linkedSetOf()) { ids.optString(it).takeIf(wireAlertID::matches) }
}

// Keep the last account snapshot and local gestures together. A stale /feed or
// an older server cannot resurrect hidden rows or block bookmark/draft sync.
internal class Dismissals(private val state: JSONObject) {
    private val changes = state.optJSONObject("changes") ?: JSONObject().also { state.put("changes", it) }
    private val flight get() = state.optJSONObject("flight")
    var supported = false
    val dirty get() = supported && (flight != null || changes.length() != 0)
    val visible: Set<String> get() {
        val ids = state.dismissedSet().orEmpty().toMutableSet()
        flight?.let { patch ->
            if (patch.has("dismiss")) ids.add(patch.getString("dismiss"))
            else ids.remove(patch.getString("restore"))
        }
        for (id in changes.keys()) if (changes.getBoolean(id)) ids.add(id) else ids.remove(id)
        return ids
    }

    fun receive(snapshot: JSONObject, revision: Long) {
        if (revision < 0 || revision < state.optLong("revision", -1L)) return
        val ids = snapshot.dismissedSet() ?: return
        state.put("dismissedIDs", JSONArray(ids)).put("revision", revision)
    }

    fun change(id: String, hide: Boolean) {
        require(wireAlertID.matches(id))
        changes.put(id, hide)
    }

    // Separate, immutable requests keep a late Undo ordered after a lost ACK.
    fun freeze(deviceID: String): JSONObject? {
        if (!dirty) return null
        flight?.let { return it }
        val id = changes.keys().next()
        val field = if (changes.getBoolean(id)) "dismiss" else "restore"
        val patch = JSONObject().put("operationID", UUID.randomUUID().toString())
            .put("deviceID", deviceID).put(field, id)
        changes.remove(id)
        state.put("flight", patch)
        return patch
    }

    fun acknowledge() { if (supported) state.remove("flight") }
}
