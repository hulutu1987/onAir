package com.fieldnews.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class EditionFlowTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private fun click(tag:String) = ui.onNodeWithTag(tag).performClick()
    @Test fun topTenLanguagesTopicsSearchAndBookmark() {
        val vm=ui.activity.vm
        val prior=vm.base
        val originalTopics=vm.interests
        val prefer=vm.pref("preferEnglish")
        val guest="http://127.0.0.1:18791"
        try {
            ui.runOnIdle {
                vm.setPref("preferEnglish",true)
                vm.setTopics(topics.keys)
                assertTrue(vm.changeService(guest))
            }
            ui.waitUntil(20_000){vm.online && !vm.refreshing && vm.top.isNotEmpty()}
            val first=ui.runOnIdle {
                val expected=vm.news.filter {it.optInt("englishRank")>0 && it.ownerId().isEmpty()}.sortedBy {it.optInt("englishRank")}.take(10)
                assertEquals(10,vm.top.size)
                assertEquals(10,vm.top.distinctBy {it.canonical()}.size)
                assertEquals(expected.map{it.str("id")},vm.top.map{it.str("id")})
                vm.top.first()
            }
            ui.onNodeWithTag("edition").performScrollToIndex(10)
            ui.onNodeWithTag("rank.10").assertExists()
            ui.onNodeWithTag("edition").performScrollToIndex(0)
            click("edition.settings")
            click("edition.english")
            ui.runOnIdle { assertFalse(vm.pref("preferEnglish"));assertEquals(10,vm.top.size) }
            click("edition.english")
            ui.onNodeWithText("Done").performClick()
            val id=first.str("id")
            val before=vm.saved(first)
            click("save.$id")
            if(before) click("save.$id")
            ui.onNodeWithTag("tab.saved").assertDoesNotExist()
            ui.onNodeWithTag("vote.yes.$id").assertDoesNotExist()
            click("tab.live")
            ui.onNodeWithTag("wire").assertIsDisplayed()
            val auto = vm.pref("autoRefresh")
            try {
                click("wire.auto")
                ui.runOnIdle { assertEquals(!auto, vm.pref("autoRefresh")) }
            } finally { ui.runOnIdle { vm.setPref("autoRefresh",auto) } }
            click("tab.profile")
            ui.onNodeWithTag("open.write").assertExists()
            ui.onNodeWithTag("open.saved").performScrollTo().performClick()
            ui.onNodeWithText(first.str("title")).assertExists()
            click("search")
            ui.onNodeWithTag("query").performTextInput(first.str("title"))
            ui.onNodeWithTag("published.$id").assertExists()
            ui.onNodeWithText("Back").performClick()
            if(!before) click("save.$id")
            ui.onNodeWithText("Back").performClick()
            click("tab.interests")
            click("edit.interests")
            ui.onNodeWithText("Clear").performClick()
            click("topic.Tech")
            click("topic.World")
            click("save.topics")
            click("filter.Tech")
            ui.runOnIdle {assertEquals(setOf("国际","科技"),vm.interests)}
            click("source.filter")
            click("source.Social")
            ui.onNodeWithText("Social").assertExists()
            click("share.link")
            ui.onNodeWithTag("profile.name").assertExists()
        } finally {
            ui.runOnIdle {
                vm.setTopics(originalTopics)
                vm.setPref("preferEnglish",prefer)
                vm.changeService(prior)
            }
        }
    }

    @Test fun verifiedRepostEarnsFiveAndKeepsAttribution() {
        val vm=ui.activity.vm
        val prior=vm.base
        val creator="http://127.0.0.1:18792"
        try {
            ui.runOnIdle { assertTrue(vm.changeService(creator)) }
            ui.waitUntil(20_000){vm.online && vm.verified && !vm.refreshing && vm.base==creator}
            val before=vm.me.getInt("points")
            val index=vm.top.indexOfFirst { !it.optBoolean("hasReposted") }
            assertTrue(index>=0)
            val original=vm.top[index]
            ui.onNodeWithTag("edition").performScrollToIndex(index+1)
            click("rank.${index+1}")
            ui.onNodeWithText("Repost to Interests").performScrollTo().performClick()
            ui.runOnIdle {assertEquals(creator,vm.base)}
            ui.onNodeWithText("Confirm repost").performClick()
            ui.waitUntil(15_000) {vm.news.any { it.str("originalID")==original.str("id") && it.ownerId()==vm.me.str("id") }}
            ui.runOnIdle {
                val repost=vm.news.first { it.str("originalID")==original.str("id") }
                assertEquals(original.str("source"),repost.str("source"))
                assertEquals(original.str("publishedAt"),repost.str("publishedAt"))
                assertEquals(before+5,vm.me.getInt("points"))
                assertTrue(vm.top.none {it.str("id")==repost.str("id")})
            }
        } finally {ui.runOnIdle {vm.changeService(prior)}}
    }
}
