package com.fieldnews.reader

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color as PaintColor
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.util.UUID

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ArticleShare(vm: NewsVM, story: JSONObject, report: DownloadReport? = null, close: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val link = vm.permalink(story)
    val correction = story.correction()
    val title = story.str("title")
    val identity = listOf(link, title, story.str("summary"), story.str("review"), correction.toString())
    var images by remember(identity) { mutableStateOf<Pair<Bitmap, Bitmap>?>(null) }
    var failed by remember(identity) { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    var saving by remember { mutableStateOf(false) }
    var copied by remember(link) { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val publicCard = link.isNotBlank() && StoryLinks.card(story.str("id")) == link
    fun copyLink() {
        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(title, link))
        copied = true
    }
    LaunchedEffect(identity, attempt) {
        failed = false
        try {
            images = withContext(Dispatchers.Default) {
                val design = ShareDesign(context, story, link)
                design.draw(true) to design.draw(false)
            }
        } catch (c: CancellationException) { throw c }
        catch (_: Exception) { failed = true }
    }

    fun share(image: Bitmap? = null) {
        if (saving) return
        saving = true
        error = ""
        scope.launch {
            try {
                val send = if (image == null) linkIntent(link, title) else {
                    val uri = withContext(Dispatchers.IO) {
                        val directory = File(context.cacheDir, "share").apply { mkdirs() }
                        directory.listFiles()?.filter { it.isFile && (it.name.startsWith("newsman-") || it.name.startsWith("onAir-")) &&
                            it.lastModified() < System.currentTimeMillis() - 86_400_000 }?.forEach { it.delete() }
                        val file = File(directory, "onAir-${UUID.randomUUID()}.png")
                        file.outputStream().buffered().use { check(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                        FileProvider.getUriForFile(context, context.packageName + ".files", file)
                    }
                    Intent(Intent.ACTION_SEND).apply {
                        type = "image/png"
                        clipData = ClipData.newUri(context.contentResolver, title, uri)
                        putExtra(Intent.EXTRA_SUBJECT, title)
                        putExtra(Intent.EXTRA_STREAM, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                }
                context.startActivity(Intent.createChooser(send, "Share story"))
            } catch (c: CancellationException) { throw c }
            catch (_: Exception) { error = "Could not open sharing. Try another format." }
            finally { saving = false }
        }
    }

    ModalBottomSheet(
        onDismissRequest = close, containerColor = Color.White, contentColor = Ink,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ) {
        Column(
            Modifier.align(Alignment.CenterHorizontally).widthIn(max = 520.dp)
                .fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Share story", fontSize = 22.sp, fontWeight = FontWeight.Bold, color = Ink, modifier = Modifier.weight(1f))
                TextButton(onClick = close, modifier = Modifier.testTag("share.close")) { Text("Done", color = Signal) }
            }
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Paper).padding(14.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Image(painterResource(R.drawable.mark), "onAir",
                    Modifier.size(54.dp).clip(RoundedCornerShape(14.dp)))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(title, color = Ink, fontSize = 16.sp, fontWeight = FontWeight.Bold,
                        lineHeight = 20.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    Text(byline(story) + "  ·  " + stamp(story.str("publishedAt"), true),
                        color = Muted, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
            if (report != null) DownloadActions(vm, report)
            if (correction != null) Text(correction.str("note"), color = Signal, fontSize = 15.sp)
            if (link.isNotBlank()) {
                Text(when {
                    publicCard -> "Anyone with the link can read this story. Card previews depend on the receiving app."
                    link.startsWith("onair:") -> "This link only opens in onAir connected to the same service."
                    else -> "Share the original source link."
                }, fontSize = 13.sp, lineHeight = 18.sp, color = Muted)
                ShareShortcuts(link, title, !saving, ::copyLink) { share() }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = { share() }, enabled = !saving,
                        colors = ButtonDefaults.buttonColors(containerColor = Signal, contentColor = Color.White),
                        modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("share.permalink")) {
                        Icon(Icons.Default.Share, null, Modifier.size(18.dp))
                        Text("  Share link", fontWeight = FontWeight.SemiBold)
                    }
                    OutlinedButton(onClick = ::copyLink, modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("share.copy")) {
                        Icon(if (copied) Icons.Default.Check else Icons.Default.ContentCopy, null, Modifier.size(18.dp), tint = Ink)
                        Text(if (copied) "  Copied" else "  Copy link", color = Ink, fontWeight = FontWeight.SemiBold)
                    }
                }
            } else Text("This story has no shareable link.", color = Muted)
            if (saving) LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = Signal)
            if (error.isNotBlank()) Text(error, color = Signal)
            HorizontalDivider(color = Hairline)
            Text("Share as an image", fontWeight = FontWeight.Bold, color = Ink, fontSize = 16.sp)
            val previews = images
            if (previews != null) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                for ((name, picture) in listOf("News card" to previews.first, "Image" to previews.second)) {
                    val tag = if (name == "News card") "card" else "image"
                    Column(
                        Modifier.weight(1f).testTag("share.$tag").clickable(enabled = !saving, onClickLabel = "Share $name") { share(picture) },
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Image(
                            picture.asImageBitmap(), "Share $name", contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxWidth().aspectRatio(.8f).clip(RoundedCornerShape(12.dp)).background(Paper)
                        )
                        Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.Share, null, Modifier.size(16.dp), tint = Signal)
                            Text(if (tag == "card" && link.isNotBlank()) "  QR card" else "  $name",
                                color = Signal, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        }
                    }
                }
            } else if (failed) {
                TextButton(onClick = { attempt++ }) { Text("Try preparing the images again") }
            } else Box(Modifier.fillMaxWidth().height(172.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = Ink)
            }

        }
    }
}

// Typeset the original words, publisher and date without republishing artwork or private avatars.
internal class ShareDesign(context: Context, private val story: JSONObject, private val link: String) {
    private val options = BitmapFactory.Options().apply { inScaled = false }
    private val mark = BitmapFactory.decodeResource(context.resources, R.drawable.mark, options)
    private val correction = story.correction()
    private val review = story.optJSONObject("review")
    private val red = Signal.toArgb()
    private val ink = Ink.toArgb()
    private val white = PaintColor.WHITE
    private val label = when {
        correction != null -> "Editorial correction"
        review?.str("sourceStatus") == "matched" -> "Source matched"
        review?.str("sourceStatus") == "account" -> "Source account matched"
        else -> ""
    }
    private lateinit var canvas: Canvas
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private fun crop(bitmap: Bitmap, bounds: RectF, radius: Float = 0f) {
        val scale = maxOf(bounds.width() / bitmap.width, bounds.height() / bitmap.height)
        val x = bounds.centerX() - bitmap.width * scale / 2
        val y = bounds.centerY() - bitmap.height * scale / 2
        canvas.save()
        canvas.clipPath(Path().apply { addRoundRect(bounds, radius, radius, Path.Direction.CW) })
        canvas.drawBitmap(bitmap, null, RectF(x, y, x + bitmap.width * scale, y + bitmap.height * scale), fill)
        canvas.restore()
    }
    private fun brush(size: Float, color: Int, bold: Boolean = false) = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        textSize = size
        typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
    }
    private fun layout(value: String, size: Float, color: Int, width: Int, lines: Int, bold: Boolean = false) =
        StaticLayout.Builder.obtain(value, 0, value.length, brush(size, color, bold), width)
            .setMaxLines(lines).setEllipsize(TextUtils.TruncateAt.END).setIncludePad(false).build()

    private fun write(text: StaticLayout, y: Float): Float {
        canvas.save()
        canvas.translate(54f, y)
        text.draw(canvas)
        canvas.restore()
        return y + text.height
    }
    private fun badge(x: Float, y: Float) {
        if (label.isBlank()) return
        val text = brush(35f, white, true)
        fill.color = if (correction != null) red else 0xE61B202A.toInt()
        canvas.drawRoundRect(x, y, x + text.measureText(label) + 54, y + 72, 36f, 36f, fill)
        canvas.drawText(label, x + 27, y + 48, text)
    }
    private fun credit(y: Float, color: Int, width: Int) {
        var next = write(layout(byline(story), 40f, color, width, 2, true), y) + 6
        story.optJSONObject("forwardedBy")?.let {
            next = write(layout("Reposted by " + it.str("name"), 32f, color, width, 1), next) + 6
        }
        write(layout(stamp(story.str("publishedAt"), true), 33f, color, width, 1), next)
    }
    private fun qr() {
        if (link.isEmpty() || link.toByteArray().size > 220) return
        val hints = mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M, EncodeHintType.CHARACTER_SET to "UTF-8")
        val matrix = QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, 190, 190, hints)
        val pixels = IntArray(190 * 190) { if (matrix[it % 190, it / 190]) PaintColor.BLACK else white }
        canvas.drawBitmap(Bitmap.createBitmap(pixels, 190, 190, Bitmap.Config.ARGB_8888), 836f, 1106f, null)
    }
    fun draw(card: Boolean): Bitmap {
        val output = Bitmap.createBitmap(1080, if (card) 1350 else 1080, Bitmap.Config.ARGB_8888)
        canvas = Canvas(output)
        val color = if (card) ink else white
        canvas.drawColor(if (card) white else ink)
        fill.color = red
        canvas.drawRect(54f, 170f, 1026f, 177f, fill)
        crop(mark, RectF(54f, 54f, 123f, 123f), 18f)
        canvas.drawText("onAir", 141f, 110f, brush(63f, color, true).apply { letterSpacing = -.04f })
        val category = (topics[story.str("topic")] ?: story.str("topic")).uppercase()
        canvas.drawText(category, 1026f, 100f, brush(33f, color, true).apply { textAlign = Paint.Align.RIGHT; letterSpacing = .08f })
        val headline = story.str("title")
        var size = if (card) 82f else 81f
        fun title() = layout(headline, size, color, 972, if (card) 6 else 5, true)
        var header = title()
        while (size > (if (card) 49 else 57) && (header.getEllipsisCount(header.lineCount - 1) > 0 ||
            header.height > (if (card) 472 else 420))) {
            size -= 2f
            header = title()
        }
        if (card) {
            badge(54f, 228f)
            val y = write(header, if (label.isBlank()) 237f else 339f) + 36f
            val brief = if (correction != null) correction.str("note") else story.str("summary")
                .takeIf { !story.optBoolean("linkShared") && it != headline }.orEmpty()
            if (brief.isNotBlank()) {
                var lines = 6
                fun paragraph() = layout(brief, 43f, if (correction != null) red else Muted.toArgb(), 972, lines)
                var excerpt = paragraph()
                while (lines > 1 && excerpt.height + y > 1056) { lines--; excerpt = paragraph() }
                write(excerpt, y)
            }
            fill.color = 0x25606060
            canvas.drawRect(54f, 1074f, 1026f, 1077f, fill)
            credit(1106f, ink, 760)
            qr()
        } else {
            val y = 760f - header.height
            badge(54f, y - 110f)
            write(header, y)
            fill.color = red
            canvas.drawRect(54f, 794f, 168f, 806f, fill)
            credit(837f, white, 765)
        }
        return output
    }
}
