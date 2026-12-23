package com.fieldnews.reader

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

internal const val publicAPI = "https://onair-api.example.invalid"
internal const val publicSite = "https://onair.example.invalid"
internal const val approvalVersion = "2026-12-23"
private val moderatedPath = Regex("stories/[a-zA-Z0-9_-]+/(comments|repost)")
internal fun requiresApproval(method: String, path: String): Boolean =
    method in setOf("POST", "PUT", "PATCH") &&
        (path in setOf("profile", "stories", "links", "videos") || moderatedPath.matches(path))

// Consent belongs to this installation, reader and policy version. The service
// verifies the same account token again immediately before sending a write.
internal class CommunityConsent(app: Application) {
    private val prefs = app.getSharedPreferences("onair-consent", Application.MODE_PRIVATE)
    private var generation by mutableStateOf(0)
    var requestedFor by mutableStateOf<String?>(null)
        private set

    fun allowed(reader: String): Boolean {
        if (!BuildConfig.PUBLIC_EDITION) return true
        @Suppress("UNUSED_VARIABLE") val observedGeneration = generation
        return reader.isNotBlank() && approvedDigest(reader.keyDigest())
    }

    fun approvedDigest(digest: String): Boolean =
        digest.isNotEmpty() && prefs.getString(digest, null) == approvalVersion

    fun ask(reader: String) { requestedFor = reader }
    fun dismiss() { requestedFor = null }

    fun set(reader: String, approved: Boolean) {
        if (reader.isBlank()) return
        val key = reader.keyDigest()
        prefs.edit().apply { if (approved) putString(key, approvalVersion) else remove(key) }.apply()
        generation++
        dismiss()
    }
}

internal fun storeRequest(request: Request, approved: (String) -> Boolean): Request {
    if (!validOrigin(request.url, publicAPI, null)) throw IOException("Unexpected onAir service.")
    val path = request.url.encodedPath.removePrefix("/")
    if (!requiresApproval(request.method, path)) return request
    val auth = request.header("Authorization").orEmpty()
    if (!auth.startsWith("Bearer ") || auth.length <= 7 || !approved(auth.substring(7)))
        throw ServiceError(403, "Review Community terms and AI safety checks in Profile before sharing.")
    return request.newBuilder().header("X-OnAir-Consent", approvalVersion).build()
}

internal fun publicClient(approved: (String) -> Boolean): OkHttpClient =
    serviceClient().pingInterval(25, TimeUnit.SECONDS).addInterceptor { chain ->
        chain.proceed(storeRequest(chain.request(), approved))
    }.build()

// Suppress a metadata-only lead when the byline already shows it. Preserve
// attributed abstracts and additional coverage alongside the full report.
internal fun displayBrief(raw: String, source: String, topic: String, store: Boolean = BuildConfig.PUBLIC_EDITION): String {
    if (!store || source.isBlank()) return raw
    val category = topics[topic] ?: topic
    val lead = raw.trim()
    if (lead == "Published by $source." || lead == "$category · $source" || lead == "$source · $category") return ""
    return lead.removePrefix("$category · $source · ")
}

internal fun JSONObject.displayBrief(): String = displayBrief(str("summary"), str("source"), str("topic"))
