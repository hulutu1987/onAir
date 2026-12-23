package com.fieldnews.reader

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Run against the in-memory supervisor in Tools/test-services.mjs via adb reverse tcp:18794 tcp:18794. */
@RunWith(AndroidJUnit4::class)
class ProfileFlowTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun awaitNode(matcher: SemanticsMatcher) {
        ui.waitUntil(timeoutMillis = 15_000L) { ui.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun tapRow(tag: String) {
        ui.onNodeWithTag(tag).performScrollTo().assertIsDisplayed().performClick()
    }

    private fun closePanel() {
        ui.onNodeWithText("Done").performClick()
        ui.waitForIdle()
    }

    private fun progress(tag: String, count: Int, limit: Int) {
        ui.onNodeWithTag(tag).performScrollTo().assertIsDisplayed().assert(
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "$count of $limit used")
        )
    }

    @Test
    fun supervisorBalanceAndReadingPreferences() {
        val fixture = "http://127.0.0.1:18794"
        val vm = ui.activity.vm
        val previous = ui.runOnIdle { vm.base }
        val comments = ui.runOnIdle { vm.pref("showComments") }
        val translate = ui.runOnIdle { vm.pref("autoTranslate") }
        try {
            ui.runOnIdle { assertTrue(vm.changeService(fixture)) }
            ui.waitUntil(timeoutMillis = 20_000L) {
                vm.base == fixture && !vm.refreshing && vm.online &&
                    vm.me.optJSONObject("supervisor")?.optString("status") == "active"
            }
            val info = ui.runOnIdle { vm.me.getJSONObject("supervisor") }
            val balance = ui.runOnIdle { vm.me.getJSONObject("pointBreakdown") }
            val originals = balance.getInt("todayOriginals")
            val shares = balance.getInt("todayShares")
            assertTrue(info.getInt("streak") >= 10)
            assertEquals(10, info.getInt("required"))
            assertEquals(3, info.getInt("weight"))

            awaitNode(hasTestTag("tab.profile"))
            ui.onNodeWithTag("tab.profile").performClick()
            awaitNode(hasTestTag("points.today"))
            ui.onNodeWithTag("points.today").assertTextContains(
                "Today · $originals/3 originals · $shares/10 shares"
            )
            tapRow("points.today")
            awaitNode(hasTestTag("quota.originals"))
            ui.onNodeWithText("Your balance").assertIsDisplayed()
            progress("quota.originals", originals, 3)
            progress("quota.shares", shares, 10)
            ui.onNodeWithText("Original · up to 90").performScrollTo().assertIsDisplayed()
            closePanel()

            tapRow("open.settings")
            awaitNode(hasTestTag("settings.translation"))
            tapRow("settings.translation")
            ui.runOnIdle { assertEquals(!translate, vm.pref("autoTranslate")) }
            tapRow("settings.translation")
            ui.runOnIdle { assertEquals(translate, vm.pref("autoTranslate")) }
            if (!comments) tapRow("settings.comments")
            ui.onNodeWithTag("settings.voice").assertIsEnabled()
            tapRow("settings.comments")
            ui.onNodeWithTag("settings.comments").assertIsOff()
            ui.onNodeWithTag("settings.voice").assertIsNotEnabled()
            if (comments) tapRow("settings.comments")
            ui.runOnIdle { assertEquals(comments, vm.pref("showComments")) }
            closePanel()

            tapRow("open.supervisor")
            awaitNode(hasContentDescription("Refresh review status"))
            ui.onNodeWithTag("supervisor.status").assertTextEquals("Active")
            ui.onNodeWithText(countryLabel(info.getString("country"))).performScrollTo().assertIsDisplayed()
            progress("supervisor.progress", info.getInt("streak"), 10)
            ui.onNodeWithText("Seats filled").performScrollTo().assertIsDisplayed()
            ui.onNodeWithText("${info.getInt("occupied")} of ${info.getInt("capacity")}").assertIsDisplayed()
            ui.onNodeWithTag("supervisor.apply").assertDoesNotExist()
            ui.onNodeWithText("Local reviews").performScrollTo().assertIsDisplayed()
            closePanel()
        } finally {
            ui.runOnIdle {
                if (vm.pref("showComments") != comments) vm.setPref("showComments", comments)
                if (vm.pref("autoTranslate") != translate) vm.setPref("autoTranslate", translate)
                if (vm.base != previous) vm.changeService(previous)
            }
        }
    }
}
