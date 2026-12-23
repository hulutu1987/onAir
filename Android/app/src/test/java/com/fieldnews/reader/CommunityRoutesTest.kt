package com.fieldnews.reader

import java.io.IOException
import java.net.SocketTimeoutException
import java.time.Instant
import java.util.concurrent.CancellationException
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CommunityRoutesTest {
    private val primary = "https://onair-community.sample.workers.dev"
    private val regional = "https://onair-global.sample.workers.dev"
    private val ticket = "a".repeat(64)
    private val tag = "W/\"feed-" + "ab".repeat(32) + "\""
    private val time = Instant.parse("2026-12-21T14:00:00Z")
    private var elapsed = 0L
    private val photo = "safe-" + "cd".repeat(32)
    private fun signed(base: String = primary) = JSONObject().put("endpoint", base)
        .put("certificate", "").put("ticket", ticket)
    private fun routes() = checkNotNull(CommunityRoutes.configured(primary, signed()) { elapsed })

    @Test fun regionalOriginIsAnExactSiblingOfSignedProductionOnly() {
        val config = signed().put("regional","https://example.org")
        assertEquals(regional, CommunityRoutes.configured(primary,config)?.regional)
        for (invalid in listOf(regional, "$primary/", "$primary?x=1", "$primary:8443", "$primary.",
            primary.replace("sample", "x.y"), primary.replace("sample", "-test"),
            primary.replace("onair-community","other-community"), primary.replace("https://","http://"),
            "$primary.example.org", primary.replace("sample", "test@host"))) {
            assertNull(CommunityRoutes.configured(invalid,signed(invalid)))
        }
        assertNull(CommunityRoutes.configured(primary,signed(regional)))
        assertNull(CommunityRoutes.configured(primary,signed().put("ticket","x")))
        assertNull(CommunityRoutes.configured(primary,signed().put("certificate","pinned")))
        val read = hostedClient(primary,config).newBuilder().addInterceptor { chain ->
            assertEquals(ticket, chain.request().header("X-Newsman-Preview"))
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(200).message("OK").body("{}".toResponseBody()).build()
        }.build()
        read.executeJSON(primary,"feed","GET",null,"session")
        read.executeJSON(regional,"feed","GET",null,"session")
        for (host in listOf("$regional.example.org", regional.replace("sample","sibling"),
            regional.replace("https://","http://"), "$primary:8443")) {
            assertThrows(IllegalStateException::class.java) {
                read.newCall(Request.Builder().url("$host/feed").build()).execute()
            }
        }
        assertFalse(validOrigin("$regional/feed?token=1".toHttpUrl(),primary,routes()))
        assertFalse(read.followRedirects)
        assertFalse(read.followSslRedirects)
    }

    @Test fun readRetriesOnceThenUsesSameHealthyOriginForEventsAndWrites() {
        for (issue in listOf(SocketTimeoutException(), IOException(), ServiceError(502,"gateway"))) {
            val r = routes()
            val attempts = mutableListOf<String>()
            val answer = r.execute("/feed","GET") { host, first ->
                attempts += host
                if(first) throw issue
                42
            }
            assertEquals(42, answer)
            assertEquals(listOf(primary,regional), attempts)
            assertEquals(regional,r.order("/events").first())
            assertEquals(regional,r.execute("/library","POST") { host,_ -> host })
            elapsed += 45_001
            assertEquals(primary,r.order("/feed").first())
        }
    }

    @Test fun readStopsAfterTwoFailuresOrFirstRefusalAndNeverReplaysWrites() {
        for (code in listOf(301,302,400,401,403,404,409,429)) {
            val hosts = mutableListOf<String>()
            val r=routes()
            val failure = assertThrows(ServiceError::class.java) {
                r.execute<Unit>("/feed","GET") { host,_ -> hosts += host; throw ServiceError(code,"no") }
            }
            assertFalse(failure.unavailable())
            assertEquals(listOf(primary),hosts)
            assertEquals(primary, r.order("/feed").first())
        }
        for (method in listOf("GET","PUT","POST","DELETE")) {
            val hosts = mutableListOf<String>()
            val r=routes()
            assertThrows(IOException::class.java) {
                r.execute<Unit>("/library",method) { host,_ -> hosts += host; throw IOException() }
            }
            assertEquals(if(method=="GET") listOf(primary,regional) else listOf(primary),hosts)
            if(method!="GET") assertEquals(regional,r.order("/library").first())
        }
        val write=hostedClient(primary,signed()).writes().newBuilder().addInterceptor { chain ->
            assertTrue(chain.request().body!!.isOneShot())
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(200).message("OK").body("{}".toResponseBody()).build()
        }.build()
        write.executeJSON(primary,"library","POST",JSONObject(),"session")
        assertFalse(write.retryOnConnectionFailure)
    }

    @Test fun validatorBoundToConfirmedReaderTokenAndAppliedEdition() {
        val data=JSONObject().put("me", JSONObject().put("id","viewer")).put("revision",9)
            .put("editionOrigin","live").put("updatedAt",time.toString())
            .put("editionStatus",JSONObject().put("lastSuccessAt",time.toString()))
        val condition=checkNotNull(FeedValidator.issue(primary,"session",data,7,tag))
        assertTrue(condition.matches("viewer",7,9,time))
        assertFalse(condition.matches("other",7,9,time))
        assertFalse(condition.matches("viewer",8,9,time))
        assertFalse(condition.matches("viewer",7,10,time))
        assertFalse(condition.matches("viewer",7,9,time.minusSeconds(10)))
        assertEquals(tag,condition.header(primary,"session"))
        assertNull(condition.header(regional,"session"))
        assertNull(condition.header(primary,"new-session"))
        for(invalid in listOf(null,"*","",tag.dropLast(1),"$tag\nX: test"))
            assertNull(FeedValidator.issue(primary,"session",data,7,invalid))
        data.getJSONObject("me").put("id","")
        assertNull(FeedValidator.issue(primary,"session",data,7,tag))
        assertFalse(condition.toString().contains("session"))
    }

    @Test fun conditionalGetReusesValidatorAcrossOriginsAndRejectsUnsolicited304() {
        val hosts=mutableListOf<String>()
        var replyTag=tag
        val http=hostedClient(primary,signed()).newBuilder().addInterceptor { chain ->
            val req=chain.request()
            hosts += req.url.host
            assertEquals("Bearer session",req.header("Authorization"))
            val response=Response.Builder().request(req).protocol(Protocol.HTTP_1_1)
                .message("OK").body("".toResponseBody())
            if(req.url.host==primary.toHttpUrl().host) response.code(503).build()
            else response.code(304).header("ETag",replyTag).build()
        }.build()
        val answer=routes().execute("/feed","GET") { host,_ ->
            http.jsonReply(host,"feed","GET",null,"session",validator=tag)
        }
        assertEquals(listOf(primary.toHttpUrl().host,regional.toHttpUrl().host),hosts)
        assertNull(answer.json)
        assertEquals(tag,answer.tag)
        assertThrows(IOException::class.java) { http.jsonReply(regional,"feed","GET",null,"session") }
        replyTag=tag.replace("ab","cd")
        assertThrows(IOException::class.java) { http.jsonReply(regional,"feed","GET",null,"session",validator=tag) }
    }

    @Test fun onlyReviewedPhotosPreferRegionalAndOnlyAllowlistedPublicPathsReceiveMirrorTicket() {
        val r=routes()
        assertEquals(regional,r.order("/media/$photo").first())
        for (other in listOf("/media/portrait","/media/$photo/avatar","/media/$photo?x=1","/library/photos/$photo"))
            assertEquals(primary,r.order(other).first())
        val mirror=checkNotNull(CloudEdition.Mirror.paired(signed()))
        for (path in listOf("edition.json","edition/updatedAt.json","photos/$photo.json")) {
            val req=mirror.request(path)
            assertEquals("$regional/$path",req.url.toString())
            assertEquals(ticket,req.header("X-Newsman-Preview"))
            assertNull(req.header("Authorization"))
        }
        for (path in listOf("/feed","edition.json?query","photos/../account","photos/not-safe.json"))
            assertThrows(IllegalArgumentException::class.java) { mirror.request(path) }
        assertNull(CloudEdition.Mirror.paired(signed(regional)))
    }

    private fun wrapped(at: Instant): String {
        val item=JSONObject().put("id","feed-1").put("review",JSONObject().put("safety","passed"))
        val stories=JSONArray().put(item)
        val payload=JSONObject().put("updatedAt",at.toString()).put("editionOrigin","live")
            .put("editionStatus",JSONObject().put("lastSuccessAt",at.toString()))
            .put("me",JSONObject().put("status","guest")).put("top",stories).put("stories",stories).toString()
        return JSONObject().put("payload",payload).put("updatedAt",at.toString())
            .put("digest",payload.keyDigest()).toString()
    }

    @Test fun readOnlyChecksMirrorFirstRejectsCorruptionAndDoesNotRollBackTime() {
        val valid = wrapped(time)
        val stale = wrapped(time.minusSeconds(600))
        val wrongDigest = JSONObject(valid).put("digest","a".repeat(64)).toString()
        val latest = CloudEdition.select(null,time,time,{_,_->valid}) {_,_->error("unnecessary origin read")}
        assertEquals(time.toString(),latest?.version)
        for (bad in listOf("invalid",stale,wrongDigest,wrapped(time.plusSeconds(65)))) {
            val result=CloudEdition.select(null,time,time,{_,_->bad}) {_,_->valid}
            assertEquals(time.toString(),result?.version)
        }
        val recent=CloudEdition.select(null,null,time,{_,_->stale}) {_,_->valid}
        assertEquals(time.toString(),recent?.version)
        val out=CloudEdition.select(null,null,time,{_,_->stale}) {_,_->throw IOException()}
        assertEquals(time.minusSeconds(600).toString(),out?.version)
        assertThrows(IOException::class.java) { CloudEdition.select(null,time,time,{_,_->stale}) {_,_->stale} }
        val oldOrigin=CloudEdition.select(null,time,time,{_,_->throw IOException()}) {_,_->valid}
        assertEquals(time.toString(),oldOrigin?.version)
    }

    @Test fun readOnlyUsesVersionProbeAndHonorsAccessDenialOrCancellation() {
        val probe = CloudEdition.select(time.toString(),time,time,{path,_->
            assertEquals("edition/updatedAt.json",path)
            JSONObject.quote(time.toString())
        }) {_,_->error("unchanged edition must stay in memory")}
        assertNull(probe)
        for(code in listOf(404,502,503)) {
            val latest=CloudEdition.select(null,time,time,{_,_->throw ServiceError(code,"unavailable")}) {_,_->wrapped(time)}
            assertEquals(time.toString(),latest?.version)
        }
        for(code in listOf(401,403,429)) {
            assertThrows(ServiceError::class.java) {
                CloudEdition.select(null,null,time,{_,_->throw ServiceError(code,"denied")}) {_,_->error("no bypass")}
            }
        }
        assertThrows(CancellationException::class.java) {
            CloudEdition.select(null,null,time,{_,_->throw CancellationException()}) {_,_->error("cancelled")}
        }
    }

    @Test fun hiddenMediaAreRecognizedOnlyByValidPublicationId() {
        assertNull(JSONObject().hiddenPublisherIDs())
        val id="feed-"+"c".repeat(24)
        val list=JSONArray().put(id).put("post-1").put(id).put("/media/1").put("feed-abc").put(1)
        assertEquals(setOf(id),JSONObject().put("hiddenMediaIDs",list).hiddenPublisherIDs())
    }
}
