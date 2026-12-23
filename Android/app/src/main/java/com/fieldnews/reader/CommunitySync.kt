package com.fieldnews.reader

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.time.Instant

internal val RECOVERY_KEY = Regex("[A-Za-z0-9_-]{32}")
internal val PAIR_DIGITS = Regex("[0-9]{10}")

internal fun isHostedPairing(base: String, config: JSONObject): Boolean {
    val url = base.toHttpUrlOrNull() ?: return false
    return url.isHttps && url.port == 443 && url.host.endsWith(".workers.dev") &&
        serviceURL(config.str("endpoint")) == base && config.opt("certificate") == "" &&
        config.str("ticket").matches(Regex("[0-9a-fA-F]{64}"))
}

// The socket only signals invalidation. No story, profile or comment is trusted
// from a broadcast; the authenticated REST view enforces each reader's blocks.
internal data class CommunityEvent(
    val hello: Boolean, val revision: Long, val kind: String, val storyID: String?, val libraryRevision: Long = -1
) {
    companion object {
        fun parse(text: String): CommunityEvent? {
            if (text.length > 4096) return null
            val obj = runCatching { JSONObject(text) }.getOrNull() ?: return null
            val type = obj.str("type")
            if (type != "hello" && type != "change") return null
            val revision = (obj.opt("revision") as? Number)?.toString()?.toLongOrNull() ?: return null
            if (revision < 0) return null
            val story = obj.str("storyID").takeIf { it.matches(Regex("""[\w-]{1,150}""")) }
            return CommunityEvent(type == "hello", revision, obj.str("kind"), story, obj.optLong("libraryRevision", -1))
        }
    }

    enum class Update { None, All, Account, Comments }

    fun updateAfter(previous: Long): Update = when {
        revision == previous -> Update.None
        hello || previous < 0 || revision != previous + 1 -> Update.All
        kind == "comments" && storyID != null -> Update.Comments
        kind == "account" -> Update.Account
        else -> Update.All
    }
}

internal class LinkCode(val code: String, val expiresAt: Instant) {
    companion object {
        fun parse(response: JSONObject): LinkCode {
            val code = response.str("code")
            require(code.matches(PAIR_DIGITS))
            return LinkCode(code, Instant.parse(response.str("expiresAt")))
        }
    }
}
