package com.fieldnews.reader

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DismissalsTest {
    private val first = "feed-" + "a".repeat(24)
    private val second = "feed-" + "0".repeat(24)
    private val device = "android"
    private fun snapshot(rev: Int, vararg ids: String) = JSONObject()
        .put("revision", rev).put("dismissedIDs", JSONArray(ids.toList())).put("supportsDismissals", true)
        .put("supportsPersonalizedNews", true).put("settings", JSONObject()).put("bookmarks", JSONArray())
    private fun LibraryJournal.receive(value: JSONObject) {
        dismissals.supported = value.optBoolean("supportsDismissals")
        dismissals.receive(value, value.getLong("revision"))
    }

    @Test fun ordinaryMediaOnlyAndOnlyInInterestsOrSearch() {
        val item = JSONObject().put("id", first)
        assertTrue(item.dismissibleIn("interests")) // old feed without kind
        item.put("kind", "media")
        for (page in listOf("interests", "search")) assertTrue(item.dismissibleIn(page))
        for (page in listOf("home", "saved", "posts", "live", "top")) assertFalse(item.dismissibleIn(page))
        for (field in listOf("originalID", "author", "forwardedBy", "submittedBy", "parent", "owner")) {
            item.put(field, JSONObject())
            assertFalse(item.dismissibleIn("interests"))
            item.put(field, JSONObject.NULL)
        }
        assertFalse(item.put("kind", "original").dismissibleIn("search"))
        assertFalse(item.put("kind", "media").put("linkShared", true).dismissibleIn("search"))
        assertFalse(item.put("linkShared", false).put("id", first + "0").dismissibleIn("search"))
    }

    @Test fun localHidesSurviveRestartAndOldServersCanStillSyncSettings() {
        val old = LibraryJournal()
        old.dismissals.change(first, true)
        old.setting("autoRefresh", false)
        val saved = old.freeze(device)!!
        assertFalse(saved.has("dismiss"))
        assertFalse(saved.getJSONObject("settings").getBoolean("autoRefresh"))
        old.acknowledge(JSONObject())
        val restarted = LibraryJournal(JSONObject(old.toString()))
        assertFalse(restarted.dirty)
        assertNull(restarted.freeze(device))
        assertEquals(setOf(first), restarted.dismissals.visible)
        assertTrue(LibraryJournal().dismissals.visible.isEmpty())
        restarted.receive(snapshot(1))
        assertTrue(restarted.dirty)
        assertEquals(first, restarted.freeze(device)!!.getString("dismiss"))
    }

    @Test fun lostReplyAndOfflineUndoStayOrderedWithoutErasingNewEdits() {
        val journal = LibraryJournal()
        journal.receive(snapshot(1))
        journal.dismissals.change(first, true)
        val sent = journal.freeze(device)!!
        assertEquals(3, sent.length())
        assertEquals(first, sent.getString("dismiss"))
        journal.dismissals.change(first, false)
        val restarted = LibraryJournal(JSONObject(journal.toString()))
        restarted.receive(snapshot(2, first))
        assertTrue(restarted.dismissals.visible.isEmpty())
        assertEquals(sent.getString("operationID"), restarted.freeze(device)!!.getString("operationID"))
        restarted.acknowledge(snapshot(2, first))
        val undo = restarted.freeze(device)!!
        assertEquals(first, undo.getString("restore"))
        assertFalse(undo.has("dismiss"))
        assertNotEquals(sent.getString("operationID"), undo.getString("operationID"))
        restarted.receive(snapshot(3, second))
        restarted.acknowledge(snapshot(3, second))
        assertEquals(setOf(second), restarted.dismissals.visible)
        assertFalse(restarted.dirty)
    }

    @Test fun staleFeedCannotOverwriteALinkedDeviceOrPendingHide() {
        val d = Dismissals(JSONObject())
        d.receive(snapshot(10, first, "bad-ID"), 10)
        d.change(second, true)
        d.receive(snapshot(8), 8)
        d.receive(JSONObject(), 11)
        assertEquals(setOf(first, second), d.visible)
        d.receive(snapshot(11), 11)
        assertEquals(setOf(second), d.visible)
        d.change(second, false)
        assertTrue(d.visible.isEmpty())
        assertTrue(runCatching { d.change("author-123", true) }.isFailure)
    }

    @Test fun aServerRollbackDoesNotLoseThePendingGestureOrBlockSaves() {
        val journal = LibraryJournal()
        journal.receive(snapshot(2))
        journal.dismissals.change(first, true)
        val op = journal.freeze(device)!!.getString("operationID")
        journal.dismissals.supported = false
        journal.acknowledge(JSONObject())
        journal.bookmark(JSONObject().put("id", second), false)
        assertEquals(second, journal.freeze(device)!!.getJSONArray("remove").getString(0))
        journal.acknowledge(JSONObject())
        assertFalse(journal.dirty)
        journal.receive(snapshot(3))
        assertEquals(op, journal.freeze(device)!!.getString("operationID"))
    }

    @Test fun disablingLearningDoesNotDisableHiding() {
        val rank = LibraryRanking().apply { feedRevision = 1 }
        assertFalse(rank.needsRefresh(snapshot(1)))
        assertTrue(rank.needsRefresh(snapshot(2, first)))
        assertTrue(rank.needsRefresh(snapshot(3)))
        fun off(rev: Int, vararg ids: String) = snapshot(rev, *ids)
            .put("settings", JSONObject().put("personalizedNews", false))
        assertTrue(rank.needsRefresh(off(4)))
        val changed = off(5, second)
        assertFalse(rank.needsRefresh(changed))
        val journal = LibraryJournal().apply { receive(changed) }
        assertEquals(setOf(second), journal.dismissals.visible)
    }
}
