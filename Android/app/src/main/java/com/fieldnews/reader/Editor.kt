package com.fieldnews.reader

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*

@Composable
fun Editor(vm: NewsVM, close: () -> Unit, verify: () -> Unit, published: (String) -> Unit) {
    val ctx = LocalContext.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val library = vm.library
    val storage = remember(vm.storageKey, library) { EditorStorage(ctx, vm.storageKey) }
    val owner = LocalLifecycleOwner.current
    var draft by remember(storage) { mutableStateOf(EditorialDraft()) }
    var saved by remember(storage) { mutableStateOf<EditorialDraft?>(EditorialDraft()) }
    var loaded by remember(storage) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var clear by remember { mutableStateOf(false) }
    var countryPicker by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var saveError by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf("") }
    var preview by rememberSaveable { mutableStateOf(false) }
    var tool by remember { mutableStateOf<EditorialTool?>(null) }
    var formats by remember(storage) { mutableStateOf(false) }
    var gemma by remember(storage) { mutableStateOf<GemmaEdit?>(null) }
    var showVersions by remember(storage) { mutableStateOf(false) }
    var restoreVersion by remember(storage) { mutableStateOf<DraftBackup?>(null) }
    val history = remember(storage) { mutableStateListOf<Pair<EditorText,EditorText>>() }
    val scroll = rememberScrollState()

    LaunchedEffect(storage) {
        try {
            draft = storage.read()
            saved = draft
            if (!draft.empty) notice = "Draft restored"
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            error = "Couldn’t open your previous draft. Saving a new draft will replace it."
        }
        loaded = true
    }
    val incoming = library?.incoming
    LaunchedEffect(incoming, loaded, busy) {
        if (incoming != null && library.incoming === incoming && loaded && !busy && saved == draft) {
            draft = incoming.value
            saved = draft
            history.clear()
            notice = "Draft synced"
        }
    }
    fun edit(next: EditorialDraft) {
        if (draft == next) return
        library?.edit()
        draft = next
        if (draft == saved) library?.unchanged()
    }
    fun write(value: EditorialDraft) = library?.save(value) ?: storage.save(value)
    suspend fun persist(): Boolean {
        val snapshot = draft
        if (snapshot == saved) return true
        // A new keystroke can cancel this await while its I/O is still queued.
        // Invalidate the snapshot so undoing that keystroke still writes the correct draft.
        saved = null
        return try {
            write(snapshot).await()
            saved = snapshot
            true
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            saveError = true
            false
        }
    }
    val videoKey = draft.video?.key
    var uploadAttempt by remember(videoKey) { mutableIntStateOf(0) }
    var uploading by remember(videoKey) { mutableStateOf(false) }
    var uploadFailed by remember(videoKey) { mutableStateOf(false) }
    LaunchedEffect(storage, videoKey, vm.verified, vm.online, vm.community, vm.contributionAllowed, uploadAttempt) {
        val clip = draft.video ?: return@LaunchedEffect
        if (!draft.needsUpload || !vm.contributionAllowed || !vm.verified || !vm.online || !vm.community) return@LaunchedEffect
        uploading = true
        uploadFailed = false
        try {
            // Persist the actual clip before attempting a network operation.
            if (!persist()) { uploadFailed = true; return@LaunchedEffect }
            val remote = vm.uploadVideo(vm.storageKey, requireNotNull(clip.bytes))
            if (draft.video?.key != clip.key) return@LaunchedEffect
            edit(draft.copy(video = clip.copy(remote = remote)))
            persist()
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { uploadFailed = true }
        finally { uploading = false }
    }
    LaunchedEffect(draft, loaded, busy) {
        if (loaded && !busy && draft != saved) {
            delay(650)
            persist()
        }
    }
    LaunchedEffect(notice) {
        if (notice.isNotBlank()) { delay(2000); notice = "" }
    }
    DisposableEffect(owner, storage) {
        fun saveLeaving() {
            if (loaded && !busy && draft != saved) write(draft)
        }
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) saveLeaving()
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            saveLeaving()
        }
    }

    fun finish(openVerification: Boolean = false) {
        if (busy) return
        busy = true
        focus.clearFocus()
        scope.launch {
            if (persist()) {
                if (openVerification) verify() else close()
            }
            busy = false
        }
    }
    fun applyText(text: EditorText) {
        if (text != draft.text) {
            history += draft.text to text
            if (history.size > 20) history.removeAt(0)
            edit(draft.copy(text = text))
        }
    }
    fun formatText(text: EditorText) {
        if (!text.fits(draft.format)) {
            error = "This edit would exceed the headline or story limit. Your draft hasn’t changed."
            return
        }
        notice = if (text == draft.text) "Already formatted" else "Formatted"
        applyText(text)
    }
    fun startGemma() {
        menu = false
        focus.clearFocus()
        if (vm.switchingAccount || vm.library !== library || !vm.gemmaEditorEnabled) return
        val over = draft.text.gemmaBytes() - gemmaByteLimit
        when {
            over > 0 -> error = "Your headline and story exceed Gemma’s 9,600 UTF-8 byte limit by $over bytes. Shorten the text to use Gemma. Your full draft is saved."
            !draft.text.canSuggest(draft.format) -> error = "Enter a headline and story within the character limits before using Gemma."
            else -> gemma = GemmaEdit(draft.text, draft.format)
        }
    }
    fun undoTool() {
        menu = false
        if (history.lastOrNull()?.second == draft.text) {
            edit(draft.copy(text = history.removeAt(history.lastIndex).first))
            notice = "Edit undone"
        }
    }
    fun publish() {
        if (busy) return
        if (vm.readOnly) { finish(false); return }
        if (!vm.verified) { finish(true); return }
        if (!vm.allowContribution()) return
        if (!vm.online) { error = "Reconnect to publish. Your draft is saved on this device."; return }
        val submitting = draft
        if (submitting.needsUpload) { error = "Finish the private video upload before submitting."; return }
        submitting.issue()?.let { error = it; return }
        busy = true
        library?.publish(true)
        scope.launch {
            try {
                if (!persist()) return@launch
                val body = withContext(Dispatchers.Default) { submitting.payload() }
                val story = vm.request("stories", "POST", body)
                val id = story.getString("id")
                val pending = story.optBoolean("pendingVideo")
                check(submitting.video == null || pending) { "The service did not confirm video review." }
                edit(EditorialDraft())
                saved = draft
                runCatching { write(draft).await() }.onFailure {
                    if (it is CancellationException) throw it
                    vm.message("Submitted. The local draft could not be removed.")
                }
                if (pending) {
                    vm.message("Sent for video review. Your story will appear after approval.")
                    vm.refresh()
                    close()
                } else {
                    vm.updateStory(story)
                    vm.refresh()
                    published(id)
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = e.message ?: "Could not publish this story. Please try again."
            } finally { library?.publish(false); busy = false }
        }
    }

    BackHandler {
        when {
            busy -> Unit
            tool != null -> tool = null
            preview -> preview = false
            else -> finish()
        }
    }
    if (!loaded) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Signal) }
        return
    }

    val openTool = tool
    if (openTool != null) {
        EditorialTools(openTool, draft.text, { tool = null }) { applyText(it); tool = null }
    } else if (preview) {
        StoryPreview(vm, draft, vm.verified, vm.readOnly, busy, { preview = false }, ::publish)
    } else {
        Column(Modifier.fillMaxSize().background(Color.White).imePadding(),
            horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.widthIn(max = 752.dp).fillMaxWidth().padding(horizontal = 6.dp).heightIn(min = 56.dp),
                verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { finish() }, enabled = !busy) {
                    Icon(Icons.Default.Close, "Save draft and close", tint = Signal)
                }
                Text("Write a story", Modifier.weight(1f), color = Ink, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                Box {
                    IconButton(onClick = { menu = true }, enabled = !busy) {
                        Icon(Icons.Default.MoreHoriz, "More editing options", tint = Signal)
                    }
                    DropdownMenu(menu, { menu = false }) {
                        DropdownMenuItem(text = { Text("Undo last tool edit") }, enabled = history.lastOrNull()?.second == draft.text,
                            onClick = ::undoTool)
                        DropdownMenuItem(text = { Text("Paragraph tools") }, enabled = draft.text.body.isNotBlank(),
                            onClick = { menu = false; focus.clearFocus(); formats = true })
                        if (vm.gemmaEditorEnabled && library != null) DropdownMenuItem(
                            text = { Text("Edit with Gemma") }, enabled = vm.community && !vm.readOnly && vm.online,
                            onClick = ::startGemma)
                        DropdownMenuItem(text = { Text("Find and replace") }, enabled = !draft.text.blank, onClick = {
                            menu = false; focus.clearFocus(); tool = EditorialTool.Replace
                        })
                        DropdownMenuItem(text = { Text("Autoformat on preview and publish") }, onClick = {
                            edit(draft.copy(autoFormat = !draft.autoFormat)); menu = false
                        }, trailingIcon = { Checkbox(draft.autoFormat, null) })
                        HorizontalDivider()
                        if (library != null) DropdownMenuItem(text = { Text("Draft history") },
                            onClick = { menu = false; showVersions = true; library.retryNow() })
                        DropdownMenuItem(text = { Text("Delete draft", color = Signal) }, enabled = !draft.empty,
                            onClick = { menu = false; clear = true })
                    }
                }
                TextButton(onClick = { focus.clearFocus(); preview = true }, enabled = !busy) {
                    Text("Preview", color = Signal, fontWeight = FontWeight.Bold)
                }
            }
            Column(
                Modifier.widthIn(max = 760.dp).fillMaxWidth().weight(1f).verticalScroll(scroll)
                    .padding(horizontal = 20.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(15.dp)
            ) {
                EditorTemplates(draft, { edit(draft.copy(topic = it)) }, { edit(draft.copy(format = it)) })
                HorizontalDivider()
                val finalText = remember(draft.text, draft.autoFormat) { draft.finalText }
                val titleCount = remember(finalText.title) { finalText.title.editorCount() }
                val bodyCount = remember(finalText.body) { finalText.body.editorCount() }
                val serif = draft.format == StoryTemplate.Feature
                EditorField("Headline", "Write a headline", draft.text.title, titleCount, 120, true, serif, !busy) {
                    edit(draft.copy(text = draft.text.copy(title = it.replace(Regex("[\\r\\n\\t\\u2028\\u2029]+"), " "))))
                }
                HorizontalDivider()
                EditorField("Story", draft.format.hint, draft.text.body, bodyCount, draft.format.limit, false, serif, !busy) {
                    edit(draft.copy(text = draft.text.copy(body = it)))
                }
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    AssistChip(onClick = { focus.clearFocus(); formats = true },
                        enabled = !busy && draft.text.body.isNotBlank(), label = { Text("Paragraphs") })
                    if (vm.gemmaEditorEnabled && library != null) {
                        AssistChip(onClick = ::startGemma,
                            enabled = !busy && vm.community && !vm.readOnly && vm.online && !draft.text.blank,
                            label = { Text("Gemma") },
                            leadingIcon = { Icon(Icons.Default.AutoAwesome, null, Modifier.size(16.dp)) })
                    }
                    if (history.lastOrNull()?.second == draft.text) {
                        TextButton(onClick = ::undoTool, enabled = !busy) { Text("Undo") }
                    }
                }
                if (bodyCount > draft.format.limit || titleCount > 120) {
                    Text("Your full draft is here. Shorten it or choose a longer format to publish.", color = Signal, fontSize = 13.sp)
                }
                HorizontalDivider()
                Row(Modifier.fillMaxWidth().clickable { focus.clearFocus(); countryPicker = true }.heightIn(min = 42.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Icon(Icons.Default.Place, null, Modifier.size(18.dp), tint = Signal)
                    Text("Story location", Modifier.weight(1f), color = Signal, fontSize = 14.sp)
                    Text(if (draft.country.isEmpty()) "Global or unknown" else countryLabel(draft.country),
                        Modifier.widthIn(max = 162.dp), fontSize = 14.sp, color = Muted)
                    Icon(Icons.Default.ChevronRight, null, Modifier.size(18.dp), tint = Muted)
                }
                EditorPhotos(draft.photos) { edit(draft.copy(photos = it)) }
                HorizontalDivider()
                VideoEditor(vm, draft.video, uploading, uploadFailed, { uploadAttempt++ }) { clip ->
                    edit(draft.copy(video = clip))
                    scope.launch(start = CoroutineStart.UNDISPATCHED) { persist() }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Default.Shield, null, Modifier.size(16.dp), tint = Muted)
                    Text("Text and photos must pass a safety check before publication.", fontSize = 13.sp, lineHeight = 18.sp, color = Muted)
                }
                if (vm.readOnly) {
                    AccountNote("Read-only edition · Draft saved locally. Reconnect to the cloud community to sync and publish.")
                } else if (!vm.verified) {
                    Row(Modifier.fillMaxWidth().clickable(enabled = !busy) { finish(true) }.heightIn(min = 48.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.VerifiedUser, null, Modifier.size(17.dp), tint = Signal)
                        Text("You can save a draft while you wait for verification.", Modifier.weight(1f), color = Muted, fontSize = 13.sp, lineHeight = 18.sp)
                        Text("Verify", color = Signal, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        Icon(Icons.Default.ChevronRight, null, Modifier.size(16.dp), tint = Signal)
                    }
                }
                Spacer(Modifier.height(18.dp))
            }
            HorizontalDivider()
            Row(Modifier.widthIn(max = 752.dp).fillMaxWidth().heightIn(min = 62.dp).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                val enabled = !draft.text.blank && !busy
                EditorToolButton("Format", Icons.Default.FormatAlignLeft, enabled) {
                    focus.clearFocus()
                    formatText(draft.text.formatted())
                }
                EditorToolButton("AI proofread", Icons.Default.AutoAwesome, enabled) {
                    focus.clearFocus(); tool = EditorialTool.Spelling
                }
                EditorToolButton("Translate", Icons.Default.Translate, enabled) {
                    focus.clearFocus(); tool = EditorialTool.Translate
                }
                val status = notice.ifBlank {
                    when {
                        draft != saved -> "Saving…"
                        library != null && vm.community -> library.status
                        draft.empty -> "Autosave on"
                        else -> "Draft saved"
                    }
                }
                Text(status, Modifier.weight(1f), color = Muted, fontSize = 11.sp, lineHeight = 14.sp, textAlign = TextAlign.End)
            }
        }
    }
    if (formats) ParagraphToolDialog(draft.text, draft.format, { formats = false }) { source, result ->
        formats = false
        if (draft.text == source) formatText(result)
    }
    if (library != null) gemma?.let { request ->
        fun current() = !vm.switchingAccount && vm.library === library && gemma === request &&
            draft.text == request.text && draft.format == request.format
        key(storage, request) {
            GemmaEditor(request, vm.community && !vm.readOnly && vm.online && vm.gemmaEditorEnabled,
                current(), send = {
                    check(current() && vm.gemmaEditorEnabled && vm.community && !vm.readOnly && vm.online)
                    library.suggest(it)
                }, discard = { gemma = null }, apply = { text ->
                    if (current() && vm.gemmaEditorEnabled && vm.community && !vm.readOnly && vm.online) {
                        applyText(text)
                        notice = "Edit applied"
                    }
                    gemma = null
                })
        }
    }
    if (countryPicker) CountryPicker(draft.country, { edit(draft.copy(country = it)) }, { countryPicker = false })
    if (library != null && showVersions) AlertDialog(
        onDismissRequest = { showVersions = false },
        title = { Text("Draft history") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(if (library.versions.isEmpty()) "No earlier drafts. Conflicting changes from other devices will appear here."
                    else "Select an earlier draft to restore its text and attached media.")
                for (version in library.versions) {
                    TextButton(onClick = { showVersions = false; restoreVersion = version }) {
                        Column(Modifier.fillMaxWidth()) {
                            Text(version.document.str("title").ifBlank { version.document.str("body").ifBlank { "Untitled" } }, maxLines = 2)
                            Text(version.date, fontSize = 12.sp, color = Muted)
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { showVersions = false }) { Text("Done") } }
    )
    if (library != null) restoreVersion?.let { version ->
        AlertDialog(
            onDismissRequest = { restoreVersion = null },
            title = { Text("Restore draft?") },
            text = { Text("This will replace the current draft on your linked devices.") },
            dismissButton = { TextButton(onClick = { restoreVersion = null }) { Text("Cancel") } },
            confirmButton = {
                TextButton(onClick = {
                    restoreVersion = null
                    busy = true
                    scope.launch {
                        try {
                            val previous = library.recover(version)
                            history.clear()
                            edit(previous)
                            if (persist()) notice = "Draft restored"
                        } catch (e: CancellationException) { throw e }
                        catch (_: Exception) { error = "Could not restore this version. Check your connection and try again." }
                        finally { busy = false }
                    }
                }) { Text("Restore draft") }
            }
        )
    }
    if (clear) AlertDialog(
        onDismissRequest = { clear = false },
        title = { Text("Delete draft?") },
        text = { Text(if (library != null) "This clears the current draft and attached media on your linked devices."
            else "This permanently removes the draft and its attached media from this device.") },
        dismissButton = { TextButton(onClick = { clear = false }) { Text("Cancel") } },
        confirmButton = {
            TextButton(onClick = {
                clear = false
                history.clear()
                edit(EditorialDraft())
                scope.launch { persist() }
            }) { Text("Delete draft", color = Signal) }
        }
    )
    if (saveError) AlertDialog(
        onDismissRequest = { saveError = false },
        title = { Text("Couldn’t save draft") },
        text = { Text("Check your device storage and try again.") },
        dismissButton = { TextButton(onClick = { saveError = false }) { Text("Keep editing") } },
        confirmButton = {
            TextButton(onClick = { saveError = false; scope.launch { persist() } }) { Text("Try again") }
        }
    )
    error?.let { reason ->
        AlertDialog(onDismissRequest = { error = null }, title = { Text("Write a story") },
            text = { Text(reason) }, confirmButton = { TextButton(onClick = { error = null }) { Text("OK") } })
    }
}

@Composable
private fun ParagraphToolDialog(
    text: EditorText, format: StoryTemplate, close: () -> Unit, apply: (EditorText, EditorText) -> Unit
) {
    var tool by remember(text, format) { mutableStateOf<ParagraphTool?>(null) }
    val candidate = remember(text, tool) { tool?.apply(text) }
    val fits = remember(candidate, format) { candidate?.fits(format) == true }
    AlertDialog(
        onDismissRequest = close,
        title = { Text(tool?.label ?: "Paragraph tools") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (candidate == null) {
                    Text("Choose a style to preview the story body.", color = Muted)
                    ParagraphTool.entries.forEach { option ->
                        DropdownMenuItem(text = { Text(option.label) }, onClick = { tool = option })
                    }
                } else {
                    when {
                        !fits -> Text("This edit would exceed the character limits. Nothing has been changed.", color = Signal)
                        candidate == text -> Text("Already formatted", color = Muted)
                        else -> Text("${candidate.body.editorCount()} / ${format.limit}", color = Muted)
                    }
                    Spacer(Modifier.height(12.dp))
                    SelectionContainer { Text(candidate.body) }
                }
            }
        },
        dismissButton = {
            TextButton(onClick = { if (candidate == null) close() else tool = null }) {
                Text(if (candidate == null) "Cancel" else "Back")
            }
        },
        confirmButton = {
            if (candidate != null) TextButton(enabled = candidate != text && fits,
                onClick = { apply(text, candidate) }) { Text("Apply changes") }
        }
    )
}

