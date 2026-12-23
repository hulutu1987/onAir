package com.fieldnews.reader

/**
 * Quoted priorities, author attributions and legislative modifiers can swap
 * speaker and subject in a short headline. Resolve the grammatical boundaries
 * first, then translate each variable phrase with the same local model.
 */
internal object HeadlineTranslation {
    private val attribution = Regex("""(.{1,200}), says (Democrat|Republican|lawmaker|senator|minister)(?: after (.{1,100}))?""")
    private val speakers = mapOf("Democrat" to "民主党人", "Republican" to "共和党人",
        "lawmaker" to "议员", "senator" to "参议员", "minister" to "部长")
    private val priority = Regex("""([\w .’-]{2,60}) [‘“"'](?:places|puts) ([\w -]{2,48}) (?:over|ahead of|above|before) ([\w -]{2,48})[’”"']""")
    private val minutes = Regex("""(.{1,220}), (?:meeting )?minutes show[.]?""")
    private val warning = Regex("""([A-Z][\w. -]{1,42}) warns of (countermeasures|sanctions|tariffs|retaliation) if (.{1,160})""")
    private val measures = mapOf("countermeasures" to "反制措施", "sanctions" to "制裁措施",
        "tariffs" to "关税措施", "retaliation" to "报复措施")
    private val implementation = Regex("""([A-Z][\w. -]{1,36}) (?:proceeds with|implements) ([\w -]{2,75}) (?:passed|approved) by (Congress|Parliament|the Senate|the House)""")
    private val legislature = mapOf("Congress" to "国会", "Parliament" to "议会", "the Senate" to "参议院", "the House" to "众议院")
    private val closedVote = Regex("""(House|Senate|Parliament|Congress) votes (?:to|on)(?:…|[.]{3})""")
    // A sentence requested by a prosecutor is not a verdict. Keep the
    // numbers separate from the model so a prison term never becomes an age.
    private val requestedTerm = Regex(
        """([A-Z][A-Z .-]{1,32}, [A-Z][a-z]{2} \d{1,2} - )?(?:A |An |The )?""" +
        """((?:[A-Z][\w.-]{1,24} )?(?:[Pp]rosecutors?)) (?:seeks?|demands?|has demanded|have demanded) """ +
        """(?:a prison sentence of )?(up to )?(\d{1,5}) years?(?: and (\d{1,2}|[a-z]+) months?)?""" +
        """(?: in prison)? for (?:the )?jailed(?: ([\p{L}’'. -]{2,75})|(…|\.{3}))"""
    )
    private val monthNames = listOf("zero","one","two","three","four","five","six","seven","eight","nine","ten","eleven")

    suspend fun translate(line: String, model: suspend (String) -> String): String {
        suspend fun phrase(original: String): String {
            val english = NewsTerminology.prepare(original)
            val output = model(english).also { check(it.isNotBlank()) }
            if (output == english) return original
            return ScreenTerminology.refine(original, NewsTerminology.refine(english, output))
        }
        if (line.length !in 15..320) return phrase(line)
        requestedTerm.matchEntire(line)?.let { match ->
            val (dateline, actor, maximum, years, fraction, person, clipped) = match.destructured
            val months = if (fraction.isEmpty()) 0 else fraction.toIntOrNull() ?: monthNames.indexOf(fraction)
            if (months !in 0..11) return phrase(line)
            val term = years + "年" + if (months == 0) "" else months.toString() + "个月"
            val prefix = if (dateline.isBlank()) "" else phrase(dateline.removeSuffix(" - ")) + "，"
            val objectText = if (person.isBlank()) "" else "对在押的" + phrase(person.trim())
            return prefix + phrase(actor) + "要求" + objectText + "判处" +
                (if (maximum.isBlank()) "" else "最高") + term + "监禁" + if (clipped.isBlank()) "" else "……"
        }
        ScreenTerminology.announcement(line)?.let { return it }
        val quote = attribution.matchEntire(line)
        if (quote != null) {
            val (claim, speaker, event) = quote.destructured
            val before = when {
                event.isBlank() -> ""
                closedVote.matches(event) -> {
                    val chamber = event.substringBefore(' ')
                    val name = legislature[chamber] ?: legislature.getValue("the $chamber")
                    "在" + name + "表决后，"
                }
                else -> return phrase(line)
            }
            val order = priority.matchEntire(claim)
            val statement = if (order == null) phrase(claim) else {
                val (subject, higher, lower) = order.destructured
                phrase(subject) + "“把" + phrase(higher) + "置于" + phrase(lower) + "之上”"
            }
            return before + speakers.getValue(speaker) + "表示，" + statement + if (event.isEmpty()) "" else "……"
        }
        minutes.matchEntire(line)?.let { match ->
            val report = match.groupValues[1]
            if (NewsTerminology.hasPolicyTerms(report)) return "会议纪要显示，" + phrase(report)
        }
        warning.matchEntire(line)?.let { match ->
            val (speaker, action, condition) = match.destructured
            val policy = implementation.matchEntire(condition)
            val premise = if (policy == null) phrase(condition) else {
                val (subject, measure, assembly) = policy.destructured
                val item = if (measure.startsWith("AI ")) "人工智能" + phrase(measure.drop(3)) else phrase(measure)
                phrase(subject) + "实施" + legislature.getValue(assembly) + "通过的" + item
            }
            return phrase(speaker) + "警告称，如果" + premise + "，可能采取" + measures.getValue(action)
        }
        return phrase(line)
    }
}
