package com.fieldnews.reader

import java.io.File
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PublisherArticleTest {
    private val directory = JSONObject(File("src/main/assets/OnAirSources.json").readText())
    private val link = "https://www.bbc.com/news/articles/sample"
    private fun sample(url: String = link, source: String = "BBC News") =
        JSONObject().put("url", url).put("source", source).put("title", "Headline")
            .put("publishedAt", "2026-12-22T00:01:00Z")
            .put("id", "feed-" + url.keyDigest().take(24))
            .put("review", JSONObject().put("safety", "passed").put("sourceStatus", "matched"))
    private fun plan(story: JSONObject) = PublisherArticle.from(story, directory, Instant.parse("2026-12-22T12:30:00Z"))

    @Test fun sportRedirectMustPreserveThePublishedArticleAndQuery() {
        val uk = "https://www.bbc.co.uk/sport/football/articles/sample"
        val en = "https://www.bbc.com/sport/football/articles/sample"
        val page = checkNotNull(plan(sample(uk, "BBC Sport")))
        assertEquals(uk, page.url.toString())
        assertEquals(en, page.approved(en)?.toString())
        assertEquals(en, PublisherReader.request(page, en.toHttpUrl()).url.toString())
        for (other in listOf(en + "2", en + "?lang=en", en + "#next",
            en.replace("www.", "foo."), en.replace("https:", "http:"), en.replace(".com/", ".com.example/"))) {
            assertNull(page.approved(other))
        }
        val query = checkNotNull(plan(sample(uk + "?edition=2", "BBC Sport")))
        assertEquals(en + "?edition=2", query.approved(en + "?edition=2")?.toString())
        assertNull(query.approved(en))
        assertNull(plan(sample(en, "BBC Sport")))
        assertNull(page.copy(source = "Unrelated").approved(en))
        assertNull(page.copy(url = uk.replace("sport/", "news/").toHttpUrl()).approved(en.replace("sport/", "news/")))
    }

    @Test fun sportNetworkRetryOnlyAppliesToAnInitialConnectionFailure() {
        val uk = "https://www.bbc.co.uk/sport/football/articles/sample?edition=2"
        val en = uk.replace("bbc.co.uk", "bbc.com").toHttpUrl()
        val page = checkNotNull(plan(sample(uk, "BBC Sport")))
        for (error in listOf(java.net.UnknownHostException(), java.net.ConnectException(),
            java.net.SocketTimeoutException(), javax.net.ssl.SSLHandshakeException("TLS"))) {
            assertEquals(en, PublisherReader.networkRetry(page, 0, error))
            assertNull(PublisherReader.networkRetry(page, 1, error))
            assertNull(PublisherReader.networkRetry(checkNotNull(plan(sample())), 0, error))
            assertNull(PublisherReader.networkRetry(page.copy(source = "Other"), 0, error))
            assertNull(PublisherReader.networkRetry(page.copy(hosts = emptySet()), 0, error))
            assertNull(PublisherReader.networkRetry(page.copy(url = en), 0, error))
            assertNull(PublisherReader.networkRetry(page.copy(url = uk.replace("sport/", "news/").toHttpUrl()), 0, error))
        }
        assertNull(PublisherReader.networkRetry(page, 0, java.io.IOException("other")))
        assertNull(PublisherReader.networkRetry(page, 0, java.net.ProtocolException()))
        assertEquals(uk, page.url.toString())
    }

    private fun alternate() = JSONObject().put("source", "Sina News")
        .put("title", "同一事件的另一篇报道")
        .put("url", "https://news.sina.com.cn/c/2026-12-22/doc-abc.shtml")
        .put("publishedAt", "2026-12-22T00:03:00Z")
    private fun second() = alternate().put("source", "CNA").put("title", "Report")
        .put("url", "https://www.channelnewsasia.com/world/abc")
    private fun withReports(vararg refs: JSONObject) = sample().put("readingSources", JSONArray(refs.toList()))

    @Test fun approvedSportsFeedsAreExactAlternatesWithABoundedWindow() {
        val bbc = "https://www.bbc.co.uk/sport/football/articles/sample"
        val examples = mapOf(
            "The Guardian" to "https://www.theguardian.com/football/2026/dec/21/match-report",
            "ESPN" to "https://www.espn.com/nfl/story/_/id/1234567/playoffs",
            "The Independent" to "https://www.independent.co.uk/sport/football/results-b1234567.html"
        )
        for ((publisher, url) in examples) {
            val extra = alternate().put("source", publisher).put("url", url)
                .put("publishedAt", "2026-12-21T00:01:00Z")
            val row = sample(bbc, "BBC Sport").put("readingSources", JSONArray().put(extra))
            val accepted = checkNotNull(plan(row)).alternatives.single()
            assertEquals(url, accepted.url.toString())
            assertTrue(accepted.requireFull)
            assertEquals(url, accepted.approved(url)?.toString())
            assertNull(accepted.approved(url + "?next=item"))
            assertNull(accepted.approved(url + "-other"))
            assertNull(plan(sample(url, publisher)))
            assertTrue(checkNotNull(plan(withReports(extra))).alternatives.isEmpty())
            extra.put("publishedAt", "2026-12-21T00:00:59Z")
            assertTrue(checkNotNull(plan(row)).alternatives.isEmpty())
            extra.put("publishedAt", "2026-12-21T12:01:00Z")
            assertEquals(publisher, checkNotNull(plan(withReports(extra))).alternatives.single().source)
            val hidden = "feed-" + url.keyDigest().take(24)
            val checked = PublisherArticle.from(row, directory, Instant.parse("2026-12-22T12:30:00Z"), setOf(hidden))
            assertTrue(checkNotNull(checked).alternatives.isEmpty())
            for (bad in listOf(url + "?a=1", url + "#section", url.replace("www.", "other."), url + "/",
                url.replace("https://", "http://"), url.replace("match-report", "odds-report")
                    .replace("playoffs", "bets").replace("results", "fantasy"))) {
                extra.put("url", bad)
                assertTrue(bad, checkNotNull(plan(row)).alternatives.isEmpty())
            }
        }
        val news = alternate().put("publishedAt", "2026-12-21T01:00:00Z")
        assertTrue(checkNotNull(plan(sample(bbc, "BBC Sport")
            .put("readingSources", JSONArray().put(news)))).alternatives.isEmpty())
    }

    @Test fun onlyVerifiedSportsLinksCanUseTheGuardianAsAnAlternate() {
        val good = "https://www.theguardian.com/sport/2026/dec/21/example-report"
        val extra = alternate().put("source", "The Guardian").put("url", good)
        assertTrue(checkNotNull(plan(sample().put("related", JSONArray().put(extra)))).alternatives.isEmpty())
        val primary = checkNotNull(plan(withReports(extra)))
        assertEquals(good, primary.alternatives.single().url.toString())
        for (bad in listOf(good.replace("sport", "news"), good.replace("dec", "abc"),
            good.replace("/21/", "/32/"), good.replace("2026", "202"), good + ".html")) {
            assertTrue(checkNotNull(plan(withReports(extra.put("url", bad)))).alternatives.isEmpty())
        }
    }

    @Test fun readingSourcesRequireCollectorMetadataAndSeparatePublishers() {
        val row = sample().put("related", JSONArray().put(alternate()))
            .put("imageSourceURL", alternate().getString("url"))
        assertTrue(checkNotNull(plan(row)).alternatives.isEmpty())
        assertNull(plan(withReports(alternate()).put("kind", "repost")))
        assertNull(plan(withReports(alternate()).put("submittedBy", "someone")))
        assertNull(plan(withReports(alternate()).put("format", "long")))
        assertNull(plan(withReports(alternate()).put("url", "https://invalid.invalid/abc")))
        assertNull(plan(withReports(alternate()).put("correction", JSONObject().put("verdict", "no"))))
        for (bad in listOf(
            alternate().put("source", "Unknown"), alternate().put("source", "CNA"),
            alternate().put("source", "AP").put("url", "https://apnews.com/article/report"),
            alternate().put("source", "BBC Sport").put("url", "https://www.bbc.co.uk/sport/report"),
            alternate().put("url", "https://news.sina.com.cn.evil.invalid/report"),
            alternate().put("url", "https://users.news.sina.com.cn/report"),
            alternate().put("url", "https://news.sina.com.cn/article?next=other"),
            alternate().put("url", "https://news.sina.com.cn/a/%2Fusers"),
            alternate().put("url", "https://news.sina.com.cn/proxy/target"),
            alternate().put("url", "https://news.sina.com.cn/story#fragment"),
            alternate().put("url", "https://news.sina.com.cn/profile/test"),
            alternate().put("url", "http://news.sina.com.cn/c/test"),
            alternate().put("title", " "), alternate().put("title", "<b>Bad</b>"),
            alternate().put("title", true), alternate().put("title", "a".repeat(181)),
            alternate().put("handle", "@user"), alternate().put("original", true),
            alternate().put("publishedAt", "2026-12-22T12:01:01Z"), alternate().put("publishedAt", "bad"),
            alternate().put("byline", "Someone"), alternate().put("fullText", JSONObject())
        )) {
            assertTrue(bad.toString(), checkNotNull(plan(withReports(bad))).alternatives.isEmpty())
        }
        val future = withReports(alternate().put("publishedAt", "2026-12-22T12:31:00Z"))
            .put("publishedAt", "2026-12-22T12:28:00Z")
        assertTrue(checkNotNull(plan(future)).alternatives.isEmpty())
        val duplicate = withReports(alternate(), alternate().put("url", "https://news.sina.com.cn/other"))
        assertEquals(1, checkNotNull(plan(duplicate)).alternatives.size)
        assertTrue(checkNotNull(plan(withReports(alternate(), second(), alternate()))).alternatives.isEmpty())
        val report = checkNotNull(plan(withReports(alternate()))).alternatives.single()
        assertTrue(report.alternatives.isEmpty())
        assertNull(report.supplied)
        assertNull(report.approved(link))
        assertEquals(report.url, PublisherReader.request(report, report.url).url)
    }

    @Test fun reportedStoriesCannotReappearAsAnAlternateThroughTheReadOnlyEdition() {
        val row = withReports(alternate(), second())
        val at = Instant.parse("2026-12-22T12:30:00Z")
        val reported = "feed-" + alternate().str("url").keyDigest().take(24)
        assertNull(PublisherArticle.from(row, directory, at, setOf(row.str("id"))))
        val plan = checkNotNull(PublisherArticle.from(row, directory, at, setOf(reported)))
        assertEquals(listOf("CNA"), plan.alternatives.map { it.source })
    }

    @Test fun primaryAndLicensedBodiesNeverContactOtherNewsrooms() = runBlocking {
        val row = checkNotNull(plan(withReports(alternate(), second())))
        val article = ArticleText(english.toList(), "Reporter")
        val calls = mutableListOf<String>()
        val result = PublisherReader.resolve(row) { calls.add(it.source); ArticleRead.Ready(article) }
        assertEquals(listOf("BBC News"), calls)
        assertEquals(ArticleRead.Ready(article), result)
        assertEquals(result, PublisherReader.resolve(row.copy(supplied = article)) { error("Unexpected HTTP") })
    }

    private val english = Array(3) { "Paragraph $it. " + "The first visitors arrived in the morning. ".repeat(5) }
    private val chinese = Array(3) { "第${it+1}段。" + "城市博物馆的开放时间已经确定。".repeat(5) }

    @Test fun newTeasersFailHomeAndBackupChecksEvenAfterSuccessfulServerPreflight() {
        val home = sample().put("ranking", JSONObject().put("home", true))
        val ranked = sample().put("englishRank", 5)
        val fallback = checkNotNull(plan(withReports(alternate())))
        val homeWithAlternate = withReports(alternate()).put("ranking", JSONObject().put("home", true))
        for (report in listOf(checkNotNull(plan(home)), checkNotNull(plan(ranked)),
            checkNotNull(plan(homeWithAlternate)), fallback.alternatives.single())) {
            assertEquals(ArticleRead.Unavailable, report.decoded(returned("ok", "One.", "Two.", "Three.")))
            assertEquals(ArticleRead.Unavailable, report.decoded(returned("ok", english[0], english[1], english[0])))
            assertTrue(report.decoded(returned("ok", *english)) is ArticleRead.Ready)
            assertTrue(report.decoded(returned("ok", *chinese)) is ArticleRead.Ready)
        }
    }

    @Test fun initiallyReadableShortArticleSurvivesFailedAlternatesButNotAtTheExpenseOfALongerReport() = runBlocking {
        val primary = checkNotNull(plan(withReports(alternate(), second())))
        val shorter = returned("ok", english[0], english[1])
        val longer = returned("ok", *english)
        val original = primary.decoded(shorter) as ArticleRead.Ready
        assertEquals(plan(sample())?.decoded(shorter), original)
        assertEquals(ArticleRead.Unavailable, primary.alternatives.first().decoded(shorter))
        val calls = mutableListOf<String>()
        val recovered = PublisherReader.resolve(primary) { report ->
            calls += report.source
            if (report == primary) original else ArticleRead.Restricted
        }
        assertEquals(listOf("BBC News", "Sina News", "CNA"), calls)
        assertEquals(original, recovered)
        assertNull((recovered as ArticleRead.Ready).alternate)
        val winner = PublisherReader.resolve(primary) { report ->
            report.decoded(if (report == primary.alternatives.last()) longer else shorter)
        } as ArticleRead.Ready
        assertEquals("CNA", winner.alternate?.source)
        assertEquals(3, winner.article.paragraphs.size)
        assertEquals(ArticleRead.Unavailable, PublisherReader.resolve(primary) { ArticleRead.Unavailable })
    }

    @Test fun unNewsFeedAliasIsExactAndBothFormsHonorHiddenReports() {
        for (language in listOf("en", "zh")) {
            val raw = "https://news.un.org/feed/view/$language/story/2026/12/1169074"
            val normal = raw.replace("/feed/view/", "/")
            val item = sample(raw, "UN News")
            val primary = checkNotNull(plan(item))
            assertEquals(normal, primary.url.toString())
            assertEquals(raw, item.str("url"))
            assertNull(primary.approved(raw))
            val ref = second().put("source", "UN News").put("url", normal)
            val story = withReports(ref)
            assertEquals(normal, plan(story)?.alternatives?.single()?.url.toString())
            for (link in listOf(normal, raw)) {
                val hidden = setOf("feed-" + link.keyDigest().take(24))
                assertNull(PublisherArticle.from(item, directory, hidden = hidden))
                assertTrue(checkNotNull(PublisherArticle.from(story, directory, hidden = hidden)).alternatives.isEmpty())
            }
            for (bad in listOf(raw + "?next=evil", raw + "#other", raw + "/api",
                raw.replace("/12/", "/13/"), raw.replace("/view/", "/profile/"),
                raw.replace("/story/", "/users/"), raw.replace("news.un.org", "news.un.org.example.com"),
                raw.replace("1169074", "abc"), raw.replace("/$language/", "/xx/")))
                assertNull(bad, plan(sample(bad, "UN News")))
        }
        assertNull(plan(sample("https://www.bbc.com/feed/view/en/story/2026/12/1169074")))
    }

    @Test fun crunchyrollAliasesAreCanonicalizedOnlyOnSpecificNewsPaths() {
        val raw = "https://crunchyroll.com/news/latest/2026/12/26/new-episode"
        val canonical = raw.replace("https://", "https://www.")
        val main = sample(raw, "Crunchyroll News")
        val alternate = second().put("source", "Crunchyroll News").put("url", canonical)
        assertEquals(canonical, plan(main)?.url.toString())
        assertEquals(canonical, plan(withReports(alternate))?.alternatives?.single()?.url.toString())
        for (alias in listOf(raw, canonical)) {
            val hidden = setOf("feed-" + alias.keyDigest().take(24))
            assertNull(PublisherArticle.from(main, directory, hidden = hidden))
            assertTrue(checkNotNull(PublisherArticle.from(withReports(alternate), directory, hidden = hidden))
                .alternatives.isEmpty())
        }
        val other = raw.replace("/news/", "/other/")
        assertEquals(other, plan(sample(other, "Crunchyroll News"))?.url.toString())
        assertNull(plan(sample(raw + "?redirect=abc", "Crunchyroll News")))
        assertNull(plan(sample(raw.replace("crunchyroll.com", "crunchyroll.com.example.com"), "Crunchyroll News")))
    }

    @Test fun htmlCharsetUsesEncodingDeclarationWithoutOverridingHeaderOrByteOrderMark() {
        val html = "text/html".toMediaType()
        val text = "<meta http-equiv='Content-Type' content='text/html; charset=GB2312'><p>校对财经新闻，保留数字 12。</p>"
        val bytes = text.toByteArray(charset("GB18030"))
        assertEquals(text, PublisherReader.decodeHTML(bytes.toResponseBody(html)))
        val big5 = "<meta charset=\"Big5\"><p>新聞報導，金融市場。</p>"
        assertEquals(big5, PublisherReader.decodeHTML(big5.toByteArray(charset("Big5")).toResponseBody(html)))
        assertEquals(text, PublisherReader.decodeHTML(text.toByteArray().toResponseBody("text/html; charset=UTF-8".toMediaType())))
        assertEquals(text, PublisherReader.decodeHTML(("\uFEFF" + text).toByteArray().toResponseBody(html)))
        val plain = "<html><p>Brève mise à jour.</p></html>"
        assertEquals(plain, PublisherReader.decodeHTML(plain.toByteArray().toResponseBody(html)))
        val malformed = returned("ok", "Bad\uFFFDencoding.")
        assertEquals(ArticleRead.Unavailable, checkNotNull(plan(sample())).decoded(malformed))
    }

    @Test fun missingOrRestrictedPrimaryUsesFirstSuccessfulReportWithItsOwnCredits() = runBlocking {
        val story = withReports(alternate(), second())
        val original = story.toString()
        val row = checkNotNull(plan(story))
        for (status in listOf(ArticleRead.Unavailable, ArticleRead.Restricted)) {
            for (winner in row.alternatives) {
                val calls = mutableListOf<String>()
                val result = PublisherReader.resolve(row) {
                    calls += it.source
                    if (it == winner) it.decoded(returned("ok", *english)) else status
                } as ArticleRead.Ready
                assertEquals((listOf(row) + row.alternatives).take(calls.size).map { it.source }, calls)
                assertEquals(winner, result.alternate)
                assertEquals("Reporter · " + winner.source, result.article.credit(result.alternate!!.source))
                assertEquals(winner.url, result.alternate!!.url)
                assertEquals(winner.publishedAt, result.alternate!!.publishedAt)
                assertTrue(result.article.license.isEmpty())
            }
            assertEquals(status, PublisherReader.resolve(row) {
                if (it == row) status else ArticleRead.Unavailable
            })
        }
        assertEquals(original, story.toString())
    }

    @Test fun leavingStoryNeverContinuesToAlternatePublisher() {
        val row = checkNotNull(plan(withReports(alternate(), second())))
        val calls = mutableListOf<String>()
        assertThrows(CancellationException::class.java) {
            runBlocking {
                PublisherReader.resolve(row) { calls += it.source; throw CancellationException() }
            }
        }
        assertEquals(listOf(row.source), calls)
    }

    @Test fun onlyVerifiedEditorialRecordsAreRead() {
        assertEquals(link, plan(sample())?.url.toString())
        assertEquals(link, plan(sample().put("kind", "media"))?.url.toString())
        assertNull(plan(sample().put("kind", "repost")))
        assertNotNull(plan(sample("https://news.sina.com.cn/c/2026-12-22/item.html", "Sina News").put("platform", "Sina")))
        for (key in listOf("author", "owner", "submittedBy", "forwardedBy", "originalID", "linkShared", "kind", "userID"))
            assertNull(plan(sample().put(key, "user")))
        for (source in listOf("Unverified", "BBC Sport", "Reuters", ""))
            assertNull(plan(sample(source = source)))
        for (platform in listOf("Sina", "TikTok", "Bluesky", "X"))
            assertNull(plan(sample().put("platform", platform)))
        for ((field, value) in listOf("safety" to "uncertain", "sourceStatus" to "unverified", "status" to "flagged"))
            assertNull(plan(sample().apply { getJSONObject("review").put(field, value) }))
        assertNull(plan(sample().put("id", "feed-" + "e".repeat(24))))
        assertNull(plan(sample().put("id", "post-test")))
        assertNull(plan(sample().put("correction", JSONObject().put("verdict", "no"))))
    }

    @Test fun allHopsStayOnReviewedHttpsPublisherAndNoCredentialsGoOut() {
        val source = checkNotNull(plan(sample()))
        for (url in listOf("http://www.bbc.com/path", "https://user@www.bbc.com/path",
            "https://www.bbc.com:8443/path", "https://www.bbc.com.example.org/path",
            "https://maliciousbbc.com/path", "https://www.bbc.com./path",
            "https://www.bbc.com/profile/person", "https://www.bbc.com/users/name",
            "https://www.bbc.com/", "https://127.0.0.1/path", "file:///local", "javascript:void(0)")) {
            assertNull(plan(sample(url)))
            assertNull(source.approved(url))
        }
        val next = checkNotNull(source.approved("https://www.bbc.co.uk/news/other"))
        val request = PublisherReader.request(source, next)
        assertEquals(setOf("Accept", "User-Agent", "Cache-Control"), request.headers.names())
        assertEquals("no-store", request.header("Cache-Control"))
        assertEquals("text/html,application/xhtml+xml", request.header("Accept"))
        assertEquals("onAir/1.0 (article reader)", request.header("User-Agent"))
        assertThrows(IllegalArgumentException::class.java) {
            PublisherReader.request(source, "https://www.nasa.gov/news-release/other/".toHttpUrl())
        }
    }

    @Test fun restrictionsHonorAgentScopeWithoutLosingUniversalRules() {
        for (header in listOf("nosnippet", "NOARCHIVE", "notranslate", "onAir: notranslate", "none", "noindex, follow", "max-snippet:0",
            "*: noarchive", "onAir: nosnippet", "bingbot: index, onair: noai", "noarchive, bingbot: follow",
            "bingbot: noarchive, *: max-snippet: 0", "all: noindex", "onair-reader: noarchive", "onair/1.0: noarchive",
            "bingbot/2: noindex, *: noarchive"))
            assertTrue(PublisherReader.restricted(header))
        for (header in listOf("bingbot: noarchive", "bingbot: noarchive, noindex", "bingbot/2: noarchive", "other: none",
            "all, follow", "max-snippet: 50", "index, bingbot: noarchive, onair: follow"))
            assertFalse(PublisherReader.restricted(header))
    }

    @Test fun socialPostsUseOnlySameOutletOriginalAndKeepSocialUrlIntact() {
        for ((source, actor) in mapOf("AP" to "apnews.com", "Reuters" to "reuters.com", "The Guardian" to "theguardian.com")) {
            val post = "https://bsky.app/profile/$actor/post/abc"
            val article = "https://www.$actor/news/item"
            val row = sample(post, source).put("platform", "Bluesky").put("handle", "@$actor")
            assertNull(plan(row))
            val original = JSONObject().put("url", article).put("source", source)
            row.put("related", JSONArray().put(original))
            assertNull(plan(row))
            original.put("original", true)
            assertEquals(article, plan(row)?.url.toString())
            assertEquals(post, row.str("url"))
            original.put("source", "Unrelated")
            assertNull(plan(row))
            original.put("source", source).put("url", "https://external.invalid/item")
            assertNull(plan(row))
        }
    }

    @Test fun onlyKnownLicensePairsEnableSuppliedText() {
        val nasa = sample("https://www.nasa.gov/news-release/test/", "NASA")
        val supplied = JSONObject().put("paragraphs", JSONArray().put("First paragraph.").put("Second paragraph."))
            .put("byline", "NASA").put("license", "NASA Media Usage Guidelines")
            .put("licenseURL", "https://www.nasa.gov/nasa-brand-center/images-and-media/")
        nasa.put("fullText", supplied)
        assertEquals(2, plan(nasa)?.supplied?.paragraphs?.size)
        assertEquals("NASA", plan(nasa)?.supplied?.byline)
        assertNull(plan(sample().put("fullText", supplied))?.supplied)
        supplied.put("licenseURL", "https://www.nasa.gov/another/")
        assertNull(plan(nasa)?.supplied)
        supplied.put("licenseURL", "https://www.nasa.gov/nasa-brand-center/images-and-media/").put("license","unknown")
        assertNull(plan(nasa)?.supplied)
        supplied.put("license", "NASA Media Usage Guidelines").put("byline", "")
        assertNull(plan(nasa)?.supplied)
    }

    private fun returned(status: String, vararg lines: String) = JSONObject.quote(
        JSONObject().put("status", status).put("paragraphs", JSONArray(lines.toList())).put("byline", "Reporter")
            .put("licenseURL", "https://malicious.invalid/").toString())

    @Test fun publisherAppearsOnlyOnceInCredit() {
        val source = "Agência Brasil"
        val credit = "Editor da Agência Brasil"
        val article = ArticleText(listOf("Paragraph."), credit)
        assertEquals(credit, article.credit(source))
        assertEquals("Reporter · BBC News", article.copy(byline = "Reporter").credit("BBC News"))
        assertEquals(source, article.copy(byline = "").credit(source))
    }

    @Test fun readerRecognizesAccessRestrictionsAndRejectsBadBodies() {
        val source = checkNotNull(plan(sample()))
        assertEquals(ArticleRead.Restricted, source.decoded(returned("restricted", "private")))
        for (bad in listOf(null, "null", "{}", returned("other", "private"), returned("unavailable"),
            returned("ok", "a".repeat(9001)), returned("ok", "<script>text</script>"), returned("ok", "Headline")))
            assertEquals(ArticleRead.Unavailable, source.decoded(bad))
    }

    @Test fun liveLocalAndCloudEditionsResolveTheSameVerifiedFullArticle() {
        val row = sample("https://www.nasa.gov/news-release/test/", "NASA")
            .put("fullText", JSONObject().put("paragraphs", JSONArray(english.map { it.trim() }))
                .put("byline", "NASA").put("license", "NASA Media Usage Guidelines")
                .put("licenseURL", "https://www.nasa.gov/nasa-brand-center/images-and-media/"))
        val local = JSONObject(row.toString()).put("kind", "media")
        for (field in listOf("author", "submittedBy", "originalID", "forwardedBy", "platform", "handle", "format"))
            local.put(field, JSONObject.NULL)
        val time = "2026-12-22T12:30:00Z"
        for (item in listOf(row, local)) {
            val feed = JSONObject().put("editionOrigin", "live").put("updatedAt", time)
                .put("editionStatus", JSONObject().put("lastSuccessAt", time))
                .put("stories", JSONArray().put(item))
            val story = feed.readerStories().single()
            assertEquals(english.map { it.trim() }, plan(story)?.supplied?.paragraphs)
            assertNull(PublisherArticle.from(story, directory, hidden = setOf(story.str("id"))))
            assertNull(plan(story.put("kind", "repost")))
        }
    }

    @Test fun repeatedQuotesAndFinancialSymbolsRemainInTheirOriginalPositions() {
        val row = checkNotNull(plan(sample()))
        val lines = listOf("Earnings changed by +3.5%.", "Earnings changed by -3.5%.",
            "Earnings changed by +35%.", "Headline", "Reporter", "Earnings changed by +3.5%.")
        val ready = row.decoded(returned("ok", "Headline", "BBC News", "Reporter", *lines.toTypedArray()))
            as ArticleRead.Ready
        assertEquals(lines, ready.article.paragraphs)
        assertFalse(ready.article.repeatsLead("Earnings changed by -35%."))
        assertFalse(ready.article.repeatsLead("Earnings changed by 3.5%."))
        assertTrue(ready.article.repeatsLead("EARNINGS changed   by +3.5%. Earnings…"))
        assertFalse(ready.article.repeatsLead("Earnings changed by -3..."))
    }

    @Test fun localParagraphsNeverModifyStoriesAndRepeatLeadIsSuppressed() {
        val row = sample()
        val original = row.toString()
        val opening = "A single introduction to the event and its significance."
        val source = checkNotNull(plan(row))
        val response = source.decoded(returned("ok", "Headline", "Reporter", opening, opening, "Second paragraph."))
        val text = (response as ArticleRead.Ready).article
        assertEquals(listOf(opening, "Second paragraph."), text.paragraphs)
        assertTrue(text.repeatsLead(opening))
        assertTrue(text.repeatsLead("A single introduction to the event…"))
        assertFalse(text.repeatsLead("An unrelated introductory note."))
        assertEquals("Reporter", text.byline)
        assertEquals("", text.licenseURL)
        assertEquals(original, row.toString())
    }
}
