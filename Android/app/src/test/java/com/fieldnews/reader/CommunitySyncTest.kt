package com.fieldnews.reader

import java.time.Instant
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CommunitySyncTest {
    private val endpoint = "https://community.unit.workers.dev"
    private val ticket = "a".repeat(64)
    private fun fixture(origin: String = endpoint) = JSONObject()
        .put("endpoint", origin).put("certificate", "").put("ticket", ticket)

    @Test fun hostedPairingRequiresPrivateBuildAndExactOrigin() {
        assertTrue(isHostedPairing(endpoint, fixture()))
        assertFalse(isHostedPairing(endpoint, fixture().put("ticket", "bad")))
        assertFalse(isHostedPairing(endpoint, fixture().put("certificate", "pinned certificate")))
        assertFalse(isHostedPairing(endpoint, fixture("https://different.unit.workers.dev")))
        for (other in listOf(
            "http://community.unit.workers.dev", "https://x.workers.dev.example.org", "https://localhost",
            "https://community.unit.workers.dev:444", "https://a@community.unit.workers.dev",
            "https://name.firebaseio.com", "$endpoint/sub", "$endpoint?x=1", "$endpoint#frag"
        )) assertFalse(isHostedPairing(other, fixture(other)))
    }

    @Test fun privateHeadersDoNotReachCustomHostsOrRedirects() {
        var handled = 0
        val read = hostedClient(endpoint, fixture()).newBuilder().addInterceptor { chain ->
            val req = chain.request()
            assertEquals("Bearer reader", req.header("Authorization"))
            assertEquals(ticket, req.header("X-Newsman-Preview"))
            handled++
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body("""{"ok":true}""".toResponseBody()).build()
        }.build()
        assertTrue(read.executeJSON(endpoint, "feed", "GET", null, "reader").optBoolean("ok"))
        assertEquals(1, handled)
        assertFalse(read.followRedirects)
        assertFalse(read.followSslRedirects)
        assertFalse(read.writes().retryOnConnectionFailure)
        assertThrows(IllegalStateException::class.java) {
            read.newCall(Request.Builder().url("https://other.unit.workers.dev/me").build()).execute()
        }
        assertEquals(1, handled)
    }

    @Test fun onlyMatchingIncrementalCommentsTriggerLightweightRefresh() {
        fun update(raw: String) = requireNotNull(CommunityEvent.parse(raw)).updateAfter(8)
        assertEquals(CommunityEvent.Update.None, update("""{"type":"hello","revision":8}"""))
        assertEquals(CommunityEvent.Update.All, update("""{"type":"hello","revision":9}"""))
        assertEquals(CommunityEvent.Update.All, update("""{"type":"hello","revision":2}"""))
        assertEquals(CommunityEvent.Update.Account, update("""{"type":"change","revision":9,"kind":"account"}"""))
        assertEquals(CommunityEvent.Update.Comments,
            update("""{"type":"change","revision":9,"kind":"comments","storyID":"feed-abc"}"""))
        for (raw in listOf(
            """{"type":"change","revision":10,"kind":"comments","storyID":"feed-abc"}""",
            """{"type":"change","revision":9,"kind":"comments","storyID":"../abc"}""",
            """{"type":"change","revision":9,"kind":"comments"}""",
            """{"type":"change","revision":9,"kind":"unknown"}""",
            """{"type":"change","revision":9,"kind":"feed"}"""
        )) assertEquals(CommunityEvent.Update.All, update(raw))
        for (raw in listOf(
            """{"type":"change","revision":-1}""", """{"type":"bad","revision":2}""",
            """{"type":"change","revision":"2"}""", """{"type":"hello"}""", "broken"
        )) assertNull(CommunityEvent.parse(raw))
    }

    @Test fun preserveLeadingZeroesAndRejectMalformedCodes() {
        val expiry = Instant.parse("2031-04-09T17:39:00Z")
        fun parse(value: String) = LinkCode.parse(JSONObject().put("code",value).put("expiresAt",expiry))
        val pair = parse("0001234567")
        assertEquals("0001234567",pair.code)
        assertEquals(expiry,pair.expiresAt)
        assertFalse(pair.toString().contains(pair.code))
        listOf("123456789", "12345678901", "012345678a", "01234 56789").forEach {
            assertThrows(IllegalArgumentException::class.java) { parse(it) }
        }
    }
}
