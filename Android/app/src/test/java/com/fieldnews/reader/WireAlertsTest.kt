package com.fieldnews.reader

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

class WireAlertsTest {
    private val account = UUID.randomUUID().toString()
    private val now = Instant.parse("2026-12-22T18:30:00Z")
    private val data = mapOf("account" to account, "id" to "feed-0123456789abcdef01234567",
        "kind" to "wire", "expiresAt" to "2026-12-22T18:31:00Z", "priority" to "important",
        "topic" to "科技", "body" to "Headline", "notificationTitle" to "Important news · Publisher")

    private fun select(message: Map<String, String> = data, prefs: WireAlerts = WireAlerts(),
                       interests: Set<String> = setOf("科技"), zone: String = "UTC", pending: Boolean = false) =
        WireAlert.select(message, account.keyDigest(), prefs, interests, 4, pending, now, ZoneId.of(zone))

    @Test fun defaultsMatchCloudAndRoundTripEmptyCategories() {
        val prefs = WireAlerts()
        assertTrue(prefs.important && prefs.breaking)
        assertEquals(1320, prefs.start)
        assertEquals(420, prefs.end)
        assertFalse(prefs.quiet)
        assertEquals(topics.keys, prefs.selected)
        listOf(prefs, prefs.copy(selected = emptySet(), quiet = true, breaking = false),
            prefs.copy(selected = setOf("科学"), important = false)).forEach {
            assertEquals(it, WireAlerts.parse(JSONObject(it.json().toString())))
        }
    }

    @Test fun overnightAndSameDayQuietHoursHaveExclusiveEnd() {
        val quiet = WireAlerts(quiet = true)
        for (minute in listOf(1320, 1439, 0, 419)) assertTrue(quiet.muted(minute))
        for (minute in listOf(420, 900, 1319)) assertFalse(quiet.muted(minute))
        val midday = WireAlerts(quiet = true, start = 540, end = 780)
        assertFalse(midday.muted(539))
        assertTrue(midday.muted(540))
        assertTrue(midday.muted(779))
        assertFalse(midday.muted(780))
        assertThrows(IllegalArgumentException::class.java) { midday.copy(end = 540) }
        assertThrows(IllegalArgumentException::class.java) { quiet.copy(start = 1440) }
    }

    @Test fun importantNeedsInterestAndAlertTopicWhileBreakingIsGlobal() {
        assertNotNull(select())
        assertNull(select(interests = emptySet()))
        assertNull(select(interests = setOf("环境")))
        assertNull(select(prefs = WireAlerts(selected = emptySet())))
        assertNull(select(prefs = WireAlerts(important = false)))
        val breaking = data + ("priority" to "breaking")
        assertNotNull(select(breaking, WireAlerts(selected = emptySet()), emptySet()))
        assertNull(select(breaking, WireAlerts(breaking = false)))
        assertNull(select(data + ("priority" to "normal")))
    }

    @Test fun recommendationOnlySuppressesImportantAlertsAndCannotOverrideUserChoices() {
        val suppressed = data + ("recommendAlert" to "false")
        assertNull(select(suppressed))
        assertNotNull(select(suppressed + ("priority" to "breaking")))
        assertNull(select(data + ("recommendAlert" to "true"), WireAlerts(important = false)))
        assertNull(select(data + ("recommendAlert" to "true"), interests = emptySet()))
        assertNull(select(data + ("recommendAlert" to "true"), WireAlerts(quiet = true), zone = "Asia/Shanghai"))
    }

    @Test fun newTopicsRoundTripWithoutChangingEarlierAlertSelections() {
        val added = setOf("政治","金融","游戏","加密币","娱乐","动漫")
        val previous = topics.keys - added
        val saved = WireAlerts.parse(WireAlerts(selected = previous).json())
        assertEquals(previous,saved.selected)
        val journal = LibraryJournal()
        journal.alerts(WireAlerts(selected = added))
        journal.interests(added)
        val patch = requireNotNull(LibraryJournal(JSONObject(journal.toString())).freeze(UUID.randomUUID().toString()))
        val updated = WireAlerts.parse(patch.getJSONObject("push"))
        assertEquals(added,updated.selected)
        val selected = patch.getJSONArray("topics")
        assertEquals(added,List(selected.length()) { selected.getString(it) }.toSet())
        for (topic in added) {
            val alert = data + ("topic" to topic)
            assertNotNull(select(alert,updated,added))
            assertNull(select(alert,saved,added))
            assertNull(select(alert,updated,previous))
        }
    }

