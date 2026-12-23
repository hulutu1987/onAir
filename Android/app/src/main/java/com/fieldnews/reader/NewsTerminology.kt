package com.fieldnews.reader

/**
 * Supply unambiguous terms to the local English → Chinese model. Never rewrite
 * the stored report, URLs, bylines, or the text shown by "Show original".
 */
internal object NewsTerminology {
    private val chamber = Regex("""\bHouse(?=\s+(?i:vot(?:e[sd]?|ing)|pass(?:es|ed)?|approv(?:es?|ed)|reject(?:s|ed)?|lawmakers|democrats?|republicans?|and (?:the )?Senate|committee)\b)""")
    private val notChamber = Regex("""(?i)\b(?:white|opera|clearing|publishing|auction|open)\s+$""")
    private val vote = Regex("""(?:房屋|房子|住宅|众院|眾院)(?=\s*(?:投票|表决|表決|通过|通過|批准|否决|否決|拒绝|拒絕))""")
    private val fuelRelease = Regex("""(?i)\b(emergency |strategic )?fuel stocks? releases?\b""")
    private val fuelStock = Regex("""(?i)\bfuel stocks?\b""")
    private val reserveContext = Regex("""(?i)\b(?:release[sd]?|releasing|drawdown|emergency|strategic|stockpile|inventory|inventories|litres?|liters?|barrels?|shortages?)\b""")
    private val equities = Regex("""(?i)\b(?:investors?|shares?|stocks? (?:market|prices?|index|rall(?:y|ies)|surge[d]?|slide[s]?))\b""")
    private val fuel = Regex("""(?:燃料|燃油|燃气|燃氣)\s*(?:股票|股价|股價|储量|貯量|储藏|儲藏|储备|儲備)""")
    private val legislativeVote = Regex("""(?i)\bHouse of Representatives votes? (?:to|on)\b""")
    private val ballot = Regex("""(众议院|眾議院)\s*(?:选票|選票)""")
    private val monetaryPolicy = Regex("""(?i)\b(?:interest rates?|inflation|monetary|central bank|riksbank|FOMC|ECB|Fed|basis points?)\b|\b\d+\s*bps?\b""")
    private val fedPolicy = Regex("""(?i)\b(?:interest rates?|rates?|hikes?|cuts?|inflation|monetary|bankers?|central bank|FOMC|bond|yields?)\b""")
    private val federalReserve = Regex("""\bFed\b""")
    private val considering = Regex("""(?i)\beyes (?:an? )?(?:interest[ -])?rate[ -](hike|cut)\b""")
    private val riksbank = Regex("""(?i)\b(?:sweden['’]s |the )?riksbank\b""")
    private val futureTime = Regex("""(?i)\bsome time into (\d{4})\b""")
    private val rate = Regex("""(?i)(?<!interest )(?<!interest-)\brate[- ](hikes?|cuts?)\b""")
    private val nonPolicyRate = Regex("""(?i)\b(?:tax|electricity|postal|tariff|shipping|freight|insurance|utility|parking|wage|mortality|crime|unemployment)[ -]rates?\b""")
    private val bps = Regex("""(?i)(?<=\d)\s*bps?\b""")
    private val basis = Regex("""(?i)\b(?:basis[ -]points?|bps)\b""")
    private val bondYield = Regex("""(?i)\b(?:bond|treasury) yields?\b""")
    private val meetingMinutes = Regex("""(?i)\bminutes (?:show|reveal|suggest|indicate)\b""")
    private val tradeControls = Regex("""(?i)\bexport controls?\b""")
    private val semiconductors = Regex("""(?i)\b(?:semiconductors?|processors?|GPU|Nvidia|microchips?|AI chips?)\b""")
    private val chips = Regex("""(?i)\bchips?\b""")
    private val unrelatedChips = Regex("""(?i)\b(?:poker|casino|gambling|potato|tortilla|chocolate|fish|bargaining)\b""")

    fun hasPolicyTerms(line: String) = monetaryPolicy.containsMatchIn(line) && !nonPolicyRate.containsMatchIn(line)

