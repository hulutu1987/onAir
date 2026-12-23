package com.fieldnews.reader

import android.content.Context
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.genai.common.DownloadCallback
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.common.GenAiException
import com.google.mlkit.genai.proofreading.*
import com.google.mlkit.nl.languageid.LanguageIdentification
import kotlinx.coroutines.*
import java.util.Locale
import java.util.concurrent.TimeUnit

internal enum class EditorialTool(val title: String) {
    Replace("Find and replace"), Spelling("Spelling"), Translate("Translate")
}

@Composable
internal fun EditorialTools(tool: EditorialTool, text: EditorText, dismiss: () -> Unit, apply: (EditorText) -> Unit) {
    Column(Modifier.fillMaxSize().background(Color.White).imePadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.widthIn(max = 736.dp).fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = dismiss) { Icon(Icons.Default.Close, "Cancel", tint = Signal) }
            Text(tool.title, color = Ink, style = MaterialTheme.typography.titleMedium)
        }
        HorizontalDivider()
        Column(Modifier.widthIn(max = 730.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            when (tool) {
                EditorialTool.Replace -> ReplaceTool(text, apply)
                EditorialTool.Spelling -> SpellingTool(text, apply)
                EditorialTool.Translate -> TranslateTool(text, apply)
            }
        }
    }
}

@Composable
private fun ToolText(label: String, text: EditorText) {
    Text(label, color = Signal, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (text.title.isNotEmpty()) Text(text.title, color = Ink, style = MaterialTheme.typography.titleLarge)
            if (text.body.isNotEmpty()) Text(text.body, color = Ink, fontSize = 17.sp, lineHeight = 24.sp)
        }
    }
}

@Composable
private fun ReplaceTool(text: EditorText, apply: (EditorText) -> Unit) {
    var find by remember { mutableStateOf("") }
    var replacement by remember { mutableStateOf("") }
    val n = remember(find) {
        if (find.isEmpty()) 0 else Regex(Regex.escape(find)).let {
            it.findAll(text.title).count() + it.findAll(text.body).count()
        }
    }
    val tooLarge = (replacement.editorCount() - find.editorCount()).toLong() * n > 8_000L
    val next = remember(find, replacement) {
        if (n == 0 || tooLarge) null else EditorText(text.title.replace(find, replacement), text.body.replace(find, replacement))
    }
    OutlinedTextField(value = find, onValueChange = { find = it }, label = { Text("Find") },
        modifier = Modifier.fillMaxWidth(), singleLine = true)
    OutlinedTextField(value = replacement, onValueChange = { replacement = it.replace('\n', ' ') },
        label = { Text("Replace with") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
    if (tooLarge) Text("The replacement is too long.", color = Signal)
    else Text("$n " + (if (n == 1) "match" else "matches") + " across the headline and story. Case sensitive.", color = Muted)
    Button(enabled = next != null && next != text, onClick = { next?.let(apply) }) { Text("Replace all") }
    HorizontalDivider()
    ToolText(if (next == null) "Original" else "Preview", next ?: text)
}

private val languagesForDraft = linkedMapOf(
    "en" to "English", "zh" to "Simplified Chinese", "ja" to "Japanese", "ko" to "Korean",
    "es" to "Spanish", "fr" to "French", "de" to "German", "ar" to "Arabic",
    "ru" to "Russian", "it" to "Italian", "pt" to "Portuguese"
)

@Composable
private fun TranslateTool(text: EditorText, apply: (EditorText) -> Unit) {
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var menu by remember { mutableStateOf(false) }
    var target by remember {
        val source = text.title + text.body
        val preferred = Locale.getDefault().language.takeIf { it != "en" && it in languagesForDraft } ?: "zh"
        mutableStateOf(if (source.count { it in 'a'..'z' || it in 'A'..'Z' } > source.count { it.isLetter() } / 2) preferred else "en")
    }
    var running by remember { mutableStateOf(false) }
    var output by remember { mutableStateOf<EditorText?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var download by remember { mutableStateOf(false) }

    fun translate(allowDownload: Boolean) {
        error = null
        running = true
        output = null
        scope.launch {
            try {
                // One source-language detection for both fields keeps short headlines translatable.
                val source = text.title + "\n" + text.body
                val result = translateText(source, target, allowDownload)
                check(result.contains('\n'))
                output = EditorText(result.substringBefore('\n'), result.substringAfter('\n'))
            } catch (e: LanguagePackRequired) {
                download = true
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = "Couldn’t translate the story. Check your language files or choose another language."
            } finally {
                running = false
            }
        }
    }
    Box {
        OutlinedButton(onClick = { menu = true }, enabled = !running) {
            Text("Translate to  " + languagesForDraft[target])
            Icon(Icons.Default.KeyboardArrowDown, null)
        }
        DropdownMenu(menu, onDismissRequest = { menu = false }) {
            languagesForDraft.forEach { (code, label) ->
                DropdownMenuItem(text = { Text(label) }, onClick = {
                    target = code
                    menu = false
                    output = null
                    error = null
                })
            }
        }
    }
    if (running) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        Text("Preparing languages and translating on this device…", color = Muted)
    } else if (output == null) Button(onClick = { translate(false) }) { Text("Translate") }
    error?.let { Text(it, color = Signal) }
    output?.let { result ->
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { apply(result) }) { Text("Use translation") }
            TextButton(onClick = {
                clipboard.setText(AnnotatedString(listOf(result.title, result.body).filter { it.isNotBlank() }.joinToString("\n")))
            }) { Text("Copy") }
        }
        ToolText("Translation", result)
    }
    HorizontalDivider()
    ToolText("Original", text)
    if (download) AlertDialog(onDismissRequest = { download = false }, title = { Text("Download language files?") },
        text = { Text("Translation runs on your device. Download the required language files to continue.") },
        dismissButton = { TextButton(onClick = { download = false }) { Text("Cancel") } },
        confirmButton = { TextButton(onClick = { download = false; translate(true) }) { Text("Download") } })
}

