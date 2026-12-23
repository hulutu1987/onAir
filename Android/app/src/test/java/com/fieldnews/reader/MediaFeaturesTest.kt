package com.fieldnews.reader

import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64

class MediaFeaturesTest {
    private val id = "12345678-abcd-4234-9234-123456789abc"
    private val privatePath = "/videos/$id"
    private val movie = "https://video.euronews.com/mp4/ED/64/77/67/02/ED_PYR_6477672_20261222213001.mp4"
    private val youtube = "https://www.youtube-nocookie.com/embed/abcdEFGh012"
    private fun story() = JSONObject().put("id", "feed-news").put("title", "A publisher story")
        .put("url", "https://www.bbc.co.uk/news/world?auth=not-for-export").put("source","BBC News")
        .put("publishedAt","2026-12-23T02:31:02.470Z")
        .put("review", JSONObject().put("safety","passed").put("sourceStatus","matched"))

    private fun original() = story().put("id", "post-$id").put("author", JSONObject().put("id","owner").put("name","Reporter"))
        .put("format","medium").put("body","The full original story.").apply { remove("url") }
    private fun JSONObject.video(kind:String, url:String): JSONObject =
        put("video", JSONObject().put("kind", kind).put("url", url).put("source", "Video credit"))

    @Test fun onlySupportedPublisherAndExactPrivateURLsArePlayable() {
        assertEquals(movie, story().video("mp4", movie).storyVideo()?.url)
        assertEquals("hls", story().video("hls", "https://videous.cgtn.com/playlist.m3u8").storyVideo()?.kind)
        assertEquals("youtube", story().video("youtube", youtube).storyVideo()?.kind)
        assertEquals(privatePath, original().video("upload", privatePath).storyVideo()?.url)
        for (u in listOf(movie, privatePath + "/anything", "/videos/../$id", "//example.com/videos/$id", "/videos/$id?token=foo"))
            assertNull(original().video("upload", u).storyVideo())
        assertNull(story().video("upload", privatePath).storyVideo())
        assertNull(original().video("mp4", movie).storyVideo())
        assertNull(story().put("linkShared",true).video("youtube", youtube).storyVideo())
    }

    @Test fun playbackRefusesUntrustedHostsAndActiveMarkup() {
        for (u in listOf("file:///tmp/clip.mp4", "http://video.euronews.com/x", "https://127.0.0.1/v",
            "https://localhost/v", "https://[::1]/v", "https://192.168.1.1/c", "https://video.euronews.com.bad.site/f",
            "https://user@video.euronews.com/m", "https://video.euronews.com:8000/a",
            "https://video.euronews.com@evil.test/film", "https://video.euronews.com\\@evil.test/mp4"))
            assertNull(story().video("mp4", u).storyVideo())
        for (u in listOf(youtube + "?x=1", youtube.dropLast(1), youtube.replace("nocookie", "api"),
            "javascript:alert(0)", youtube+"\n", youtube+"#film"))
            assertNull(story().video("youtube", u).storyVideo())
        assertNull(story().video("mp4",movie).put("correction",JSONObject().put("verdict","no")).storyVideo())
    }

    @Test fun H264MP4ContainerAndDurationLimitsAreInclusive() {
        assertTrue(mp4Header("0000ftypmp420001".toByteArray()))
        assertFalse(mp4Header("0000ftypqt  0001".toByteArray()))
        assertFalse(mp4Header(ByteArray(8)))
        val h264 = "video/avc" to 30_000_000L
        assertTrue(supportedTracks(listOf(h264)))
        assertTrue(supportedTracks(listOf(h264, "audio/mp4a-latm" to 30_000_000L)))
        assertFalse(supportedTracks(listOf(h264, h264)))
        assertFalse(supportedTracks(listOf("video/hevc" to 4_000_000L)))
        assertFalse(supportedTracks(listOf("video/avc" to 0L)))
        assertFalse(supportedTracks(listOf("video/avc" to 30_000_001L)))
        assertFalse(supportedTracks(listOf(h264, "audio/mp4a-latm" to 31_000_000L)))
    }

