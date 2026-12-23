package com.fieldnews.reader

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas as PhotoCanvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.ImageDecoder
import android.graphics.Paint
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.*
import java.io.ByteArrayOutputStream
import kotlin.math.*

private val aspects = linkedMapOf("Original" to 0f, "16∶9" to 16f / 9, "4∶3" to 4f / 3, "1∶1" to 1f, "3∶4" to 3f / 4)
private data class Effects(
    val turns: Int = 0, val aspect: Float = 0f, val x: Float = .5f, val y: Float = .5f,
    val zoom: Float = 1f, val brightness: Float = 0f, val contrast: Float = 1f, val saturation: Float = 1f
)

// Preview and export share the same framing coordinates in rotated source pixels.
private class PhotoFrame(private val image: Bitmap, private val fx: Effects) {
    val w = (if (fx.turns % 2 == 0) image.width else image.height).toFloat()
    val h = (if (fx.turns % 2 == 0) image.height else image.width).toFloat()
    val ratio = if (fx.aspect == 0f) w / h else fx.aspect
    val cw = min(w, h * ratio) / fx.zoom
    val ch = cw / ratio
    fun scale(width: Int, height: Int) = min(width / cw, height / ch)
    fun draw(canvas: PhotoCanvas, width: Int, height: Int, export: Boolean = false) {
        val c = fx.contrast
        val offset = 255f * (fx.brightness + .5f * (1f - c))
        val adjustment = ColorMatrix().apply {
            setSaturation(fx.saturation)
            postConcat(ColorMatrix(floatArrayOf(
                c, 0f, 0f, 0f, offset, 0f, c, 0f, 0f, offset, 0f, 0f, c, 0f, offset, 0f, 0f, 0f, 1f, 0f)))
        }
        val paint = Paint(Paint.FILTER_BITMAP_FLAG).apply { colorFilter = ColorMatrixColorFilter(adjustment) }
        val factor = scale(width, height)
        canvas.save()
        if (export) canvas.scale(width / cw, height / ch)
        else {
            canvas.translate((width - cw * factor) / 2f, (height - ch * factor) / 2f)
            canvas.scale(factor, factor)
        }
        canvas.clipRect(0f, 0f, cw, ch)
        canvas.drawColor(android.graphics.Color.WHITE)
        canvas.translate(w / 2 - (w - cw) * fx.x, h / 2 - (h - ch) * fx.y)
        canvas.rotate(90f * fx.turns)
        canvas.drawBitmap(image, -image.width / 2f, -image.height / 2f, paint)
        canvas.restore()
    }

    fun jpeg(): ByteArray {
        val buffer = ByteArrayOutputStream()
        for (size in listOf(2048, 1280)) {
            val factor = min(1f, size / max(w, h))
            val out = Bitmap.createBitmap(max(1, (cw * factor).roundToInt()), max(1, (ch * factor).roundToInt()), Bitmap.Config.ARGB_8888)
            try {
                draw(PhotoCanvas(out), out.width, out.height, true)
                for (q in listOf(90, 78, 62)) {
                    buffer.reset()
                    if (out.compress(Bitmap.CompressFormat.JPEG, q, buffer) && buffer.size() <= 2_000_000)
                        return buffer.toByteArray()
                }
            } finally {
                out.recycle()
            }
        }
        error("Please use a smaller image.")
    }
}

@Composable
internal fun DraftImage(photo: EditorPhoto, modifier: Modifier, scale: ContentScale = ContentScale.FillWidth) {
    val bitmap by produceState<Bitmap?>(null, photo.id, scale) {
        value = withContext(Dispatchers.Default) {
            val options = BitmapFactory.Options().apply { inSampleSize = if (scale == ContentScale.Crop) 2 else 1 }
            BitmapFactory.decodeByteArray(photo.jpeg, 0, photo.jpeg.size, options)
        }
    }
    val b = bitmap
    if (b == null) Box(modifier.height(120.dp).background(Muted.copy(alpha = .15f)))
    else Image(b.asImageBitmap(), photo.caption.ifBlank { "Story photo" }, modifier, contentScale = scale)
}

