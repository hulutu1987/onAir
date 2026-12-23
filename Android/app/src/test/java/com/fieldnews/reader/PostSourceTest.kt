package com.fieldnews.reader

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class PostSourceTest {
    private val now = Instant.ofEpochSecond(1_800_000_000)
    private val article = "feed-98141545750262974977aa4d"
    private val links = mapOf(
        "X" to "https://x.com/sama/status/2143981510456246272",
        "Truth Social" to "https://truthsocial.com/@realDonaldTrump/posts/117964800000000000"
    )
    private fun ref(platform: String) = JSONObject().put("platform", platform)
        .put("handle", if (platform == "X") "@sama" else "@realDonaldTrump")
        .put("source", if (platform == "X") "Sam Altman · X" else "Donald J. Trump · Truth Social")
        .put("url", links.getValue(platform)).put("title", "View the original post")
        .put("publishedAt", now.toString())

    private fun story() = JSONObject().put("id", article).put("url", "https://www.bbc.co.uk/news/articles/c3y00rpvzy8yo")
        .put("publishedAt", now.toString()).put("source", "BBC News").put("title", "Latest publisher report")
        .put("region", "全球").put("topic", "国际").put("summary", "The latest coverage.")
        .put("review", JSONObject().put("sourceStatus", "matched").put("safety", "passed"))

    private fun entry(ref: JSONObject): JSONObject {
        val url = ref.str("url")
        return story().apply {
            remove("review")
            put("id", "feed-" + url.keyDigest().take(24)).put("title", "Personal post on " + ref.str("platform"))
            put("url", url).put("source", ref.str("source"))
            put("voice", JSONObject().put("id", article).put("ref", ref))
        }
    }

    @Test fun bothPostLinksKeepTheirAttributionOnTheWireAndInTheCache() {
        for (platform in links.keys) {
            val ref = ref(platform)
            val row = entry(ref)
            val feed = JSONObject().put("wire", JSONArray().put(story()).put(row)).put("editionOrigin", "live")
                .put("updatedAt", now.toString()).put("editionStatus", JSONObject().put("lastSuccessAt", now.toString()))
            val reports = requireNotNull(feed.readerWire())
            val restored = feed.put("wire", reports.cacheWire()).readerWire()
            assertEquals(reports, restored)
            assertEquals(2, wireEdition(restored, emptyList(), now).size)
            assertNull(reports.first().voice)
            val post = reports.last()
            assertEquals(article, post.voice?.id)
            assertTrue(post.hiddenBy(setOf(article)))
            assertTrue(post.hiddenBy(setOf(post.id)))
            assertFalse(reports.first().hiddenBy(setOf(post.id)))
            assertEquals(links.getValue(platform), post.url)
            assertEquals(ref.str("source") + " · " + ref.str("handle"), post.postByline)
            assertEquals(post, row.sharedWire(post.id, now))
            assertEquals(WirePriority.Normal, parseWireItem(row.put("priority", "breaking"), false)?.priority)
            assertTrue(wireEdition(restored, emptyList(), now.plusSeconds(86_400)).isEmpty())
        }
    }

    @Test fun attributedReportsAreBothPublishersAndSearchableByTheCitedPlatform() {
        for (platform in links.keys) {
            val ref = ref(platform)
            val row = story().put("related", JSONArray().put(ref))
            assertTrue(from(row, "Publishers"))
            assertTrue(from(row, "Social"))
            assertTrue(from(row, platform))
            assertFalse(from(row, links.keys.first { it != platform }))
            assertEquals(1, listOf(row, story()).count { it.matchesPlatform(platform) })
            assertFalse(row.isSocial())
            assertEquals(links.getValue(platform), row.visibleSources().single().str("url"))
        }
    }

    @Test fun unrelatedAccountsInvalidHostsAndMismatchedPostMetadataFailClosed() {
        for (platform in links.keys) {
            val ref = ref(platform)
            for (bad in listOf(ref(platform).put("handle", "@other"),
                    ref(platform).put("url", links.getValue(platform).replace(".com/", ".com.evil.test/")),
                    ref(platform).put("url", links.getValue(platform) + "?ref=other"))) {
                val row = story().put("related", JSONArray().put(bad))
                assertFalse(row.matchesPlatform(platform))
                assertTrue(row.visibleSources().isEmpty())
                assertNull(parseWireItem(entry(bad), false))
            }
            assertNull(parseWireItem(entry(ref).put("url", "https://www.bbc.co.uk/news"), false))
            assertNull(parseWireItem(entry(ref).put("voice", JSONObject()), false))
            assertNull(parseWireItem(entry(ref).put("source", "BBC News"), false))
        }
    }
}