    fun prepare(line: String): String {
        var result = chamber.replace(line) { match ->
            if (notChamber.containsMatchIn(line.substring(0, match.range.first))) match.value
            else "House of Representatives"
        }
        if (reserveContext.containsMatchIn(line) && !equities.containsMatchIn(line)) {
            result = fuelRelease.replace(result) { "release of " + it.groupValues[1] + "fuel reserves" }
            result = fuelStock.replace(result, "fuel reserves")
            result = result.replace("review extending", "consider whether to extend", ignoreCase = true)
        }
        if (tradeControls.containsMatchIn(line)) {
            result = result.replace("raise penalties for breaches of", "increase the punishment for violating",
                ignoreCase = true)
        }
        if (hasPolicyTerms(line)) {
            if (fedPolicy.containsMatchIn(line)) result = federalReserve.replace(result, "Federal Reserve")
            result = riksbank.replace(result, "Sweden's central bank")
            result = considering.replace(result) {
                if (it.groupValues[1].equals("hike", true)) "is considering raising interest rates"
                else "is considering lowering interest rates"
            }
            result = rate.replace(result) {
                val change = if (it.groupValues[1].startsWith("hike", true)) "increase" else "cut"
                "interest rate " + change + if (it.groupValues[1].endsWith("s", true)) "s" else ""
            }
            result = futureTime.replace(result) { "sometime in " + it.groupValues[1] }
            result = bps.replace(result, " basis points")
            if (!result.contains("meeting minutes", true)) {
                result = meetingMinutes.replace(result) { "meeting " + it.value }
            }
        }
        return result
    }

    fun refine(prepared: String, translated: String): String {
        var result = translated
        if (prepared.contains("legislative package", true)) result = result.replace("立法套餐", "一揽子立法措施")
        if (prepared.contains("modernization act", true)) result = result.replace("现代化行为", "现代化法案")
        if (tradeControls.containsMatchIn(prepared)) {
            result = result.replace("导出控制", "出口管制").replace("出口控制", "出口管制")
                .replace("導出控制", "出口管制").replace("匯出控制", "出口管制")
        }
        if (chips.containsMatchIn(prepared) && !unrelatedChips.containsMatchIn(prepared) &&
            (tradeControls.containsMatchIn(prepared) || semiconductors.containsMatchIn(prepared))) {
            result = result.replace("筹码", "芯片").replace("籌碼", "晶片")
        }
        val traditional = translated.any { it in "黨儲國會議價員債調" }
        if (prepared.contains("House of Representatives", true)) {
            result = vote.replace(result, if (traditional) "眾議院" else "众议院")
        }
        if (legislativeVote.containsMatchIn(prepared)) {
            result = ballot.replace(result) { it.groupValues[1] + if (traditional) "表決" else "表决" }
        }
        if (monetaryPolicy.containsMatchIn(prepared)) {
            if (prepared.contains("policy rate", true)) result = result.replace("政策率", "政策利率")
            if (prepared.contains("meeting minutes", true)) {
                result = result.replace("会议纪录", "会议纪要").replace("会议记录", "会议纪要")
                    .replace("會議紀錄", "會議紀要")
            }
        }
        if (prepared.contains("fuel reserves", true) && !equities.containsMatchIn(prepared)) {
            result = fuel.replace(result, if (traditional) "燃料儲備" else "燃料储备")
            if (prepared.contains("release of", true)) {
                result = result.replace("燃料储备的释放", "燃料储备的投放")
                    .replace("燃料儲備的釋放", "燃料儲備的投放")
            }
        }
        if (basis.containsMatchIn(prepared)) {
            result = result.replace("基本点", "基点").replace("基本點", "基點")
                .replace("基础点", "基点").replace("基礎點", "基點")
        }
        if (bondYield.containsMatchIn(prepared)) {
            result = result.replace("债券产量", "债券收益率").replace("債券產量", "債券收益率")
                .replace("国债产量", "国债收益率").replace("國債產量", "國債收益率")
                .replace("国库收益率", "国债收益率").replace("國庫收益率", "國債收益率")
        }
        if (prepared.contains("Federal Reserve", true)) {
            result = result.replace("联邦储备委员会", "美联储").replace("聯邦儲備委員會", "美聯儲")
        }
        return result
    }
}
