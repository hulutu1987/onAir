package com.fieldnews.reader

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class StoryLinksTest {
    private val origin = "https://onair.example.invalid"
    private val id = "feed-98141545750262974977aa4d"
    private val uuid = "493fe317-120f-4ffe-bc5b-17bd74281abb"
    private val source = "https://www.bbc.co.uk/news/articles/c3y00rpvzy8yo"
    private val now = Instant.parse("2026-05-14T08:00:00Z")
    private fun report(key: String) = JSONObject().put("id", key).put("url", source)
        .put("author", JSONObject().put("contact", "not-shared")).put("originalID", id)

    @Test fun linksAndQrCarryOnlyTheExactPublicStoryId() {
        for (key in listOf(id, "post-$uuid", "link-$uuid", "share-$uuid")) {
            val url = StoryLinks.permalink(report(key), publicEdition = true)
            assertEquals("$origin/s/$key", url)
            assertEquals(key, StoryLinks.parse(url))
            assertEquals(key, StoryLinks.parse("$url?utm_source=chat#section"))
            val web = StoryLinks.web(key)
            assertEquals("$origin/read/$key", web)
            assertNull(StoryLinks.parse(requireNotNull(web)))
        }
    }

    @Test fun privateAndCorrectedStoriesDoNotBecomePublicLinks() {
        assertEquals(source, StoryLinks.permalink(report(id), false))
        val local = report("post-$uuid").apply { remove("url") }
        assertEquals("onair://story/post-$uuid", StoryLinks.permalink(local, false))
        val blocked = report(id).put("correction", JSONObject().put("verdict", "no"))
        assertEquals("", StoryLinks.permalink(blocked, true))
        for (key in listOf("draft-$uuid", "feed-test", "post-1", "post-" + uuid.replace("4ffe", "1ffe"),
            "share-" + uuid.replace("bc5b", "cc5b"), "me", "account", "link-../me")) {
            assertNull(StoryLinks.card(key))
            assertEquals("", StoryLinks.permalink(report(key), true))
            assertNull(StoryLinks.web(key))
        }
    }

    @Test fun rejectsConfusedAuthorityAndPathTraversal() {
        for (bad in listOf(
            "$origin.evil/s/$id", "$origin:443/s/$id", "$origin@evil.net/s/$id", "$origin/s//$id",
            "$origin/s/$id/", "$origin/s/$id%2Freport", "$origin/s/%2e%2e/$id",
            "$origin/s/../s/$id", "$origin/s/$id/../$id", "$origin/s/feed-", "$origin/s/../profile",
            "http" + origin.removePrefix("https") + "/s/$id", "onair://profile/$id", "onair://story/../$id",
            "onair://story/$id%2fcomment", "newsman://story/#$id", "onair:story/$id",
            "$origin/s/$id?" + "q".repeat(4100), "$origin/s/\n$id"
        )) assertNull(bad, StoryLinks.parse(bad))
    }

    @Test fun oldQrCodesAndNewCustomLinksContinueToWork() {
        for (scheme in listOf("onair", "newsman", "newsmaker")) {
            assertEquals(id, StoryLinks.parse("$scheme://story/$id"))
            assertEquals("post-test-123", StoryLinks.parse("$scheme://story/post-test-123"))
        }
    }

    @Test fun archivedLiveItemsStayBoundToTheirPublisherIdAndExpiry() {
        val row = WireItem(id, "Latest briefing from the region", "Short update", "科技", "亚洲", "BBC News", source, now).json()
        assertNotNull(row.sharedWire(id, now))
        assertNull(row.sharedWire(id, now.plusSeconds(7 * 86_400)))
        assertNull(row.sharedWire(id, now.minusSeconds(1)))
        assertNull(row.sharedWire("feed-" + "a".repeat(24), now))
        assertNull(row.put("url", source + "other").sharedWire(id, now))
        assertNull(row.put("url", source).put("review", JSONObject().put("safety", "failed")).sharedWire(id, now))
    }

    @Test fun preferAdvertisedPrivateChatAndNeverGuessPublicComposers() {
        val x = "com.x.android.lib.XChatShareActivity"
        val weibo = "com.sina.weibo.weiyou.share.WeiyouShareDispatcher"
        val wechat = "com.tencent.mm.ui.tools.ShareImgUI"
        val composer = "com.twitter.composer.ComposerActivity"
        assertEquals(x, ShareTarget.X.receiver(listOf(composer, x)))
        assertEquals(weibo, ShareTarget.Weibo.receiver(listOf(composer, weibo)))
        assertEquals(wechat, ShareTarget.WeChat.receiver(listOf("com.tencent.mm.sns.Share", wechat)))
        assertNull(ShareTarget.X.receiver(listOf(composer)))
        assertNull(ShareTarget.Weibo.receiver(listOf(composer)))
        assertNull(ShareTarget.WeChat.receiver(listOf("com.tencent.mm.sns.Share")))
        for (app in listOf(ShareTarget.WhatsApp, ShareTarget.Telegram, ShareTarget.RedNote, ShareTarget.Line)) {
            assertEquals("receiver", app.receiver(listOf("receiver")))
            assertNull(app.receiver(emptyList()))
            assertNull(app.receiver(listOf("unknown", "ambiguous")))
        }
    }
}