@Composable
private fun EditorTemplates(draft: EditorialDraft, topicChange: (String) -> Unit, formatChange: (StoryTemplate) -> Unit) {
    var topicMenu by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Story format", Modifier.weight(1f), color = Ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            Box {
                Row(Modifier.clickable { topicMenu = true }.heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Topic  ", color = Muted, fontSize = 14.sp)
                    Text(topics[draft.topic].orEmpty(), color = Signal, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    Icon(Icons.Default.KeyboardArrowDown, null, Modifier.size(20.dp), tint = Signal)
                }
                DropdownMenu(topicMenu, { topicMenu = false }) {
                    topics.forEach { (key,name) ->
                        DropdownMenuItem(text = { Text(name) }, onClick = { topicChange(key); topicMenu = false })
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            StoryTemplate.entries.forEach { template ->
                val on = template == draft.format
                val shape = RoundedCornerShape(11.dp)
                Column(Modifier.weight(1f).testTag("composer.format." + template.code)
                    .semantics { selected = on }.clip(shape).background(if (on) Signal.copy(alpha = .045f) else Paper)
                    .border(1.4.dp, if (on) Signal else Color.Transparent, shape)
                    .clickable(role = Role.RadioButton) { formatChange(template) }.padding(11.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        val glyph = when (template) {
                            StoryTemplate.Brief -> Icons.Default.Notes
                            StoryTemplate.Report -> Icons.Default.Newspaper
                            StoryTemplate.Feature -> Icons.Default.ViewDay
                        }
                        Icon(glyph, null, Modifier.size(25.dp), tint = if (on) Signal else Muted)
                        Icon(if (on) Icons.Default.CheckCircle else Icons.Default.RadioButtonUnchecked, null,
                            Modifier.size(18.dp), tint = if (on) Signal else Muted.copy(alpha = .4f))
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(template.label, color = Ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    Text(template.limit.toString() + " chars", color = Muted, fontSize = 12.sp, lineHeight = 16.sp)
                }
            }
        }
    }
}

@Composable
private fun EditorField(label: String, hint: String, value: String, count: Int, limit: Int,
                        headline: Boolean, serif: Boolean, enabled: Boolean, change: (String) -> Unit) {
    val style = TextStyle(
        color = Ink, fontSize = if (headline) 22.sp else 17.sp, lineHeight = if (headline) 29.sp else 25.sp,
        fontWeight = if (headline) FontWeight.Bold else FontWeight.Normal,
        fontFamily = if (serif) FontFamily.Serif else FontFamily.SansSerif
    )
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(Modifier.fillMaxWidth()) {
            Text(label, Modifier.weight(1f), color = Muted, fontSize = 14.sp)
            Text("$count / $limit", color = if (count > limit) Signal else Muted, fontSize = 12.sp)
        }
        BasicTextField(value, change, modifier = Modifier.fillMaxWidth().testTag(if (headline) "composer.title" else "composer.body"),
            enabled = enabled, textStyle = style, minLines = if (headline) 1 else 6, maxLines = if (headline) 4 else 36,
            cursorBrush = SolidColor(Signal),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            decorationBox = { field ->
                Box {
                    if (value.isEmpty()) Text(hint, style = style.copy(color = Muted.copy(alpha = .56f)))
                    field()
                }
            }
        )
    }
}

@Composable
private fun EditorToolButton(label: String, glyph: ImageVector, enabled: Boolean, action: () -> Unit) {
    val tint = if (enabled) Signal else Muted.copy(alpha = .72f)
    Column(Modifier.clickable(enabled = enabled, role = Role.Button, onClick = action).widthIn(min = 50.dp)
        .padding(horizontal = 4.dp, vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(glyph, null, Modifier.size(20.dp), tint = tint)
        Text(label, color = tint, fontSize = 11.sp)
    }
}

@Composable
private fun StoryPreview(vm: NewsVM, draft: EditorialDraft, verified: Boolean, readOnly: Boolean, busy: Boolean, dismiss: () -> Unit, submit: () -> Unit) {
    var confirm by remember { mutableStateOf(false) }
    val content = draft.finalText
    val title = content.title.ifEmpty { "Headline" }
    val feature = draft.format == StoryTemplate.Feature
    val brief = draft.format == StoryTemplate.Brief
    val mainPhoto = draft.photos.firstOrNull()?.takeUnless { brief }
    val issue = draft.issue() ?: if (draft.needsUpload && verified) "Finish uploading the video from the editor first." else null
    val font = if (feature) FontFamily.Serif else FontFamily.SansSerif
    val category = topics[draft.topic].orEmpty() + "  /  " + draft.format.label
    Column(Modifier.fillMaxSize().background(Color.White).imePadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.widthIn(max = 752.dp).fillMaxWidth().height(54.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = dismiss, enabled = !busy) { Text("Back", color = Signal) }
            Text("Preview", Modifier.weight(1f), textAlign = TextAlign.Center, color = Ink, fontWeight = FontWeight.Bold, fontSize = 17.sp)
            Spacer(Modifier.width(64.dp))
        }
        Column(Modifier.widthIn(max = 742.dp).fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
            .padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            if (mainPhoto != null) {
                if (feature) {
                    Box(Modifier.fillMaxWidth().heightIn(min = 336.dp).clip(RoundedCornerShape(12.dp)).background(Ink)) {
                        DraftImage(mainPhoto, Modifier.matchParentSize(), ContentScale.Crop)
                        Box(Modifier.matchParentSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = .82f)))))
                        Column(Modifier.align(Alignment.BottomStart).padding(22.dp)) {
                            Text(category, color = Color.White, fontWeight = FontWeight.SemiBold)
                            Text(title, color = Color.White, fontFamily = font, fontSize = 30.sp, lineHeight = 36.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                } else DraftImage(mainPhoto, Modifier.fillMaxWidth())
                if (mainPhoto.caption.isNotBlank()) Text(mainPhoto.caption, color = Muted, fontSize = 13.sp)
            }
            if (!feature || mainPhoto == null) {
                Text(category, color = Signal, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Text(title, color = Ink, fontFamily = font, fontSize = 28.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold)
            }
            val n = content.body.editorCount()
            Text("Original story  ·  $n " + if (n == 1) "character" else "characters", color = Muted, fontSize = 14.sp)
            draft.video?.let { DraftPlayer(vm, it) }
            if (brief) Box(Modifier.width(38.dp).height(3.dp).background(Signal)) else HorizontalDivider()
            SelectionContainer {
                Text(content.body.ifEmpty { "Story text" }, fontSize = if (brief) 20.sp else 17.sp,
                    lineHeight = if (feature || brief) 28.sp else 24.sp, fontFamily = font, color = Ink)
            }
            draft.photos.drop(if (brief) 0 else 1).forEach { photo ->
                DraftImage(photo, Modifier.fillMaxWidth())
                if (photo.caption.isNotBlank()) Text(photo.caption, color = Muted, fontSize = 13.sp)
            }
        }
        HorizontalDivider()
        Column(Modifier.widthIn(max = 742.dp).fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp)) {
            if (issue != null || !verified) {
                Text(issue ?: if (readOnly) "Connect to your community service to publish." else "Verify your real name, profile photo and contact details to publish.",
                    color = if (issue != null) Signal else Muted, fontSize = 13.sp, lineHeight = 18.sp)
                Spacer(Modifier.height(8.dp))
            }
            Button(
                onClick = { if (verified && !readOnly) confirm = true else submit() },
                enabled = !busy && (readOnly || !verified || issue == null),
                colors = ButtonDefaults.buttonColors(containerColor = Signal),
                modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp)
            ) {
                if (busy) CircularProgressIndicator(Modifier.size(21.dp), color = Color.White, strokeWidth = 2.dp)
                else Text(if (readOnly) "Save draft" else if (!verified) "Save draft and verify" else if (draft.video != null) "Submit for review" else "Publish", fontWeight = FontWeight.Bold)
            }
        }
    }
    if (confirm) AlertDialog(onDismissRequest = { confirm = false }, title = { Text(if (draft.video == null) "Publish this story?" else "Submit for video review?") },
        text = { Text(if (draft.video == null) "Have you checked the facts and confirmed you have the right to publish the text and photos?"
            else "A moderator will review the video before publication. Confirm you have checked the facts and have permission to publish all media.") },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Review again") } },
        confirmButton = { TextButton(onClick = { confirm = false; submit() }) { Text(if (draft.video == null) "Confirm and publish" else "Submit for review") } })
}
