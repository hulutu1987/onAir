package com.fieldnews.reader

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as RasterColor
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Environment
import android.provider.MediaStore
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.*
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.util.UUID
import kotlin.math.min
import kotlin.math.roundToInt

private const val pageWidth = 1190
private const val pageHeight = 1684
private const val margin = 84
private const val usable = pageWidth - 2 * margin
private const val bottom = pageHeight - 152
private const val ink = 0xff121820.toInt()
private const val dim = 0xff485564.toInt()
private const val red = 0xffc63427.toInt()
private fun type(size: Float, color: Int, bold: Boolean = false) = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    textSize = size
    this.color = color
    typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
}

private fun Canvas.label(value: String, x: Float, y: Float, width: Float, paint: TextPaint) {
    drawText(TextUtils.ellipsize(value, paint, width, TextUtils.TruncateAt.END).toString(), x, y, paint)
}

private fun Canvas.imprint(name: String, opacity: Int) {
    val text = "onAir   /   " + name
    val paint = type(width * .046f, RasterColor.WHITE, true)
    val box = width * .78f
    val x = width * .11f
    val y = height * .5f
    save()
    rotate(-21f, width * .5f, y)
    paint.color = RasterColor.argb(opacity / 2, 0, 0, 0)
    label(text, x + 1f, y + 2f, box, paint)
    paint.color = RasterColor.argb(opacity, 255, 255, 255)
    label(text, x, y, box, paint)
    restore()
}

private fun writeImage(output: OutputStream, source: Bitmap, photo: DownloadPhoto) {
    val scale = min(1f, 2048f / maxOf(source.width, source.height))
    val width = (source.width * scale).roundToInt().coerceAtLeast(1)
    val height = (source.height * scale).roundToInt().coerceAtLeast(1)
    val result = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    try {
        val canvas = Canvas(result)
        canvas.drawColor(ink)
        canvas.drawBitmap(source, null, RectF(0f, 0f, width.toFloat(), height.toFloat()), Paint(Paint.FILTER_BITMAP_FLAG))
        canvas.imprint(photo.owner, 88)
        val size = min(width * .038f, height * .10f)
        val x = width * .04f
        val y = height - size * (if (photo.caption.isNotBlank()) 3.4f else 2.2f)
        canvas.drawRect(0f, y, width.toFloat(), height.toFloat(), Paint().apply { color = 0xc00c1016.toInt() })
        canvas.label("onAir   /   " + photo.owner, x, y + size * 1.45f, width - 2 * x, type(size, RasterColor.WHITE, true))
        if (photo.caption.isNotBlank()) canvas.label(photo.caption, x, y + size * 2.68f,
            width - 2 * x, type(size * .76f, RasterColor.WHITE))
        check(result.compress(Bitmap.CompressFormat.JPEG, 95, output))
    } finally { result.recycle() }
}

