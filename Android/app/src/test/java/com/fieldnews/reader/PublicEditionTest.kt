package com.fieldnews.reader

import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class PublicEditionTest {
    private fun write(path: String, verb: String = "POST") =
        Request.Builder().url("$publicAPI/$path").method(verb, "{}".toRequestBody()).build()

    @Test fun communityApprovalIsBoundToProtectedRoutesAndTheSession() {
        for ((method, path) in listOf("POST" to "stories", "POST" to "links", "POST" to "videos",
            "POST" to "profile", "PUT" to "profile", "POST" to "stories/post-13/comments",
            "POST" to "stories/feed-13/repost")) {
            assertTrue(requiresApproval(method, path))
            val anonymous = write(path, method)
            assertThrows(ServiceError::class.java) { storeRequest(anonymous) { true } }
            val request = anonymous.newBuilder().header("Authorization", "Bearer current").build()
            val denied = assertThrows(ServiceError::class.java) { storeRequest(request) { it == "another" } }
            assertEquals(403, denied.code)
            val approved = storeRequest(request) { it == "current" }
            assertEquals(approvalVersion, approved.header("X-OnAir-Consent"))
            assertNull(approved.header("X-Newsman-Preview"))
        }
    }

    @Test fun anonymousReadingDraftsAndAccountControlsDoNotRequirePublication() {
        for (request in listOf(write("session"), write("stories/post-13/rating"), write("library", "PUT"),
                write("account", "DELETE"), Request.Builder().url("$publicAPI/feed").build(),
                Request.Builder().url("$publicAPI/stories/post-13/comments").build())) {
            val sent = storeRequest(request) { throw AssertionError("Consent queried for unrelated request") }
            assertNull(sent.header("X-OnAir-Consent"))
            assertNull(sent.header("X-Newsman-Preview"))
        }
    }

    @Test fun noLocalFallbackOrRedirectedAccountRequest() {
        for (url in listOf("http://localhost:8790/feed", "http://127.0.0.1/feed", "https://example.org/feed",
            "$publicAPI:8443/feed", "$publicAPI.evil.example/feed", "$publicAPI/feed?other=1",
            "https://account@" + publicAPI.substringAfter("://") + "/feed")) {
            val request = Request.Builder().url(url).build()
            assertThrows(IOException::class.java) { storeRequest(request) { true } }
        }
        val client = publicClient { false }
        assertFalse(client.followRedirects)
        assertFalse(client.followSslRedirects)
    }

    @Test fun publicCoversNeedNeitherPrivatePairingNorPublicationConsent() {
        val path = "/media/safe-" + "a".repeat(64)
        val request = Request.Builder().url(publicAPI + path).build()
        val sent = storeRequest(request) { throw AssertionError("A public cover must not use a reader token") }
        assertEquals(path, sent.url.encodedPath)
        assertEquals("safe-" + "a".repeat(64), CloudEdition.photoKey(path))
        assertNull(sent.header("Authorization"))
        assertNull(sent.header("X-OnAir-Consent"))
        assertNull(sent.header("X-Newsman-Preview"))
    }

    @Test fun aReviewedPublisherArticleRetainsSummaryCreditAndOriginalPhotoForExport() {
        val origin = "https://www.nasa.gov/news/report"
        val path = "/media/safe-" + "b".repeat(64)
        val article = JSONObject().put("id", "feed-" + origin.keyDigest().take(24))
            .put("review", JSONObject().put("safety", "passed").put("sourceStatus", "matched"))
            .put("publishedAt", "2026-12-23T01:00:00Z")
            .put("title", "A report").put("summary", "An attributed summary.")
            .put("source", "Press").put("url", origin).put("topic", "国际")
            .put("imageCredit", "Photographer · Press").put("imageSourceURL", origin)
            .put("imageURL", path)
        val report = requireNotNull(article.downloadReport(null, null, article.displayBrief()))
        assertEquals(listOf("An attributed summary."), report.paragraphs)
        assertEquals(path, report.photos.single().path)
        assertEquals("Press", report.photos.single().owner)
        assertTrue(report.sources.single().contains(origin))
        assertNull(article.put("review", JSONObject()).downloadReport(null, null, ""))
    }

    @Test fun hideOnlyRepeatedPublisherCredits() {
        fun brief(value: String) = displayBrief(value, "Press", "国际", store = true)
        assertEquals("", brief("World · Press"))
        assertEquals("", brief("Published by Press."))
        assertEquals("Related reporting by Radio", brief("World · Press · Related reporting by Radio"))
        assertEquals("Related coverage from Radio and TV.", brief("Related coverage from Radio and TV."))
        assertEquals("Published by Press. Updates follow.", brief("Published by Press. Updates follow."))
        assertEquals("World · Press", displayBrief("World · Press", "Press", "国际", store = false))
    }
}
