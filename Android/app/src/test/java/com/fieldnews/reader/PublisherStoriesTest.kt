package com.fieldnews.reader

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class PublisherStoriesTest {
    private val now = Instant.parse("2026-05-14T08:00:00Z")
    private val photo = "/media/safe-" + "cb".repeat(32)
    private fun media(url: String = "https://www.bbc.co.uk/news/articles/c3y00rpvzy8yo"): JSONObject =
        JSONObject().put("id", "feed-" + url.keyDigest().take(24)).put("url", url)
            .put("title", "News from the publisher").put("source", "BBC News")
            .put("publishedAt", now.toString())
            .put("review", JSONObject().put("safety", "passed").put("sourceStatus", "matched"))
            .put("imageURL", photo).put("imageCredit", "Photographer · CC0").put("imageSourceURL", url)
    private fun edition(vararg rows: JSONObject) = JSONObject()
        .put("editionOrigin", "live").put("updatedAt", now.toString())
        .put("editionStatus", JSONObject().put("lastSuccessAt", now.toString()))
        .put("stories", JSONArray(rows.toList())).put("wire", JSONArray(rows.toList()))

    @Test fun interestFiltersRetainAccountOrderAndBothHomeEditionsKeepTheirOwnRanks() {
        val global = (1..12).map { number ->
            media("https://www.bbc.co.uk/news/articles/story$number")
                .put("englishRank", 13 - number).put("topic", if (number % 2 == 0) "科技" else "金融")
        }
        val account = global.drop(6) + global.take(6)
        val rows = edition(*account.toTypedArray()).readerStories()
        assertEquals(account, rows.interestRows(topics.keys, "All", "All sources"))
        assertEquals(account.filter { it.str("topic") == "科技" },
            rows.interestRows(setOf("科技", "金融"), "科技", "Publishers"))
        assertTrue(rows.interestRows(setOf("科技"), "金融", "All sources").isEmpty())
        val ids = global.take(10).map { it.str("id") }
        assertEquals(global.take(10), edition(rows, ids, false))
        assertEquals(global.reversed().take(10), edition(rows, ids, true))
    }

    @Test fun onlyLivePublisherRowsWithMatchingIdentitiesReachFeedAndWire() {
        val story = media()
        assertEquals("feed-98141545750262974977aa4d", story.str("id"))
        val feed = edition(story, media().put("id", "feed-example"), media("https://sub.example.org/report"),
            media("https://desk.test/story"), media("https://localhost/report"),
            media().put("id", "feed-" + "a".repeat(24)), media("http://www.bbc.co.uk/report"))
        assertEquals(listOf(story), feed.readerStories())
        assertEquals(story.str("id"), feed.readerWire()!!.single().id)
        for (origin in listOf("bundle", "archive", "", "demo")) {
            feed.put("editionOrigin", origin)
            assertTrue(feed.readerStories().isEmpty())
            assertTrue(feed.readerWire()!!.isEmpty())
        }
        assertFalse(feed.put("editionOrigin", "live").put("editionStatus", JSONObject()).liveEdition())
    }

    @Test fun invalidLegacyArtIsStrippedEvenFromBookmarksWithoutLosingTheirText() {
        for (row in listOf(media().put("imageCredit","File photo · London · Photographer / Commons · CC0"),
            media().put("imageSourceURL","https://commons.wikimedia.org/wiki/File:Photo.png"),
            media().put("imageURL","/media/safe-short"), media().put("imageURL","https://www.bbc.co.uk/photo.jpg"),
            media().put("imageCredit", ""), media().put("imageSourceURL", ""))) {
            val clean = requireNotNull(row.readerStory())
            assertEquals(row.str("title"), clean.str("title"))
            assertTrue(row.has("imageURL"))
            assertNull(row.coverPath())
            assertFalse(clean.has("imageURL") || clean.has("imageCredit") || clean.has("imageSourceURL"))
        }
    }

    @Test fun directPublisherImageMustBelongToTheSameStory() {
        val article = "https://www.nasa.gov/news-release/flight/"
        val row = media(article).put("imageCredit","NASA/John Kraus")
        assertEquals(photo, row.coverPath())
        row.put("imageSourceURL", article + "another/")
        assertNull(row.coverPath())
        assertNull(row.readerStory()?.opt("imageURL"))
    }

    @Test fun anotherPublisherRequiresExactDatedCoverageAndAttribution() {
        val link = "https://www.nasa.gov/news-release/launch/"
        val related = JSONObject().put("source", "NASA").put("url", link).put("publishedAt", now.toString())
        val row = media().put("imageSourceURL", link).put("imagePublisher", "NASA")
            .put("related", JSONArray().put(related))
        assertEquals(photo, row.coverPath())
        assertEquals("Photo · NASA · Photographer · CC0", row.photoAttribution())
        assertEquals(photo, JSONObject(edition(row).toString()).readerStories().single().coverPath())
        related.put("original", false)
        assertEquals(photo, row.coverPath())
        row.put("imageCredit", "NASA / Photographer")
        assertEquals("Photo · NASA / Photographer", row.photoAttribution())
        for ((field, value) in listOf("url" to "$link#other", "source" to "Other",
                "original" to true, "publishedAt" to "pending", "original" to "false")) {
            val changed = JSONObject(row.toString())
            changed.getJSONArray("related").getJSONObject(0).put(field, value)
            assertNull(changed.coverPath())
            val cleaned = requireNotNull(changed.readerStory())
            assertFalse(cleaned.has("imagePublisher"))
            assertEquals(row.str("url"), cleaned.str("url"))
        }
        for (publisher in listOf("BBC News", "", "NPR")) {
            assertNull(JSONObject(row.toString()).put("imagePublisher", publisher).coverPath())
        }
    }

    @Test fun crossPublisherImageStillRequiresAnApprovedPhotoAndSafeSource() {
        val link = "https://www.nasa.gov/launch/"
        fun cross(url: String) = media().put("imagePublisher", "NASA").put("imageSourceURL", url)
            .put("related", JSONArray().put(JSONObject().put("source", "NASA")
                .put("url", url).put("publishedAt", now.toString())))
        assertNull(cross("http://www.nasa.gov/launch/").coverPath())
        assertNull(cross("https://user@www.nasa.gov/launch/").coverPath())
        assertNull(cross(link).put("imageURL", link).coverPath())
        assertNull(cross(link).put("imageCredit", "File photo").coverPath())
        assertNull(cross(link).put("review", JSONObject().put("safety", "pending")).coverPath())
        val other = media("https://www.nasa.gov/launch/")
        assertEquals(1, listOf(cross(link), other).visibleCovers().size)
    }

    @Test fun everyListShowsOnlyOneCopyOfEachApprovedPhotograph() {
        val first = media()
        val other = media("https://www.bbc.co.uk/news/other").put("imageURL", "/media/safe-" + "af".repeat(32))
        val duplicate = media("https://www.bbc.co.uk/news/related")
        val ordered = listOf(first, other, duplicate)
        assertEquals(mapOf(first.str("id") to photo, other.str("id") to other.str("imageURL")), ordered.visibleCovers())
        assertEquals(photo, ordered.reversed().visibleCovers()[duplicate.str("id")])
        assertEquals(3, ordered.size)
    }

    @Test fun everyDistinctReviewedCoverIsMappedToItsRankedStory() {
        val rows = (1..10).map { rank ->
            val url = "https://www.bbc.co.uk/news/report-$rank"
            media(url).put("englishRank",rank).put("imageURL","/media/safe-" + url.keyDigest())
                .put("ranking", JSONObject().put("version",3))
        }
        val sorted = edition(rows.reversed(),rows.reversed().map { it.str("id") },true)
        val covers = sorted.visibleCovers()
        assertEquals(rows,sorted)
        assertEquals(rows.map { it.str("imageURL") },sorted.map { covers[it.str("id")] })
        assertEquals(1.5f,homeRatio(900,600),.001f)
        assertEquals(1.25f,homeRatio(600,900),.001f)
        assertEquals(2.1f,homeRatio(900,300),.001f)
        assertEquals(16f / 9,homeRatio(0,0),.001f)
    }

    @Test fun expiryUsesOriginalPublicationTimeEvenWithoutAnotherNetworkRefresh() {
        val story = media()
        assertTrue(story.currentAt(now.plusSeconds(86_399), home = true))
        assertFalse(story.currentAt(now.plusSeconds(86_400), home = true))
        assertTrue(story.currentAt(now.plusSeconds(86_400)))
        assertFalse(story.currentAt(now.plusSeconds(7 * 86_400)))
        assertFalse(story.put("platform", "Sina").currentAt(now.plusSeconds(86_400)))
        assertFalse(story.currentAt(now.minusSeconds(1)))
        assertNotNull(story.readerStory()) // Still readable in Saved.
    }

    @Test fun oldCreatorPhotosAndPostsSurviveAnUnavailableEdition() {
        val path = "/media/ddad5d9e-4197-424b-9c92-5f52a263c85f"
        val post = JSONObject().put("id", "post-1").put("title", "Reader report")
            .put("author", JSONObject().put("id", "author")).put("publishedAt", now.toString())
            .put("review", JSONObject().put("safety", "passed")).put("imageURL", path)
            .put("pictures", JSONArray().put(JSONObject().put("url", path)))
        assertEquals(path, post.coverPath())
        assertEquals(listOf(post), edition(media(), post).put("editionOrigin", "archive").readerStories())
        assertTrue(post.currentAt(now.plusSeconds(10 * 86_400)))
        assertFalse(post.currentAt(now, home = true))
    }
}
