package com.fieldnews.reader

import android.app.Application
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.nl.languageid.LanguageIdentification
import com.google.mlkit.nl.translate.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.crypto.*
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.*

fun JSONObject.str(key:String, fallback:String=""):String =
    if (isNull(key)) fallback else optString(key, fallback)
fun JSONArray?.objects():List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
internal fun String.keyDigest():String = toByteArray().libraryHash()
internal fun serviceURL(raw:String):String? {
    val url=raw.trim().toHttpUrlOrNull() ?: return null
    if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.query!=null ||
        url.fragment!=null || url.encodedPath!="/" || CloudEdition.isDatabaseHost(url.host) ||
        (!url.isHttps && url.host !in listOf("127.0.0.1","localhost"))) return null
    return url.toString().removeSuffix("/")
}

internal class ServiceError(val code:Int, message:String): IOException(message)
internal class SessionVault(context: Context) {
    private val prefs=context.getSharedPreferences("sessions", Context.MODE_PRIVATE)
    private val secret by lazy {
        val store=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val alias="newsman.guest.v1"
        (store.getKey(alias,null) as? SecretKey) ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }
    private fun cipher()=Cipher.getInstance("AES/GCM/NoPadding")
    fun load(base:String):String? {
        val data=prefs.getString(base.keyDigest(),null) ?: return null
        return runCatching {
            val bytes=Base64.decode(data,Base64.NO_WRAP)
            val c=cipher().apply { init(Cipher.DECRYPT_MODE,secret,GCMParameterSpec(128,bytes.copyOfRange(0,12))); updateAAD(base.toByteArray()) }
            c.doFinal(bytes,12,bytes.size-12).decodeToString()
        }.getOrElse { throw IOException("Unable to open the saved account.") }
    }
    fun active(base:String):String = prefs.getString("active-"+base.keyDigest(),null)
        ?.takeIf { it.matches(Regex("[a-f0-9]{64}")) }?.let { "$base#user-$it" } ?: base

    fun save(base:String,token:String,linkedID:String?=null) {
        val slot=linkedID?.let { "$base#user-"+it.keyDigest() } ?: base
        val c=cipher().apply { init(Cipher.ENCRYPT_MODE,secret); updateAAD(slot.toByteArray()) }
        val bytes=c.iv + c.doFinal(token.toByteArray())
        val edit=prefs.edit().putString(slot.keyDigest(), Base64.encodeToString(bytes,Base64.NO_WRAP))
        if(linkedID!=null) edit.putString("active-"+base.keyDigest(),linkedID.keyDigest())
        check(edit.commit())
    }
    fun clear(base:String) {
        check(prefs.edit().remove(active(base).keyDigest()).remove("active-"+base.keyDigest()).commit())
    }
    // Copy only the previously paired identity to the signed build's cloud destination.
    // Re-encrypt with the new origin. Keep the old key intact for a local rollback.
    fun migrate(base:String,legacy:String?) {
        if(legacy==null || prefs.contains("moved-"+base.keyDigest())) return
        if(!prefs.contains(base.keyDigest())) load(legacy)?.let {save(base,it)}
        check(prefs.edit().putBoolean("moved-"+base.keyDigest(),true).commit())
    }
}