    @Test fun boundedVideoCopiesAllowTwelveMiBAndRejectOversizeAndEmpty() {
        ByteArray(videoLimit).inputStream().copyVideo(java.io.OutputStream.nullOutputStream())
        for (size in listOf(0,videoLimit+1)) assertThrows(java.io.IOException::class.java) {
            ByteArray(size).inputStream().copyVideo(java.io.OutputStream.nullOutputStream())
        }
    }

    @Test fun uploadIsOneShotUnprefixedJsonAndResponseMustMatchID() {
        for (size in listOf(1,2,3,8192,16801)) {
            val data=ByteArray(size) { it.toByte() }
            val body=VideoBody(data)
            val buffer=Buffer()
            body.writeTo(buffer)
            assertTrue(body.isOneShot())
            assertEquals(buffer.size,body.contentLength())
            val json=JSONObject(buffer.readUtf8())
            assertEquals(1,json.length())
            assertEquals(Base64.getEncoder().encodeToString(data),json.str("data"))
        }
        val answer=JSONObject().put("id",id).put("url",privatePath)
        assertEquals(id,validateUpload(answer))
        assertThrows(IllegalArgumentException::class.java) { validateUpload(answer.put("url", movie)) }
    }

    @Test fun downloadProgressIsBoundedAndReportsUnknownLength() {
        assertEquals(0, VideoProgress(0, 11L).percent)
        assertEquals(49, VideoProgress(99, 200L).percent)
        assertEquals(100, VideoProgress(videoLimit, videoLimit.toLong()).percent)
        assertNull(VideoProgress(512, -1L).percent)
        assertEquals("Downloading video · 35 KB", VideoProgress(35840, -1L).label)
        assertEquals("Downloading video · 60%", VideoProgress(12, 20L).label)
    }

    @Test fun privateVideoFetchRejectsRedirectOrMixedContent() {
        val path = File.createTempFile("onair-media", ".mp4")
        try {
            fun reply(code:Int, type:String) = Response.Builder()
                .request(Request.Builder().url("https://private.test$privatePath").build())
                .message("test").protocol(Protocol.HTTP_1_1).code(code)
                .body(byteArrayOf(1,2,3).toResponseBody(type.toMediaType())).build()
            for ((code,type) in listOf(301 to "video/mp4", 206 to "video/mp4", 200 to "text/html", 403 to "application/json"))
                assertThrows(java.io.IOException::class.java) { reply(code,type).use { it.copyPrivateVideo(path) } }
            val events = mutableListOf<VideoProgress>()
            reply(200,"video/mp4").use { response -> response.copyPrivateVideo(path) { events.add(it) } }
            assertEquals(listOf(VideoProgress(3, 3L)), events)
            assertArrayEquals(byteArrayOf(1,2,3),path.readBytes())
        } finally { path.delete() }
    }

    @Test fun videoOnlyDraftSurvivesRestorationWithoutPrivateBytesInCloudDocument() = runBlocking {
        val local=EditorialDraft(video=DraftVideo(bytes=byteArrayOf(1)))
        assertFalse(local.empty)
        assertTrue(local.needsUpload)
        assertNull(local.libraryDocument())
        assertThrows(IllegalStateException::class.java) { local.payload() }
        val synced=local.copy(video=local.video!!.copy(remote=id))
        val document=synced.libraryDocument()!!
        assertEquals(id,document.str("videoID"))
        assertFalse(document.has("video") || document.has("data"))
        val restored=document.toEditorialDraft { throw AssertionError() }
        assertTrue(restored.libraryDocument().sameDraft(document))
        assertEquals(id,restored.payload().str("videoID"))
        assertNull(restored.video!!.bytes)
        assertFalse(restored.libraryDocument().sameDraft(JSONObject(document.toString()).put("videoID","other")))
    }

    @Test fun localVideoBlocksDraftReplacementButKeepsOtherSyncIndependent() {
        val j=LibraryJournal()
        j.draft(JSONObject().put("title","older"))
        j.holdForVideo("pending")
        j.setting("autoRefresh",true)
        val restart=LibraryJournal(JSONObject(j.toString()))
        assertTrue(restart.waitingForVideo)
        assertFalse(restart.missedChange("pending"))
        val patch=restart.freeze("phone")!!
        assertFalse(patch.has("draft"))
        assertTrue(patch.has("settings"))
        restart.acknowledge(JSONObject())
        restart.draft(JSONObject().put("videoID",id), "ready")
        assertFalse(restart.waitingForVideo)
        assertEquals(id,restart.freeze("phone")!!.getJSONObject("draft").str("videoID"))
    }

