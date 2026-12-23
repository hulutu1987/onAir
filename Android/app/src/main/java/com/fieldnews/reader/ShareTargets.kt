package com.fieldnews.reader

/** Restrict package discovery to the shortcuts the reader can select. */
internal enum class ShareTarget(val label: String, vararg val packages: String) {
    WeChat("WeChat", "com.tencent.mm"),
    Weibo("Weibo", "com.sina.weibo"),
    WhatsApp("WhatsApp", "com.whatsapp", "com.whatsapp.w4b"),
    X("X", "com.twitter.android"),
    RedNote("RedNote", "com.xingin.xhs"),
    Telegram("Telegram", "org.telegram.messenger", "org.telegram.messenger.web"),
    Line("LINE", "jp.naver.line.android"),
    More("More");

    // Only select among text receivers that this app currently advertises to
    // Android. On X, Weibo and WeChat, avoid choosing a public post by default.
    fun receiver(advertised: List<String>): String? = when (this) {
        X -> advertised.firstOrNull { it.endsWith(".XChatShareActivity") || it.endsWith(".DMShareActivity") }
        Weibo -> advertised.firstOrNull { it.endsWith(".WeiyouShareDispatcher") }
        WeChat -> advertised.firstOrNull { it.endsWith(".ShareImgUI") }
            ?: advertised.singleOrNull()?.takeUnless { it.contains("sns", ignoreCase = true) }
        More -> null
        else -> advertised.singleOrNull()
    }
}
