package com.fieldnews.reader

import android.Manifest
import android.content.pm.PackageManager
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.ceil

private enum class ResponseAction(val label: String) {
    Remove("Delete comment"), Report("Report and hide"), Block("Block reader")
}

@Composable
internal fun ArticleComments(vm: NewsVM, id: String, root: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val owner = LocalLifecycleOwner.current
    val voice = remember(id) { ArticleVoice(scope) }
    val voiceEnabled = vm.pref("enableVoice")
    val path = "stories/$id/comments"
    var input by rememberSaveable(id) { mutableStateOf("") }
    var rows by remember(id) { mutableStateOf(emptyList<JSONObject>()) }
    var more by remember(id) { mutableStateOf(false) }
    var total by remember(id) { mutableIntStateOf(0) }
    var error by remember(id) { mutableStateOf("") }
    var busy by remember(id) { mutableStateOf(false) }
    var action by remember(id) { mutableStateOf<Pair<JSONObject, ResponseAction>?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted && vm.allowContribution()) voice.start(context) else error = "Allow microphone access in Settings to record a voice comment."
    }
    DisposableEffect(voice, owner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) voice.reset()
        }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer); voice.reset() }
    }
    fun show(page: JSONObject, append: Boolean = false) {
        val fresh = page.optJSONArray("comments").objects()
        rows = if (append) (rows + fresh).distinctBy { it.str("id") } else fresh
        more = page.optBoolean("more")
        total = page.optInt("total", rows.size)
    }
    fun perform(work: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = ""
        scope.launch {
            try { work() }
            catch (c: CancellationException) { throw c }
            catch (e: Exception) { error = e.message ?: "Unable to update comments." }
            finally { busy = false }
        }
    }
    fun reload() = perform { show(vm.request(path)) }
    val version = vm.commentVersion(id, root)
    var seen by remember(id) { mutableLongStateOf(-1L) }
    LaunchedEffect(id, vm.online, version, busy) {
        if (!vm.online) {
            seen = -1L
            voice.reset()
        } else if (seen != version && !busy) {
            // Do not lock the text field or touch a recording during live
            // updates. A local send interrupts the read, then retries it.
            try {
                val page = vm.request(path)
                val current = page.optJSONArray("comments").objects().toMutableList()
                var hasMore = page.optBoolean("more")
                val visibleCount = rows.size.coerceAtMost(100)
                while (hasMore && current.isNotEmpty() && current.size < visibleCount) {
                    val older = vm.request("$path/older/" + current.last().str("id"))
                    val items = older.optJSONArray("comments").objects()
                    if (items.isEmpty()) break
                    current.addAll(items)
                    hasMore = older.optBoolean("more")
                }
                rows = current.distinctBy { it.str("id") }
                more = hasMore
                total = page.optInt("total", rows.size)
                seen = version
            } catch (c: CancellationException) { throw c }
            catch (_: Exception) { error = "Unable to refresh comments. Try again." }
        }
    }
    LaunchedEffect(voiceEnabled) { if (!voiceEnabled) voice.reset() }
    val canAct = vm.online && !busy && voice.ready
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("Comments", fontWeight = FontWeight.Bold, color = Ink, fontSize = 22.sp)
        Text("  $total", color = Muted, fontSize = 17.sp)
        Spacer(Modifier.weight(1f))
        if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Ink)
        IconButton(onClick = { reload() }, enabled = canAct) { Icon(Icons.Default.Refresh, "Refresh comments") }
    }
    if (!vm.online) {
        Text("Connect to read and post comments.", color = Muted, fontSize = 14.sp)
        return
    }

    Column(Modifier.fillMaxWidth().background(Paper, RoundedCornerShape(16.dp)).padding(14.dp)) {
        BasicTextField(
            value = input,
            onValueChange = { input = it },
            minLines = 2, maxLines = 6, readOnly = busy,
            modifier = Modifier.fillMaxWidth().testTag("comment.text"),
            textStyle = TextStyle(color = Ink, fontSize = 16.sp, lineHeight = 22.sp),
            decorationBox = { field ->
                Box {
                    if (input.isEmpty()) Text("Join the discussion", fontSize = 16.sp, color = Muted)
                    field()
                }
            }
        )
        voice.draft?.let { wave ->
            Text("Auto-transcript", fontSize = 12.sp, color = Muted, fontWeight = FontWeight.Bold)
            Text(voice.transcript, fontSize = 15.sp, color = Ink)
            Row(verticalAlignment = Alignment.CenterVertically) {
                PlayComment(voice.playing == "draft", "Listen", canAct) { voice.play("draft", wave) }
                Spacer(Modifier.weight(1f))
                TextButton(onClick = { voice.reset() }, enabled = canAct) { Text("Discard audio", color = Signal) }
            }
            Text("Posting shares your voice and its automatic transcript.", fontSize = 12.sp, color = Muted)
        }
        if (voice.warning.isNotBlank()) Text(voice.warning, fontSize = 13.sp, color = Signal)
        if (voice.missingPack && !voice.downloading && voiceEnabled) {
            TextButton(onClick = { voice.requestPack(context) }) { Text("Download speech pack") }
        }
        val length = input.codePointCount(0, input.length)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            when {
                voice.recording -> TextButton(onClick = { voice.stopRecording() }, modifier = Modifier.testTag("comment.stop")) {
                    Icon(Icons.Default.Stop, "Stop recording", tint = Signal)
                    Text("Stop · ${voice.seconds}s / 30s", color = Signal)
                }
                voice.recognizing -> {
                    CircularProgressIndicator(Modifier.size(15.dp), strokeWidth = 2.dp)
                    Text(" Transcribing", fontSize = 13.sp, color = Muted)
                    TextButton(onClick = { voice.reset() }) { Text("Cancel") }
                }
                else -> {
                    if (voiceEnabled && voice.draft == null) {
                        TextButton(onClick = {
                            if (!vm.allowContribution()) return@TextButton
                            error = ""
                            focus.clearFocus()
                            if (android.os.Build.VERSION.SDK_INT < 33 ||
                                !android.speech.SpeechRecognizer.isOnDeviceRecognitionAvailable(context) ||
                                ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                            ) voice.start(context) else permission.launch(Manifest.permission.RECORD_AUDIO)
                        }, enabled = canAct && !voice.downloading, modifier = Modifier.testTag("comment.record")) {
                            Icon(Icons.Default.Mic, "Record voice", tint = Ink)
                            Text("Voice", color = Ink)
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    Text("$length/1000", fontSize = 12.sp, color = if (length > 1000) Signal else Muted)
                    Spacer(Modifier.width(10.dp))
                    Button(
                        modifier = Modifier.testTag("comment.post"),
                        enabled = canAct && length <= 1000 && (input.isNotBlank() || voice.draft != null),
                        colors = ButtonDefaults.buttonColors(containerColor = Ink),
                        onClick = {
                            if (!vm.allowContribution()) return@Button
                            val body = JSONObject().put("text", input.trim())
                            voice.draft?.let {
                                body.put("voice", Base64.encodeToString(it, Base64.NO_WRAP))
                                body.put("transcript", voice.transcript)
                            }
                            perform {
                                show(vm.request(path, "POST", body))
                                input = ""
                                voice.reset()
                                focus.clearFocus()
                            }
                        }
                    ) { Text("Post") }
                }
            }
        }
    }
    if (error.isNotBlank()) Text(error, color = Signal, fontSize = 14.sp)
    else if (rows.isEmpty() && !busy) Text("Be the first to comment.", color = Muted, fontSize = 14.sp)
    rows.forEach { row ->
        val cid = row.str("id")
        key(cid) {
            val author = row.optJSONObject("author") ?: JSONObject()
            var expanded by remember { mutableStateOf(false) }
            Column(Modifier.fillMaxWidth().testTag("comment.row")) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Avatar(vm, author.str("avatarURL"), 32.dp)
                    Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                        Text(author.str("name", "Reader"), color = Ink, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Text(stamp(row.str("createdAt")), color = Muted, fontSize = 12.sp)
                    }
                    Box {
                        IconButton(onClick = { expanded = true }, enabled = canAct, modifier = Modifier.testTag("comment.menu.$cid")) {
                            Icon(Icons.Default.MoreHoriz, "Comment options", tint = Muted)
                        }
                        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                            val options = if (vm.me.str("id") == author.str("id")) listOf(ResponseAction.Remove)
                                else listOf(ResponseAction.Report, ResponseAction.Block)
                            options.forEach { item ->
                                DropdownMenuItem(text = { Text(item.label) }, onClick = { expanded = false; action = row to item })
                            }
                        }
                    }
                }
                val transcript = row.str("transcript")
                if (transcript.isNotBlank()) {
                    if (voiceEnabled) PlayComment(
                        voice.playing == cid, "Play · ${ceil(row.optDouble("seconds", 0.0)).toInt()}s",
                        canAct && voice.draft == null
                    ) {
                        if (voice.playing == cid) voice.stopPlaying()
                        else perform {
                            voice.stopPlaying()
                            val encoded = vm.request("$path/$cid/voice").str("voice")
                            if (owner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
                                voice.play(cid, Base64.decode(encoded, Base64.NO_WRAP))
                        }
                    }
                    Text("Auto-transcript", color = Muted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    SelectionContainer { Text(transcript, fontSize = 15.sp, color = Ink) }
                }
                if (row.str("text").isNotBlank()) SelectionContainer {
                    Text(row.str("text"), color = Ink, fontSize = 16.sp, lineHeight = 23.sp)
                }
                Spacer(Modifier.height(14.dp))
                HorizontalDivider(color = Muted.copy(alpha = .15f))
            }
        }
    }
    if (more && rows.isNotEmpty()) TextButton(onClick = {
        perform { show(vm.request("$path/older/" + rows.last().str("id")), true) }
    }, enabled = canAct) { Text("Load older comments") }

    action?.let { (item, selected) ->
        AlertDialog(
            onDismissRequest = { action = null },
            title = { Text(selected.label + "?") },
            text = { Text(when (selected) {
                ResponseAction.Remove -> "This will permanently remove your comment and any attached audio."
                ResponseAction.Report -> "This comment will be hidden from your discussion and sent for review."
                ResponseAction.Block -> "You will no longer see this reader’s stories or comments."
            }) },
            confirmButton = {
                TextButton(onClick = {
                    action = null
                    perform {
                        voice.stopPlaying()
                        val url = "$path/" + item.str("id")
                        when (selected) {
                            ResponseAction.Remove -> show(vm.request(url, "DELETE"))
                            ResponseAction.Report -> show(vm.request("$url/report", "POST", JSONObject()))
                            ResponseAction.Block -> {
                                vm.request("users/" + item.getJSONObject("author").str("id") + "/block", "POST", JSONObject())
                                vm.refresh()
                                show(vm.request(path))
                            }
                        }
                    }
                }) { Text(selected.label, color = Signal) }
            },
            dismissButton = { TextButton(onClick = { action = null }) { Text("Cancel") } }
        )
    }
}

@Composable
private fun PlayComment(playing: Boolean, label: String, enabled: Boolean, action: () -> Unit) {
    TextButton(onClick = action, enabled = enabled) {
        Icon(if (playing) Icons.Default.Stop else Icons.Default.PlayArrow, null, tint = Ocean)
        Text(if (playing) "Stop" else label, color = Ocean)
    }
}