private data class Correction(val headline: Boolean, val at: Int, val old: String, val new: String, val context: String) {
    val end get() = at + old.length
}

private class CheckResult {
    val corrections = mutableListOf<Correction>()
    var note = "On-device AI is unavailable for this text. Checked common English and Chinese spelling locally."
    var downloadable = false

    fun add(headline: Boolean, source: String, at: Int, old: String, new: String) {
        if (corrections.size >= 100 || old == new || old.length !in 1..24 || new.length !in 1..24 ||
            kotlin.math.abs(old.length - new.length) > 2 || (old + new).any { !it.isLetter() }) return
        val end = at + old.length
        if (corrections.any { it.headline == headline && it.at < end && it.end > at }) return
        val left = source.substring(0, at)
        val right = source.substring(end)
        fun Char.word() = isLetterOrDigit() || this == '_'
        if (old.all { it.code < 128 } && (left.lastOrNull()?.word() == true || right.firstOrNull()?.word() == true)) return
        val token = left.takeLastWhile { !it.isWhitespace() } + old + right.takeWhile { !it.isWhitespace() }
        if (token.any { it in "@#/" } || token.contains("www.", ignoreCase = true)) return
        corrections += Correction(headline, at, old, new, left.takeLast(22) + old + right.take(22))
    }
}

private val newsroomSpelling = mapOf(
    "报到称" to "报道称", "据报到" to "据报道", "震憾" to "震撼", "截止目前" to "截至目前", "迫不急待" to "迫不及待",
    "再接再励" to "再接再厉", "一如继往" to "一如既往", "名符其实" to "名副其实", "不径而走" to "不胫而走",
    "做为" to "作为", "按步就班" to "按部就班", "首屈一旨" to "首屈一指", "一愁莫展" to "一筹莫展",
    "一泄千里" to "一泻千里", "错别子" to "错别字", "的的" to "的", "以经" to "已经", "因该" to "应该",
    "一股作气" to "一鼓作气", "部暑工作" to "部署工作", "应急予案" to "应急预案", "既将" to "即将",
    "形势严竣" to "形势严峻", "防患于未燃" to "防患于未然", "迫在眉捷" to "迫在眉睫", "度过难关" to "渡过难关",
    "teh" to "the", "recieve" to "receive", "recieved" to "received", "govemment" to "government",
    "goverment" to "government", "annouced" to "announced", "developement" to "development",
    "reportd" to "reported", "seperate" to "separate", "tommorow" to "tomorrow", "untill" to "until",
    "occured" to "occurred", "becuase" to "because", "commitee" to "committee", "publically" to "publicly",
    "emergancy" to "emergency", "officals" to "officials", "authorites" to "authorities"
)

