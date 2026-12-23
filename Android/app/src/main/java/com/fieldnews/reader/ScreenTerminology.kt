package com.fieldnews.reader

import java.time.DateTimeException
import java.time.Month
import java.time.MonthDay
import java.util.Locale

/** Film and serial-animation language, for English → Chinese reading only.
 * Keep the work's original name when a release notice clearly delimits it.
 * Leave uncertain constructions to the model, including negations and quotes. */
internal object ScreenTerminology {
    private val credits = Regex("""(?i)\bpost[- ]credits? scenes?\b""")
    private val showings = Regex(
        """(?i)(.{1,120}?) post[- ]credits? scenes? (?:(?:is|was|were) )?(added to|removed from) """ +
        """(all|select|selected) (?:screenings|showings)(?: after (outcry|backlash|fan pushback|fan backlash))?[.]?"""
    )
    private val serialAnnouncement = Regex(
        """(?i)(.{1,120}?) (cour [1-4]|(?:first|second|third|fourth) cour) """ +
        """(?:reveals?|revealed|unveils?|unveiled|shares?|shared) (?:a )?(new )?""" +
        """(key visual|teaser visual|teaser trailer|trailer|visual|ending theme|opening theme)""" +
        """(?:, ([a-z]+) (\d{1,2})(?:, (\d{4}))? premiere| (?:and|along with)(?: an?)?(…|[.]{3}))?[.]?"""
    )
    private val part = Regex("""(?i)\b(?:cour [1-4]|(?:first|second|third|fourth) cour)\b""")
    private val animation = Regex("""(?i)\b(?:anime|donghua|webtoons?|manga|key visual|teaser visual)\b""")
    private val serial = Regex("""(?i)\b(?:animation|anime|episodes?|theme songs?|trailers?|visuals?|premieres?)\b""")
    private val cinemaScene = Regex("""(?i)\bscene (?:is|was|will be) (?:only )?(?:shown|screened|played)\b""")
    private val projected = Regex("""现场(?=(?:仅|只|将|曾)?在)""")
    private val brandedScreen = Regex("""品牌作为([^。？！；，]{1,40})的(?:优质|高级)格式的屏幕""")
    private val audience = Regex("""((?:很多|不少|许多|部分|一些|大批|大量)?(?:观众|影迷|粉丝))被激怒，([^。？！]{1,190})。""")
    private val keyArt = Regex("""(?i)\bkey visuals?\b(?! effects?)""")
    private val published = mapOf(
        "key visual" to "主视觉图", "teaser visual" to "先导海报", "visual" to "视觉图",
        "trailer" to "预告片", "teaser trailer" to "先导预告片",
        "opening theme" to "片头曲", "ending theme" to "片尾曲"
    )

    private fun work(title: String): String? {
        val name = title.trim().removeSurrounding("‘","’").removeSurrounding("“","”")
            .removeSurrounding("\"").removeSurrounding("'")
        if (name.isBlank() || name.first().isLowerCase() || name.any { it in "《》…" }) return null
        return "《$name》"
    }

    private fun partName(value: String): String {
        val index = when (value.lowercase(Locale.ROOT)) {
            "cour 1", "first cour" -> 0
            "cour 2", "second cour" -> 1
            "cour 3", "third cour" -> 2
            else -> 3
        }
        return "第${"一二三四"[index]}部分"
    }

    private fun date(month: String, day: String, year: String): String? {
        val number = Month.values().firstOrNull { it.name.equals(month, true) }?.value ?: return null
        val calendar = try { MonthDay.of(number, day.toInt()) } catch (_: DateTimeException) { return null }
        if (year.isNotEmpty() && !calendar.isValidYear(year.toInt())) return null
        val prefix = if (year.isEmpty()) "" else "$year 年 "
        return "$prefix$number 月 ${calendar.dayOfMonth} 日"
    }

    fun announcement(line: String): String? {
        if (line.length !in 15..320) return null
        showings.matchEntire(line)?.let { match ->
            val (title, action, scope, reaction) = match.destructured
            val name = work(title) ?: return null
            val whenText = when (reaction.lowercase(Locale.ROOT)) {
                "" -> ""
                "fan pushback", "fan backlash" -> "影迷抗议后，"
                else -> "引发争议后，"
            }
            val where = if (scope.equals("all", true)) "所有场次" else "部分场次"
            val verb = if (action.startsWith("added", true)) "加映" else "取消"
            return "$whenText$name$where${verb}片尾彩蛋"
        }
        val match = serialAnnouncement.matchEntire(line) ?: return null
        val (title, cour, new, item, month, day, year, omitted) = match.destructured
        val name = work(title) ?: return null
        val release = if (month.isEmpty()) "" else {
            val stamp = date(month, day, year) ?: return null
            "，${stamp}首播"
        }
        val asset = published.getValue(item.lowercase(Locale.ROOT))
        val modifier = if (new.isEmpty()) "" else "全新"
        val end = if (omitted.isEmpty()) "" else "…"
        return "$name${partName(cour)}公布$modifier$asset$release$end"
    }

    fun refine(source: String, output: String): String {
        var result = output
        if (credits.containsMatchIn(source)) {
            result = result.replace(Regex("""(?:后|片尾|片尾后)\s*(?:信贷|贷款|信用|字幕)\s*(?:场景|场面|镜头)"""), "片尾彩蛋")
                .replace("所有筛选", "所有场次").replace("所有放映", "所有场次")
        }
        // A film scene projected in a cinema is a clip, not a physical location.
        if (cinemaScene.containsMatchIn(source) &&
            (source.contains("screen", true) || source.contains("cinema", true))) {
            result = projected.replace(result, "该片段")
            if (source.contains("screens branded as", true) && source.contains("premium format", true)) {
                result = brandedScreen.replace(result) { "标有" + it.groupValues[1] + "高规格放映格式的影厅" }
                    .replace("影厅上显示", "影厅放映")
            }
            if (source.contains("were angered that", true)) {
                audience.matchEntire(result)?.let { match ->
                    result = match.groupValues[2] + "，这让" + match.groupValues[1] + "感到愤怒。"
                }
            }
        }
        val serialContext = part.containsMatchIn(source) && serial.containsMatchIn(source)
        if (serialContext || animation.containsMatchIn(source)) {
            result = part.replace(result) { partName(it.value) }
            if (keyArt.containsMatchIn(source)) result = result.replace("关键视觉效果", "主视觉图")
                .replace("关键视觉图", "主视觉图").replace("关键视觉", "主视觉图")
            if (source.contains("trailer", true)) result = result.replace("拖车", "预告片")
            if (source.contains("webtoon", true)) result = result.replace("Webtoon", "网络漫画", true)
            if (source.contains("voice cast", true)) result = result.replace("声音演员", "配音阵容")
        }
        return result
    }
}
