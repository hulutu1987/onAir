package com.fieldnews.reader

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.time.Instant

private val reserved = setOf("example", "test", "invalid", "localhost", "example.com", "example.net", "example.org")

private fun sourceLink(value: String): HttpUrl? = value.toHttpUrlOrNull()?.takeIf {
    val host = it.host.trimEnd('.')
    it.isHttps && it.username.isEmpty() && it.password.isEmpty() && it.port == 443 &&
        '.' in host && host.any(Char::isLetter) && reserved.none { suffix -> host == suffix || host.endsWith(".$suffix") }
}

// The collector and library both derive publisher IDs from the exact original URL.
// Use the raw value, not an HTTP client's re-encoded version of it.
internal fun publisherRecord(id: String, link: String) =
    wireAlertID.matches(id) && sourceLink(link) != null && id == "feed-" + link.keyDigest().take(24)

internal fun JSONObject.liveEdition() = str("editionOrigin") == "live" &&
    instant("updatedAt")?.let { it == optJSONObject("editionStatus")?.instant("lastSuccessAt") } == true

private fun JSONObject.count(key: String): Int {
    val value = opt(key) as? Number ?: return 0
    return value.toInt().takeIf { it > 0 && it.toDouble() == value.toDouble() } ?: 0
}

internal fun JSONObject.trendRanked() = optJSONObject("ranking")?.count("version") == 3

internal fun JSONObject.searchMarkets(): Int = if (trendRanked()) getJSONObject("ranking").count("searchMarkets") else 0

internal fun JSONObject.trendLabel(): String? {
    if (!trendRanked()) return null
    val markets = searchMarkets()
    val publishers = getJSONObject("ranking").count("recentSources")
    return when {
        markets == 1 -> "Search · 1 market"
        markets > 1 -> "Search · $markets markets"
        publishers > 1 -> "$publishers sources"
        else -> null
    }
}

// A stale or disconnected edition must retain its visible cache status.
internal fun EditionInfo.header(top: List<JSONObject>) =
    if (name == "Latest" && top.firstOrNull()?.trendRanked() == true) "Trending" else name

private val authorPhoto = Regex("/media/[0-9a-fA-F-]{36}")

internal fun JSONObject.coverPath(): String? {
    val path = str("imageURL").takeIf { it.isNotBlank() } ?: return null
    if (!safe()) return null
    if (canonical().startsWith("post-") && !isNull("author")) {
        return path.takeIf { authorPhoto.matches(it) && optJSONArray("pictures")?.optJSONObject(0)?.str("url") == it }
    }
    if (!canonical().startsWith("feed-") || CloudEdition.photoKey(path) == null) return null
    val credit = str("imageCredit").trim()
    if (optJSONObject("review")?.str("sourceStatus") != "matched") return null
    val link = str("imageSourceURL")
    val source = sourceLink(link) ?: return null
    if (credit.isEmpty() || credit.startsWith("File photo", ignoreCase = true) ||
        source.host.trimEnd('.') == "commons.wikimedia.org") return null
    if (link != str("url")) {
        // A second publisher must also be listed in this event's dated coverage.
        // A platform's "original" link alone is not evidence of a second source.
        val publisher = (opt("imagePublisher") as? String)?.trim().orEmpty()
        if (publisher.isBlank() || publisher.equals(str("source").trim(), true)) return null
        if (optJSONArray("related").objects().none {
                it.str("platform") !in postPlatforms && it.str("url") == link && it.str("source") == publisher &&
                    (!it.has("original") || it.opt("original") == false) && it.instant("publishedAt") != null
            }) return null
    }
    return path
}

internal fun JSONObject.photoAttribution(): String {
    val credit = str("imageCredit").trim()
    if (str("imageSourceURL") == str("url")) return credit
    val publisher = str("imagePublisher").trim()
    return if (credit.contains(publisher, ignoreCase = true)) "Photo · $credit"
           else "Photo · $publisher · $credit"
}

// Never overwrite an account's original story when pruning obsolete cover metadata.
internal fun JSONObject.readerStory(): JSONObject? {
    if (!safe() || str("id").isBlank() || str("title").isBlank() || instant("publishedAt") == null) return null
    val root = canonical()
    when {
        root.startsWith("feed-") -> if (str("source").isBlank() || !publisherRecord(root, str("url"))) return null
        root.startsWith("post-") -> if (optJSONObject("author")?.str("id").isNullOrBlank()) return null
        root.startsWith("link-") -> if (!optBoolean("linkShared") || sourceLink(str("url")) == null) return null
        else -> return null
    }
    if (str("imageURL").isBlank() || coverPath() != null) return this
    return JSONObject(toString()).apply {
        remove("imageURL")
        remove("imageCredit")
        remove("imageSourceURL")
        remove("imagePublisher")
    }
}

internal fun JSONObject.readerStories(): List<JSONObject> {
    val live = liveEdition()
    return optJSONArray("stories").objects().mapNotNull { row ->
        val publisher = row.canonical().startsWith("feed-")
        if (publisher && (!live || row.optJSONObject("review")?.str("sourceStatus") != "matched")) null
        else row.readerStory()
    }.distinctBy { it.str("id") }
}

// Bookmarks and creator posts stay readable outside the publisher edition.
internal fun JSONObject.currentAt(now: Instant, home: Boolean = false): Boolean {
    if (!canonical().startsWith("feed-")) return !home
    val published = instant("publishedAt") ?: return false
    val days = if (home || str("platform").isNotBlank()) 1L else 7L
    return published <= now && published > now.minusSeconds(days * 86_400L)
}

// Order is the reader's current order, including filters and the selected home language.
internal fun List<JSONObject>.visibleCovers(): Map<String, String> = buildMap {
    val used = hashSetOf<String>()
    for (story in this@visibleCovers) {
        val path = story.coverPath() ?: continue
        if (used.add(path)) put(story.str("id"), path)
    }
}

internal fun JSONObject.readerWire(): List<WireItem>? {
    if (!liveEdition()) return emptyList()
    return wireItems()?.filter { publisherRecord(it.id, it.url) }
}
