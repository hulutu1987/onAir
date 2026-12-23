package com.fieldnews.reader

import org.json.JSONObject
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class EditionTest {
    private fun story(id:String, english:Int, safety:String="passed")=JSONObject()
        .put("id",id).put("englishRank",english)
        .put("review",JSONObject().put("safety",safety))
        .put("ranking",JSONObject().put("version",2))
    @Test fun filtersUnsafeCorrectedAndDuplicateStories() {
        val stories=(1..12).map {story("feed-$it",it)}
        stories[0].put("review",JSONObject().put("safety","pending"))
        stories[1].put("oversight",JSONObject().put("correction",JSONObject().put("verdict","no")))
        stories[2].put("originalID","feed-4")
        val selected=edition(stories,stories.map {it.str("id")},false)
        assertEquals(9,selected.size)
        assertTrue(selected.all {it.eligible()})
        assertEquals(1,selected.count {it.canonical()=="feed-4"})
        assertTrue(edition(stories,stories.map{it.str("id")},true).none {it.str("id") in listOf("feed-1","feed-2")})
    }
    @Test fun editorialOrderInBothModes(){
        val all=(1..12).map { story("feed-$it",13-it) }
        val ids=all.take(10).map {it.str("id")}
        val english=all.filter {it.has("englishRank") && !it.isNull("englishRank")}.sortedBy {it.optInt("englishRank")}.take(10)
        assertEquals(10,english.size)
        assertEquals(english,edition(all,ids,true))
        assertEquals(ids,edition(all,ids,false).map {it.str("id")})
    }

    @Test fun aNewWireDoesNotResetTheHomeTimestamp() {
        val start = java.time.Instant.parse("2026-12-22T13:00:00.111Z")
        val status = JSONObject().put("homeSince", start.toString())
            .put("homeRefreshAfter", start.plusSeconds(7200).toString())
        fun info(seconds: Long): EditionInfo {
            val now = start.plusSeconds(seconds)
            return EditionInfo("live", true, now, now, status, start, now)
        }
        for (offset in listOf(0L, 119L, 7199L, 7200L, 7380L)) {
            assertEquals(start.plusSeconds(offset), info(offset).lastFetch)
            assertEquals(start, info(offset).homeSince)
            assertEquals(start.plusSeconds(7200), info(offset).homeRefreshAfter)
        }
        assertNull(info(-1L).homeSince)
        status.put("homeRefreshAfter", start.plusSeconds(7199).toString())
        assertNull(info(120L).homeRefreshAfter)
    }

    @Test fun hotStoriesKeepTheServerOrderEvenWhenAYoungerStoryRanksLower() {
        val older = story("feed-1",1).put("publishedAt","2026-12-12T10:10:00Z")
        val newer = story("feed-2",2).put("publishedAt","2026-12-12T10:12:00Z")
        val rows = listOf(newer,older)
        val ids = rows.map {it.str("id")}
        for (row in rows) row.getJSONObject("ranking").put("version",3)
        assertEquals(listOf(older,newer),edition(rows,ids,true))
        assertEquals(rows,edition(rows,ids,false))
        for (row in rows) row.remove("ranking")
        assertEquals(listOf(older,newer),edition(rows,ids,true))
    }

    @Test fun searchAndCoverageLabelsNeedRealTrendCounts() {
        val article = story("feed-1",1)
        val stats = article.getJSONObject("ranking").put("recentSources",3)
        assertNull(article.trendLabel())
        stats.put("version",3)
        assertEquals("3 sources",article.trendLabel())
        stats.put("searchMarkets",1)
        assertEquals("Search · 1 market",article.trendLabel())
        stats.put("searchMarkets",4)
        assertEquals("Search · 4 markets",article.trendLabel())
        stats.put("recentSources",1)
        for (bad in listOf(-1,0,1.1,"5",JSONObject.NULL)) {
            stats.put("searchMarkets",bad)
            assertNull(article.trendLabel())
        }
        val now = java.time.Instant.now()
        val info = EditionInfo("live",true,now,now,null,now,now)
        assertEquals("Trending",info.header(listOf(article)))
        assertEquals("Cached",info.copy(online = false).header(listOf(article)))
        assertEquals("Delayed",info.copy(now = now.plusSeconds(1_000)).header(listOf(article)))
        assertEquals("Latest",info.header(emptyList()))
    }

    @Test fun newTopicsCanBeFoundByNameAndStoredOnADraft() {
        val added = mapOf("政治" to "Politics","金融" to "Finance","游戏" to "Gaming","加密币" to "Crypto",
            "娱乐" to "Entertainment", "动漫" to "Anime & Manga")
        assertEquals(16,topics.size)
        assertEquals(listOf("娱乐","动漫"),topics.keys.toList().takeLast(2))
        assertEquals("Culture",topics["文化"])
        assertEquals("Business",topics["财经"])
        for ((id,name) in added) {
            assertEquals(name,topics[id])
            val row = story("feed-1",1).put("topic",id)
            assertTrue(matches(row,name.lowercase()))
            assertTrue(matches(row,id))
            val draft = EditorialDraft(EditorText("Report","Details"),id)
            assertEquals(draft, runBlocking {
                draft.libraryDocument().toEditorialDraft { error("Unexpected photo request") }
            })
            assertEquals(id,draft.payload().getString("topic"))
            assertEquals(id,draft.libraryDocument()?.getString("topic"))
        }
    }
    @Test fun animeAndMangaCanBeFoundWithoutMatchingCultureGamingOrEntertainment() {
        val rows = listOf("动漫", "娱乐", "文化", "游戏").mapIndexed { i, category ->
            story("feed-$i", i).put("topic", category)
        }
        for (query in listOf("动漫", "ANIME", "manga", "Anime & Manga")) {
            assertEquals(rows.take(1), rows.filter { matches(it, query) })
        }
        assertEquals(rows.slice(1..1), rows.filter { matches(it, "entertainment") })
    }
    @Test fun attributionAndSearch(){
        val p=story("feed-1",1).put("platform","RedNote").put("handle","@city").put("topic","环境").put("region","亚洲")
        assertEquals("RedNote (Xiaohongshu) · @city",byline(p))
        assertTrue(matches(p,"CLIMATE") && matches(p,"asia") && matches(p,"Xiaohongshu"))
        assertTrue(from(p,"Social") && !from(p,"Publishers"))
        p.put("platform","Sina").put("source","Sina News")
        assertEquals("Sina News",byline(p))
        assertTrue(from(p,"Publishers") && !from(p,"Social"))
        p.put("author",JSONObject().put("id","author").put("name","Reporter"))
        assertTrue(matches(p,"Reporter") && from(p,"Creators") && !from(p,"Publishers"))
    }
    @Test fun secureEndpointsOnly(){
        assertNull(serviceURL("http://news.example.org"))
        assertNull(serviceURL("https://test.invalid/#fragment"))
        assertNull(serviceURL("https://user:pwd@news.example.com"))
        assertNull(serviceURL("https://user.example.org/test"))
        assertEquals("http://127.0.0.1:8790",serviceURL("http://127.0.0.1:8790/"))
        assertEquals("https://news.example.org",serviceURL("https://news.example.org/"))
    }
    @Test fun paragraphFormatting(){
        val draft=EditorText("  News  today  ", " a   test   .\r\n\r\n 据悉 ，书展 开幕 。")
        assertEquals(EditorText("News today","a test.\n据悉，书展 开幕。"),draft.formatted())
        assertEquals(listOf(300,1000,2000), StoryTemplate.entries.map {it.limit})
    }
}