private fun review(context: Context, text: EditorText, download: Boolean): CheckResult {
    val result = CheckResult()
    val fields = listOf(true to text.title, false to text.body)
    fields.forEach { (headline, source) ->
        newsroomSpelling.forEach { (old, replacement) ->
            var at = source.indexOf(old, ignoreCase = true)
            while (at >= 0 && result.corrections.size < 100) {
                val original = source.substring(at, at + old.length)
                val change = when {
                    original == old -> replacement
                    original == old.uppercase() -> replacement.uppercase()
                    else -> replacement.replaceFirstChar { it.uppercase() }
                }
                result.add(headline, source, at, original, change)
                at = source.indexOf(old, at + old.length, true)
            }
        }
    }
    try {
        val detector = LanguageIdentification.getClient()
        val language = try {
            Tasks.await(detector.identifyLanguage(text.title + "\n" + text.body), 4, TimeUnit.SECONDS)
        } finally { detector.close() }
        val code = when (language) {
            "en" -> ProofreaderOptions.Language.ENGLISH
            "es" -> ProofreaderOptions.Language.SPANISH
            "it" -> ProofreaderOptions.Language.ITALIAN
            "fr" -> ProofreaderOptions.Language.FRENCH
            "ja" -> ProofreaderOptions.Language.JAPANESE
            "ko" -> ProofreaderOptions.Language.KOREAN
            "de" -> ProofreaderOptions.Language.GERMAN
            else -> return result
        }
        val proof = Proofreading.getClient(ProofreaderOptions.builder(context)
            .setInputType(ProofreaderOptions.InputType.KEYBOARD).setLanguage(code).build())
        try {
            if (proof.checkFeatureStatus().get(6, TimeUnit.SECONDS) == FeatureStatus.DOWNLOADABLE) {
                result.downloadable = true
                if (!download) return result
                val cb = object : DownloadCallback {
                    override fun onDownloadStarted(bytesToDownload: Long) {}
                    override fun onDownloadProgress(totalBytesDownloaded: Long) {}
                    override fun onDownloadCompleted() {}
                    override fun onDownloadFailed(e: GenAiException) {}
                }
                proof.downloadFeature(cb).get(10, TimeUnit.MINUTES)
                result.downloadable = false
            }
            if (proof.checkFeatureStatus().get(6, TimeUnit.SECONDS) != FeatureStatus.AVAILABLE) return result
            val words = Regex("\\p{L}+")
            var checked = 0
            var skipped = false
            for ((headline, source) in fields) {
                if (source.isBlank()) continue
                var start = 0
                while (start < source.length) {
                    var end = minOf(start + 320, source.length)
                    if (end < source.length) {
                        val stop = source.lastIndexOfAny(charArrayOf(' ', '\n', '.', '。'), end - 1)
                        if (stop > start + 100) end = stop + 1
                        else if (source[end].isLowSurrogate()) end--
                    }
                    val chunk = source.substring(start, end)
                    val offset = start
                    start = end
                    val suggested = try {
                        proof.runInference(ProofreadingRequest.builder(chunk).build()).get(22, TimeUnit.SECONDS)
                            .results.firstOrNull()?.text
                    } catch (_: java.util.concurrent.ExecutionException) { null }
                    if (suggested.isNullOrBlank()) { skipped = true; continue }
                    checked++
                    // Never apply free-form rewrites. Offer only small word substitutions, each opt-in.
                    val originals = words.findAll(chunk).toList()
                    val proposals = words.findAll(suggested).toList()
                    if (originals.size != proposals.size) continue
                    originals.zip(proposals).forEach { (old, replacement) ->
                        result.add(headline, source, offset + old.range.first, old.value, replacement.value)
                    }
                }
            }
            if (checked > 0) result.note = "Checked with on-device AI and the local dictionary. Review names and places carefully." +
                if (skipped) " Some passages could only be checked by the dictionary." else ""
        } finally { proof.close() }
    } catch (e: InterruptedException) { throw e }
    catch (_: Exception) {
        result.note = "On-device AI could not finish. Common English and Chinese spelling was checked locally."
    }
    return result
}

private fun EditorText.accept(edits: Set<Correction>): EditorText {
    fun corrected(source: String, headline: Boolean): String {
        val out = StringBuilder(source)
        edits.filter { it.headline == headline }.sortedByDescending { it.at }.forEach { out.replace(it.at, it.end, it.new) }
        return out.toString()
    }
    return EditorText(corrected(title, true), corrected(body, false))
}

@Composable
private fun SpellingTool(text: EditorText, apply: (EditorText) -> Unit) {
    val context = LocalContext.current.applicationContext
    var result by remember { mutableStateOf<CheckResult?>(null) }
    var selected by remember { mutableStateOf(emptySet<Correction>()) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) {
        result = null
        selected = emptySet()
        result = runInterruptible(Dispatchers.IO) { review(context, text, attempt > 0) }
    }
    val check = result
    if (check == null) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        Text(if (attempt > 0) "Preparing the model and checking your story…" else "Checking your headline and story…", color = Muted)
        return
    }
    if (check.corrections.isEmpty()) Text("No obvious typos found", style = MaterialTheme.typography.titleMedium, color = Ink)
    else Button(enabled = selected.isNotEmpty(), onClick = { apply(text.accept(selected)) }) {
        Text("Apply (" + selected.size + ")")
    }
    Text(check.note, color = Muted, style = MaterialTheme.typography.bodySmall)
    if (check.downloadable) OutlinedButton(onClick = { attempt++ }) { Text("Download AI model and check again") }
    check.corrections.sortedWith(compareByDescending<Correction> { it.headline }.thenBy { it.at }).forEach { change ->
        val on = change in selected
        Row(Modifier.fillMaxWidth().clickable { selected = if (on) selected - change else selected + change }.padding(vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = on, onCheckedChange = null)
            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(change.old, color = Muted, textDecoration = TextDecoration.LineThrough)
                    Icon(Icons.Default.ArrowForward, null, Modifier.padding(horizontal = 8.dp).size(16.dp), tint = Muted)
                    Text(change.new, color = Ink, fontWeight = FontWeight.SemiBold)
                }
                Text((if (change.headline) "Headline" else "Story") + " · " + change.context, color = Muted, fontSize = 13.sp)
            }
        }
        HorizontalDivider()
    }
}
