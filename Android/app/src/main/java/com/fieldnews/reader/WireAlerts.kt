package com.fieldnews.reader

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

/** Account preferences. OS approval and the device switch are intentionally separate. */
internal data class WireAlerts(
    val breaking: Boolean = true,
    val important: Boolean = true,
    val selected: Set<String> = topics.keys.toSet(),
    val quiet: Boolean = false,
    val start: Int = 22 * 60,
    val end: Int = 7 * 60
) {
    init {
        require(start in 0..1439 && end in 0..1439 && (!quiet || start != end))
        require(topics.keys.containsAll(selected))
    }

    fun json(): JSONObject = JSONObject().put("breaking", breaking).put("important", important)
        .put("topics", JSONArray(topics.keys.filter { it in selected })).put("quiet", quiet)
        .put("start", start).put("end", end)

    fun muted(minute: Int): Boolean =
        quiet && if (start < end) minute in start until end else minute >= start || minute < end

    fun allows(priority: String, topic: String, interests: Set<String>, minute: Int) = when (priority) {
        "test" -> true
        "breaking" -> breaking && !muted(minute)
        "important" -> important && !muted(minute) && topic in selected && topic in interests
        else -> false
    }

    companion object {
        fun parse(value: JSONObject): WireAlerts {
            val ids = value.getJSONArray("topics")
            return WireAlerts(value.getBoolean("breaking"), value.getBoolean("important"),
                List(ids.length()) { ids.getString(it) }.toSet(), value.getBoolean("quiet"),
                value.getInt("start"), value.getInt("end"))
        }
    }
}

internal val wireAlertID = Regex("feed-[0-9a-f]{24}")

internal data class WireAlert(
    val id: String,
    val priority: String,
    val title: String,
    val body: String,
    val expiresAt: Instant
) {
    // An upgrade to breaking can replace an existing important alert, never the reverse.
    fun seen(previous: String?) = previous == priority || previous == "breaking"

    companion object {
        fun select(data: Map<String, String>, ownerHash: String, prefs: WireAlerts,
                   interests: Set<String>, localRevision: Long, pending: Boolean,
                   now: Instant, zone: ZoneId): WireAlert? {
            if (data["kind"] != "wire") return null
            val account = data["account"]?.takeIf { it.isNotBlank() } ?: return null
            if (account.keyDigest() != ownerHash) return null
            val id = data["id"]?.takeIf(wireAlertID::matches) ?: return null
            val priority = data["priority"]?.takeIf { it in listOf("important", "breaking", "test") } ?: return null
            if (priority == "important" && data["recommendAlert"] == "false") return null
            val category = data["topic"]?.takeIf { it in topics } ?: return null
            val expiry = runCatching { Instant.parse(data["expiresAt"]) }.getOrNull() ?: return null
            if (now >= expiry) return null
            val minute = now.atZone(zone).toLocalTime().toSecondOfDay() / 60
            // A linked phone can change preferences while this one is asleep. In that
            // case the server has already filtered against the newer account snapshot.
            val newer = (data["libraryRevision"]?.toLongOrNull() ?: -1) > localRevision
            if ((pending || !newer) && !prefs.allows(priority, category, interests, minute)) return null
            fun text(key: String) = data[key]?.trim()?.takeIf { it.isNotBlank() && it.length <= 1024 }
            return WireAlert(id, priority, text("notificationTitle") ?: return null,
                text("body") ?: return null, expiry)
        }
    }
}
