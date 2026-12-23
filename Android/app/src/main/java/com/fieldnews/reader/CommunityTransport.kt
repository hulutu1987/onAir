package com.fieldnews.reader

import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.isActive
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okio.BufferedSink
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

internal fun serviceClient()=OkHttpClient.Builder().connectTimeout(8,TimeUnit.SECONDS)
    .readTimeout(30,TimeUnit.SECONDS).writeTimeout(45,TimeUnit.SECONDS)
    .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(true)

internal fun hostedClient(base:String,config:JSONObject):OkHttpClient {
    require(isHostedPairing(base,config))
    val ticket=config.getString("ticket")
    val routes=CommunityRoutes.configured(base,config)
    return serviceClient().connectTimeout(4,TimeUnit.SECONDS).pingInterval(25,TimeUnit.SECONDS)
        .addInterceptor { chain ->
            check(validOrigin(chain.request().url,base,routes))
            chain.proceed(chain.request().newBuilder().header("X-Newsman-Preview",ticket).build())
        }.build()
}

// A long edit can outlive the server's keep-alive. Do not replay a write if
// the response was lost. Use a fresh connection and keep GET pooling separate.
internal fun OkHttpClient.writes() = newBuilder()
    .connectionPool(ConnectionPool(0,1,TimeUnit.SECONDS))
    .readTimeout(75,TimeUnit.SECONDS)
    .retryOnConnectionFailure(false).build()

// This also prevents OkHttp from repeating a 503 with Retry-After: 0.
private class WriteOnce(body:JSONObject?):RequestBody() {
    private val bytes = (body?.toString() ?: "{}").encodeToByteArray()
    override fun isOneShot() = true
    override fun contentType() = "application/json; charset=utf-8".toMediaType()
    override fun contentLength() = bytes.size.toLong()
    override fun writeTo(sink:BufferedSink) { sink.write(bytes) }
}

internal class JsonReply(val json:JSONObject?, val tag:String?=null)

internal fun OkHttpClient.executeJSON(base:String,path:String,method:String,body:JSONObject?,auth:String?,timeout:Long?=null):JSONObject =
    requireNotNull(jsonReply(base,path,method,body,auth,timeout).json)

internal fun OkHttpClient.jsonReply(base:String,path:String,method:String,body:JSONObject?,auth:String?,
                                    timeout:Long?=null,validator:String?=null):JsonReply {
    require(path.matches(Regex("""[a-zA-Z0-9_/-]+""")) && !path.startsWith("/"))
    val feed = path=="feed" && method=="GET" && auth!=null
    require(validator==null || feed)
    val req=Request.Builder().url("$base/$path").apply {
        if(auth!=null) header("Authorization","Bearer $auth")
        if(validator!=null) header("If-None-Match",validator)
        if(method!="GET") method(method,WriteOnce(body))
    }.build()
    val call=newCall(req)
    if(timeout!=null) call.timeout().timeout(timeout,TimeUnit.SECONDS)
    call.execute().use { res ->
        if(res.code==304) {
            if(validator==null || res.header("ETag")?.let { it!=validator }==true)
                throw IOException("Unexpected edition validator.")
            return JsonReply(null,validator)
        }
        if(!res.isSuccessful) {
            val detail = runCatching { JSONObject(res.peekBody(8192).string()).str("error") }.getOrNull()
            throw ServiceError(res.code,detail?.takeIf { it.isNotBlank() } ?: "Request failed (${res.code}).")
        }
        val raw=res.body?.string().orEmpty()
        val parsed=runCatching { JSONObject(raw) }.getOrNull() ?: throw IOException("Unable to read this edition.")
        return JsonReply(parsed, if(feed) res.header("ETag") else null)
    }
}

// A failing handshake or dropped stream changes the target on reconnect.
// The foreground collector already backs off and requests a full sync after a gap.
internal fun OkHttpClient.communityEvents(base:String,auth:String,routes:CommunityRoutes?=null)=callbackFlow<CommunityEvent> {
    val origin=routes?.order("/events")?.first() ?: base
    val request=Request.Builder().url("$origin/events").header("Authorization","Bearer $auth").build()
    val socket=newWebSocket(request, object : WebSocketListener() {
        override fun onOpen(webSocket:WebSocket,response:Response) { routes?.available(origin) }
        override fun onMessage(webSocket:WebSocket,text:String) {
            val event=CommunityEvent.parse(text)
            if(event==null || !trySend(event).isSuccess) close()
        }
        override fun onFailure(webSocket:WebSocket,t:Throwable,response:Response?) {
            if (isActive && (response==null || response.code in 500..599)) routes?.unavailable(origin)
            close(if(response?.code==401) ServiceError(401,"Sign in again.") else null)
        }
        override fun onClosing(webSocket:WebSocket,code:Int,reason:String) {
            if (code in 1011..1013) routes?.unavailable(origin)
            close(if(code==4001) ServiceError(401,"Account deleted.") else null)
        }
        override fun onClosed(webSocket:WebSocket,code:Int,reason:String) { close() }
    })
    awaitClose { socket.close(1000,null) }
}
