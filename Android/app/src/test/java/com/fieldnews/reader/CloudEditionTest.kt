package com.fieldnews.reader

import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CloudEditionTest {
    private val stamp = "2026-12-21T14:00:00Z"
    private val now = Instant.parse(stamp)

    @Test fun separateDatabaseAndCommunityHosts() {
        for (host in listOf("example.firebaseio.com", "example.europe-west1.firebasedatabase.app")) {
            val url = "https://$host/v1/test-id"
            assertEquals(url, CloudEdition.parseEndpoint("$url/").toString())
            assertNull(serviceURL("https://$host/"))
            assertNull(serviceURL("https://$host./"))
            assertNull(CloudEdition.parseEndpoint("https://$host/"))
            assertNull(CloudEdition.parseEndpoint("https://$host:8989/v1/test-id"))
            assertNull(CloudEdition.parseEndpoint("$url?auth=value"))
            assertNull(CloudEdition.parseEndpoint("$url#fragment"))
            assertNull(CloudEdition.parseEndpoint("https://user@$host/v1/key"))
            assertNull(CloudEdition.parseEndpoint("http://$host/v1/key"))
            assertNull(CloudEdition.parseEndpoint("https://$host.example.org/v1/key"))
        }
    }

    @Test fun photosMustBeReviewedMediaIds() {
        val key = "safe-" + "ba".repeat(32)
        assertEquals(key, CloudEdition.photoKey("/media/$key"))
        for (path in listOf("/media/avatar", "/media/safe-short", "/media/$key/extra", "/media/$key?query",
            "/media/../$key", "https://example.org/media/$key")) assertNull(CloudEdition.photoKey(path))
    }

    private fun wrapper(edit: (JSONObject, JSONObject) -> Unit = { _, _ -> }): String {
        val item = JSONObject().put("id", "feed-1").put("review", JSONObject().put("safety", "passed"))
        val feed = JSONObject().put("updatedAt", stamp).put("stories", JSONArray().put(item))
            .put("editionOrigin", "live").put("editionStatus", JSONObject().put("lastSuccessAt", stamp))
            .put("me", JSONObject().put("id", "").put("status", "guest"))
            .put("top", JSONArray().put(item))
        edit(feed, item)
        return JSONObject().put("updatedAt", stamp).put("payload", feed.toString()).toString()
    }

    @Test fun publicEditionHasSeparateVersionAndNoAccountState() {
        val edition = CloudEdition.parseEdition(wrapper())
        assertEquals(stamp, edition.version)
        assertEquals(now, edition.feed.instant("updatedAt"))
        assertEquals("guest", edition.feed.getJSONObject("me").str("status"))
        fun reject(change: (JSONObject, JSONObject) -> Unit) {
            assertThrows(IllegalArgumentException::class.java) { CloudEdition.parseEdition(wrapper(change)) }
        }
        reject { feed, _ -> feed.getJSONObject("me").put("id","someone") }
        reject { feed, _ -> feed.put("updatedAt","unknown") }
        reject { feed, _ -> feed.put("updatedAt",now.plusSeconds(60).toString()) }
        reject { feed, _ -> feed.put("editionOrigin","archive") }
        reject { feed, _ -> feed.remove("editionStatus") }
        reject { _, item -> item.getJSONObject("review").put("safety","pending") }
        reject { feed, _ -> feed.put("top",JSONArray()) }
        for (field in listOf("author", "forwardedBy", "submittedBy")) {
            reject { _, item -> item.put(field, JSONObject().put("id","someone")) }
        }
    }

    @Test fun distinguishCollectionFromDownloadAndOfflineDates() {
        fun info(origin:String, online:Boolean = true, elapsed:Long = 0L, age:Long = 0L) =
            EditionInfo(origin, online, now, now, JSONObject().put("lastSuccessAt", now.minusSeconds(elapsed).toString()),
                now.minusSeconds(age), now)
        assertEquals("Latest", info("live").name)
        assertEquals("Delayed", info("live",elapsed = 900).name)
        assertEquals("Delayed", info("live",age = 86400).name)
        assertEquals("News", info("archive").name)
        assertEquals("News", info("bundle",false).name)
        assertEquals("Cached", info("live",false).name)
    }
}