internal class NewsService(private val app:Application, private val hasCloud:Boolean=false,
                           private val consent: CommunityConsent = CommunityConsent(app)) {
    private val config=if (BuildConfig.BUILD_TYPE!="preview") null else runCatching {
        JSONObject(app.assets.open("device.json").bufferedReader().use { it.readText() })
    }.getOrNull()
    val paired=config?.getString("endpoint")?.let(::serviceURL)?.takeIf { it.startsWith("https://") }
    val community=if (BuildConfig.PUBLIC_EDITION) publicAPI else paired?.takeIf { isHostedPairing(it,config!!) }
    private val routes=if (BuildConfig.PUBLIC_EDITION) null else community?.let { CommunityRoutes.configured(it,config!!) }
    fun canonicalService(base:String):String =
        if(base==routes?.regional || base==legacy) defaultBase else base
    val legacy=if(community==null) null else config?.str("legacyEndpoint")?.let(::serviceURL)
        ?.takeIf { it.matches(Regex("""https://(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)[\d.]+:\d+""")) }
    val defaultBase=if (BuildConfig.PUBLIC_EDITION) publicAPI else paired ?: runCatching {
        val configFile=app.assets.open("newsman-service.json").bufferedReader().use { it.readText() }
        serviceURL(JSONObject(configFile).getString("endpoint"))?.takeIf {it.startsWith("https://")}
    }.getOrNull() ?: "http://127.0.0.1:8790"
    private val vault=SessionVault(app)
    private val mutex=Mutex()
    private val sessions=mutableMapOf<String,String>()
    private val identities=app.getSharedPreferences("library-identities", Context.MODE_PRIVATE)
    @Volatile private var confirmedToken:String?=null
    @Volatile private var confirmedReader:String?=null
    private val normal=serviceClient().build()
    private val hosted by lazy {
        if (BuildConfig.PUBLIC_EDITION) publicClient { token ->
            val slot = vault.active(publicAPI)
            val current = if (slot == publicAPI) identities.getString("active-" + publicAPI.keyDigest(), null)
                          else slot.substringAfter("#user-", "")
            token == confirmedToken && current != null && current == confirmedReader && consent.approvedDigest(current)
        } else hostedClient(requireNotNull(community),requireNotNull(config))
    }
    private val local by lazy {
        val der=Base64.decode(config!!.getString("certificate"), Base64.DEFAULT)
        val cert=CertificateFactory.getInstance("X.509").generateCertificate(der.inputStream()) as X509Certificate
        val anchors=KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null);setCertificateEntry("mac",cert) }
        val trust=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(anchors) }.trustManagers.filterIsInstance<X509TrustManager>().single()
        val ssl=SSLContext.getInstance("TLS").apply { init(null,arrayOf<TrustManager>(trust),null) }
        serviceClient().sslSocketFactory(ssl.socketFactory,trust)
            .certificatePinner(CertificatePinner.Builder().add(paired!!.toHttpUrlOrNull()!!.host, CertificatePinner.pin(cert)).build())
            .addInterceptor { chain ->
                cert.checkValidity()
                check(chain.request().url.toString().startsWith(paired+"/"))
                chain.proceed(chain.request().newBuilder().header("X-Newsman-Preview",config.getString("ticket")).build())
            }.build()
    }
    private val normalWrites by lazy { normal.writes() }
    private val localWrites by lazy { local.writes() }
    private val hostedWrites by lazy { hosted.writes() }
    private fun client(base:String, write:Boolean=false) = when {
        BuildConfig.PUBLIC_EDITION && base != publicAPI -> throw IOException("Unexpected service.")
        base==community -> if(write) hostedWrites else hosted
        base==paired -> if(write) localWrites else local
        write -> normalWrites
        else -> normal
    }
    private fun sendJSON(base:String,path:String,method:String,body:JSONObject?,auth:String?,
                         validator:String?=null,minimum:Instant?=null):JsonReply {
        val api=client(base,method!="GET")
        if(base==community && routes!=null) return routes.execute("/$path",method) { origin,first ->
            val timeout=when {
                first && path=="feed" -> 6L
                first -> 9L
                path=="feed" || path=="session" -> 15L
                else -> null
            }
            val reply=api.jsonReply(origin,path,method,body,auth,timeout,validator)
            if(path=="feed" && reply.json!=null) {
                val data=reply.json
                if(!data.liveEdition() || data.optJSONObject("me")?.str("id").isNullOrBlank() ||
                    data.optJSONArray("stories")==null || data.optJSONArray("top")==null ||
                    (minimum!=null && data.instant("updatedAt")!! < minimum))
                    throw IOException("The news service has not caught up yet.")
            }
            reply
        }
        val timeout=if(hasCloud && base==defaultBase && path in setOf("feed","session"))
            (if(base==community) 15L else 5L) else null
        return api.jsonReply(base,path,method,body,auth,timeout)
    }
    private fun send(base:String,path:String,method:String,body:JSONObject?,auth:String?):JSONObject =
        checkNotNull(sendJSON(base,path,method,body,auth).json)
    suspend fun signOut(base:String)=withContext(Dispatchers.IO) {
        mutex.withLock { sessions.remove(vault.active(base)); vault.clear(base) }
    }
    fun isLinked(base:String)=vault.active(base)!=base
    fun dataKey(base:String):String {
        val slot=vault.active(base)
        if(base!=community) return slot
        val original=identities.getString("original-"+base.keyDigest(), null)
        val id=if(slot==base) identities.getString("active-"+base.keyDigest(),null)
               else slot.substringAfter("#user-")
        return if(id==null || original==id) legacy ?: base else "$base#user-$id"
    }

    private suspend fun credentials(base:String)=mutex.withLock {
        if(base==community) vault.migrate(base,legacy)
        val slot=vault.active(base)
        sessions.getOrPut(slot) {
            vault.load(slot) ?: run {
                check(slot==base)
                send(base,"session","POST",null,null).getString("token").also {vault.save(base,it)}
            }
        }
    }
    suspend fun link(base:String,code:String,recovery:Boolean=false)=withContext(Dispatchers.IO) {
        require(base==community && code.matches(if(recovery) RECOVERY_KEY else PAIR_DIGITS) && !isLinked(base))
        val reply=if(recovery) call(base,"recovery/redeem","POST",JSONObject().put("key",code))
            else call(base,"pair/redeem","POST",JSONObject().put("code",code))
        val token=reply.getString("token")
        val userID=reply.getString("userID")
        require(token.matches(Regex("[A-Za-z0-9_-]{43}")) && userID.isNotBlank())
        mutex.withLock {
            check(!isLinked(base))
            vault.save(base,token,userID)
        }
    }

    suspend fun events(base:String):kotlinx.coroutines.flow.Flow<CommunityEvent> {
        require(base==community)
        val auth=withContext(Dispatchers.IO) {credentials(base)}
        return hosted.communityEvents(base,auth,routes)
    }
    // Only an authenticated /feed can bind a token to the local library. A replaced
    // session (e.g. account deleted on another phone) must use a new storage slot.
    private suspend fun confirmReader(base:String, token:String, feed:JSONObject) = mutex.withLock {
        val slot=vault.active(base)
        if(sessions[slot]!=token) throw CancellationException("Account changed")
        val id=feed.getJSONObject("me").getString("id").also { require(it.isNotBlank()) }.keyDigest()
        if(slot==base) {
            val key=base.keyDigest()
            val edit=identities.edit().putString("active-"+key,id)
            if(!identities.contains("original-"+key)) edit.putString("original-"+key,id)
            check(edit.commit())
        } else check(slot=="$base#user-$id")
        confirmedReader=id
        confirmedToken=token
    }
    suspend fun libraryCall(base:String,storage:String,path:String,method:String="GET",body:JSONObject?=null) =
        withContext(Dispatchers.IO) {
            require(base == community && (path == "library" || path.matches(Regex("library/photos/[0-9a-f]{64}")) ||
                (path == "editor/gemma" && method == "POST" && body?.opt("consent") == true)))
            val auth=mutex.withLock {
                check(dataKey(base)==storage)
                val token=checkNotNull(sessions[vault.active(base)])
                check(token==confirmedToken)
                token
            }
            ensureActive()
            val reply = send(base,path,method,body,auth)
            // A switch away and back can reuse the same storage slot with
            // another session. Do not accept replies from the previous one.
            mutex.withLock {
                check(dataKey(base) == storage && sessions[vault.active(base)] == auth && confirmedToken == auth)
            }
            reply
        }

    // Creator clips always use the active account service. Only a private
    // preview has a separate pairing header.
    private suspend fun videoToken(slot: String): String = mutex.withLock {
        val origin = checkNotNull(community)
        check(dataKey(origin) == slot)
        val auth = checkNotNull(sessions[vault.active(origin)])
        check(auth == confirmedToken)
        auth
    }
    suspend fun uploadVideo(slot: String, bytes: ByteArray): String = withContext(Dispatchers.IO) {
        val base = checkNotNull(community)
        val token = videoToken(slot)
        val request = Request.Builder().url("$base/videos").header("Authorization", "Bearer $token")
            .post(VideoBody(bytes)).build()
        ensureActive()
        val id = hostedWrites.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw ServiceError(response.code, "Video upload failed. Your video stays on this device.")
            validateUpload(JSONObject(response.peekBody(8192).string()))
        }
        check(token == videoToken(slot))
        id
    }

    suspend fun downloadVideo(slot: String, id: String, target: File, progress: (VideoProgress) -> Unit) = withContext(Dispatchers.IO) {
        require(videoID.matches(id) && target.parentFile == app.cacheDir)
        val base = checkNotNull(community)
        val token = videoToken(slot)
        val request = Request.Builder().url("$base/videos/$id").header("Authorization", "Bearer $token").build()
        ensureActive()
        // Run the bounded copy on this IO thread. Cancelling the panel also
        // closes any blocked socket before the owner deletes the partial file.
        suspendCancellableCoroutine<Unit> { continuation ->
            val call = hosted.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            continuation.resumeWith(runCatching {
                call.execute().use { response -> response.copyPrivateVideo(target, progress) }
            })
        }
        check(token == videoToken(slot))
    }

    // The background token callback may run with no view model. It must use
    // the last confirmed reader and must never silently create an account.
    suspend fun pushCall(ownerHash:String?,path:String,body:JSONObject) = withContext(Dispatchers.IO) {
        require(path=="push/device" || path=="push/test")
        val base=checkNotNull(community)
        val slot=vault.active(base)
        val reader=if(slot==base) identities.getString("active-"+base.keyDigest(),null)
            else slot.substringAfter("#user-")
        if(ownerHash!=null) check(reader==ownerHash)
        val token=checkNotNull(vault.load(slot))
        check(vault.active(base)==slot)
        send(base,path,"POST",body,token)
    }

    suspend fun call(base:String,path:String,method:String,body:JSONObject?) =
        checkNotNull(authenticated(base,path,method,body).feed)

    suspend fun feed(base:String,validator:FeedValidator?,serial:Int,minimum:Instant?) =
        authenticated(base,"feed","GET",null,validator,serial,minimum)

    private suspend fun authenticated(base:String,path:String,method:String,body:JSONObject?,
                                      validator:FeedValidator?=null,serial:Int=0,minimum:Instant?=null)=withContext(Dispatchers.IO) {
        require(serviceURL(base)==base)
        val slot=vault.active(base)
        val auth=credentials(base)
        ensureActive()
        if(slot!=vault.active(base)) throw CancellationException("Account changed")
        var current=auth
        val condition=if(base==community && routes!=null) validator?.header(base,auth) else null
        val response=try { sendJSON(base,path,method,body,auth,condition,minimum) }
        catch (err:ServiceError) {
            if(err.code!=401) throw err
            mutex.withLock {
                if(vault.active(base)==slot && sessions[slot]==auth) {
                    // On the first launch after an upgrade an old guest may already be
                    // revoked. Reserve its legacy slot before creating another guest.
                    if(base==community && slot==base) {
                        val original="original-"+base.keyDigest()
                        if(!identities.contains(original))
                            check(identities.edit().putString(original,"retired").commit())
                    }
                    sessions.remove(slot)
                    vault.clear(base)
                }
            }
            if(path!="feed" || method!="GET") throw err
            current=credentials(base)
            // The replacement guest cannot use the revoked account's validator.
            sendJSON(base,path,method,body,current,minimum=minimum)
        }
        if(base==community && path=="feed" && method=="GET") {
            if(response.json==null) {
                mutex.withLock {
                    if(vault.active(base)!=slot || sessions[slot]!=current || confirmedToken!=current)
                        throw CancellationException("Account changed")
                }
                return@withContext FeedResponse(null,checkNotNull(validator))
            }
            confirmReader(base,current,response.json)
            return@withContext FeedResponse(response.json,
                FeedValidator.issue(base,current,response.json,serial,response.tag))
        }
        FeedResponse(checkNotNull(response.json))
    }
    fun media(base:String,path:String):ByteArray {
        require(serviceURL(base)==base)
        require(path.matches(Regex("""/media/[\w-]+""")))
        fun request(origin:String,first:Boolean):ByteArray {
            val call=client(base).newCall(Request.Builder().url(origin+path).build())
            if(first) call.timeout().timeout(8,TimeUnit.SECONDS)
            return call.execute().use { response ->
                if(!response.isSuccessful) throw ServiceError(response.code,"Image unavailable.")
                val data=response.body ?: throw IOException()
                if(data.contentLength()>12_000_000L) throw IOException()
                val input=data.source()
                if(input.request(12_000_001L)) throw IOException()
                val bytes=data.bytes()
                val key=CloudEdition.photoKey(path)
                if(key!=null && key!="safe-"+bytes.libraryHash()) throw IOException("Invalid cover.")
                bytes
            }
        }
        return if(base==community && routes!=null) routes.execute(path,"GET",::request)
               else request(base,false)
    }
}

