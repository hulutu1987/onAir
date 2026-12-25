package com.fieldnews.reader

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class LibraryJournalTest {
    private val device = UUID.randomUUID().toString()
    private fun book(id: Int) = JSONObject().put("id","feed-$id").put("author", JSONObject.NULL)
        .put("review",JSONObject().put("safety","passed")).put("title","Daily edition $id")
    private fun manuscript(name: String) = EditorialDraft(EditorText(name,"  one\n二  "),"环境",
        "US", StoryTemplate.Feature, listOf(EditorPhoto(byteArrayOf(1,2,3),"记者拍摄")), false)
    private fun snapshot(v: Long, draft: JSONObject? = null) = JSONObject()
        .put("draftVersion",v).put("revision",v).put("draft",draft ?: JSONObject.NULL)
        .put("bookmarks",JSONArray(listOf(book(1)))).put("topics",JSONArray(listOf("体育")))
        .put("settings",JSONObject().put("showComments",false))

    @Test fun personalizationIsAccountScopedAndNeverSeededByMigration() {
        val remote = snapshot(7)
        assertNull(remote.accountPersonalization())
        val journal = LibraryJournal()
        journal.migrate(remote, emptyList(), null, null, mapOf("personalizedNews" to true))
        assertNull(journal.freeze(device))
        remote.put("supportsPersonalizedNews", true)
        assertEquals(true, remote.accountPersonalization())
        journal.setting("personalizedNews", false)
        val patch = requireNotNull(LibraryJournal(JSONObject(journal.toString())).freeze(device))
        assertFalse(patch.has("migrate") || patch.has("topics") || patch.has("push"))
        assertEquals(1, patch.getJSONObject("settings").length())
        assertFalse(patch.getJSONObject("settings").getBoolean("personalizedNews"))
        remote.getJSONObject("settings").put("personalizedNews", false)
        assertEquals(false, remote.accountPersonalization())
    }

    @Test fun rankingRefreshesOnConfirmedLocalAndLinkedDeviceChangesOnly() {
        val rank = LibraryRanking().apply { feedRevision = 7 }
        fun library(revision: Long) = snapshot(revision).put("supportsPersonalizedNews", true)
        assertFalse(rank.needsRefresh(snapshot(7)))
        assertFalse(rank.needsRefresh(library(7)))
        assertFalse(rank.needsRefresh(library(8).put("draft", manuscript("Draft").libraryDocument())))
        assertTrue(rank.needsRefresh(library(9).put("bookmarks", JSONArray().put(book(2)))))
        assertTrue(rank.needsRefresh(library(10).put("bookmarks", JSONArray().put(book(2))).put("topics", JSONArray())))
        val disabled = library(11)
        disabled.getJSONObject("settings").put("personalizedNews", false)
        assertTrue(rank.needsRefresh(disabled))
        assertFalse(rank.needsRefresh(disabled.put("revision",12).put("bookmarks", JSONArray())))
        assertTrue(rank.needsRefresh(library(13)))
        rank.feedRevision = 14
        assertFalse(rank.needsRefresh(disabled.put("revision",14)))
    }

    @Test fun libraryNotificationsDoNotRequireNewerPublicNews() {
        val change = requireNotNull(CommunityEvent.parse("""{"type":"change","kind":"library","revision":6,"libraryRevision":17}"""))
        assertEquals(CommunityEvent.Update.None, change.updateAfter(6))
        assertEquals(17L, change.libraryRevision)
        assertEquals(-1L, requireNotNull(CommunityEvent.parse("""{"type":"hello","revision":6}""")).libraryRevision)
        assertTrue("Ab12_-".repeat(5).plus("12").matches(RECOVERY_KEY))
        assertFalse("1234567890".matches(RECOVERY_KEY))
    }

    @Test fun firstUseDoesNotClearExistingCloudOrResurrectDeliberatelyClearedDrafts() {
        val j=LibraryJournal()
        val remote=snapshot(7)
        j.migrate(remote, emptyList(), null, setOf("国际"), mapOf("showComments" to true))
        assertTrue(j.initialized)
        assertNull(j.freeze(device))
        j.installed(7)
        val reboot=LibraryJournal(JSONObject(j.toString()))
        reboot.migrate(remote,listOf(book(2)),manuscript("stale").libraryDocument(),null,emptyMap())
        assertNull(reboot.freeze(device))
        assertEquals(7L,reboot.draftVersion)
    }

    @Test fun migrationOnlyImportsMissingValuesAndUsesServerHistoryForDivergentDrafts() {
        val j=LibraryJournal()
        val remote=snapshot(3,manuscript("Other device").libraryDocument())
        j.migrate(remote,listOf(book(2), book(1)),manuscript("Earlier").libraryDocument(),setOf("健康"),
            mapOf("preferEnglish" to false,"showComments" to true))
        j.interests(setOf("科技"))
        val migration=requireNotNull(j.freeze(device))
        assertTrue(migration.getBoolean("migrate"))
        assertEquals("feed-2",migration.getJSONArray("add").objects().single().getString("id"))
        assertFalse(migration.getJSONObject("settings").has("showComments"))
        assertFalse(migration.has("topics"))
        assertEquals("Earlier",migration.getJSONObject("draft").getString("title"))
        j.acknowledge(remote)
        val explicit=requireNotNull(j.freeze(device))
        assertFalse(explicit.has("migrate"))
        assertEquals("科技",explicit.getJSONArray("topics").getString(0))
        assertEquals(0L,j.draftVersion)
    }

    @Test fun durableRetryKeepsExactOperationWhileNewEditsAndDeletionsAreQueued() {
        val j=LibraryJournal()
        val original=manuscript("Outbox").libraryDocument()
        j.installed(2)
        j.draft(original)
        j.setting("autoRefresh",false)
        j.bookmark(book(1),true)
        val frozen=requireNotNull(j.freeze(device))
        j.setting("autoRefresh",true)
        j.bookmark(book(1),false)
        j.interests(emptySet())
        j.draft(null)
        val reboot=LibraryJournal(JSONObject(j.toString()))
        val retried=requireNotNull(reboot.freeze(device))
        assertEquals(frozen.getString("operationID"),retried.getString("operationID"))
        assertTrue(retried.getJSONObject("draft").sameDraft(original))
        assertEquals("feed-1",retried.getJSONArray("add").objects().single().getString("id"))
        assertFalse(frozen.getJSONObject("settings").getBoolean("autoRefresh"))
        reboot.acknowledge(snapshot(3,original))
        val more=requireNotNull(reboot.freeze(device))
        assertNotEquals(frozen.getString("operationID"),more.getString("operationID"))
        assertTrue(more.has("draft") && more.isNull("draft"))
        assertEquals(3L,more.getLong("baseDraftVersion"))
        assertEquals("feed-1",more.getJSONArray("remove").getString(0))
        assertTrue(more.getJSONObject("settings").getBoolean("autoRefresh"))
        assertEquals(0,more.getJSONArray("topics").length())
        reboot.acknowledge(snapshot(4))
        assertFalse(reboot.dirty)
    }

    @Test fun staleClearDoesNotAdoptUnseenDraftVersion() {
        val j=LibraryJournal()
        j.installed(4)
        j.draft(null)
        j.freeze(device)
        j.draft(manuscript("still writing").libraryDocument())
        j.acknowledge(snapshot(5,manuscript("newer on iPhone").libraryDocument()))
        assertEquals(4L,requireNotNull(j.freeze(device)).getLong("baseDraftVersion"))
    }

    @Test fun processRestartAndOversizedDraftKeepOtherChangesAvailable() {
        val old=LibraryJournal()
        old.migrate(snapshot(1), emptyList(), null, null, emptyMap())
        assertFalse(old.missedChange(null))
        assertTrue(old.missedChange("first-local-record"))
        val huge=manuscript("Paste").libraryDocument()!!.put("body","X".repeat(64_001))
        old.draft(huge,"first-local-record")
        val restarted=LibraryJournal(JSONObject(old.toString()))
        assertFalse(restarted.missedChange("first-local-record"))
        assertTrue(restarted.draftTooLong)
        restarted.interests(setOf("体育"))
        val patch=requireNotNull(restarted.freeze(device))
        assertFalse(patch.has("draft"))
        assertTrue(patch.has("topics"))
        restarted.acknowledge(snapshot(1))
        assertNull(restarted.freeze(device))
        assertTrue(restarted.missedChange("local-clear"))
        restarted.draft(null,"local-clear")
        assertFalse(restarted.draftTooLong)
        assertTrue(requireNotNull(restarted.freeze(device)).has("draft"))
    }

    @Test fun batchesBookmarksAndRestrictsReaderSettings() {
        val j=LibraryJournal()
        for(i in 1..105) j.bookmark(book(i),true)
        val ids=mutableSetOf<String>()
        while(j.dirty) {
            val batch=requireNotNull(j.freeze(device)).getJSONArray("add").objects()
            assertTrue(batch.size in 1..40)
            batch.forEach { item -> assertTrue(ids.add(item.getString("id"))); assertTrue(item.safe()) }
            j.acknowledge(snapshot(0))
        }
        assertEquals(105,ids.size)
        assertThrows(IllegalArgumentException::class.java) { j.setting("cacheNews",false) }
    }

    @Test fun identicalPhotoBytesAcrossDifferentUUIDsRoundTripWithoutFormatting() = runBlocking {
        val input=manuscript("Reopen")
        val doc=input.libraryDocument()
        val restored=doc.toEditorialDraft { input.photos.single().jpeg }
        assertEquals(input.text,restored.text)
        assertEquals("记者拍摄",restored.photos.single().caption)
        assertFalse(restored.autoFormat)
        assertNotEquals(input.photos.single().id,restored.photos.single().id)
        assertTrue(doc.sameDraft(restored.libraryDocument()))
        assertTrue(runCatching {doc.toEditorialDraft { byteArrayOf(4,5,6) }}.isFailure)
        assertNull(EditorialDraft().libraryDocument())
    }
}