private suspend fun writeReport(output: OutputStream, story: DownloadReport, cover: Bitmap?) {
    val pdf = RasterPDF(output)
    val image = Bitmap.createBitmap(pageWidth, pageHeight, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(image)
    val body = type(32f, ink)
    val detail = type(24f, dim)
    val brand = type(35f, red, true)
    var position = 0
    var number = 0
    fun begin() {
        number++
        canvas.drawColor(RasterColor.WHITE)
        canvas.drawText("onAir", 84f, 83f, brand)
        canvas.label(story.publisher, 220f, 82f, 880f, type(26f, dim, true))
        canvas.drawRect(84f, 112f, 1106f, 115f, brand)
        position = 155
    }
    suspend fun emit() {
        currentCoroutineContext().ensureActive()
        canvas.imprint(story.publisher, 32)
        canvas.drawRect(84f, 1562f, 1106f, 1564f, detail)
        canvas.label("onAir   /   " + story.credit, 84f, 1618f, 909f, type(24f, ink, true))
        canvas.drawText(number.toString(), 1053f, 1618f, detail)
        val data = ByteArrayOutputStream()
        check(image.compress(Bitmap.CompressFormat.JPEG, 93, data))
        pdf.page(data.toByteArray(), pageWidth, pageHeight)
    }
    suspend fun block(value: String, paint: TextPaint = body, gap: Int = 27) {
        if (value.isBlank()) return
        val text = StaticLayout.Builder.obtain(value, 0, value.length, paint, usable)
            .setIncludePad(true).setLineSpacing(3f, 1.14f).build()
        var line = 0
        while (line < text.lineCount) {
            val first = text.getLineTop(line)
            var end = line
            while (end < text.lineCount && position + text.getLineBottom(end) - first <= bottom) end++
            if (end == line) {
                check(position > 155) { "Unsupported font metrics" }
                emit()
                begin()
                continue
            }
            val used = text.getLineBottom(end - 1) - first
            canvas.save()
            canvas.clipRect(margin, position, margin + usable, position + used)
            canvas.translate(margin.toFloat(), (position - first).toFloat())
            text.draw(canvas)
            canvas.restore()
            line = end
            position += used
        }
        position += gap
    }
    try {
        begin()
        block(story.title, type(52f, ink, true), 15)
        block(story.source + "   ·   " + story.published, detail)
        if (cover != null && story.photos.isNotEmpty()) {
            val photo = story.photos.first()
            val ratio = min(usable.toFloat() / cover.width, 515f / cover.height)
            val w = cover.width * ratio
            val h = cover.height * ratio
            if (position + h + 90 > bottom) { emit(); begin() }
            val left = (pageWidth - w) / 2
            canvas.drawBitmap(cover, null, RectF(left, position.toFloat(), left + w, position + h), Paint(Paint.FILTER_BITMAP_FLAG))
            position += h.roundToInt() + 14
            block(listOf("Photo · " + photo.owner, photo.caption).filter { it.isNotBlank() }.joinToString("  /  "), detail)
        }
        if (story.summaryOnly) block("Summary", type(26f, red, true), 12)
        story.paragraphs.forEach { block(it) }
        block(story.credit, type(26f, ink, true), 11)
        story.sources.forEach { block(it, detail, 8) }
        emit()
        pdf.finish()
    } finally { image.recycle() }
}

private suspend fun saveToDownloads(context: Context, pdf: Boolean, write: suspend (OutputStream) -> Unit) =
    withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val ext = if (pdf) "pdf" else "jpg"
        val name = "onAir-" + UUID.randomUUID().toString().take(10) + "." + ext
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, if (pdf) "application/pdf" else "image/jpeg")
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/onAir")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val item = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
        try {
            checkNotNull(resolver.openOutputStream(item)).buffered().use { write(it) }
            ensureActive()
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            check(resolver.update(item, values, null, null) == 1)
            name
        } catch (e: Throwable) {
            runCatching { resolver.delete(item, null, null) }
            throw e
        }
    }

@Composable
internal fun DownloadActions(vm: NewsVM, story: DownloadReport) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var working by remember { mutableStateOf(false) }
    var info by remember { mutableStateOf("") }
    var menu by remember { mutableStateOf(false) }
    fun save(photo: DownloadPhoto? = null) {
        if (working) return
        working = true
        info = ""
        scope.launch {
            try {
                val image = (photo ?: story.photos.firstOrNull())?.let { vm.bitmap(it.path) }
                if (photo != null && image == null) { info = "Image unavailable. Reconnect and try again."; return@launch }
                val name = saveToDownloads(context, photo == null) { output ->
                    if (photo == null) writeReport(output, story, image)
                    else writeImage(output, requireNotNull(image), photo)
                }
                info = "Saved to Downloads / onAir / $name"
                vm.message(info)
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { info = "Couldn’t save. Check your storage and try again." }
            finally { working = false }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            OutlinedButton(onClick = { save() }, enabled = !working && !story.loading,
                modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("download.pdf"),
                contentPadding = PaddingValues(7.dp)) {
                Icon(Icons.Outlined.Download, null, Modifier.size(18.dp), tint = Signal)
                Text(if (story.summaryOnly && !story.loading) "  Save summary PDF" else "  Save as PDF",
                    color = Ink, fontWeight = FontWeight.SemiBold)
            }
            if (story.photos.isNotEmpty()) Box(Modifier.weight(1f)) {
                OutlinedButton(onClick = { if (story.photos.size == 1) save(story.photos.first()) else menu = true },
                    enabled = !working, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("download.image"),
                    contentPadding = PaddingValues(7.dp)) {
                    Icon(Icons.Outlined.Download, null, Modifier.size(18.dp), tint = Signal)
                    Text("  Save image", color = Ink, fontWeight = FontWeight.SemiBold)
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    story.photos.forEachIndexed { index, photo ->
                        DropdownMenuItem(text = { Text("Image ${index + 1}" + photo.caption.takeIf { it.isNotBlank() }
                            ?.let { " · $it" }.orEmpty(), maxLines = 2, overflow = TextOverflow.Ellipsis) },
                            onClick = { menu = false; save(photo) })
                    }
                }
            }
        }
        if (working) LinearProgressIndicator(Modifier.fillMaxWidth(), color = Signal)
        Text(info.ifBlank { if (story.loading) "Waiting for the full story…"
            else "Downloads include the original source and an onAir watermark. PDFs use the original language." },
            color = Muted, fontSize = 13.sp, lineHeight = 18.sp)
    }
}