class LanguagePackRequired:IOException("Download the language files to translate on this device.")
suspend fun translateText(text:String,target:String,allowDownload:Boolean):String {
    if(text.isBlank()) return text
    val out=TranslateLanguage.fromLanguageTag(target.replace('_','-')) ?: throw IOException("This language isn't supported on this device.")
    val detector=LanguageIdentification.getClient()
    val input=try { detector.identifyLanguage(text.take(3000)).await() } finally { detector.close() }
    val source=TranslateLanguage.fromLanguageTag(input) ?: throw IOException("Could not identify the original language.")
    if(source==out) return text
    val translator=Translation.getClient(TranslatorOptions.Builder().setSourceLanguage(source).setTargetLanguage(out).build())
    return try {
        if(!allowDownload) {
            val models=RemoteModelManager.getInstance()
            for(code in listOf(source,out).filter { it!="en" }) {
                if(!models.isModelDownloaded(TranslateRemoteModel.Builder(code).build()).await()) throw LanguagePackRequired()
            }
        } else {
            val ready=withTimeoutOrNull(240_000L) { translator.downloadModelIfNeeded().await(); true }
            if(ready!=true) throw IOException("Language files are still downloading. Try again when the download finishes.")
        }
        text.lines().map { if(it.isBlank()) it else translator.translate(it).await() }.joinToString("\n")
    } finally { translator.close() }
}
