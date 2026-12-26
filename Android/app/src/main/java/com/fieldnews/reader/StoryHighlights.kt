package com.fieldnews.reader

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import org.json.JSONObject

@Composable
internal fun rememberStoryHighlights(vm: NewsVM, story: JSONObject): StoryHighlights {
    val context = LocalContext.current
    val id = story.str("id")
    val state = remember(context, vm.storageKey, id) { StoryHighlights(context, vm, vm.storageKey, id) }
    val link = if (vm.pref("showShareTools")) story.quoteLink(vm.publicEdition) else ""
    SideEffect { state.shareLink = link }
    return state
}

internal class StoryHighlights(private val context: Context, private val vm: NewsVM,
                               private val account: String, article: String) {
    private val store = context.highlights(account)
    private val key = highlightsKey(article)
    private val loaded = runCatching { decodeMarks(store.getString(key, null)) }
    var items by mutableStateOf(loaded.getOrDefault(emptyList()))
        private set
    val readable get() = loaded.isSuccess
    private val active get() = account == vm.storageKey && !vm.switchingAccount
    var shareLink = ""
    val allowShare get() = active && shareLink.isNotEmpty()
    var listing by mutableStateOf(false)
    var editing by mutableStateOf<ReadingMark?>(null)
        private set

    fun share(item: ReadingMark) {
        if (!allowShare) return
        runCatching {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, item.sharedText(shareLink))
            }
            context.startActivity(Intent.createChooser(send, "Share quote"))
        }.onFailure { vm.message("The share sheet couldn’t open.") }
    }

    fun select(item: ReadingMark, note: Boolean) {
        val existing = items.firstOrNull { it.overlaps(item) }
        if (existing != null || note) edit(existing ?: item) else save(item)
    }

    fun edit(item: ReadingMark?) {
        if (active) editing = item
    }

    fun save(item: ReadingMark) = persist(items.updating(item))
    fun remove(item: ReadingMark) = persist(items.filterNot { it.id == item.id })
    private fun persist(updated: List<ReadingMark>) {
        if (!active) return
        if (!readable) {
            vm.message("Saved highlights couldn’t be read. They haven’t been changed.")
            return
        }
        val edit = store.edit()
        if (updated.isEmpty()) edit.remove(key) else edit.putString(key, updated.encodeMarks())
        edit.apply()
        items = updated
        editing = null
    }
}

@Composable
internal fun HighlightsButton(marks: StoryHighlights) {
    val count = marks.items.size
    IconButton(onClick = { marks.listing = true }, modifier = Modifier.testTag("article.highlights")) {
        BadgedBox(badge = {
            if (count > 0) Badge(containerColor = MarkColor, contentColor = Ink) {
                Text(if (count > 99) "99+" else count.toString())
            }
        }) {
            Icon(Icons.Outlined.BorderColor, "Highlights ($count)", tint = Ink)
        }
    }
    val editing = marks.editing
    if (editing != null) key(editing.id) {
        NoteEditor(marks, editing)
    } else if (marks.listing) {
        HighlightsDialog("Highlights", { marks.listing = false }) {
            if (!marks.readable) {
                SmallNote("Saved highlights couldn’t be read. They haven’t been changed.")
            } else if (marks.items.isEmpty()) {
                Text("Touch and hold a passage, then choose Highlight or Note.", color = Ink, lineHeight = 23.sp)
                SmallNote("Highlights and notes stay on this device.")
            } else {
                SmallNote("Saved on this device. Tap a passage to edit it.")
                for (item in marks.items) {
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Paper)
                        .clickable { marks.edit(item) }.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(item.source + " · " + item.languageLabel, color = Muted, fontSize = 13.sp)
                        QuotePreview(item)
                        if (item.note.isNotBlank()) Text(item.note, color = Ink, fontSize = 15.sp,
                            maxLines = 3, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

@Composable
private fun HighlightsDialog(title: String, close: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.padding(16.dp).widthIn(max = 480.dp).fillMaxWidth(),
            shape = RoundedCornerShape(20.dp), color = Color.White) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(title, color = Ink, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                    IconButton(onClick = close) { Icon(Icons.Outlined.Close, "Close", tint = Ink) }
                }
                content()
                Spacer(Modifier.height(2.dp))
            }
        }
    }
}

@Composable
private fun QuotePreview(item: ReadingMark) {
    Text(item.quote, color = Ink, fontSize = 15.sp, lineHeight = 21.sp, maxLines = 3,
        overflow = TextOverflow.Ellipsis, modifier = Modifier.fillMaxWidth()
            .background(MarkColor.copy(alpha = .55f), RoundedCornerShape(8.dp)).padding(10.dp))
}

@Composable
private fun NoteEditor(marks: StoryHighlights, item: ReadingMark) {
    var text by remember { mutableStateOf(item.note) }
    var confirming by remember { mutableStateOf(false) }
    val existing = marks.items.any { it.id == item.id }
    if (confirming) {
        AlertDialog(onDismissRequest = { confirming = false }, containerColor = Color.White,
            title = { Text("Remove highlight?") },
            text = { Text(if (text.isBlank()) "This passage will no longer be highlighted."
                else "This also removes the note on this passage.") },
            confirmButton = { TextButton(onClick = { marks.remove(item) }) { Text("Remove", color = Signal) } },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text("Cancel", color = Ink) } })
        return
    }
    HighlightsDialog(if (existing) "Edit highlight" else "Add note", { marks.edit(null) }) {
        QuotePreview(item)
        OutlinedTextField(value = text, onValueChange = { if (it.fitsNote()) text = it },
            label = { Text("Private note") }, minLines = 2, maxLines = 5,
            modifier = Modifier.fillMaxWidth().testTag("highlight.note"),
            shape = RoundedCornerShape(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (existing) IconButton(onClick = { confirming = true }) {
                Icon(Icons.Outlined.DeleteOutline, "Remove highlight", tint = Signal)
            }
            if (marks.allowShare) IconButton(onClick = { marks.share(item) }) {
                Icon(Icons.Outlined.Share, "Share quote", tint = Ink)
            }
            Text("${text.codePointCount(0, text.length)} / $NoteLimit", Modifier.weight(1f), color = Muted, fontSize = 12.sp)
            Button(onClick = { marks.save(item.copy(note = text.trim())) },
                enabled = marks.readable && (existing || text.isNotBlank()),
                colors = ButtonDefaults.buttonColors(containerColor = Ink)) {
                Text("Save", color = Color.White)
            }
        }
    }
}
