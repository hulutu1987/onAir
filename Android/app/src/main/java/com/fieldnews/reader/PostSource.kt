package com.fieldnews.reader

import org.json.JSONObject
import java.time.Instant

internal val postPlatforms = setOf("X", "Truth Social")
private val xActor = Regex("@[a-z0-9_]{1,15}")
private val xID = Regex("[1-9][0-9]{18}")
private val truthID = Regex("[1-9][0-9]{17}")

// Only the public attribution belongs in the cache, never an embedded post or its media.
internal data class PostSource(
    val platform: String, val handle: String, val source: String,
    val title: String, val url: String, val publishedAt: Instant
) {
    fun json() = JSONObject().put("platform", platform).put("handle", handle)
        .put("source", source).put("title", title).put("url", url).put("publishedAt", publishedAt.toString())
}

internal data class WireVoice(val id: String, val ref: PostSource) {
    fun json() = JSONObject().put("id", id).put("ref", ref.json())
}

internal fun JSONObject.postSource(): PostSource? {
    val platform = str("platform")
    if (platform !in postPlatforms || !isNull("original")) return null
    val handle = str("handle")
    val url = str("url")
    val number = url.substringAfterLast('/')
    val eligible = when (platform) {
        "X" -> xActor.matches(handle) && xID.matches(number) && url == "https://x.com/${handle.drop(1)}/status/$number"
        "Truth Social" -> handle == "@realDonaldTrump" && truthID.matches(number) &&
            url == "https://truthsocial.com/$handle/posts/$number"
        else -> false
    }
    if (!eligible || !str("source").endsWith(" · $platform") || str("title").isBlank()) return null
    return PostSource(platform, handle, str("source"), str("title"), url, instant("publishedAt") ?: return null)
}

internal fun JSONObject.visibleSources() = optJSONArray("related").objects()
    .filter { it.str("platform") !in postPlatforms || it.postSource() != null }

// Preserve the publisher as the primary source, including when filtering by a cited post.
internal fun JSONObject.includesPost(network: String? = null): Boolean {
    if (str("platform").isNotBlank() || !isNull("author") || !isNull("submittedBy") ||
        !canonical().startsWith("feed-") || !safe() || optJSONObject("review")?.str("sourceStatus") != "matched") return false
    return optJSONArray("related").objects().any { (network == null || it.str("platform") == network) && it.postSource() != null }
}

internal fun JSONObject.matchesPlatform(network: String) =
    str("platform") == network || (network in postPlatforms && includesPost(network))
