package com.fieldnews.reader

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Typeface
import android.text.Selection
import android.text.Spannable
import android.text.SpannableString
import android.text.style.BackgroundColorSpan
import android.text.style.UnderlineSpan
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.textclassifier.TextClassifier
import android.widget.TextView
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlin.math.abs

internal val MarkColor = androidx.compose.ui.graphics.Color(0xFFFFE99A)

@Composable
internal fun QuoteText(
    marks: StoryHighlights, section: String, source: String, url: String,
    text: String, language: String, size: Int = 18, leading: Int = 29,
    serif: Boolean = false, medium: Boolean = false
) {
    val block = remember(section, source, url, language, text) {
        QuoteBlock(section, source, url, language, text)
    }
    val visible = remember(block, marks.items) { marks.items.filter { it.matches(block) } }
    val line = with(LocalDensity.current) { leading.sp.roundToPx() }
    AndroidView(modifier = Modifier.fillMaxWidth().testTag("article.$section"),
        factory = { context ->
            QuoteView(context).apply {
                setTextColor(Ink.toArgb())
                textSize = size.toFloat()
                setLineHeight(line)
                if (serif) typeface = Typeface.SERIF
                if (medium) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            }
        },
        update = { it.bind(block, visible, marks) })
}

// A single native view for all publisher paragraphs lets the selection handles cross
// paragraph boundaries. Keep the platform's magnifier, copying and accessible selection.
private class QuoteView(context: Context) : TextView(context) {
    private var block: QuoteBlock? = null
    private var visible = emptyList<ReadingMark>()
    private lateinit var marks: StoryHighlights
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private var tap = false
    private enum class Tool(val label: String) {
        Copy("Copy"), Highlight("Highlight"), Note("Note"), Share("Share"), All("Select all")
    }

    init {
        includeFontPadding = false
        setPadding(0, 0, 0, 0)
        setTextIsSelectable(true)
        setTextClassifier(TextClassifier.NO_OP)
        customSelectionActionModeCallback = object : ActionMode.Callback {
            private val group = generateViewId()
            override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
                menu.clear()
                for (tool in Tool.entries) {
                    if (tool == Tool.Share && !marks.allowShare) continue
                    menu.add(group, tool.ordinal + 1, tool.ordinal, tool.label)
                        .setShowAsAction(if (tool == Tool.All) MenuItem.SHOW_AS_ACTION_NEVER
                            else MenuItem.SHOW_AS_ACTION_IF_ROOM)
                }
                return true
            }
            override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
                // Do not allow Android to insert an unattributed Share or a processor
                // that replaces the app's explicit, source-aware sharing action.
                val other = (0 until menu.size()).map { menu.getItem(it) }.filter { it.groupId != group }
                for (item in other) menu.removeItem(item.itemId)
                return other.isNotEmpty()
            }
            override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
                if (item.groupId != group) return false
                val tool = Tool.entries[item.itemId - 1]
                if (tool == Tool.All) {
                    Selection.selectAll(text as Spannable)
                    mode.invalidate()
                    return true
                }
                val quote = block?.selection(selectionStart, selectionEnd) ?: return true
                mode.finish()
                when (tool) {
                    Tool.Copy -> context.getSystemService(ClipboardManager::class.java)
                        .setPrimaryClip(ClipData.newPlainText("onAir", quote.quote))
                    Tool.Highlight -> marks.select(quote, note = false)
                    Tool.Note -> marks.select(quote, note = true)
                    Tool.Share -> marks.share(quote)
                    Tool.All -> Unit
                }
                return true
            }
            override fun onDestroyActionMode(mode: ActionMode) = Unit
        }
    }

    fun bind(content: QuoteBlock, highlights: List<ReadingMark>, state: StoryHighlights) {
        marks = state
        if (block == content && visible == highlights) return
        block = content
        visible = highlights
        val decorated = SpannableString(content.text)
        for (mark in highlights) {
            decorated.setSpan(BackgroundColorSpan(MarkColor.toArgb()), mark.start, mark.end,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            if (mark.note.isNotBlank()) decorated.setSpan(UnderlineSpan(), mark.start, mark.end,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        setText(decorated, BufferType.SPANNABLE)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x
                downY = event.y
                tap = visible.isNotEmpty() && !hasSelection()
            }
            MotionEvent.ACTION_MOVE -> if (abs(event.x - downX) > slop || abs(event.y - downY) > slop) tap = false
            MotionEvent.ACTION_CANCEL -> tap = false
        }
        val handled = super.onTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_UP && tap && !hasSelection() &&
            event.eventTime - event.downTime < ViewConfiguration.getLongPressTimeout()) {
            val offset = getOffsetForPosition(event.x, event.y)
            visible.firstOrNull { offset in it.start until it.end }?.let { marks.edit(it) }
        }
        return handled
    }
}
