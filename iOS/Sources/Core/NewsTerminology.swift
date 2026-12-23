import Foundation

/// Disambiguate a few high-risk news senses for English → Chinese. Keep each
/// request self-contained so that a term in one report never affects another.
/// Original text, publisher metadata and the keys used to switch back are intact.
struct NewsTerminology {
    private let active: Bool
    private let traditional: Bool

    init(from source: Locale.Language, to target: Locale.Language) {
        active = source.languageCode == .english && target.languageCode?.identifier == "zh"
        traditional = target.script?.identifier == "Hant"
    }

    private static let house = #"(?<!White )(?<!State )(?<!Opera )(?<!Upper )(?<!Lower )(?<!Open )\bHouse(?=\s+(?:votes?\b|voted\b|passes\b|passed\b|approves?\b|approved\b|rejects?\b|rejected\b|lawmakers?\b|Democrats?\b|Republicans?\b|Speaker\b|and (?:the )?Senate\b))"#
    private static let usHouse = #"\b(U\.?S\.?)\s+House(?=\s+(?:debates?|committee|legislation|bill|elections?|majority|minority)\b|[.?!,;:]?$)"#
    private static let fuel = #"(?i)\b(fuel|oil|petroleum|gasoline|diesel|crude)\s+stocks?\b"#
    private static let reserveContext = #"(?i)\b(emergency|strategic|releas(?:e[ds]?|ing)|drawdown|stockpile|inventories|barrels?|refill|deplet\w*|supply|shortage|reserves?)\b"#
    private static let equityContext = #"(?i)\b(equit(?:y|ies)|shares?|investors?|wall street|dividends?|portfolio|traders?|sell.off|rally|market cap|index)\b"#
    private static let centralBank = #"(?i)\b(?:central bank|monetary policy|policy rate|interest rates?|Riksbank|ECB|FOMC|Bank of (?:Japan|England|Canada))\b|\bFed\b"#

    /// Give the model unambiguous English instead of injecting translated words
    /// or placeholders. For instance, commodity stocks can also be securities.
    func input(_ text: String) -> String {
        guard active else { return text }
        var result = text
        func replace(_ pattern: String, _ phrase: String) {
            result = result.replacingOccurrences(of: pattern, with: phrase, options: .regularExpression)
        }
        replace(Self.house, "House of Representatives")
        replace(Self.usHouse, "$1 House of Representatives")
        if text.containsMatch(Self.reserveContext), !text.containsMatch(Self.equityContext) {
            replace(Self.fuel, "$1 reserves")
            replace(#"(?i)\b(emergency |strategic )?(fuel|oil|petroleum|gasoline|diesel|crude) reserves release\b"#,
                    "release of $1$2 reserves")
        }
        if text.containsMatch(Self.centralBank) {
            replace(#"\bFed(?=\s+(?:rate|chief|chair|cuts|hikes|holds|raises|lowers|signals|minutes|policymakers)\b)"#, "Federal Reserve")
            replace(#"(?i)(?<!interest )(?<!policy )\brate hike(s?)\b"#, "interest rate increase$1")
            replace(#"(?i)(?<!interest )(?<!policy )\brate cut(s?)\b"#, "interest rate reduction$1")
            replace(#"(?i)(?<!meeting )\bminutes(?=\s+(?:show|reveal|suggest|indicate)\b)"#, "meeting minutes")
        }
        if !text.containsMatch(#"(?i)\b(bandwidth|data rate|modem|transmission|network speed|bits per second)\b"#) {
            replace(#"(?i)\b(\d+(?:\.\d+)?)\s*bps\b"#, "$1 basis points")
        }
        return result
    }

    /// Only repair known mistranslations paired with their English evidence.
    /// Do not substitute isolated words such as 股票, 房屋, or 党.
    func output(_ text: String, for input: String) -> String {
        guard active else { return text }
        var result = text
        func fix(_ pattern: String, _ simplified: String, _ hant: String) {
            result = result.replacingOccurrences(of: pattern, with: traditional ? hant : simplified,
                                                 options: .regularExpression)
        }
        if input.containsMatch(#"\bHouse of Representatives\b"#) {
            fix(#"(?:房屋|房子|住宅|众院|眾院)(?=\s*(?:投票|表[决決]|通[过過]|批准|否[决決]|[议議][员員]|共和[党黨]|民主[党黨]))"#, "众议院", "眾議院")
        }
        if input.containsMatch(#"(?i)\bfuel reserves?\b"#), !input.containsMatch(Self.equityContext) {
            fix(#"燃料(?:股[份票]|存[货貨]|[库庫]存)"#, "燃料储备", "燃料儲備")
            if input.containsMatch(#"(?i)\brelease of emergency fuel reserves\b"#) {
                fix(#"(?:[紧緊]急|[应應]急)燃料[储儲][备備]的?[释釋]放"#,
                    "释放应急燃料储备", "釋放應急燃料儲備")
                if input.containsMatch(#"(?i)\breview extending (?:the )?release\b"#) {
                    fix(#"[审審]查延[长長][释釋]放"#, "评估是否延长释放", "評估是否延長釋放")
                    fix(#"延[长長][释釋]放([紧緊]急|[应應]急)燃料[储儲][备備](?!的期限|期限)"#,
                        "延长释放应急燃料储备的期限", "延長釋放應急燃料儲備的期限")
                }
            }
        }
        if input.containsMatch(#"(?i)\btrading holidays?\b"#) {
            fix(#"交易假(?:期|日)(?:日[历曆])?"#, "休市日", "休市日")
            fix(#"休市日日([历曆])"#, "休市日$1", "休市日$1")
            if input.containsMatch(#"(?i)\btrading holiday calendar\b"#) {
                fix(#"休市日(?![历曆])"#, "休市日历", "休市日曆")
            }
            if input.containsMatch(#"(?i)\bmarkets?\s+(?:to be shut|closed|will close)\b"#) {
                fix(#"(市[场場](?:[将將])?(?:在|于|於)?(?:\s*\d+\s*[个個]?工作[日天])?)[关關][闭閉]"#, "$1休市", "$1休市")
            }
        }
        if input.containsMatch(#"(?i)\bbasis points?\b"#) {
            fix(#"(?<=\d)(\s*(?:[个個])?)基[础礎][点點]"#, "$1基点", "$1基點")
        }
        if input.containsMatch(#"(?i)\b(?:bond|treasury) yields?\b"#) {
            fix(#"([债債]券?|[国國][债債])(?:[产產]量|[产產]率|收益[产產]量)"#, "$1收益率", "$1收益率")
        }
        if input.containsMatch(#"\bFederal Reserve\b"#) {
            fix(#"美[国國][联聯]邦[储儲][备備](?:委[员員][会會])?"#, "美联储", "聯準會")
        }
        if input.containsMatch(#"(?i)\b(?:meeting minutes|minutes of (?:the )?meeting)\b"#) {
            fix(#"[会會][议議](?:分[钟鐘]|[记記][录錄])"#, "会议纪要", "會議紀要")
        }
        return result
    }
}

private extension String {
    func containsMatch(_ pattern: String) -> Bool { range(of: pattern, options: .regularExpression) != nil }
}
