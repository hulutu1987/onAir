package com.fieldnews.reader

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class StoryTranslationTest {
    @Test fun sentencingRequestsPreserveDurationAndDoNotImplyAVerdict() = runBlocking {
        val terms = mapOf("Federal prosecutor" to "联邦检察官", "city mayor" to "市长", "Prosecutors" to "检方")
        assertEquals("联邦检察官要求对在押的市长判处18年监禁",
            HeadlineTranslation.translate("Federal prosecutor seeks 18 years for jailed city mayor") { terms.getValue(it) })
        assertEquals("检方要求判处最高20年9个月监禁……",
            HeadlineTranslation.translate("Prosecutors have demanded a prison sentence of up to 20 years and nine months for jailed…") { terms.getValue(it) })
        val verdict = "Court sentences former official to 18 years in prison"
        assertEquals(verdict, HeadlineTranslation.translate(verdict) { it })
    }

    @Test fun headlineAttributionsAndPrioritiesKeepTheirDirection() = runBlocking {
        val terms = mapOf("Ministry" to "内阁部门", "security" to "安全", "trade" to "贸易",
            "Japan" to "日本", "Britain" to "英国", "tariffs" to "关税", "ECB cuts interest rates" to "欧洲央行降息")
        assertEquals("在参议院表决后，共和党人表示，内阁部门“把安全置于贸易之上”……",
            HeadlineTranslation.translate("Ministry ‘puts security ahead of trade’, says Republican after Senate votes on…") { terms.getValue(it) })
        assertEquals("日本警告称，如果英国实施议会通过的关税，可能采取反制措施",
            HeadlineTranslation.translate("Japan warns of countermeasures if Britain implements tariffs approved by Parliament") { terms.getValue(it) })
        assertEquals("会议纪要显示，欧洲央行降息",
            HeadlineTranslation.translate("ECB cuts interest rates, minutes show") { terms.getValue(it) })
        val other = "A couple of minutes show how the camera works"
        assertEquals(other, HeadlineTranslation.translate(other) { it })
    }

    @Test fun ambiguousEnglishTermsNeedContextAndDoNotRewriteOtherSubjects() {
        for (line in listOf("House prices are falling", "White House votes against changes",
                "The Opera House passes an inspection", "The House of Lords voted",
                "Emergency tax rate cuts", "Oil and fuel stocks rally as investors buy shares",
                "The stock market is closed", "Fuel stocks surge after an emergency", "Fed up with delays")) {
            assertEquals(line, NewsTerminology.prepare(line))
        }
        assertEquals("房屋通过检查", NewsTerminology.refine("The house passed an inspection", "房屋通过检查"))
        assertEquals("燃料股票", NewsTerminology.refine("Fuel stocks rally", "燃料股票"))
        assertEquals("参议院投票", NewsTerminology.refine("Senate votes", "参议院投票"))
    }

    @Test fun disambiguatesLegislatureReservesAndCentralBankReports() {
        assertEquals("House of Representatives approves the bill", NewsTerminology.prepare("House approves the bill"))
        assertEquals("release of emergency fuel reserves", NewsTerminology.prepare("emergency fuel stock release"))
        assertEquals("Federal Reserve interest rate cut of 25 basis points",
            NewsTerminology.prepare("Fed rate cut of 25bps"))
        assertEquals("Sweden's central bank is considering raising interest rates, meeting minutes show",
            NewsTerminology.prepare("Riksbank eyes rate hike, minutes show"))
        assertEquals("央行的政策利率", NewsTerminology.refine("Central bank's policy rate", "央行的政策率"))
        assertEquals("众议院表决", NewsTerminology.refine("House of Representatives votes to", "众议院选票"))
        assertEquals("众议院选票", NewsTerminology.refine("House of Representatives ballots", "众议院选票"))
        assertEquals("出口管制", NewsTerminology.refine("export controls", "导出控制"))
        assertEquals("导出控制", NewsTerminology.refine("controls for exporting data", "导出控制"))
        assertEquals("燃料储备的投放", NewsTerminology.refine("release of fuel reserves", "燃料储备的释放"))
        assertEquals("芯片", NewsTerminology.refine("Export controls on chips", "筹码"))
        assertEquals("筹码", NewsTerminology.refine("Bargaining chips in a dispute over export controls", "筹码"))
        assertEquals("筹码", NewsTerminology.refine("Poker chips", "筹码"))
        assertEquals("国债收益率上涨25基点", NewsTerminology.refine("Treasury yields rise 25 basis points", "国库收益率上涨25基本点"))
        assertEquals("債券收益率", NewsTerminology.refine("Bond yields", "債券產量"))
    }

    @Test fun modelReceivesHintsForEnglishToChineseOnlyAndKeepsOriginalKeys() = runBlocking {
        val lines = listOf("House votes on a measure", "emergency fuel stock release")
        val hints = listOf("House of Representatives votes on a measure", "release of emergency fuel reserves")
        val rendered = listOf("房屋投票", "紧急燃料股票")
        val responses = mutableListOf<StoryTranslation>()
        translateSections(lines, emptyList(), "zh", true, { _, _ -> "en" },
            { _, line -> rendered[hints.indexOf(line)] }, { responses += it })
        assertEquals(lines.zip(listOf("众议院投票", "紧急燃料储备")).toMap(), responses.last().text)
        for ((source, target) in listOf("fr" to "zh", "en" to "de", "en" to "zh")) {
            translateSections(lines, emptyList(), target, false, { _, _ -> source },
                { _, line -> if (source != "en" || target != "zh") assertTrue(line in lines)
                    line
                }, { responses += it })
            assertTrue(responses.last().text.isEmpty())
        }
    }

    @Test fun sourceDetectionUsesScriptAndTrustedEditionWhenShortOrUncertain() {
        assertEquals("zh", storySource("AI 技术将改变世界", "und", 0f, true))
        assertEquals("zh", storySource("今日全球新闻", "zh-Hans", .99f, false))
        assertEquals("ja", storySource("東京でニュース", null, .0f, true))
        assertEquals("ko", storySource("서울 뉴스", null, .0f, true))
        assertEquals("en", storySource("Xbox outage", "und", 0f, true))
        assertEquals("es", storySource("Nuestra región", "es-ES", .98f, true))
        assertNull(storySource("Xbox", "und", 0f, false))
        assertNull(storySource("1234", "en", .98f, true))
    }

    @Test fun preservesMainAndExcerptBoundariesWithoutRetranslatingSameLanguage() = runBlocking {
        val samples = mutableListOf<Pair<String,Boolean>>()
        val results = mutableListOf<StoryTranslation>()
        val lead = "A report\n\nMore news"
        translateSections(listOf("News", lead), listOf("本地报道", "Rapport", "Rapport"), "zh", true,
            identify = { text, english ->
                samples += text to english
                when (text) { "本地报道" -> "zh"; "Rapport" -> "fr"; else -> "en" }
            },
            translate = { code, line -> "$code/$line" }, update = { results += it })
        assertEquals(listOf("News\n$lead" to true, "本地报道" to false, "Rapport" to false), samples)
        assertEquals(mapOf("News" to "en/News", lead to "en/A report\n\nen/More news",
            "Rapport" to "fr/Rapport"), results.last().text)
        assertTrue(results.first().loading)
        assertFalse(results.last().loading || results.last().retry)
    }

    @Test fun replacementReportsUseAnIndependentLanguageSampleAndKeepParagraphs() = runBlocking {
        val samples = mutableListOf<Pair<String, Boolean>>()
        val results = mutableListOf<StoryTranslation>()
        val article = listOf("同一事件的另一篇报道", "第一段。", "第二段。")
        translateSections(listOf("Headline"), listOf("Rapport", article[1]), "zh", true,
            identify = { text, english ->
                samples += text to english
                when (text) { "Headline" -> "en"; "Rapport" -> "fr"; else -> "zh" }
            },
            translate = { code, line -> "$code/$line" }, update = { results += it }, alternate = article)
        assertEquals(listOf("Headline" to true, article.joinToString("\n") to false, "Rapport" to false), samples)
        assertEquals(mapOf("Headline" to "en/Headline", "Rapport" to "fr/Rapport"), results.last().text)
        assertFalse(results.last().loading || results.last().retry)
    }

    @Test fun failureKeepsCompletedTranslationAndRetryStartsClean() = runBlocking {
        val results = mutableListOf<StoryTranslation>()
        suspend fun run(retry: Boolean) {
            translateSections(listOf("Headline"), listOf("Other"), "zh", false, { _, _ -> "en" },
                { _, line -> if (!retry && line == "Other") error("Unavailable") else "Translated $line" },
                { results += it })
        }
        run(false)
        assertTrue(results.last().retry)
        assertEquals("Translated Headline", results.last().text["Headline"])
        assertNull(results.last().text["Other"])
        run(true)
        assertFalse(results.last().retry)
        assertEquals("Translated Other", results.last().text["Other"])
    }

    @Test fun showingTheOriginalRestoresAllParagraphsDuringPartialTranslation() {
        val source = listOf("The rate was -3.5%.", "Second paragraph.", "The rate was -3.5%.", "Last paragraph.")
        val progress = StoryTranslation(text = mapOf(source[0] to "变化率为 -3.5%。", source[1] to " "), loading = true)
        assertEquals(listOf("变化率为 -3.5%。", source[1], "变化率为 -3.5%。", source.last()),
            source.map { progress.display(it, original = false) })
        assertEquals(source, source.map { progress.display(it, original = true) })
    }

    @Test fun originalDoesNotGetASpuriousTranslationLabel() = runBlocking {
        var state = StoryTranslation()
        translateSections(listOf("新闻"), listOf("Unknown"), "zh", false,
            { text, _ -> if (text == "新闻") "zh" else null }, { _, _ -> error("Unexpected") }, { state = it })
        assertTrue(state.text.isEmpty() && state.unsupported)
        assertFalse(state.loading || state.retry)
    }

    @Test(expected = CancellationException::class)
    fun leavingStoryCancelsWorkWithoutPublishingAnOldResult() {
        runBlocking {
            translateSections(listOf("First"), emptyList(), "zh", true, { _, _ -> "en" },
                { _, _ -> throw CancellationException() }, { fail("Stale progress") })
        }
    }
}
