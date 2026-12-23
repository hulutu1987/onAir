package com.fieldnews.reader

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenTerminologyTest {
    @Test fun postCreditsSceneAppliesToAllScreeningsOrShowings() = runBlocking {
        for ((name, headline) in listOf(
            "Lanterns Beyond Mars" to "post-credits scene added to all screenings after outcry",
            "The Emerald Hourglass" to "Post-Credits Scene Added to All Showings After Fan Pushback"
        )) {
            val result = HeadlineTranslation.translate("$name $headline") { it }
            for (term in listOf(name, "片尾彩蛋", "所有场次")) {
                assertTrue("Expected $term in $result", result.contains(term))
            }
        }
    }

    @Test fun animeCourAndPremiereKeepThePartAndDate() = runBlocking {
        val line = "The Sapphire Lantern Cour 2 Reveals Key Visual, March 12 Premiere"
        val result = HeadlineTranslation.translate(line) { it }
        for (term in listOf("第二部分", "主视觉图", "3 月 12 日", "首播")) {
            assertTrue("Expected $term in $result", result.contains(term))
        }
        assertFalse(result, result.contains("第二季"))
    }

    @Test fun secondCourInTruncatedExcerptKeepsEllipsis() = runBlocking {
        val line = "Glass Orchard Second Cour unveiled a new key visual and a…"
        val result = HeadlineTranslation.translate(line) { it }
        assertTrue(result, result.contains("第二部分"))
        assertTrue(result, result.contains("主视觉图"))
        assertTrue(result, result.trimEnd().endsWith("…"))
        assertFalse(result, result.contains("第二季"))
    }

    @Test fun unrelatedTermsReachTheModelUnchanged() = runBlocking {
        for ((line, translation) in listOf(
            "Bank credits interest to savings accounts" to "银行将利息存入储蓄账户。",
            "Local clinics offer free cancer screenings" to "当地诊所提供免费癌症筛查。",
            "Moonlit Arches Season 2 returns in May" to "《月夜拱门》第二季将在五月回归。",
            "A truck trailer blocks traffic on the bridge" to "一辆卡车的挂车阻塞了桥上交通。"
        )) {
            val inputs = mutableListOf<String>()
            val result = HeadlineTranslation.translate(line) {
                inputs.add(it)
                translation
            }
            assertEquals(listOf(line), inputs)
            assertEquals(translation, result)
        }
    }

    @Test fun filmClipsAndPremiumFormatsDoNotChangeUnrelatedScenes() {
        val lead = "Some fans were angered that the scene was shown on screens branded as Studio A's premium format."
        assertEquals("该片段在标有甲公司高规格放映格式的影厅放映，这让部分影迷感到愤怒。",
            ScreenTerminology.refine(lead, "部分影迷被激怒，现场在品牌作为甲公司的优质格式的屏幕上显示。"))
        assertEquals("现场在桥上", ScreenTerminology.refine("The crime scene is on the bridge", "现场在桥上"))
        assertEquals("关键视觉效果", ScreenTerminology.refine("Anime with key visual effects", "关键视觉效果"))
    }

    @Test fun omissionsDatesAndNegativeHeadlinesKeepTheirMeaning() = runBlocking {
        val negative = "Marchers post-credits scene was not added to all screenings"
        val impossibleDate = "Blue Hill Cour 2 Unveils Trailer, February 30 Premiere"
        for (line in listOf(negative, impossibleDate)) {
            assertEquals(line, HeadlineTranslation.translate(line) { it })
        }
        val withdrawn = HeadlineTranslation.translate("‘Blue Hill’ post-credits scene removed from selected screenings") { it }
        assertEquals("《Blue Hill》部分场次取消片尾彩蛋", withdrawn)
    }
}
