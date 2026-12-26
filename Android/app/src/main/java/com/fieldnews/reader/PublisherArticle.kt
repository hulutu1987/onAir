package com.fieldnews.reader

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import org.json.JSONTokener
import java.time.Duration
import java.time.Instant

// A page fetched on this device is never attached to the story, library or share payload.
internal data class ArticleText(val paragraphs: List<String>, val byline: String,
                               val license: String = "", val licenseURL: String = "")

internal fun ArticleText.credit(source: String): String = when {
    byline.isBlank() -> source
    byline.contains(source, ignoreCase = true) -> byline
    else -> "$byline · $source"
}

internal sealed interface ArticleRead {
    data object Loading : ArticleRead
    data object Restricted : ArticleRead
    data object Unavailable : ArticleRead
    // Only the reader may attach an alternate. Neither page markup nor the
    // primary story's byline can choose the successful report's attribution.
    data class Ready(val article: ArticleText, val alternate: PublisherArticle? = null) : ArticleRead
}

private val space = Regex("""[\s\p{Z}]+""")
private val forbidden = Regex("""[\u0000-\u0008\u000B\u000C\u000E-\u001F\u202A-\u202E]|</?[a-zA-Z][^>]*>""")
private fun readable(text: String): String = space.replace(text, " ").trim()

// A syndicated lead is often a truncated copy of one or two opening sentences.
// Keep the complete opening paragraphs, hiding the shorter duplicate.
internal fun ArticleText.repeatsLead(lead: String): Boolean {
    val key = readable(lead).lowercase().removeSuffix("…").removeSuffix("...").trimEnd()
    if (key.isEmpty()) return false
    val opening = paragraphs.take(3).map { readable(it).lowercase() }
    return key in opening || key.length >= 20 && opening.joinToString(" ").startsWith(key)
}

// Measure the paragraphs that will actually be displayed. Repeated bylines,
// navigation labels and headline copies must not qualify a teaser.
internal fun ArticleText.fullLength(): Boolean {
    val length = paragraphs.sumOf { it.length }
    if (length < 220 || paragraphs.size < 3) return false
    val han = paragraphs.sumOf { p ->
        p.codePoints().filter { Character.UnicodeScript.of(it) == Character.UnicodeScript.HAN }.count()
    }
    val chinese = han * 4 > length
    return (chinese || length >= 650) &&
        paragraphs.filter { it.length >= (if (chinese) 24 else 48) }.toSet().size >= 3
}

private fun secureArticleURL(value: String): HttpUrl? {
    if (value.length > 4096 || !value.startsWith("https://") ||
        value.any { it.isWhitespace() || it == '\\' || it.isISOControl() } ||
        '@' in value.removePrefix("https://").substringBefore('/')) return null
    return value.toHttpUrlOrNull()?.takeIf {
        it.isHttps && it.port == 443 && it.username.isEmpty() && it.password.isEmpty() &&
            it.encodedPath != "/" && !it.host.endsWith('.')
    }
}