    @Test fun explicitFourteenTopicSubscriptionsDoNotOptIntoEntertainmentOrAnime() {
        val previous = topics.keys - setOf("娱乐","动漫")
        assertEquals(14, previous.size)
        val saved = WireAlerts.parse(WireAlerts(selected = previous).json())
        assertEquals(previous, saved.selected)
        val journal = LibraryJournal()
        journal.interests(previous)
        val patch = requireNotNull(journal.freeze(UUID.randomUUID().toString()))
        val ids = patch.getJSONArray("topics")
        assertEquals(previous, List(ids.length()) { ids.getString(it) }.toSet())
        for (topic in setOf("娱乐","动漫")) {
            val update = data + ("topic" to topic)
            assertNotNull(select(update, WireAlerts(), topics.keys))
            assertNull(select(update, saved, topics.keys))
            assertNull(select(update, WireAlerts(), previous))
        }
    }

    @Test fun quietHoursUseReceivingDeviceAndAllowExplicitTests() {
        val quiet = WireAlerts(quiet = true)
        assertNotNull(select(prefs = quiet))
        assertNull(select(prefs = quiet, zone = "Asia/Shanghai"))
        assertNull(select(data + ("priority" to "breaking"), quiet, zone = "Asia/Shanghai"))
        assertNotNull(select(data + ("priority" to "test"), quiet, emptySet(), "Asia/Shanghai"))
    }

    @Test fun ownershipExpiryAndDeduplicationAreCheckedBeforeShowing() {
        assertNull(select(data + ("account" to "other")))
        assertNull(select(data + ("expiresAt" to now.toString())))
        assertNull(select(data - "expiresAt"))
        assertNull(select(data + ("kind" to "comment")))
        assertNull(select(data + ("id" to "https://untrusted.example")))
        assertNull(select(data + ("topic" to "bogus")))
        assertNull(select(data + ("body" to "")))
        val important = requireNotNull(select())
        assertTrue(important.seen("breaking"))
        assertTrue(important.seen("important"))
        assertFalse(important.seen(null))
        val urgent = requireNotNull(select(data + ("priority" to "breaking")))
        assertFalse(urgent.seen("important"))
    }

    @Test fun newServerRevisionOverridesStaleSettingsUnlessLocalEditIsPending() {
        val update = data + ("libraryRevision" to "5")
        assertNotNull(select(update, interests = emptySet()))
        assertNull(select(update, interests = emptySet(), pending = true))
        assertNull(select(data + ("libraryRevision" to "4"), interests = emptySet()))
    }

    @Test fun changesAreJournaledAcrossRetriesAndCompatibleWithOtherEdits() {
        val local = LibraryJournal()
        val device = UUID.randomUUID().toString()
        val first = WireAlerts(important = false, selected = setOf("科技"))
        val next = first.copy(important = true)
        local.alerts(first)
        local.setting("showComments", true)
        local.interests(setOf("财经"))
        val sending = requireNotNull(local.freeze(device))
        assertEquals(first, WireAlerts.parse(sending.getJSONObject("push")))
        assertTrue(sending.getJSONObject("settings").getBoolean("showComments"))
        assertEquals("财经", sending.getJSONArray("topics").getString(0))
        local.alerts(next)
        val restarted = LibraryJournal(JSONObject(local.toString()))
        val retry = requireNotNull(restarted.freeze(device))
        assertEquals(sending.getString("operationID"), retry.getString("operationID"))
        assertEquals(first, WireAlerts.parse(retry.getJSONObject("push")))
        restarted.acknowledge(JSONObject())
        val queued = requireNotNull(restarted.freeze(device))
        assertEquals(next, WireAlerts.parse(queued.getJSONObject("push")))
        assertNotEquals(retry.getString("operationID"), queued.getString("operationID"))
    }
}
