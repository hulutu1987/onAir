package com.fieldnews.reader

import org.junit.Assert.*
import org.junit.Test

class YouTubeEmbedTest {
    @Test fun pageIdentifiesAppAndUsesPrivacyEnhancedOfficialPlayer() {
        val page = embeddedVideoPage("com.fieldnews.reader", "V1d_eo-AB12")
        assertTrue(page.contains("https://www.youtube-nocookie.com/embed/V1d_eo-AB12?"))
        assertTrue(page.contains("origin=https://com.fieldnews.reader"))
        assertTrue(page.contains("https://www.youtube.com/iframe_api"))
        assertTrue(page.contains("strict-origin-when-cross-origin"))
        assertTrue(page.contains("playsinline=1"))
        assertTrue(page.contains("width=device-width"))
        assertTrue(playerEvents.all { page.contains(it) })
        assertFalse(page.contains("autoplay=1"))
        assertFalse(page.contains("Authorization"))
        assertFalse(page.contains("addJavascriptInterface"))
    }

    @Test fun arbitraryOriginsAndMarkupNeverReachPlayer() {
        val id = "V1d_eo-AB12"
        for (app in listOf("https://example.com", "com.demo/qa", "com.demo\"", "a..b", "app", "com.demo\n")) {
            assertThrows(IllegalArgumentException::class.java) { embeddedVideoPage(app, id) }
        }
        for (bad in listOf(id + "?x=1", "../" + id, "<script>abc", "a".repeat(12), "a".repeat(10), "&amp;broken")) {
            assertThrows(IllegalArgumentException::class.java) { embeddedVideoPage("com.fieldnews.reader", bad) }
        }
    }
}