internal data class PublisherArticle(
    val url: HttpUrl, val source: String, val hosts: Set<String>, val title: String,
    val publishedAt: String, val supplied: ArticleText? = null,
    val alternatives: List<PublisherArticle> = emptyList(), val requireFull: Boolean = false,
    private val exactReport: Boolean = false
) {
    // BBC Sport publishes an international address for the same report.
    // Both the regional redirect and the network retry must preserve the path and query.
    val internationalURL: HttpUrl?
        get() = if (source == "BBC Sport" && url.host == "www.bbc.co.uk" &&
            "bbc.co.uk" in hosts && url.encodedPath.startsWith("/sport/") && url.fragment == null)
            url.newBuilder().host("www.bbc.com").build() else null

    fun approved(value: String): HttpUrl? = secureArticleURL(value)?.takeIf { link ->
        val international = link.host == "www.bbc.com" && value == internationalURL?.toString()
        (!exactReport || value == url.toString()) &&
            (international || hosts.any { link.host == it || link.host.endsWith(".$it") }) &&
            !encodedSeparator.containsMatchIn(value) &&
            link.pathSegments.none { part ->
                part.lowercase() in nonArticlePaths || part.any { it.isISOControl() || it in "?#\\/" }
            } &&
            (0 until link.querySize).none { i ->
                link.queryParameterName(i).lowercase() in redirectKeys ||
                    nestedURL.containsMatchIn(link.queryParameterValue(i).orEmpty())
            }
    }

    companion object {
        private val encodedSeparator = Regex("%(?:25|2f|5c)", RegexOption.IGNORE_CASE)
        private val nestedURL = Regex("""https?:|//|\\""", RegexOption.IGNORE_CASE)
        private val redirectKeys = setOf("url", "next", "redirect", "dest", "target", "callback", "return", "token", "key")
        private val nonArticlePaths = setOf("users", "user", "member", "members", "profile", "forum", "forums",
            "comment", "comments", "community", "post", "posts", "social", "login", "signin", "account",
            "redirect", "proxy", "share", "api", "feed", "go", "out")
        private val actors = mapOf("Reuters" to "reuters.com", "AP" to "apnews.com", "The Guardian" to "theguardian.com")
        // These feeds supply only collector-matched sports reports. Keep each
        // accepted URL fixed during the request, including across HTTP redirects.
        private val sportReports = mapOf(
            "The Guardian" to Regex("""https://www\.theguardian\.com/(?:football|sport)/20[0-9]{2}/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/(?:0[1-9]|[12][0-9]|3[01])/[a-z0-9-]+"""),
            "The Independent" to Regex("""https://www\.independent\.co\.uk/sport/(?:[a-z0-9-]+/)*[a-z0-9-]+-b[0-9]{6,10}\.html"""),
            "ESPN" to Regex("""https://www\.espn\.com/[a-z-]+/story/_/id/[0-9]{6,12}/[a-z0-9-]+""")
        )
        private val excludedSport = Regex("""\b(?:betting|bets?|sportsbook|fantasy|odds|live-updates|sponsored|advertorial)\b""", RegexOption.IGNORE_CASE)
        // Canonicalize two known, same-publisher RSS redirects only. The
        // source ID remains tied to the raw URL, and /feed/ stays blocked.
        private val unStory = Regex("""https://news\.un\.org/(?:feed/view/)?(?:en|zh)/story/[0-9]{4}/(?:0[1-9]|1[0-2])/[1-9][0-9]{3,11}""")
        private val crunchyrollStory = Regex("""https://(?:www\.)?crunchyroll\.com/news/[a-z0-9-]+/[0-9]{4}/[0-9]{1,2}/[0-9]{1,2}/[a-z0-9-]+""")
        private fun publisherURL(source: String, url: String): String = when {
            source == "UN News" && unStory.matches(url) -> url.replace("/feed/view/", "/")
            source == "Crunchyroll News" && crunchyrollStory.matches(url) ->
                url.replace("https://crunchyroll.com/", "https://www.crunchyroll.com/")
            else -> url
        }

        private fun hiddenReport(source: String, canonical: String, hidden: Set<String>): Boolean {
            if (hidden.isEmpty()) return false
            fun blocked(link: String) = "feed-" + link.keyDigest().take(24) in hidden
            if (blocked(canonical)) return true
            return when {
                source == "UN News" && unStory.matches(canonical) ->
                    blocked(canonical.replace("news.un.org/", "news.un.org/feed/view/"))
                source == "Crunchyroll News" && crunchyrollStory.matches(canonical) ->
                    blocked(canonical.replace("https://www.crunchyroll.com/", "https://crunchyroll.com/"))
                else -> false
            }
        }

        private fun hosts(directory: JSONObject, source: String): Set<String>? {
            val domains = directory.optJSONArray(source) ?: return null
            return (0 until domains.length()).mapNotNull { domains.opt(it) as? String }.toSet()
        }

        // The collector screens these reports against this exact event. The
        // broader related list, cover links and user submissions never qualify.
        private fun alternatives(story: JSONObject, directory: JSONObject, primary: Set<String>,
                                 published: Instant, now: Instant, hidden: Set<String>): List<PublisherArticle> {
            val reports = story.optJSONArray("readingSources") ?: return emptyList()
            if (reports.length() !in 1..2 || published > now) return emptyList()
            val used = primary.toMutableSet()
            return reports.objects().mapNotNull { ref ->
                if (ref.length() != 4) return@mapNotNull null
                val source = ref.opt("source") as? String ?: return@mapNotNull null
                val title = ref.opt("title") as? String ?: return@mapNotNull null
                val publishedAt = ref.opt("publishedAt") as? String ?: return@mapNotNull null
                val date = ref.instant("publishedAt") ?: return@mapNotNull null
                val original = ref.opt("url") as? String ?: return@mapNotNull null
                val link = publisherURL(source, original)
                val hosts = hosts(directory, source) ?: return@mapNotNull null
                val sport = sportReports[source]
                if (sport != null && (link.length > 2500 || !sport.matches(link) ||
                    excludedSport.containsMatchIn(link))) return@mapNotNull null
                val maxHours = if (sport != null && story.str("source") == "BBC Sport") 24L else 12L
                if ((source in actors && sport == null) || hosts.any { it in used } || title.trim().length < 5 || title.length > 180 ||
                    title.any { it.isISOControl() || it in "<>" } || forbidden.containsMatchIn(title) ||
                    date > now || Duration.between(published, date).abs() > Duration.ofHours(maxHours)) return@mapNotNull null
                val report = PublisherArticle(secureArticleURL(link) ?: return@mapNotNull null,
                    source, hosts, title, publishedAt, requireFull = true, exactReport = sport != null)
                if (report.approved(link) == null || link.length > 2500 || report.url.toString() != link ||
                    report.url.fragment != null || report.url.encodedPath.length < 3 || "//" in report.url.encodedPath ||
                    hosts.none { report.url.host == it || report.url.host == "www.$it" }) return@mapNotNull null
                if (hiddenReport(source, link, hidden)) return@mapNotNull null
                used.addAll(hosts)
                report
            }
        }

        fun from(story: JSONObject, directory: JSONObject, now: Instant = Instant.now(),
                 hidden: Set<String> = emptySet()): PublisherArticle? {
            val source = story.str("source")
            val url = story.str("url")
            val review = story.optJSONObject("review") ?: return null
            val published = story.instant("publishedAt") ?: return null
            if (!story.eligible() || review.str("sourceStatus") != "matched" || review.str("status") == "flagged" ||
                !publisherRecord(story.str("id"), url) || story.str("id") in hidden ||
                story.str("title").isBlank() || story.str("format").isNotBlank() ||
                (!story.isNull("kind") && story.str("kind") != "media") ||
                listOf("linkShared", "originalID", "original", "owner", "userID",
                    "author", "forwardedBy", "submittedBy").any { !story.isNull(it) }) return null
            val hosts = hosts(directory, source) ?: return null
            val link = when (story.str("platform")) {
                "" -> if (source !in actors && source !in sportReports) publisherURL(source, url) else return null
                "Sina" -> if (source == "Sina News") url else return null
                "Bluesky" -> {
                    val actor = actors[source] ?: return null
                    if (!url.startsWith("https://bsky.app/profile/$actor/post/") || story.str("handle") != "@$actor")
                        return null
                    // This is the original publisher link checked by the collector. A
                    // reader-supplied social link or an unrelated source never qualifies.
                    story.optJSONArray("related").objects().firstOrNull {
                        it.opt("original") == true && it.str("source") == source
                    }?.str("url") ?: return null
                }
                else -> return null
            }
            val primary = PublisherArticle(secureArticleURL(link) ?: return null, source, hosts,
                story.str("title"), story.str("publishedAt"))
            if (primary.approved(link) == null || hiddenReport(source, link, hidden)) return null
            val alternatives = alternatives(story, directory, hosts, published, now, hidden)
            val plan = primary.copy(alternatives = alternatives, requireFull =
                story.optJSONObject("ranking")?.optBoolean("home") == true || story.optInt("englishRank") in 1..10)
            val text = story.optJSONObject("fullText") ?: return plan
            if (!story.isNull("platform") || !story.isNull("handle") || text.length() != 4 ||
                text.str("byline").isBlank() || text.optJSONArray("paragraphs")?.length() !in 2..250) return plan
            val license = text.str("license")
            val page = text.str("licenseURL")
            val validLicense = when (source) {
                "NASA" -> plan.url.host == "www.nasa.gov" && plan.url.encodedPath.startsWith("/news-release/") &&
                    license == "NASA Media Usage Guidelines" && page == "https://www.nasa.gov/nasa-brand-center/images-and-media/"
                "Agência Brasil" -> plan.url.host == "agenciabrasil.ebc.com.br" && "noticia" in plan.url.pathSegments &&
                    license == "Agência Brasil · Reprodução jornalística" && page == "https://agenciabrasil.ebc.com.br/sobre"
                else -> text.str("byline") == source && license == "CC0 1.0 Universal" &&
                    page == "https://creativecommons.org/publicdomain/zero/1.0/"
            }
            return if (validLicense) plan.copy(supplied = plan.parse(text)?.copy(license = license, licenseURL = page))
                   else plan
        }
    }

    private fun parse(value: JSONObject): ArticleText? {
        val parts = value.optJSONArray("paragraphs") ?: return null
        if (parts.length() !in 1..420) return null
        val byline = readable(value.opt("byline") as? String ?: "")
        if (byline.length > 360 || forbidden.containsMatchIn(byline)) return null
        val header = setOf(readable(title), byline, readable(source))
        val paragraphs = mutableListOf<String>()
        var length = 0
        for (i in 0 until parts.length()) {
            val raw = parts.opt(i) as? String ?: return null
            length += raw.length
            if (raw.length > 9000 || length > 90_000 || forbidden.containsMatchIn(raw)) return null
            if ('\uFFFD' in raw) return null
            val line = readable(raw)
            // Only strip repeated opening metadata and adjacent duplicate blocks.
            // Punctuation, signed numbers and recurring quotes can change the story.
            if (line.isBlank() || line == paragraphs.lastOrNull() ||
                (paragraphs.isEmpty() && line in header)) continue
            paragraphs += line
        }
        return if (paragraphs.isEmpty()) null else ArticleText(paragraphs, byline)
    }

    // evaluateJavascript encodes the script's return value as a JSON string.
    // License and navigation data can come only from the verified feed.
    fun decoded(raw: String?): ArticleRead {
        if (raw == null || raw.length > 512_000) return ArticleRead.Unavailable
        return try {
            val result = JSONTokener(raw).nextValue() as? String ?: return ArticleRead.Unavailable
            val response = JSONObject(result)
            when (response.str("status")) {
                "restricted" -> ArticleRead.Restricted
                "ok" -> parse(response)?.takeIf { !requireFull || it.fullLength() }
                    ?.let { ArticleRead.Ready(it) } ?: ArticleRead.Unavailable
                else -> ArticleRead.Unavailable
            }
        } catch (_: Exception) { ArticleRead.Unavailable }
    }
}
