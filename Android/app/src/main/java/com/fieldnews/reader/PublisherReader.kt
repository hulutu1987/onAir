package com.fieldnews.reader

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.core.net.toUri
import android.view.View
import android.webkit.*
import androidx.browser.customtabs.CustomTabsIntent
import kotlinx.coroutines.*
import okhttp3.*
import org.json.JSONObject
import java.io.IOException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.charset.Charset
import javax.net.ssl.SSLException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

internal fun openPublisher(context: Context, vm: NewsVM, page: HttpUrl) {
    runCatching {
        CustomTabsIntent.Builder().setShowTitle(true).build()
            .launchUrl(context, page.toString().toUri())
    }.onFailure { openWeb(context, vm, page.toString()) }
}

// Entirely separate from NewsService. No session, ticket, referer, persistent
// cookie jar or disk cache. Check each redirect against this publisher's hosts.
internal object PublisherReader {
    private const val byteLimit = 3_000_000L
    private val client = OkHttpClient.Builder().cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(5, TimeUnit.SECONDS).callTimeout(9, TimeUnit.SECONDS)
        .dns(object : Dns {
            override fun lookup(hostname: String) = Dns.SYSTEM.lookup(hostname).filterNot {
                it.isLoopbackAddress || it.isAnyLocalAddress || it.isLinkLocalAddress ||
                    it.isSiteLocalAddress || it.isMulticastAddress ||
                    it.address.size == 16 && (it.address[0].toInt() and 254) == 252
            }.ifEmpty { throw java.net.UnknownHostException() }
        }).build()

    private val restrictions = Regex("""\b(?:nosnippet|noarchive|noindex|noai|notranslate|none|max-snippet\s*:\s*0)\b""")
    private val namedRule = Regex("""^([a-z0-9_.*/-]+)\s*:\s*(.*)$""")
    private val options = setOf("max-snippet", "max-image-preview", "max-video-preview", "unavailable_after")

    // A named agent scopes subsequent directives in this header field only.
    // A fresh field without an agent applies to every reader.
    internal fun restricted(header: String): Boolean {
        var applies = true
        for (entry in header.lowercase().split(',')) {
            var rules = entry.trim()
            val named = namedRule.matchEntire(rules)
            if (named != null && named.groupValues[1] !in options) {
                val agent = named.groupValues[1]
                applies = agent == "*" || agent == "all" || agent.startsWith("onair")
                rules = named.groupValues[2]
            }
            if (applies && restrictions.containsMatchIn(rules)) return true
        }
        return false
    }
    internal fun request(source: PublisherArticle, url: HttpUrl): Request {
        require(source.approved(url.toString()) == url)
        return Request.Builder().url(url).header("Accept", "text/html,application/xhtml+xml")
            .header("User-Agent", "onAir/1.0 (article reader)")
            .header("Cache-Control", "no-store").get().build()
    }

    private sealed interface Page {
        class Html(val text: String) : Page
        class Redirect(val next: HttpUrl) : Page
        data object Restricted : Page
        data object Missing : Page
    }

    // OkHttp uses UTF-8 when the HTTP header does not declare a charset.
    // Some newsrooms declare a legacy encoding only in the HTML head.
    private val metaCharset = Regex(
        """<meta\s+[^>]*?\bcharset\s*=\s*["']?\s*([a-z0-9._-]+)""", RegexOption.IGNORE_CASE)
    internal fun decodeHTML(body: ResponseBody): String {
        if (body.contentType()?.charset() != null) return body.string()
        val prefix = body.source().peek().use { probe ->
            probe.request(1024)
            probe.readString(minOf(1024L, probe.buffer.size), Charsets.ISO_8859_1)
        }
        // Retain OkHttp's byte-order-mark precedence.
        if (prefix.startsWith("\u00ef\u00bb\u00bf") || prefix.startsWith("\u00ff\u00fe") ||
            prefix.startsWith("\u00fe\u00ff") || prefix.startsWith("\u0000\u0000")) return body.string()
        val label = metaCharset.find(prefix)?.groupValues?.get(1)?.lowercase()
        val charset = when (label) {
            "gb2312", "gb_2312-80", "gbk", "x-gbk", "gb18030" -> "GB18030"
            "big5", "big5-hkscs", "shift_jis", "euc-jp", "euc-kr", "windows-1252", "windows-1251" -> label
            "iso-8859-1" -> "windows-1252"
            else -> return body.string()
        }
        return body.bytes().toString(Charset.forName(charset))
    }

    private fun page(source: PublisherArticle, response: Response): Page {
        if (response.code in setOf(401, 402, 403, 429, 451) ||
            response.headers("X-Robots-Tag").any(::restricted)) return Page.Restricted
        if (response.code in setOf(301, 302, 303, 307, 308)) {
            val location = response.header("Location") ?: return Page.Missing
            val target = response.request.url.resolve(location) ?: return Page.Missing
            return Page.Redirect(source.approved(target.toString()) ?: return Page.Missing)
        }
        val body = response.body ?: return Page.Missing
        val mime = body.contentType() ?: return Page.Missing
        val article = mime.type == "text" && mime.subtype == "html" ||
            mime.type == "application" && mime.subtype == "xhtml+xml"
        if (response.code != 200 || !article ||
            body.contentLength() > byteLimit || body.source().request(byteLimit + 1)) return Page.Missing
        return Page.Html(decodeHTML(body))
    }

