package com.fieldnews.reader

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReadingMarksTest {
    private val article = "feed-1234567890abcdef12345678"
    private val block = QuoteBlock("body", "A. Reporter · AP",
        "https://apnews.com/article/news?session=private#part", "", "Before 🦅\n\nA second paragraph. After.")
    private fun pick(text: String): ReadingMark {
        val index = block.text.indexOf(text)
        return checkNotNull(block.selection(index, index + text.length))
    }

    @Test fun nativeOffsetsCanRunBackwardsAcrossParagraphs() {
        val quote = "🦅\n\nA second"
        val mark = pick(quote)
        assertEquals(quote, mark.quote)
        assertTrue(mark.matches(block))
        assertEquals(quote, block.selection(mark.end, mark.start)?.quote)
        assertNull(block.selection(mark.start + 1, mark.end))
        assertNull(block.selection(mark.start, mark.start + 1))
        assertNull(block.selection(-1, 2))
        assertNull(block.selection(0, block.text.length + 1))
        assertNull(block.selection(0, 0))
        assertNull(block.selection(mark.start + 2, mark.start + 4))
    }

    @Test fun sameOffsetsInOtherVersionsDoNotShareHighlights() {
        val mark = pick("second")
        for (other in listOf(block.copy(language = "zh"), block.copy(language = "de"),
            block.copy(text = block.text + " New text."), block.copy(source = "Other"),
            block.copy(url = "https://apnews.com/article/another"), block.copy(section = "lead"))) {
            assertFalse(mark.matches(other))
        }
        assertFalse(mark.copy(start = 1).matches(block))
        assertTrue(mark.matches(block.copy()))
    }

    @Test fun overlapEditsOneHighlightAndAdjacentRangesRemainIndependent() {
        val initial = pick("A second").copy(note = "Remember this")
        val next = pick(" paragraph")
        assertFalse(initial.overlaps(next))
        assertTrue(initial.overlaps(pick("second par")))
        assertFalse(initial.overlaps(initial.copy(anchor = "other")))
        val marks = listOf(next, initial).updating(initial.copy(note = "Changed"))
        assertEquals(listOf("Changed", ""), marks.map { it.note })
        assertEquals(listOf(next), marks.filterNot { it.id == initial.id })
    }

    @Test fun privateStorageKeysSeparateEachAccountAndStory() {
        assertNotEquals(highlightsFile("reader1"), highlightsFile("reader2"))
        assertNotEquals(highlightsKey(article), highlightsKey(article + "b"))
        assertFalse(highlightsFile("personal-account-identifier").contains("personal-account-identifier"))
        assertTrue(decodeMarks(null).isEmpty())
    }

    @Test fun persistOnlyTheSelectionAndNote() {
        val privateNote = "本机笔记\n☀️"
        val mark = pick("second").copy(note = privateNote)
        val payload = listOf(mark).encodeMarks()
        assertFalse(payload.contains("Before"))
        assertFalse(payload.contains("session"))
        assertEquals(listOf(mark), decodeMarks(payload))
    }

    @Test fun noteLengthIsUnicodeAware() {
        val note = "🦅".repeat(NoteLimit)
        assertTrue(note.fitsNote())
        assertFalse((note + "A").fitsNote())
        val mark = pick("Before").copy(note = note)
        assertEquals(mark, emptyList<ReadingMark>().updating(mark).single())
        assertThrows(IllegalArgumentException::class.java) {
            emptyList<ReadingMark>().updating(mark.copy(note = note + "B"))
        }
    }

    @Test fun shareOnlyAChosenQuoteWithTheActualCreditAndOpenableLink() {
        val mark = pick("second").copy(note = "private note", language = "zh")
        val link = checkNotNull(StoryLinks.card(article))
        val text = mark.sharedText(link)
        assertEquals("“second”\n\nA. Reporter · AP · Chinese translation\nhttps://apnews.com/article/news\n\nonAir · $link", text)
        assertEquals(article, StoryLinks.parse(link))
        assertFalse(text.contains("private"))
        assertFalse(text.contains("After"))
        assertFalse(mark.copy(url = "https://user:password@private.example/news")
            .sharedText("https://localhost/session").contains("https://"))
    }

    @Test fun accountAndServiceOriginNeverBecomePartOfTheLink() {
        val safe = JSONObject().put("id", article).put("review", JSONObject().put("safety", "passed"))
            .put("url", "https://private.example/session")
        assertEquals(StoryLinks.card(article), safe.quoteLink(true))
        assertEquals("onair://story/$article", safe.quoteLink(false))
        assertEquals("", safe.put("correction", JSONObject().put("verdict", "no")).quoteLink(true))
        safe.remove("correction")
        assertEquals("", safe.put("id", "feed-../../secret").quoteLink(false))
        assertEquals("", safe.put("id", article).put("review", JSONObject().put("safety", "pending")).quoteLink(true))
    }

    @Test fun creatorQuotesKeepTheAuthorWithoutAnInventedPublisherOrEmptyUrl() {
        val quote = QuoteBlock("creator", "Alex R.", "", "", "Local event").selection(0, 5)!!
        val link = "onair://story/post-local"
        assertEquals("“Local”\n\nAlex R.\n\nonAir · $link", quote.sharedText(link))
    }
}