private data class EditInput(val image: Bitmap, val index: Int, val existing: EditorPhoto?)

@Composable
internal fun EditorPhotos(photos: List<EditorPhoto>, onChange: (List<EditorPhoto>) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var edit by remember { mutableStateOf<EditInput?>(null) }
    var loading by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var remove by remember { mutableIntStateOf(-1) }
    fun open(index: Int, load: () -> Bitmap) {
        if (loading) return
        loading = true
        failed = false
        scope.launch {
            try {
                val b = withContext(Dispatchers.IO) { load() }
                edit = EditInput(b, index, photos.getOrNull(index))
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                failed = true
            } finally {
                loading = false
            }
        }
    }
    val pick = rememberLauncherForActivityResult(PickVisualMedia()) { uri ->
        if (uri != null) open(photos.size) {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
                val w = info.size.width
                val h = info.size.height
                val shrink = min(1f, 2048f / max(w, h))
                decoder.setTargetSize(max(1, (w * shrink).roundToInt()), max(1, (h * shrink).roundToInt()))
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }.apply { density = Bitmap.DENSITY_NONE }
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Text("Photos  " + photos.size + " / 4", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
        TextButton(enabled = photos.size < 4 && !loading, onClick = { pick.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }) {
            Icon(Icons.Default.AddPhotoAlternate, null)
            Text("  Add photo")
        }
    }
    if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (failed) Text("Couldn’t open this photo. Choose another image.", color = Signal)
    photos.forEachIndexed { index, p ->
        key(p.id) {
            Row(Modifier.fillMaxWidth().padding(bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).clickable(enabled = !loading, onClickLabel = "Edit photo") {
                    open(index) { checkNotNull(BitmapFactory.decodeByteArray(p.jpeg, 0, p.jpeg.size)).apply { density = Bitmap.DENSITY_NONE } }
                }, verticalAlignment = Alignment.CenterVertically) {
                    DraftImage(p, Modifier.size(76.dp, 60.dp).clip(RoundedCornerShape(6.dp)), ContentScale.Crop)
                    Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                        Text(if (index == 0) "Cover" else "Photo " + (index + 1), style = MaterialTheme.typography.labelLarge, color = Ink)
                        Text(p.caption.ifBlank { "Edit photo & credit" }, maxLines = 2, style = MaterialTheme.typography.bodySmall, color = Muted)
                    }
                }
                if (index > 0) IconButton(enabled = !loading, onClick = {
                    onChange(photos.toMutableList().apply { add(index - 1, removeAt(index)) })
                }) { Icon(Icons.Default.ArrowUpward, "Move photo up") }
                IconButton(enabled = !loading, onClick = { remove = index }) { Icon(Icons.Default.Close, "Remove photo") }
            }
        }
    }
    if (remove in photos.indices) AlertDialog(onDismissRequest = { remove = -1 },
        title = { Text("Remove this photo?") },
        confirmButton = { TextButton(onClick = { onChange(photos.filterIndexed { i, _ -> i != remove }); remove = -1 }) { Text("Remove") } },
        dismissButton = { TextButton(onClick = { remove = -1 }) { Text("Cancel") } })
    edit?.let { input ->
        PhotoStudio(input, { edit = null }) { photo, cover ->
            val updated = photos.toMutableList()
            if (input.existing != null) updated.removeAt(input.index)
            updated.add(if (cover) 0 else input.index, photo)
            onChange(updated)
            edit = null
        }
    }
}

