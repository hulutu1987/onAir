package com.fieldnews.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

// Tools/test-services.mjs + adb reverse tcp:18792 tcp:18792.
// Publication is restricted to the local in-memory creator fixture.
@RunWith(AndroidJUnit4::class)
class EditorFlowTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun awaitNode(matcher: SemanticsMatcher) {
        ui.waitUntil(10_000) { ui.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun writeRestoreAndPublish() {
        val fixture = "http://127.0.0.1:18792"
        val activity = ui.activity
        val vm = activity.vm
        ui.runOnIdle {
            assertTrue(vm.changeService(fixture))
            assertEquals(fixture, vm.base)
            clearEditorialDraft(activity, fixture)
        }
        ui.waitUntil(20_000) { vm.online && vm.verified }
        awaitNode(hasTestTag("tab.write"))
        ui.onNodeWithTag("tab.write").performClick()
        awaitNode(hasTestTag("composer.title"))

        for ((code, limit) in listOf("short" to 300, "medium" to 1000, "long" to 2000)) {
            val item = ui.onNodeWithTag("composer.format.$code")
            item.performScrollTo().performClick().assertIsSelected()
            ui.onNodeWithText("0 / $limit").assertExists()
        }

        val title = "Community book exchange"
        val note = "A reading club met at the library."
        val id = UUID.randomUUID().toString().take(8)
        val body = "$note\nSession $id"
        ui.onNodeWithTag("composer.title").performScrollTo().performTextReplacement("  Community   book exchange  ")
        ui.onNodeWithTag("composer.body").performScrollTo().performTextReplacement("  A reading   club met at the library .\n\n Session $id   ")
        ui.onNodeWithText("Format").performClick()
        ui.onNodeWithTag("composer.title").assertTextContains(title)
        ui.onNodeWithTag("composer.body").assertTextContains(body)

        // Selecting a smaller format should preserve overflow text and block publication.
        ui.onNodeWithTag("composer.format.short").performScrollTo().performClick()
        val overflow = "x".repeat(301)
        ui.onNodeWithTag("composer.body").performScrollTo().performTextReplacement(overflow)
        ui.onNodeWithText("Preview").performClick()
        ui.onNodeWithText("Publish").assertIsNotEnabled()
        ui.onNodeWithText("Back").performClick()
        ui.onNodeWithTag("composer.body").assertTextContains(overflow)
        ui.onNodeWithTag("composer.body").performScrollTo().performTextReplacement(body)
        ui.onNodeWithContentDescription("Save draft and close").performClick()

        awaitNode(hasTestTag("tab.write"))
        ui.onNodeWithTag("tab.write").performClick()
        awaitNode(hasTestTag("composer.title"))
        ui.onNodeWithTag("composer.title").assertTextContains(title)
        ui.onNodeWithTag("composer.body").assertTextContains(body)
        ui.onNodeWithTag("composer.format.short").assertIsSelected()
        ui.onNodeWithText("Preview").performClick()
        ui.onNodeWithText(title).assertExists()
        ui.onNodeWithText(body).assertExists()
        ui.onNodeWithText("Publish").assertIsEnabled().performClick()
        awaitNode(hasText("Confirm and publish"))
        ui.runOnIdle { assertEquals(fixture, vm.base) }
        ui.onNodeWithText("Confirm and publish").performClick()
        ui.waitUntil(25_000) { vm.news.any { it.optString("body") == body } }
        ui.runOnIdle {
            val row = vm.news.first { it.optString("body") == body }
            val story = requireNotNull(vm.story(row.getString("id")))
            assertEquals(title, story.getString("title"))
            assertEquals("short", story.getString("format"))
            assertEquals("original", story.getString("kind"))
            assertEquals("passed", story.getJSONObject("review").getString("safety"))
            assertTrue(vm.top.none { it.optString("id") == story.getString("id") })
        }
    }
}
