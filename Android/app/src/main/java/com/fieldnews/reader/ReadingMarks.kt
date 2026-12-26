package com.fieldnews.reader

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.UUID

internal const val NoteLimit = 1000
internal fun String.fitsNote() = codePointCount(0, length) <= NoteLimit
internal fun highlightsFile(account: String) = "story-highlights-" + account.keyDigest()
internal fun highlightsKey(article: String) = "article-" + article.keyDigest()
internal fun Context.highlights(account: String): SharedPreferences =
    getSharedPreferences(highlightsFile(account), Context.MODE_PRIVATE)

// Android selection offsets and String.substring both use UTF-16. Never split a surrogate
// pair, even if a non-touch input method supplies offsets in the middle of a character.
private fun String.boundary(offset: Int) = offset in 0..length &&
    (offset == 0 || offset == length || !this[offset].isLowSurrogate() || !this[offset-1].isHighSurrogate())

internal data class QuoteBlock(
    val section: String, val source: String, val url: String, val language: String, val text: String
) {
    // Include the exact displayed revision, so neither a translation nor an updated
    // article can move a highlight onto a different sentence at the old offsets.
    val anchor = listOf(section, source, url, language, text.keyDigest()).joinToString("\u0000").keyDigest()

    fun selection(first: Int, last: Int): ReadingMark? {
        val start = minOf(first, last)
        val end = maxOf(first, last)
        if (start == end || !text.boundary(start) || !text.boundary(end)) return null
        val quote = text.substring(start, end)
        if (quote.isBlank()) return null
        return ReadingMark(UUID.randomUUID().toString(), anchor, start, quote, source,
            publicCredit(url).orEmpty(), language)
    }
}

internal data class ReadingMark(
    val id: String, val anchor: String, val start: Int, val quote: String,
    val source: String, val url: String, val language: String, val note: String = ""
) {
    val end get() = start + quote.length
    val languageLabel get() = if (language.isEmpty()) "Original" else
        Locale.forLanguageTag(language).getDisplayLanguage(Locale.ENGLISH) + " translation"

    fun overlaps(other: ReadingMark) = anchor == other.anchor && start < other.end && end > other.start
    fun matches(block: QuoteBlock) = anchor == block.anchor && block.text.boundary(start) &&
        block.text.boundary(end) && block.text.regionMatches(start, quote, 0, quote.length)

    // Only the reader's explicit selection goes to the system share sheet.
    // Private notes, account identifiers and the rest of the body stay on device.
    fun sharedText(link: String) = buildString {
        append("“").append(quote).append("”\n\n").append(source)
        if (language.isNotEmpty()) append(" · ").append(languageLabel)
        publicCredit(url)?.let { append('\n').append(it) }
        if (StoryLinks.parse(link) != null) append("\n\nonAir · ").append(link)
    }
}

internal fun JSONObject.quoteLink(publicEdition: Boolean): String {
    if (!eligible()) return ""
    val id = str("id")
    return if (publicEdition) StoryLinks.card(id).orEmpty()
    else "onair://story/$id".takeIf { StoryLinks.parse(it) == id }.orEmpty()
}

// One private SharedPreferences entry per account and article. Never persist full
// publisher documents or put annotations into cached news or library sync payloads.
internal fun List<ReadingMark>.encodeMarks() = JSONArray().apply {
    for (item in this@encodeMarks) put(JSONObject()
        .put("id", item.id).put("anchor", item.anchor).put("start", item.start)
        .put("quote", item.quote).put("source", item.source).put("url", item.url)
        .put("language", item.language).put("note", item.note))
}.toString()

internal fun decodeMarks(raw: String?): List<ReadingMark> {
    if (raw == null) return emptyList()
    val array = JSONArray(raw)
    return List(array.length()) { i ->
        val row = array.getJSONObject(i)
        ReadingMark(row.getString("id"), row.getString("anchor"), row.getInt("start"),
            row.getString("quote"), row.getString("source"), row.getString("url"),
            row.getString("language"), row.getString("note"))
    }
}

internal fun List<ReadingMark>.updating(item: ReadingMark): List<ReadingMark> {
    require(item.note.fitsNote())
    return listOf(item) + filterNot { it.id == item.id }
}
