package com.fieldnews.reader

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.net.URI
import java.time.Instant

/** HTTPS links and QR codes use only a public record ID, including the repost's own ID. */
internal object StoryLinks {
    private const val HOST = "onair.example.invalid"
    private const val ORIGIN = "https://$HOST"
    private val communityID = Regex("(?:post|link|share)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
    private val localID = Regex("(?:feed|post|link|share)-[A-Za-z0-9_-]{1,100}")
    private fun valid(id: String) = wireAlertID.matches(id) || communityID.matches(id)
    fun web(id: String) = if (valid(id)) "$ORIGIN/read/$id" else null
    fun card(id: String) = if (valid(id)) "$ORIGIN/s/$id" else null

    fun permalink(story: JSONObject, publicEdition: Boolean): String {
        val id = story.str("id")
        if (publicEdition) {
            if (story.correction()?.str("verdict") == "no") return ""
            return card(id).orEmpty()
        }
        val source = story.str("url").toHttpUrlOrNull()
        if (source != null && source.isHttps && source.username.isEmpty() && source.password.isEmpty() &&
            story.correction() == null) return source.toString()
        return if (localID.matches(id)) "onair://story/$id" else ""
    }

    /** Match raw segments, never decode an escaped slash or normalize a relative path.
     * An outside app may add tracking parameters. Never forward those to the API. */
    fun parse(raw: String): String? {
        if (raw.length > 4096) return null
        val uri = runCatching { URI(raw) }.getOrNull() ?: return null
        val path = uri.rawPath ?: return null
        return when {
            uri.scheme == "https" && uri.rawAuthority == HOST && path.startsWith("/s/") ->
                path.removePrefix("/s/").takeIf(::valid)
            uri.scheme in listOf("onair", "newsman", "newsmaker") &&
                uri.rawAuthority == "story" && path.startsWith("/") ->
                path.removePrefix("/").takeIf(localID::matches)
            else -> null
        }
    }
}

// The authenticated archive can resolve a wire item after it leaves 24h Live.
// It remains separate from articles, bookmarks, comments and the live timeline.
internal fun JSONObject.sharedWire(id: String, now: Instant): WireItem? {
    val item = parseWireItem(this, legacy = false) ?: return null
    return item.takeIf {
        it.id == id && publisherRecord(id, it.url) && it.publishedAt <= now &&
            it.publishedAt > now.minusSeconds(7 * 86_400)
    }
}
