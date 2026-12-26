package com.fieldnews.reader

import android.app.Application
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

// Self-contained device tests. No account, network or sample feed is required.
@RunWith(AndroidJUnit4::class)
class ReadingToolsTest {
    @get:Rule val ui = createComposeRule()

    @Test fun coldStartRestoresLibraryBeforeTheFirstServerResponse() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        ui.runOnIdle {
            val reader = NewsVM(app)
            try {
                assertFalse(reader.supportsPersonalizedNews)
                assertFalse(reader.gemmaEditorEnabled)
            } finally {
                reader.library?.close()
            }
        }
    }

    @Test fun swipeDoesNotReadOrBookmarkAndUndoReturnsAtRest() {
        var opens = 0
        var saves = 0
        val hidden = mutableStateOf(false)
        ui.setContent {
            if (hidden.value) Text("Undo", Modifier.clickable { hidden.value = false })
            else SwipeStory("row", { hidden.value = true }) { modifier ->
                Text("Read", modifier.fillMaxWidth().height(80.dp).clickable { opens++ })
                Text("Bookmark", Modifier.fillMaxWidth().height(50.dp).clickable { saves++ })
            }
        }
        ui.onNodeWithText("Read").performTouchInput { swipeLeft() }
        ui.onNodeWithText("Undo").performClick()
        ui.onNodeWithText("Read").performTouchInput { swipeRight() }
        ui.runOnIdle {
            assertFalse(hidden.value)
            assertEquals(0, opens)
            assertEquals(0, saves)
        }
        ui.onNodeWithText("Read").performTouchInput { click() }
        ui.onNodeWithText("Bookmark").performTouchInput { click() }
        val actions = ui.onNodeWithText("Read").fetchSemanticsNode().config[SemanticsActions.CustomActions]
        ui.runOnIdle {
            assertEquals(1, opens)
            assertEquals(1, saves)
            assertTrue(actions.single { it.label == "Not interested" }.action())
        }
        ui.onNodeWithText("Undo").assertIsDisplayed()
    }

    @Test fun gemmaRequiresConsentAndASeparateDecisionToApply() {
        val source = GemmaEdit(EditorText("Headline", "Original draft."), StoryTemplate.Brief)
        val suggestion = EditorText("New headline", "Revised draft.")
        var sent = 0
        var applied: EditorText? = null
        val open = mutableStateOf(true)
        ui.setContent {
            if (open.value) GemmaEditor(source, available = true, current = true,
                send = { sent++; suggestion }, discard = { open.value = false },
                apply = { applied = it; open.value = false })
        }
        ui.onNodeWithText("Cancel").performClick()
        ui.runOnIdle {
            assertEquals(0, sent)
            open.value = true
        }
        ui.onNodeWithText("Send to Gemma").performClick()
        ui.onNodeWithText(suggestion.body).assertExists()
        ui.onNodeWithText("Discard").performClick()
        ui.runOnIdle {
            assertEquals(1, sent)
            assertNull(applied)
            open.value = true
        }
        ui.onNodeWithText("Send to Gemma").performClick()
        ui.onNodeWithText("Apply changes").performClick()
        ui.runOnIdle {
            assertEquals(2, sent)
            assertEquals(suggestion, applied)
        }
    }
}
