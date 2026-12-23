package com.fieldnews.reader

import okhttp3.HttpUrl
import org.json.JSONObject
import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit

// Only derive the sibling of the bundled production origin. Do not read hosts from
// server responses, user input or alternative fields in the pairing file.
internal class CommunityRoutes private constructor(
    val primary: String, val regional: String, private val nowMs: () -> Long
) {
    companion object {
        private val paired = Regex("""https://onair-community\.([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.workers\.dev""")
        fun configured(base: String, config: JSONObject, now: () -> Long = {
            TimeUnit.NANOSECONDS.toMillis(System.nanoTime())
        }): CommunityRoutes? {
            val tenant = paired.matchEntire(base)?.groupValues?.get(1) ?: return null
            if (!isHostedPairing(base, config) || config.str("endpoint").removeSuffix("/") != base) return null
            return CommunityRoutes(base, "https://onair-global.$tenant.workers.dev", now)
        }
    }

    private val retryAfter = mutableMapOf<String, Long>()

    @Synchronized fun order(path: String): List<String> {
        val choices = if (CloudEdition.photoKey(path) != null) listOf(regional, primary)
                      else listOf(primary, regional)
        val now = nowMs()
        return choices.sortedBy { retryAfter[it]?.takeIf { until -> until > now } ?: Long.MIN_VALUE }
    }

    @Synchronized fun unavailable(origin: String) {
        retryAfter[origin] = nowMs() + 45_000
    }

    @Synchronized fun available(origin: String) {
        retryAfter.remove(origin)
    }

    // Retry once only for a GET. A write may have already committed, even when
    // the response failed. Its next distinct request can use the healthy host.
    fun <T> execute(path: String, method: String, send: (origin: String, firstRead: Boolean) -> T): T {
        val choices = order(path)
        val replayable = method == "GET"
        for ((index, origin) in choices.withIndex()) {
            val firstRead = replayable && index == 0
            try {
                return send(origin, firstRead).also { available(origin) }
            } catch (error: IOException) {
                if (!error.unavailable()) throw error
                unavailable(origin)
                if (!firstRead) throw error
            }
        }
        error("No community route")
    }
}

internal fun IOException.unavailable() = this !is ServiceError || code in 500..599

// Never persist or log the validator. A different session must establish its own
// full reader view first, even when a device returns to a previously linked account.
internal class FeedValidator private constructor(
    private val base: String, private val session: String, private val reader: String,
    private val serial: Int, private val revision: Long, private val time: Instant,
    private val tag: String
) {
    companion object {
        private val syntax = Regex("W/\"feed-[0-9a-f]{64}\"")
        fun issue(base: String, auth: String, feed: JSONObject, serial: Int, tag: String?): FeedValidator? {
            if (tag == null || !syntax.matches(tag) || !feed.liveEdition()) return null
            val reader = feed.optJSONObject("me")?.str("id")?.takeIf { it.isNotBlank() } ?: return null
            val revision = feed.optLong("revision", -1L).takeIf { it >= 0 } ?: return null
            return FeedValidator(base, auth.keyDigest(), reader, serial, revision, feed.instant("updatedAt")!!, tag)
        }
    }

    fun matches(currentReader: String, currentSerial: Int, currentRevision: Long, updated: Instant?) =
        reader == currentReader && serial == currentSerial && revision == currentRevision && time == updated

    fun header(origin: String, auth: String): String? =
        tag.takeIf { origin == base && auth.keyDigest() == session }
}

internal class FeedResponse(val feed: JSONObject?, val validator: FeedValidator? = null)

internal fun validOrigin(url: HttpUrl, base: String, routes: CommunityRoutes?) =
    url.isHttps && url.port == 443 && url.username.isEmpty() && url.password.isEmpty() &&
        url.query == null && url.fragment == null &&
        ("https://" + url.host).let { it == base || it == routes?.regional }

// Old servers omit the field. Keep the current account's known exclusions then.
internal fun JSONObject.hiddenPublisherIDs(): Set<String>? {
    val ids = optJSONArray("hiddenMediaIDs") ?: return null
    return buildSet {
        for (i in 0 until ids.length()) {
            val id = ids.optString(i)
            if (wireAlertID.matches(id)) add(id)
        }
    }
}
