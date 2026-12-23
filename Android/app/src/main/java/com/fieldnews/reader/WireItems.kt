package com.fieldnews.reader

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.Locale

/** Only fields safe to display in the text feed are retained in its on-device cache. */
internal enum class WirePriority(val code: String) {
    Normal("normal"), Important("important"), Breaking("breaking");
    companion object {
        fun parse(value: String) = entries.firstOrNull { it.code == value } ?: Normal
    }
}

internal data class WireItem(
    val id: String, val title: String, val summary: String, val topic: String,
    val region: String, val source: String, val url: String, val publishedAt: Instant,
    val platform: String = "", val handle: String = "",
    val priority: WirePriority = WirePriority.Normal,
    val voice: WireVoice? = null
) {
    fun hiddenBy(ids: Set<String>) = id in ids || voice?.id in ids
    val brief get() = displayBrief(summary, source, topic)
    val postByline get() = voice?.let { "$source · ${it.ref.handle}" }
    fun json() = JSONObject().put("id", id).put("title", title).put("summary", summary)
        .put("topic", topic).put("region", region).put("source", source).put("url", url)
        .put("publishedAt", publishedAt.toString()).put("platform", platform).put("handle", handle)
        .put("priority", priority.code).apply { voice?.let { put("voice", it.json()) } }
}

private val wireSpacing = Regex("\\s+")
private val wirePunctuation = Regex("[^\\p{L}\\p{N}]+")
private val mediaHeadline = Regex("""^(watch|listen|video|podcast|in pictures|photos|highlights)\s*[:|–-]|\b(in pictures|photo gallery|podcast)\b""", RegexOption.IGNORE_CASE)
private val mediaPath = Regex("""/(videos?|av|podcasts?|gallery|audio|sounds)/""", RegexOption.IGNORE_CASE)
private val englishWord = Regex("[A-Za-z]{3}")
private val markup = Regex("<[^>]+>")
private val nonEnglishScripts = setOf(Character.UnicodeScript.HAN, Character.UnicodeScript.HIRAGANA, Character.UnicodeScript.HANGUL)
private fun JSONObject.line(name: String) = (opt(name) as? String)?.trim()?.replace(wireSpacing, " ").orEmpty()

internal fun parseWireItem(row: JSONObject, legacy: Boolean): WireItem? {
    val id = row.line("id")
    val title = row.line("title")
    val summary = row.line("summary")
    val source = row.line("source")
    val published = row.instant("publishedAt") ?: return null
    if (id.isBlank() || title.isBlank() || source.isBlank() ||
        row.str("kind") !in listOf("", "media") || !row.isNull("author") || !row.isNull("forwardedBy") ||
        !row.isNull("submittedBy") || !row.isNull("originalID") || row.optBoolean("linkShared") ||
        row.correction() != null) return null
    // The dedicated wire is screened by the publisher collector. Old editions have
    // no wire, so only explicit safety passes from their media pool can be used.
    if (legacy && (!id.startsWith("feed-") || row.str("platform").isNotBlank() ||
            row.optJSONObject("review")?.str("sourceStatus") != "matched")) return null
    if ((legacy || !row.isNull("review")) && !row.safe()) return null
    val language = row.str("language").ifEmpty { row.optJSONObject("ranking")?.str("language").orEmpty() }
    if (language.isNotEmpty() && !language.substringBefore('-').equals("en", true)) return null
    if (legacy && language.isEmpty() && row.optInt("englishRank") !in 1..10) return null
    val text = "$title $summary"
    if (!englishWord.containsMatchIn(title) || mediaHeadline.containsMatchIn(title) || markup.containsMatchIn(text) ||
        text.any { it.code > 127 && Character.UnicodeScript.of(it.code) in nonEnglishScripts }) return null
    val url = row.line("url").toHttpUrlOrNull()?.takeIf {
        it.isHttps && it.username.isEmpty() && it.password.isEmpty() && it.port == 443 &&
            !mediaPath.containsMatchIn(it.encodedPath)
    } ?: return null
    val voice = if (row.isNull("voice")) null else {
        val data = row.optJSONObject("voice") ?: return null
        val ref = data.optJSONObject("ref")?.postSource() ?: return null
        val article = data.str("id")
        if (legacy || article == id || !wireAlertID.matches(article) || ref.source != source ||
            ref.url != row.str("url") || ref.publishedAt != published) return null
        WireVoice(article, ref)
    }
    return WireItem(id, title, summary, row.line("topic"), row.line("region"), source,
        url.toString(), published, row.line("platform"), row.line("handle"),
        if (voice == null) WirePriority.parse(row.line("priority")) else WirePriority.Normal, voice)
}

// An empty wire is authoritative. Falling back on it can restore a withdrawn story.
internal fun JSONObject.wireItems(): List<WireItem>? =
    if (isNull("wire")) null else optJSONArray("wire").objects().mapNotNull { parseWireItem(it, legacy = false) }

internal fun List<WireItem>.cacheWire() = JSONArray(map(WireItem::json))

// Empty means All, including any categories introduced in a future edition.
internal val liveTopicOrder = (listOf("国际", "政治", "金融", "财经") + topics.keys).distinct()

internal fun Set<String>.togglingLiveTopic(topic: String?): Set<String> = when {
    topic == null -> emptySet()
    topic !in topics -> this
    topic in this -> this - topic
    else -> this + topic
}

internal fun List<WireItem>.matchingLiveTopics(selected: Set<String>): List<WireItem> =
    if (selected.isEmpty()) this else filter { (it.topic.ifBlank { "国际" }) in selected }

internal fun wireEdition(wire: List<WireItem>?, stories: List<JSONObject>, now: Instant): List<WireItem> {
    val source = wire ?: stories.mapNotNull { parseWireItem(it, legacy = true) }
    val ids = hashSetOf<String>()
    val headlines = hashSetOf<String>()
    val links = hashSetOf<String>()
    val since = now.minusSeconds(86_400)
    return source.filter { it.publishedAt > since && it.publishedAt <= now }
        .map { if (it.priority == WirePriority.Breaking && it.publishedAt <= now.minusSeconds(5_400))
            it.copy(priority = WirePriority.Important) else it }
        .sortedWith(compareByDescending<WireItem> { it.publishedAt }.thenBy { it.id })
        .filter { entry ->
            val headline = entry.title.lowercase(Locale.ROOT).replace(wirePunctuation, "")
            val link = entry.url.substringBefore('#').trimEnd('/')
            if (entry.id in ids || headline in headlines || link in links) false else {
                ids += entry.id
                headlines += headline
                links += link
                true
            }
        }
}
