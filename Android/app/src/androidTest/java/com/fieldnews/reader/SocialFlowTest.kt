package com.fieldnews.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SocialFlowTest {
    @get:Rule val ui=createAndroidComposeRule<MainActivity>()

    @Test fun localLinkImportRequiresAttributionAndConfirmation(){
        val vm=ui.activity.vm
        val prior=vm.base
        val creator="http://127.0.0.1:18792"
        val seq=System.currentTimeMillis()
        val title="New bus service $seq"
        try {
            ui.runOnIdle {assertTrue(vm.changeService(creator))}
            ui.waitUntil(20_000){vm.base==creator && vm.online && !vm.refreshing && vm.verified}
            ui.onNodeWithTag("tab.interests").performClick()
            ui.onNodeWithTag("share.link").performClick()
            fun fill(tag:String,text:String){
                ui.onNodeWithTag("share.$tag").performScrollTo().performTextReplacement(text)
            }
            fill("url","https://x.com/Desk/status/$seq?s=32")
            fill("handle","@Desk")
            fill("title",title)
            fill("summary","The neighborhood library will be served by a new bus line.")
            ui.onNodeWithTag("share.submit").assertIsNotEnabled()
            ui.onNodeWithTag("share.checked").performScrollTo().performClick()
            ui.onNodeWithTag("share.submit").assertIsEnabled().performClick()
            ui.runOnIdle {assertEquals(creator,vm.base)}
            ui.onNodeWithText("Confirm share").performClick()
            ui.waitUntil(20_000){vm.news.any {it.str("title")==title}}
            val link=vm.news.first {it.str("title")==title}
            assertEquals("https://x.com/desk/status/$seq",link.str("url"))
            assertEquals("X",link.str("platform"))
            assertEquals("@Desk",link.str("handle"))
            assertEquals(vm.me.str("id"),link.ownerId())
            assertTrue(link.optBoolean("linkShared"))
            assertFalse(vm.top.any {it.str("id")==link.str("id")})
            ui.onNodeWithText(title).assertExists()
        } finally {ui.runOnIdle {vm.changeService(prior)}}
    }
}
