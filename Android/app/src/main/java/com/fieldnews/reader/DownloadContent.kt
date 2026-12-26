package com.fieldnews.reader

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.io.OutputStream
import java.util.Locale

internal data class DownloadPhoto(val path: String, val owner: String, val caption: String)
internal data class DownloadReport(
    val title: String, val source: String, val published: String, val publisher: String,
    val credit: String, val paragraphs: List<String>, val sources: List<String>,
    val photos: List<DownloadPhoto>, val summaryOnly: Boolean, val loading: Boolean
)

private val creatorPhoto = Regex("/media/[a-f0-9A-F]{8}-(?:[a-f0-9A-F]{4}-){3}[a-f0-9A-F]{12}")
internal fun publicCredit(raw: String): String? {
    val link = raw.toHttpUrlOrNull() ?: return null
    if (!link.isHttps || link.port != 443 || link.username.isNotEmpty() || link.password.isNotEmpty() ||
        '.' !in link.host || link.host.endsWith(".local") || link.host.all { it.isDigit() || it == '.' }) return null
    return link.newBuilder().query(null).fragment(null).build().toString()
}

// Only the current reader may supply the selected full text. Never attach
// extracted paragraphs to account data, saved stories or the share payload.
internal fun JSONObject.downloadReport(
    page: ArticleRead?, publisher: PublisherArticle?, lead: String
): DownloadReport? {
    if (!eligible()) return null
    val primary = byline(this).trim()
    if (primary.isBlank()) return null
    val credit = str("imageCredit").trim()
    val photos = buildList {
        if (!isNull("author") && canonical().startsWith("post-")) {
            for (row in optJSONArray("pictures").objects().take(4)) {
                val path = row.str("url")
                if (creatorPhoto.matches(path)) add(DownloadPhoto(path, primary, row.str("caption")))
            }
        } else coverPath()?.let { cover ->
            val owner = if (str("imageSourceURL") == str("url")) primary else str("imagePublisher").trim()
            if (owner.isNotBlank()) add(DownloadPhoto(cover, owner, credit))
        }
    }.distinctBy { it.path }
    val ready = page as? ArticleRead.Ready
    val report = ready?.alternate ?: publisher
    val outlet = report?.source ?: primary
    val creator = !isNull("author") && canonical().startsWith("post-")
    val paragraphs = buildList {
        correction()?.str("note")?.takeIf { it.isNotBlank() }?.let { add("Correction · $it") }
        if (!creator && lead.isNotBlank() && ready?.alternate == null && ready?.article?.repeatsLead(lead) != true) add(lead)
        if (ready?.alternate != null) add("Full story from $outlet\n" + ready.alternate.title)
        if (ready != null) addAll(ready.article.paragraphs)
        else str("body").split("\n\n").filterTo(this) { it.isNotBlank() && it != lead }
    }
    val sources = buildList {
        publicCredit(str("url"))?.let { add("$primary · $it") }
        if (report != null && ready != null) publicCredit(report.url.toString())?.let { add("$outlet · $it") }
        ready?.article?.let {
            if (it.license.isNotBlank()) add(listOfNotNull(it.license, publicCredit(it.licenseURL)).joinToString(" · "))
        }
        if (photos.isNotEmpty() && str("imageSourceURL") != str("url")) {
            publicCredit(str("imageSourceURL"))?.let { add("Photo · ${photos.first().owner} · $it") }
        }
        storyVideo()?.let { add("Video · " + it.source) }
    }.distinct()
    return DownloadReport(str("title"), primary, stamp(str("publishedAt"), true), outlet,
        ready?.article?.credit(outlet) ?: primary, paragraphs, sources, photos,
        summaryOnly = !creator && ready == null, loading = page == ArticleRead.Loading)
}

// A page is a single JPEG including the publisher and onAir imprint. Stream
// completed pages so a feature-length article only needs one raster in RAM.
internal class RasterPDF(private val output: OutputStream) {
    private var position = 0L
    private val offsets = mutableListOf(0L, 0L, 0L)
    private val pages = mutableListOf<Int>()
    private fun bytes(data: ByteArray) { output.write(data); position += data.size }
    private fun ascii(text: String) = bytes(text.toByteArray(Charsets.US_ASCII))
    private fun begin(id: Int) {
        if (id == offsets.size) offsets.add(position) else offsets[id] = position
        ascii("$id 0 obj\n")
    }
    init { ascii("%PDF-1.4\n") }

    fun page(jpeg: ByteArray, width: Int, height: Int) {
        val id = offsets.size
        pages += id
        begin(id)
        ascii("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /PageImage ${id+1} 0 R >> >> /Contents ${id+2} 0 R >>\nendobj\n")
        begin(id + 1)
        ascii("<< /Type /XObject /Subtype /Image /Width $width /Height $height /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>\nstream\n")
        bytes(jpeg)
        ascii("\nendstream\nendobj\n")
        val paint = "q 595 0 0 842 0 0 cm /PageImage Do Q\n"
        begin(id + 2)
        ascii("<< /Length ${paint.length} >>\nstream\n${paint}endstream\nendobj\n")
    }

    fun finish() {
        check(pages.isNotEmpty())
        begin(1)
        ascii("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
        begin(2)
        ascii("<< /Type /Pages /Count ${pages.size} /Kids [${pages.joinToString(" ") { "$it 0 R" }}] >>\nendobj\n")
        val index = position
        ascii("xref\n0 ${offsets.size}\n0000000000 65535 f \n")
        offsets.drop(1).forEach { ascii(String.format(Locale.US, "%010d 00000 n \n", it)) }
        ascii("trailer\n<< /Size ${offsets.size} /Root 1 0 R >>\nstartxref\n$index\n%%EOF\n")
    }
}