@Composable
private fun PhotoStudio(input: EditInput, close: () -> Unit, save: (EditorPhoto, Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    var effects by remember { mutableStateOf(Effects()) }
    var cover by remember { mutableStateOf(input.index == 0) }
    var caption by remember { mutableStateOf(input.existing?.caption.orEmpty()) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val count = caption.editorCount()
    Dialog(onDismissRequest = { if (!busy) close() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = Paper) {
            Column(Modifier.safeDrawingPadding().imePadding()) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton(onClick = close, enabled = !busy) { Text("Cancel") }
                    Text("Edit photo", style = MaterialTheme.typography.titleMedium)
                    TextButton(enabled = !busy && count <= 150, onClick = {
                        busy = true
                        val fx = effects
                        val note = caption.trim()
                        scope.launch {
                            try {
                                val photo = if (fx == Effects() && input.existing != null) input.existing.copy(caption = note)
                                else withContext(Dispatchers.Default) { EditorPhoto(PhotoFrame(input.image, fx).jpeg(), note) }
                                save(photo, cover)
                            } catch (e: Exception) {
                                if (e is CancellationException) throw e
                                failed = true
                            } finally {
                                busy = false
                            }
                        }
                    }) { Text("Done") }
                }
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                if (failed) Text("Couldn’t save the photo. Try a smaller image.", color = Signal)
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Canvas(Modifier.fillMaxWidth().height(280.dp).background(Color.Black).pointerInput(input.image, busy) {
                        if (!busy) detectTransformGestures { _, pan, zoom, _ ->
                            val frame = PhotoFrame(input.image, effects)
                            val scale = frame.scale(size.width, size.height)
                            effects = effects.copy(
                                zoom = (effects.zoom * zoom).coerceIn(1f, 4f),
                                x = if (frame.w - frame.cw < 1) .5f else (effects.x - pan.x / ((frame.w - frame.cw) * scale)).coerceIn(0f, 1f),
                                y = if (frame.h - frame.ch < 1) .5f else (effects.y - pan.y / ((frame.h - frame.ch) * scale)).coerceIn(0f, 1f)
                            )
                        }
                    }) {
                        drawIntoCanvas { PhotoFrame(input.image, effects).draw(it.nativeCanvas, size.width.toInt(), size.height.toInt()) }
                    }
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            aspects.forEach { (name, aspect) ->
                                FilterChip(selected = effects.aspect == aspect, enabled = !busy, label = { Text(name) },
                                    onClick = { effects = effects.copy(aspect = aspect, x = .5f, y = .5f) })
                            }
                        }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            IconButton(enabled = !busy, onClick = { effects = effects.copy(turns = (effects.turns + 1) % 4, x = .5f, y = .5f) }) {
                                Icon(Icons.Default.RotateRight, "Rotate")
                            }
                            Text("Zoom and drag to crop", Modifier.weight(1f), color = Muted, style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = { effects = Effects() }, enabled = !busy) { Text("Reset") }
                        }
                        PhotoSlider("Zoom", effects.zoom, 1f..4f, busy) { effects = effects.copy(zoom = it) }
                        PhotoSlider("Brightness", effects.brightness, -.35f.. .35f, busy) { effects = effects.copy(brightness = it) }
                        PhotoSlider("Contrast", effects.contrast, .5f..1.5f, busy) { effects = effects.copy(contrast = it) }
                        PhotoSlider("Saturation", effects.saturation, 0f..2f, busy) { effects = effects.copy(saturation = it) }
                        OutlinedTextField(value = caption, onValueChange = { caption = it }, maxLines = 4, enabled = !busy,
                            modifier = Modifier.fillMaxWidth(), label = { Text("Caption and photo credit (optional)") }, isError = count > 150)
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = cover, enabled = !busy && input.index != 0, onCheckedChange = { cover = it })
                            Text("Use as cover", Modifier.weight(1f))
                            Text("$count / 150", color = if (count > 150) Signal else Muted)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PhotoSlider(label: String, value: Float, range: ClosedFloatingPointRange<Float>, busy: Boolean, change: (Float) -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.width(92.dp), style = MaterialTheme.typography.bodyMedium)
        Slider(value, change, Modifier.weight(1f), enabled = !busy, valueRange = range)
        Text("%.2f".format(value), modifier = Modifier.padding(start = 6.dp).width(42.dp), style = MaterialTheme.typography.bodySmall)
    }
}
