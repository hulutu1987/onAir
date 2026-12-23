package com.fieldnews.reader

import android.app.Application
import java.util.Base64
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import org.json.JSONTokener
import java.io.IOException
import java.util.concurrent.TimeUnit

// A read-only mirror may receive the preview ticket. The separate Firebase
// request carries neither a ticket nor an account credential.
internal class CloudEdition private constructor(private val endpoint:HttpUrl, private val mirror:Mirror?) {
    internal class Mirror private constructor(private val base:String, private val ticket:String) {
        companion object {
            fun paired(config:JSONObject):Mirror? {
                val base=serviceURL(config.str("endpoint")) ?: return null
                val routes=CommunityRoutes.configured(base,config) ?: return null
                return Mirror(routes.regional,config.getString("ticket"))
            }
        }
        fun request(path:String):Request {
            require(path=="edition.json" || path=="edition/updatedAt.json" ||
                    path.matches(Regex("""photos/safe-[a-f0-9]{64}\.json""")))
            return Request.Builder().url("$base/$path").header("X-Newsman-Preview",ticket).get().build()
        }
    }

    data class Edition(val version:String,val feed:JSONObject)

    companion object {
        fun configured(app:Application):CloudEdition?=runCatching {
            if (BuildConfig.BUILD_TYPE!="preview") return null
            val file=app.assets.open("newsman-cloud.json").bufferedReader().use { it.readText() }
            val mirror=runCatching {
                val paired=app.assets.open("device.json").bufferedReader().use { it.readText() }
                Mirror.paired(JSONObject(paired))
            }.getOrNull()
            parseEndpoint(JSONObject(file).getString("endpoint"))?.let { CloudEdition(it,mirror) }
        }.getOrNull()

        internal fun isDatabaseHost(host:String):Boolean = host.trimEnd('.').let {
            it.endsWith(".firebaseio.com") || it.endsWith(".firebasedatabase.app")
        }
        internal fun parseEndpoint(value:String):HttpUrl? =
            value.trim().removeSuffix("/").toHttpUrlOrNull()?.takeIf {
                it.isHttps && it.username.isEmpty() && it.password.isEmpty() &&
                    it.query==null && it.fragment==null && it.port==443 && isDatabaseHost(it.host) &&
                    it.encodedPath.matches(Regex("/v1/[A-Za-z0-9_-]+"))
            }

        internal fun photoKey(path:String):String? = Regex("""/media/(safe-[a-f0-9]{64})""")
            .matchEntire(path)?.groupValues?.get(1)

        internal fun parseEdition(raw:String):Edition {
            val wrapper=JSONObject(raw)
            val data=wrapper.get("payload") as String
            if(wrapper.has("digest")) require(wrapper.getString("digest")==data.keyDigest())
            val payload=JSONObject(data)
            val version=wrapper.get("updatedAt") as String
            require(payload.liveEdition() && version == payload.str("updatedAt"))
            val reader=payload.getJSONObject("me")
            require(reader.str("id").isEmpty() && reader.str("status")=="guest")
            val stories=payload.getJSONArray("stories").objects()
            val ids=stories.filter { it.safe() && it.isNull("author") && it.isNull("forwardedBy") && it.isNull("submittedBy") }
                .map {it.str("id")}.toSet()
            val top=payload.getJSONArray("top").objects()
            require(top.isNotEmpty() && top.all {it.str("id") in ids && it.eligible()})
            require(stories.size==ids.size && "" !in ids)
            // Cloud payloads never supply an identity, including when the community
            // account on this device belongs to a verified writer or supervisor.
            payload.put("me",JSONObject().put("id","").put("status","guest").put("points",0))
            return Edition(version,payload)
        }
        // The publisher clock, never response arrival order, determines freshness.
        // Reject a lagging snapshot. A stale but otherwise valid mirror can still
        // be used if the origin is also unreachable and it advances the cache.
        internal fun select(current:String?, minimum:Instant?, now:Instant,
                            replica:((String,Long)->String)?, origin:(String,Long)->String):Edition? {
            val floor=listOfNotNull(minimum,current?.let(Instant::parse)).maxOrNull()
            fun fetch(load:(String,Long)->String):Edition? {
                if(current!=null) {
                    val version=JSONTokener(load("edition/updatedAt.json",512)).nextValue() as String
                    if(Instant.parse(version)<floor!!) throw IOException("Old edition.")
                    if(version==current) return null
                }
                return parseEdition(load("edition.json",8L*1024*1024)).also {
                    val stamp=Instant.parse(it.version)
                    if((floor!=null && stamp<floor) || stamp>now.plusSeconds(60) || stamp<=now.minusSeconds(86400))
                        throw IOException("Invalid edition date.")
                }
            }
            if(replica==null) return fetch(origin)
            val near = try { fetch(replica) } catch (error: Exception) {
                if(error is CancellationException || error is ServiceError && !error.unavailable() && error.code!=404) throw error
                return fetch(origin)
            }
            val stamp=Instant.parse(near?.version ?: current!!)
            if(stamp>=now.minusSeconds(300)) return near
            val direct = try { fetch(origin) } catch (error: Exception) {
                if(error is CancellationException || error is ServiceError && !error.unavailable()) throw error
                return near
            }
            return if(direct!=null && Instant.parse(direct.version)>=stamp) direct else near
        }
    }

    private val client=OkHttpClient.Builder().connectTimeout(5,TimeUnit.SECONDS)
        .callTimeout(20,TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false).build()
    private fun read(req:Request,maxBytes:Long,regional:Boolean):String {
        val call=client.newCall(req)
        if(regional) call.timeout().timeout(7,TimeUnit.SECONDS)
        return call.execute().use {response->
            if(response.code!=200) throw ServiceError(response.code,"Read-only edition unavailable.")
            val body=response.body ?: throw IOException()
            if(body.contentLength()>maxBytes || body.source().request(maxBytes+1)) throw IOException()
            body.string()
        }
    }
    private fun direct(path:String,limit:Long):String =
        read(Request.Builder().url(endpoint.newBuilder().addPathSegments(path).build()).get().build(),limit,false)

    suspend fun newerThan(current:String?,minimum:Instant?):Edition?=withContext(Dispatchers.IO) {
        val regional = mirror?.let { m -> { p:String, limit:Long -> read(m.request(p),limit,true) } }
        select(current,minimum,Instant.now(),regional,::direct)
    }

    fun photo(path:String,useMirror:Boolean=true):ByteArray {
        val id=photoKey(path) ?: throw IOException()
        val key="photos/$id.json"
        fun checked(raw:String):ByteArray {
            val text=JSONTokener(raw).nextValue() as? String ?: throw IOException()
            val bytes=Base64.getDecoder().decode(text)
            if(id!="safe-"+bytes.libraryHash()) throw IOException("Invalid image.")
            return bytes
        }
        if(useMirror && mirror!=null) {
            try { return checked(read(mirror.request(key),8_000_000,true)) }
            catch(error:Exception) {
                if(error is CancellationException || error is ServiceError && !error.unavailable() && error.code!=404) throw error
            }
        }
        return checked(direct(key,8_000_000))
    }
}
