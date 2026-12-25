package com.fieldnews.reader

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class LiveWireTest {
    private val now = Instant.parse("2026-05-01T00:05:30Z")
    private fun bulletin(id: Int, ageSeconds: Long = 0) = JSONObject()
        .put("id", "feed-$id").put("publishedAt", now.minusSeconds(ageSeconds).toString())
        .put("title", "Metro line opens in district $id").put("summary", "The trains run every hour.")
        .put("source", "Desk").put("topic", "社会").put("region", "亚洲")
        .put("url", "https://news.example.com/metro/$id")
    private fun feed(vararg rows: JSONObject) = JSONObject().put("wire", JSONArray(rows.toList()))
    private fun reviewed(id: Int) = bulletin(id).put("kind","media")
        .put("review", JSONObject().put("safety","passed").put("sourceStatus","matched"))
        .put("ranking", JSONObject().put("language","en"))

    @Test fun newestEnglishUpdatesWithinRollingDay() {
        val raw = feed(bulletin(1, 86_400), bulletin(2, 86_399), bulletin(3, 180),
            bulletin(4, -1), bulletin(5), bulletin(6).put("publishedAt", "not a date"),
            bulletin(7).put("language", "pt"), bulletin(8).put("summary", "地铁开始通车"),
            bulletin(9).put("url", "javascript:alert(1)"), bulletin(10).put("url","https://user:pass@bad.example/a"),
            bulletin(11).put("url", "https://news.example.com/videos/test"),
            bulletin(12).put("title", "Watch: Metro line opens"), bulletin(13).put("title","<img> New trains"),
            bulletin(14).put("author", JSONObject()), bulletin(15).put("review",JSONObject().put("safety","pending")),
            bulletin(16).put("language","en-GB").put("platform","Bluesky").put("handle","@publisher"))
        val entries = wireEdition(raw.wireItems(), emptyList(), now)
        assertEquals(listOf("feed-16", "feed-5", "feed-3", "feed-2"), entries.map { it.id })
        assertEquals("@publisher", entries.first().handle)
        assertTrue(wireEdition(raw.wireItems(), emptyList(), now.plusSeconds(86_401)).isEmpty())
    }

    @Test fun suppressedImportantAlertStillAppearsOnLiveWire() {
        val row = bulletin(1).put("priority", "important").put("recommendAlert", false)
        val entry = wireEdition(feed(row).wireItems(), emptyList(), now).single()
        assertEquals(WirePriority.Important, entry.priority)
    }

    @Test fun selectedTopicsSurviveNewArrivalsAndDoNotModifyCachedWire() {
        assertEquals(topics.keys, liveTopicOrder.toSet())
        assertEquals(16, liveTopicOrder.size)
        val politics = emptySet<String>().togglingLiveTopic("政治")
        val both = politics.togglingLiveTopic("金融")
        val previous = feed(bulletin(1, 50).put("topic", "政治"), bulletin(2, 10).put("topic", "金融"),
            bulletin(3, 5).put("priority", "breaking"))
        fun selected() = wireEdition(previous.wireItems(), emptyList(), now)
        assertEquals(listOf("feed-1"), selected().matchingLiveTopics(politics).map { it.id })
        assertEquals(listOf("feed-2", "feed-1"), selected().matchingLiveTopics(both).map { it.id })
        previous.getJSONArray("wire").put(bulletin(4).put("topic", "政治"))
        val refreshed = selected()
        assertEquals(listOf("feed-4", "feed-2", "feed-1"), refreshed.matchingLiveTopics(both).map { it.id })
        assertEquals(4, refreshed.cacheWire().length())
        assertEquals(refreshed, refreshed.matchingLiveTopics(both.togglingLiveTopic(null)))
        assertEquals(refreshed, refreshed.matchingLiveTopics(politics.togglingLiveTopic("政治")))
        assertEquals(both, both.togglingLiveTopic("unknown"))
        assertTrue(refreshed.matchingLiveTopics(setOf("文化")).isEmpty())
        assertEquals(listOf("feed-2"), refreshed.matchingLiveTopics(both.togglingLiveTopic("政治")).map { it.id })
    }

    @Test fun entertainmentAndAnimeAreIndependentFiltersAfterCacheRestore() {
        val names = listOf("文化","游戏","娱乐","动漫")
        val items = requireNotNull(feed(*names.mapIndexed { i, name ->
            bulletin(i).put("topic", name)
        }.toTypedArray()).wireItems())
        assertEquals(listOf("娱乐","动漫"), liveTopicOrder.takeLast(2))
        val rows = wireEdition(JSONObject().put("wire",items.cacheWire()).wireItems(), emptyList(), now)
        assertEquals(names, rows.matchingLiveTopics(emptySet()).map { it.topic })
        assertEquals(names.take(2),rows.matchingLiveTopics(topics.keys.take(14).toSet()).map { it.topic })
        for (topic in names) assertEquals(topic, rows.matchingLiveTopics(setOf(topic)).single().topic)
        assertEquals(names.takeLast(2), rows.matchingLiveTopics(setOf("娱乐","动漫")).map { it.topic })
    }

    @Test fun headlinePrioritySurvivesOfflineWithoutReorderingOrPromotingUnknownValues() {
        val incoming = feed(bulletin(1, 90).put("priority","breaking"),
            bulletin(2, 25).put("priority","important"), bulletin(3, 1).put("priority","nonsense"), bulletin(4))
        val cached = JSONObject().put("wire", requireNotNull(incoming.wireItems()).cacheWire())
        val shown = wireEdition(cached.wireItems(), emptyList(), now)
        assertEquals(listOf("feed-4","feed-3","feed-2","feed-1"), shown.map { it.id })
        assertEquals(listOf(WirePriority.Normal,WirePriority.Normal,WirePriority.Important,WirePriority.Breaking),
            shown.map { it.priority })
        assertEquals(WirePriority.Breaking, wireEdition(cached.wireItems(), emptyList(), now.plusSeconds(5309)).last().priority)
        assertEquals(WirePriority.Important, wireEdition(cached.wireItems(), emptyList(), now.plusSeconds(5310)).last().priority)
    }

    @Test fun removesDuplicateHeadlineUrlAndIdAfterDateChecks() {
        val entries = feed(
            bulletin(1, 60), bulletin(1, 0), bulletin(1, -1),
            bulletin(2, 5).put("url","https://news.example.com/metro/1#section"),
            bulletin(3, 3).put("title","METRO line  opens in district 1!"),
            bulletin(4, 5)).wireItems()
        val live = wireEdition(entries, emptyList(), now)
        assertEquals(listOf("feed-1", "feed-4"), live.map { it.id })
        assertEquals(now, live.first().publishedAt)
    }

    @Test fun onlyAbsentWireFallsBackToScreenedEnglishPublishers() {
        val rows = listOf(reviewed(1), reviewed(2).put("kind","repost"), reviewed(3).put("ranking", JSONObject().put("language","zh")),
            reviewed(4).put("submittedBy", JSONObject()), reviewed(5).put("originalID","feed-1"),
            reviewed(6).put("review",JSONObject().put("safety","passed").put("sourceStatus","unverified")),
            reviewed(7).put("platform","X"), reviewed(8).put("forwardedBy", JSONObject()),
            reviewed(9).put("correction", JSONObject().put("verdict","no")), bulletin(10))
        assertEquals("feed-1", wireEdition(JSONObject().wireItems(), rows, now).single().id)
        assertTrue(wireEdition(feed().wireItems(), rows, now).isEmpty())
        assertTrue(wireEdition(JSONObject().put("wire","invalid").wireItems(), rows, now).isEmpty())
        assertTrue(wireEdition(feed(bulletin(90,86_400)).wireItems(), rows, now).isEmpty())
    }

    @Test fun cacheRoundTripsOnlyDisplayFields() {
        val incoming = feed(bulletin(1).put("imageURL","private").put("vote","yes").put("comments",JSONArray()))
        val wire = requireNotNull(incoming.wireItems())
        val cached = JSONObject().put("wire",wire.cacheWire())
        assertEquals(wire, JSONObject(cached.toString()).wireItems())
        for (key in listOf("imageURL", "vote", "comments")) assertFalse(cached.getJSONArray("wire").getJSONObject(0).has(key))
    }

    @Test fun legacyRowsUseOriginalTimestampsAndExpire() {
        val stories = listOf(reviewed(1),reviewed(2).put("publishedAt",now.minusSeconds(300).toString()))
        val newest = stories.mapNotNull { it.instant("publishedAt") }.max()
        val wire = wireEdition(null, stories, newest)
        assertTrue(wire.isNotEmpty())
        assertTrue(wire.all { item -> stories.any { it.str("id") == item.id &&
            it.optJSONObject("ranking")?.str("language") == "en" && it.safe() } })
        assertTrue(wireEdition(null, stories, newest.plusSeconds(86_400)).isEmpty())
    }

    private fun original() = reviewed(1).put("kind","original").put("id","post-abc")
        .put("author",JSONObject().put("id","alice")).put("url",JSONObject.NULL)

    @Test fun onlyAnotherPersonsOriginalCanTriggerJudgment() {
        assertTrue(original().canEvaluate("reader"))
        assertTrue(original().needsJudgment())
        assertFalse(original().canEvaluate("alice"))
        assertFalse(original().canEvaluate(""))
        assertFalse(original().put("vote","no").needsJudgment())
        assertFalse(original().put("oversight",JSONObject().put("myVerdict","yes")).needsJudgment())
        assertFalse(original().put("correction",JSONObject().put("verdict","no")).canEvaluate("reader"))
        assertFalse(original().put("oversight", JSONObject().put("correction", JSONObject())).canEvaluate("reader"))
        assertTrue(original().put("kind",JSONObject.NULL).put("format","short").canEvaluate("reader"))
        for (story in listOf(reviewed(2), original().put("forwardedBy", JSONObject()), original().put("linkShared", true),
            original().put("originalID","post-source"), original().put("kind","repost"), original().put("id","share-a"),
            original().put("author",JSONObject.NULL), original().put("submittedBy",JSONObject()), original().put("review",JSONObject()),
            original().put("url","https://publisher.example/"))) {
            assertFalse(story.canEvaluate("reader"))
            assertFalse(story.needsJudgment())
        }
    }

    @Test fun editorialCorrectionsWorkAcrossOldAndNewPayloads() {
        val correction = JSONObject().put("verdict","no")
        for (media in listOf(reviewed(1).put("correction",correction),
            reviewed(2).put("oversight",JSONObject().put("correction",correction)))) {
            assertFalse(media.eligible())
            assertEquals(correction, media.correction())
            assertFalse(media.canEvaluate("reader"))
        }
    }
}
