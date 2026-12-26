package com.fieldnews.reader

import org.json.JSONObject

internal enum class ParagraphTool(val label: String) {
    Clean("Clean paragraphs"), Split("Split long paragraphs"), Bullets("Bullets"),
    Numbering("Numbering"), Quote("Quote"), Remove("Remove formatting");

    fun apply(text: EditorText): EditorText {
        if (this == Clean) return text.copy(body = text.formatted().body)
        var number = 0
        val lines = text.body.splitToSequence(lineBreaks).map { it.trim() }.filter { it.isNotEmpty() }
        val body = lines.joinToString("\n") { line ->
            if (this == Split) return@joinToString splitParagraph(line)
            val plain = line.replaceFirst(markers, "")
            when (this) {
                Bullets -> "• $plain"
                Numbering -> "${++number}. $plain"
                Quote -> "> $plain"
                else -> plain
            }
        }
        return text.copy(body = body)
    }
}

private val lineBreaks = Regex("\\r\\n|[\\r\\n\\u0085\\u2028\\u2029]")
// Prefixes need a space. Keep years, negative amounts, decimals and URLs intact.
private val markers = Regex("""^(?:[•*>-]|[1-9][0-9]{0,2}[.)、])[\s\p{Zs}]+(?=\S)""")
private val sentenceEnd = Regex("""(?:[。！？؟।]+[”’」』】）》]*|(?<![.?!])[.?!]++[”’"')\]]*(?=\s|$))\s*""")
private val abbreviation = Regex("""(?i)\b(?:mr|mrs|ms|dr|prof|jr|sr|vs|e\.g|i\.e|[a-z])\.$""")

private fun splitParagraph(line: String): String {
    if (line.length < 120) return line
    return buildString {
        var start = 0
        var checked = 0
        var lengthSoFar = 0
        for (match in sentenceEnd.findAll(line)) {
            val next = match.range.last + 1
            if (next >= line.length) break
            lengthSoFar += line.codePointCount(checked, next)
            checked = next
            if (lengthSoFar < 120) continue
            val tail = line.substring(maxOf(start, next - 12), next).trimEnd()
            if (abbreviation.containsMatchIn(tail)) continue
            append(line.substring(start, next).trimEnd()).append('\n')
            start = next
            lengthSoFar = 0
        }
        append(line.substring(start))
    }
}

internal fun EditorText.fits(format: StoryTemplate, count: (String) -> Int = String::editorCount) =
    count(title) <= 120 && count(body) <= format.limit

internal const val gemmaByteLimit = 9_600
internal fun EditorText.gemmaBytes() = title.encodeToByteArray().size + body.encodeToByteArray().size

internal fun EditorText.canSuggest(format: StoryTemplate, count: (String) -> Int = String::editorCount) =
    title.isNotBlank() && body.isNotBlank() && fits(format, count) && gemmaBytes() <= gemmaByteLimit &&
        title.none { it in "\r\n\t\u0085\u2028\u2029" } &&
        !invalidControls.containsMatchIn(title) && !invalidControls.containsMatchIn(body)

private val invalidControls = Regex("""[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]""")

// Use a narrow type on both sides of the request. Never serialize attachments,
// location, account data or other draft fields as part of a model request.
internal data class GemmaEdit(val text: EditorText, val format: StoryTemplate) {
    fun payload(consent: Boolean, count: (String) -> Int = String::editorCount): JSONObject {
        require(consent && text.canSuggest(format, count))
        return JSONObject().put("title", text.title).put("body", text.body)
            .put("format", format.code).put("consent", true)
    }

    fun suggestion(reply: JSONObject, count: (String) -> Int = String::editorCount): EditorText {
        require(reply.length() == 2)
        val title = reply.opt("title") as? String ?: error("Missing headline")
        val body = reply.opt("body") as? String ?: error("Missing story")
        return EditorText(title, body).also { require(it.canSuggest(format, count)) }
    }
}
