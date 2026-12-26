package com.fieldnews.reader

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ParagraphToolsTest {
    private val text = EditorText("Headline  unchanged", "  2026. Data\r\n\r\n• 国内\u2028> Brazil\n3. €2.50\n-12°C")
    // Host unit tests supply a grapheme counter in place of Android ICU.
    private val count: (String) -> Int = { Regex("""\X""").findAll(it).count() }

    @Test fun listToolsAreIdempotentAndRetainYearsDecimalsAndNegativeValues() {
        val numbered = ParagraphTool.Numbering.apply(text)
        assertEquals("1. 2026. Data\n2. 国内\n3. Brazil\n4. €2.50\n5. -12°C", numbered.body)
        assertEquals(numbered, ParagraphTool.Numbering.apply(numbered))
        val bullets = ParagraphTool.Bullets.apply(numbered)
        assertEquals("• 2026. Data\n• 国内\n• Brazil\n• €2.50\n• -12°C", bullets.body)
        assertEquals(bullets, ParagraphTool.Bullets.apply(bullets))
        val quoted = ParagraphTool.Quote.apply(bullets)
        assertEquals("> 2026. Data\n> 国内\n> Brazil\n> €2.50\n> -12°C", quoted.body)
        val plain = ParagraphTool.Remove.apply(quoted)
        assertEquals("2026. Data\n国内\nBrazil\n€2.50\n-12°C", plain.body)
        assertEquals(text.title, plain.title)
    }

    @Test fun longParagraphsSplitOnlyAfterSentencesAndClosingQuotes() {
        val line = "中".repeat(120) + "。”下一段。"
        assertEquals(line.replace("”", "”\n"), ParagraphTool.Split.apply(text.copy(body = line)).body)
        val start = "Long text ".repeat(12) + "Dr. Lee visited https://example.org/a?b=2.5"
        val english = text.copy(body = "$start today. New paragraph.")
        val split = ParagraphTool.Split.apply(english)
        assertEquals("$start today.\nNew paragraph.", split.body)
        assertEquals(split, ParagraphTool.Split.apply(split))
        val unbroken = text.copy(body = "A".repeat(300))
        assertEquals(unbroken, ParagraphTool.Split.apply(unbroken))
    }

    @Test fun cleanupOnlyAffectsTheBodyAndOverflowIsNeverTruncated() {
        val original = text.copy(body = "  Test   .\r\n\r\n  你好 ，世界 ！")
        assertEquals(original.copy(body = "Test.\n你好，世界！"), ParagraphTool.Clean.apply(original))
        for (format in StoryTemplate.entries) {
            val before = text.copy(body = "测".repeat(format.limit - 1) + "👩‍🚀")
            assertTrue(before.fits(format, count))
            val after = ParagraphTool.Bullets.apply(before)
            assertFalse(after.fits(format, count))
            assertEquals("• " + before.body, after.body)
        }
    }

    @Test fun modelRequestsRequireConsentAndHaveExactlyFourFields() {
        for (format in StoryTemplate.entries) {
            val request = GemmaEdit(text, format)
            assertTrue(runCatching { request.payload(false, count) }.isFailure)
            val data = request.payload(true, count)
            assertEquals(setOf("title","body","format","consent"), data.keys().asSequence().toSet())
            assertTrue(data.getBoolean("consent"))
            assertEquals(format.code, data.getString("format"))
            assertEquals(text.body, data.getString("body"))
            assertEquals(text, request.suggestion(JSONObject().put("title", text.title).put("body", text.body), count))
        }
    }

    @Test fun combinedUtf8LimitAppliesToRequestsAndSuggestionsSeparatelyFromCharacterLimits() {
        val exact = EditorText("Headline", "👩‍🚀".repeat(872))
        val over = exact.copy(title = exact.title + "!")
        assertEquals(9_600, exact.gemmaBytes())
        assertEquals(9_601, over.gemmaBytes())
        val request = GemmaEdit(exact, StoryTemplate.Feature)
        assertTrue(exact.canSuggest(request.format, count))
        assertTrue(over.fits(request.format, count))
        assertFalse(over.canSuggest(request.format, count))
        request.payload(true, count)
        assertTrue(runCatching { request.copy(text = over).payload(true, count) }.isFailure)
        val response = JSONObject().put("title", exact.title).put("body", exact.body)
        assertEquals(exact, request.suggestion(response, count))
        assertTrue(runCatching { request.suggestion(response.put("title", over.title), count) }.isFailure)
    }

    @Test fun invalidSuggestionsAndOversizedInputsFailClosed() {
        val request = GemmaEdit(text, StoryTemplate.Brief)
        val sample = JSONObject().put("title", "News").put("body", "News today")
        assertEquals(EditorText("News", "News today"), request.suggestion(sample, count))
        for ((key, value) in listOf("body" to " ", "title" to "line\nbreak", "title" to "x".repeat(121),
            "body" to "x".repeat(301), "body" to "x\u202Ey", "title" to JSONObject.NULL, "body" to 100)) {
            val invalid = JSONObject(sample.toString()).put(key, value)
            assertTrue(runCatching { request.suggestion(invalid, count) }.isFailure)
        }
        val oversized = EditorText("News", "👩‍🚀".repeat(900))
        assertTrue(oversized.fits(StoryTemplate.Feature, count))
        assertFalse(oversized.canSuggest(StoryTemplate.Feature, count))
        assertTrue(runCatching { request.suggestion(sample.put("extra", true), count) }.isFailure)
        val tooLong = request.copy(text = text.copy(body = "x".repeat(301)))
        assertTrue(runCatching { tooLong.payload(true, count) }.isFailure)
    }
}