    // Called only before a response arrives. No retry for an HTTP status, a failed
    // body read or a rejected document. The normal client verifies TLS on both hosts.
    internal fun networkRetry(source: PublisherArticle, step: Int, failure: IOException): HttpUrl? {
        if (step != 0 || failure !is UnknownHostException && failure !is SocketException &&
            failure !is SocketTimeoutException && failure !is SSLException) return null
        val alternative = source.internationalURL ?: return null
        return source.approved(alternative.toString())
    }

    private suspend fun fetch(source: PublisherArticle, url: HttpUrl, step: Int): Page =
        suspendCancellableCoroutine { result ->
            val call = client.newCall(request(source, url))
            result.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    val next = if (call.isCanceled()) null else networkRetry(source, step, e)
                    result.resume(if (next == null) Page.Missing else Page.Redirect(next))
                }
                override fun onResponse(call: Call, response: Response) {
                    val received = try { response.use { page(source, it) } } catch (_: Exception) { Page.Missing }
                    result.resume(received)
                }
            })
        }

    fun directory(context: Context) = runCatching {
        context.assets.open("OnAirSources.json").bufferedReader().use { JSONObject(it.readText()) }
    }.getOrElse { JSONObject() }

    // No speculative requests. If all publishers fail, the original link and
    // its access status remain the only actionable result.
    internal suspend fun resolve(source: PublisherArticle, load: suspend (PublisherArticle) -> ArticleRead): ArticleRead {
        source.supplied?.let { return ArticleRead.Ready(it) }
        val primary = load(source)
        // A complete, naturally short article can pass the local extractor
        // without meeting the stricter front-page length. Keep it as the
        // fallback when no longer report from this event is readable.
        if (primary is ArticleRead.Ready &&
            (source.alternatives.isEmpty() || primary.article.fullLength())) return primary
        for (report in source.alternatives) {
            currentCoroutineContext().ensureActive()
            val result = load(report)
            if (result is ArticleRead.Ready) return result.copy(alternate = report)
        }
        return primary
    }

    suspend fun read(context: Context, source: PublisherArticle): ArticleRead =
        resolve(source) { report ->
            readPage(context, report, if (source.alternatives.isEmpty()) 15_000L else 9_000L)
        }

    private suspend fun readPage(context: Context, source: PublisherArticle, timeout: Long): ArticleRead {
        return try {
            withTimeoutOrNull(timeout) {
                var url = source.url
                repeat(4) { step ->
                    when (val loaded = fetch(source, url, step)) {
                        is Page.Redirect -> url = loaded.next
                        Page.Missing -> return@withTimeoutOrNull ArticleRead.Unavailable
                        Page.Restricted -> return@withTimeoutOrNull ArticleRead.Restricted
                        is Page.Html -> {
                            val script = withContext(Dispatchers.IO) {
                                context.assets.open("OnAirReader.js").bufferedReader().use { it.readText() }
                            }
                            return@withTimeoutOrNull extract(context, source, loaded.text, script)
                        }
                    }
                }
                ArticleRead.Unavailable
            } ?: ArticleRead.Unavailable
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { ArticleRead.Unavailable }
    }

    // Preserve JSON-LD for paywall checks. Use a reserved local-only origin,
    // never the publisher or a network URL, with CSP before the first byte of markup.
    // Only our bundled expression runs, once, after parsing with scripting off.
    private const val localOrigin = "https://reader.invalid/"
    private const val guard = """<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-src 'none'"><meta http-equiv="x-dns-prefetch-control" content="off">"""

    @SuppressLint("SetJavaScriptEnabled")
    private suspend fun extract(context: Context, source: PublisherArticle, html: String,
                                script: String): ArticleRead {
        val safeDocument = withContext(Dispatchers.Default) {
            guard + html
        }
        return withContext(Dispatchers.Main.immediate) {
            val result = CompletableDeferred<ArticleRead>()
            val view = WebView(context)
            val openedDocument = AtomicBoolean()
            var started = false
            try {
                view.settings.apply {
                    javaScriptEnabled = false
                    javaScriptCanOpenWindowsAutomatically = false
                    allowContentAccess = false
                    allowFileAccess = false
                    blockNetworkLoads = true
                    blockNetworkImage = true
                    loadsImagesAutomatically = false
                    domStorageEnabled = false
                    cacheMode = WebSettings.LOAD_NO_CACHE
                    setGeolocationEnabled(false)
                }
                view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
                view.setDownloadListener { _, _, _, _, _ -> }
                view.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                        // loadDataWithBaseURL sends the initial, local HTML as data:
                        // even when onPageFinished reports the synthetic HTTPS base.
                        if (request.isForMainFrame && request.url.scheme == "data" &&
                            openedDocument.compareAndSet(false, true)) return null
                        return WebResourceResponse("text/plain", "UTF-8", null)
                    }
                    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                        result.complete(ArticleRead.Unavailable)
                        return true
                    }
                    override fun onPageFinished(view: WebView, url: String?) {
                        if (started || !result.isActive || url != localOrigin) return
                        started = true
                        view.settings.javaScriptEnabled = true
                        Handler(Looper.getMainLooper()).post {
                            if (result.isActive) view.evaluateJavascript(script) { raw ->
                                if (result.isActive) result.complete(source.decoded(raw))
                            }
                        }
                    }
                }
                val screen = context.resources.displayMetrics
                view.layout(0, 0, screen.widthPixels, screen.heightPixels)
                view.loadDataWithBaseURL(localOrigin, safeDocument, "text/html", "UTF-8", localOrigin)
                result.await()
            } finally {
                result.cancel()
                view.destroy()
            }
        }
    }
}