    @Test fun validRatingRangeAndOwnershipAreIndependentOfAccuracyJudgment() {
        for (n in 1..10) assertEquals(n,ratingBody(n).getInt("score"))
        for (n in listOf(-1,0,11)) assertThrows(IllegalArgumentException::class.java) { ratingBody(n) }
        val rating=JSONObject().put("average",8.5).put("count",4).put("mine",6)
        assertEquals("8.5 / 10 · 4 ratings", StoryRating.parse(rating)?.label)
        assertEquals(6,StoryRating.parse(rating)?.mine)
        for ((key,value) in listOf("mine" to 2.5,"mine" to 12,"count" to -1,"average" to 11)) {
            assertNull(StoryRating.parse(JSONObject(rating.toString()).put(key,value)))
        }
        assertFalse(story().ownStory("reader"))
        assertTrue(original().ownStory("owner"))
        assertTrue(story().put("forwardedBy",JSONObject().put("id","me")).ownStory("me"))
        assertFalse(ratingBody(9).has("vote"))
    }

    @Test fun printableStoryUsesTheWholeSelectedArticleAndActualByline() {
        val report=PublisherArticle("https://publisher.test/one".toHttpUrl(),"Desk",setOf("publisher.test"),
            "Full account", "2026-12-23T02:31:02Z")
        val article=ArticleText((1..100).map { "Paragraph $it of the report" }, "Author")
        val story=story()
        val output=story.downloadReport(ArticleRead.Ready(article,report),null,"lead")!!
        assertTrue(output.paragraphs.containsAll(article.paragraphs))
        assertEquals("Desk",output.publisher)
        assertEquals("Author · Desk",output.credit)
        assertTrue(output.sources.any { "publisher.test" in it })
        assertFalse(output.sources.any { "not-for-export" in it })
        assertFalse(output.summaryOnly || output.loading)
        assertFalse(story.toString().contains("Paragraph"))
        assertTrue(story.downloadReport(ArticleRead.Restricted,null,"lead")!!.summaryOnly)
        assertNull(story.put("correction", JSONObject().put("verdict","no")).downloadReport(null,null,""))
    }

    @Test fun photoSelectionKeepsAuthorAndBorrowedPhotoAttributionSeparate() {
        val author=original().put("pictures",JSONArray().put(JSONObject().put("url","/media/$id"))
            .put(JSONObject().put("url", movie)))
        val saved=author.downloadReport(null,null,"")!!
        assertEquals("Reporter",saved.source)
        assertEquals("Reporter",saved.photos.single().owner)
        assertFalse(saved.summaryOnly)
        val link="https://www.nasa.gov/report"
        val media=story().put("imageURL","/media/safe-"+"ab".repeat(32)).put("imageSourceURL",link)
            .put("imagePublisher","NASA").put("imageCredit","The photographer")
            .put("related",JSONArray().put(JSONObject().put("source","NASA").put("url",link)
                .put("publishedAt","2026-12-23T02:00:00Z")))
        val photo=media.downloadReport(null,null,"")!!.photos.single()
        assertEquals("NASA",photo.owner)
        assertEquals("The photographer",photo.caption)
    }

    @Test fun eachPdfPageIsOneFlattenedJpegWithValidOffsets() {
        val stream=ByteArrayOutputStream()
        val pdf=RasterPDF(stream)
        repeat(3){pdf.page(byteArrayOf(-1,-40,0,0,-1,-39), 2, 2)}
        pdf.finish()
        val file=stream.toString(Charsets.ISO_8859_1)
        assertEquals(3,file.split("/Subtype /Image").size-1)
        assertTrue(file.contains("/Count 3 ") && file.endsWith("%%EOF\n"))
        val index=file.substringAfter("startxref\n").substringBefore('\n').toInt()
        assertTrue(file.startsWith("xref\n",index))
        file.substring(index).lines().drop(3).take(11).forEachIndexed { i, line ->
            assertTrue(file.startsWith("${i+1} 0 obj\n",line.take(10).toInt()))
        }
    }
}
