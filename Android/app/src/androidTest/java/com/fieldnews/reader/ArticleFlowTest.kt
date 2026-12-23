package com.fieldnews.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.nio.ByteBuffer
import java.nio.ByteOrder

@RunWith(AndroidJUnit4::class)
class ArticleFlowTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun await(matcher: SemanticsMatcher) {
        ui.waitUntil(timeoutMillis = 35_000L) { ui.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun guestReadsReviewsSharePreviewsAndComments() {
        // The guest port in Tools/test-services.mjs points to a memory-only database.
        val endpoint = "http://127.0.0.1:18791"
        val vm = ui.activity.vm
        val prior = ui.runOnIdle { vm.base }
        val flags = ui.runOnIdle {
            listOf("autoTranslate", "showComments", "enableVoice", "showShareTools").associateWith { vm.pref(it) }
        }
        try {
            ui.runOnIdle {
                flags.keys.forEach { vm.setPref(it, it != "autoTranslate") }
                assertTrue(vm.changeService(endpoint))
            }
            ui.waitUntil(timeoutMillis = 25_000L) { vm.base == endpoint && vm.online && !vm.refreshing && vm.top.isNotEmpty() }
            val title = ui.runOnIdle { vm.top.first().getString("title") }
            await(hasTestTag("rank.1"))
            ui.onNodeWithTag("rank.1").performClick()
            await(hasTestTag("article.share"))
            ui.onNodeWithText(title).assertExists()
            ui.onNodeWithTag("source.status").assertExists()
            ui.onNodeWithTag("review.status").assertDoesNotExist()
            ui.onNodeWithTag("judgment").assertDoesNotExist()
            ui.onNodeWithTag("judgment.open").assertDoesNotExist()
            ui.onNodeWithTag("review.yes").assertDoesNotExist()
            ui.onNodeWithTag("article.language").performClick()
            ui.onNodeWithText("Translate story").assertIsDisplayed()
            ui.onNodeWithText("Cancel").performClick()

            ui.onNodeWithTag("article.share").performClick()
            await(hasTestTag("share.card"))
            ui.onNodeWithTag("share.card").assertHasClickAction()
            ui.onNodeWithTag("share.image").assertHasClickAction()
            ui.onNodeWithTag("share.permalink").assertHasClickAction()
            ui.onNodeWithTag("share.close").performClick()

            await(hasTestTag("comment.record") and isEnabled())
            val message = "Thanks for including the publication date. " + System.currentTimeMillis()
            ui.onNodeWithTag("comment.text").performScrollTo().performTextInput(message)
            val post = ui.onNodeWithTag("comment.post")
            post.performScrollTo().assertIsEnabled()
            ui.runOnIdle { assertEquals(endpoint, vm.base) }
            post.performClick()
            val posted = hasText(message) and hasAnyAncestor(hasTestTag("comment.row"))
            await(posted)
            ui.onNode(posted).performScrollTo().assertIsDisplayed()
            post.assertIsNotEnabled()
            ui.onNodeWithContentDescription("Refresh comments").performScrollTo().performClick()
            await(hasTestTag("comment.record") and isEnabled())
            ui.onNode(posted).assertExists()

            // Delete precisely the test comment after verifying it survived a refresh.
            val row = hasTestTag("comment.row") and hasAnyDescendant(posted)
            ui.onNode(hasContentDescription("Comment options") and hasAnyAncestor(row)).performScrollTo().performClick()
            ui.onNodeWithText("Delete comment").performClick()
            ui.onNodeWithText("Delete comment?").assertIsDisplayed()
            ui.onNodeWithText("Delete comment").performClick()
            ui.waitUntil(timeoutMillis = 15_000L) { ui.onAllNodes(posted).fetchSemanticsNodes().isEmpty() }
            ui.onNodeWithContentDescription("Back").performClick()
        } finally {
            ui.runOnIdle {
                flags.forEach { (name, enabled) -> vm.setPref(name, enabled) }
                if (vm.base != prior) vm.changeService(prior)
            }
        }
    }

    @Test fun supervisorVerdictCarriesTripleWeightUntilAnOrdinaryVoteReplacesIt() {
        val endpoint = "http://127.0.0.1:18794"
        val vm = ui.activity.vm
        val prior = ui.runOnIdle { vm.base }
        try {
            ui.runOnIdle { assertTrue(vm.changeService(endpoint)) }
            ui.waitUntil(timeoutMillis = 25_000L) {
                vm.base == endpoint && !vm.refreshing && vm.online &&
                    vm.news.any { it.isCreatorOriginal() && it.optJSONObject("oversight")?.optBoolean("eligible") == true }
            }
            val item = ui.runOnIdle { vm.news.first {
                it.optJSONObject("oversight")?.optBoolean("eligible") == true && it.needsJudgment()
            } }
            val id = item.str("id")
            ui.onNodeWithTag("tab.profile").performClick()
            ui.onNodeWithTag("open.supervisor").performScrollTo().performClick()
            await(hasText(item.str("title")))
            ui.onNodeWithText(item.str("title")).performScrollTo().performClick()
            await(hasTestTag("judgment.dismiss"))
            ui.onNodeWithTag("judgment.dismiss").performClick()
            ui.onNodeWithTag("judgment").assertDoesNotExist()
            ui.onNodeWithTag("judgment.open").performScrollTo().performClick()
            await(hasTestTag("review.yes"))
            ui.onNodeWithTag("review.yes").performScrollTo().performClick()
            ui.runOnIdle { assertEquals(endpoint, vm.base) }
            ui.onNodeWithText("Confirm True").performClick()
            ui.waitUntil(timeoutMillis = 15_000L) {
                !vm.refreshing && vm.story(id)?.optJSONObject("oversight")?.optString("myVerdict") == "yes"
            }
            val weighted = ui.runOnIdle { requireNotNull(vm.story(id)) }
            val counted = weighted.getJSONObject("oversight")
            assertEquals(weighted.getInt("yes") + 2 * counted.getInt("yes"), counted.getInt("weightedYes"))
            assertTrue(counted.getInt("yes") >= 1)
            ui.onNodeWithTag("judgment.open").performScrollTo().performClick()
            ui.onNodeWithText("Weighted result", substring = true).assertExists()
            ui.runOnIdle { assertEquals(endpoint, vm.base) }
            ui.onNodeWithTag("vote.no.$id").performScrollTo().performClick()
            ui.waitUntil(timeoutMillis = 15_000L) {
                val current = vm.story(id)
                current?.optString("vote") == "no" && current.optJSONObject("oversight")?.isNull("myVerdict") == true
            }
            val changed = ui.runOnIdle { requireNotNull(vm.story(id)) }
            assertEquals(counted.getInt("weightedYes") - 3, changed.getJSONObject("oversight").getInt("weightedYes"))
            assertEquals(counted.getInt("weightedNo") + 1, changed.getJSONObject("oversight").getInt("weightedNo"))
            ui.onNodeWithContentDescription("Back").performClick()
        } finally {
            ui.runOnIdle { if (vm.base != prior) vm.changeService(prior) }
        }
    }
}

@RunWith(AndroidJUnit4::class)
class ArticleMediaTest {
    @Test fun exportedCardRetainsTheCorrectStoryLink() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val link = "newsman://story/post-test-123"
        val story = JSONObject().put("title", "A local report").put("source", "Test Reporter")
            .put("publishedAt", "2026-12-21T12:00:00Z").put("topic", "国际").put("summary", "Field notes.")
        val design = ShareDesign(context, story, link)
        val card = design.draw(true)
        assertEquals(1080, card.width)
        assertEquals(1350, card.height)
        val pixels = IntArray(190 * 190)
        card.getPixels(pixels, 0, 190, 836, 1106, 190, 190)
        val code = BinaryBitmap(HybridBinarizer(RGBLuminanceSource(190, 190, pixels)))
        assertEquals(link, QRCodeReader().decode(code).text)
        val picture = design.draw(false)
        assertEquals(1080, picture.width)
        assertEquals(1080, picture.height)
    }

    @Test fun voiceHeaderMatchesServerAndRejectsOutOfRangeClips() {
        val pcm = ByteArray(960_000) { (it % 127).toByte() }
        val audio = articleWave(pcm)
        val wave = ByteBuffer.wrap(audio).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals("RIFF", String(audio, 0, 4, Charsets.US_ASCII))
        assertEquals(audio.size - 8, wave.getInt(4))
        assertEquals("WAVEfmt ", String(audio, 8, 8, Charsets.US_ASCII))
        assertEquals(1, wave.getShort(20).toInt())
        assertEquals(1, wave.getShort(22).toInt())
        assertEquals(16_000, wave.getInt(24))
        assertEquals(32_000, wave.getInt(28))
        assertEquals(16, wave.getShort(34).toInt())
        assertEquals("data", String(audio, 36, 4, Charsets.US_ASCII))
        assertEquals(pcm.size, wave.getInt(40))
        assertArrayEquals(pcm, audio.copyOfRange(44, audio.size))
        for (size in listOf(3198, 3201, 960_002)) {
            assertTrue(runCatching { articleWave(ByteArray(size)) }.exceptionOrNull() is IllegalArgumentException)
        }
    }
}
