package com.fieldnews.reader

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.util.AtomicFile
import android.util.LruCache
import android.widget.Toast
import androidx.compose.runtime.*
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.Duration

internal fun JSONObject.safe() = optJSONObject("review")?.str("safety")=="passed"
internal fun JSONObject.canonical() = str("originalID").ifBlank { str("id") }
internal fun JSONObject.ownerId() = (optJSONObject("forwardedBy") ?: optJSONObject("author"))?.str("id").orEmpty()
internal fun JSONObject.isSocial()=str("platform").let { it.isNotBlank() && it!="Sina" }
internal fun JSONObject.correction() = optJSONObject("correction") ?: optJSONObject("oversight")?.optJSONObject("correction")
internal fun JSONObject.eligible() = safe() && correction()?.str("verdict")!="no"
internal fun JSONObject.isCreatorOriginal() = safe() && str("id").startsWith("post-") &&
    (str("kind")=="original" || (isNull("kind") && str("format") in listOf("short","medium","long"))) &&
    !optJSONObject("author")?.str("id").isNullOrBlank() && isNull("forwardedBy") && isNull("submittedBy") &&
    isNull("originalID") && !optBoolean("linkShared") && str("url").isBlank()
internal fun JSONObject.canEvaluate(reader:String) = isCreatorOriginal() && reader.isNotBlank() &&
    ownerId()!=reader && correction()==null
internal fun JSONObject.needsJudgment() = isCreatorOriginal() && str("vote").isBlank() &&
    optJSONObject("oversight")?.str("myVerdict").isNullOrBlank()
internal fun JSONObject.instant(name:String):Instant?=runCatching { Instant.parse(str(name)) }.getOrNull()
internal data class EditionInfo(
    val origin:String, val online:Boolean, val updated:Instant?, val synced:Instant?,
    val status:JSONObject?, val newest:Instant?, val now:Instant
) {
    val lastFetch = if (origin == "live") status?.instant("lastSuccessAt") ?: updated else null
    // The wire may have newer bulletins without changing the published Top 10.
    val homeSince = status?.instant("homeSince")?.takeIf { lastFetch != null && it <= lastFetch }
    val homeRefreshAfter = status?.instant("homeRefreshAfter")?.takeIf {
        homeSince != null && Duration.between(homeSince, it).seconds >= 7200
    }
    val name = when {
        origin!="live" -> "News"
        !online -> "Cached"
        lastFetch==null -> "Edition"
        Duration.between(lastFetch,now).abs().seconds>=900 -> "Delayed"
        newest!=null && Duration.between(newest,now).abs().seconds>=86400 -> "Delayed"
        else -> "Latest"
    }
    val description = when {
        origin!="live" -> if (online) "Waiting for a live edition." else ""
        !online -> synced?.let { "Last synced "+it.formatLocal("MMM d, HH:mm") } ?: "Saved on this device"
        name=="Delayed" && lastFetch?.isAfter(now)==true -> "Check the date and time on this device."
        name=="Delayed" && lastFetch!=null && Duration.between(lastFetch,now).seconds>=900 ->
            "Updates delayed. The last successful feed check was at least 15 minutes ago."
        name=="Delayed" -> "Waiting for new reports."
        else -> ""
    }
}
internal fun edition(all:List<JSONObject>, ids:List<String>, english:Boolean):List<JSONObject> {
    val byId=all.associateBy { it.str("id") }
    val global=ids.mapNotNull {byId[it]}.filter {it.eligible()}.distinctBy {it.canonical()}.take(10)
    if(!english) return global
    val picks=all.filter {it.eligible() && it.ownerId().isBlank() && it.optInt("englishRank") in 1..10}
        .sortedBy {it.optInt("englishRank")}.distinctBy {it.canonical()}
    if(picks.isEmpty()) return global
    if(picks.first().has("ranking")) return picks.take(10)
    return (picks+global).distinctBy {it.canonical()}.take(10)
}

class NewsVM(private val app:Application):AndroidViewModel(app) {
    private val prefs=app.getSharedPreferences("newsman",Context.MODE_PRIVATE)
    private val cloud=if (BuildConfig.PUBLIC_EDITION) null else CloudEdition.configured(app)
    val hasCloud get()=cloud!=null
    internal val consent = CommunityConsent(app)
    private val service=NewsService(app,hasCloud,consent)
    internal val contributionAllowed get() = consent.allowed(me.str("id"))
    internal fun allowContribution(): Boolean {
        if (contributionAllowed) return true
        if (me.str("id").isBlank()) message("Connect to onAir to review your choices.")
        else consent.ask(me.str("id"))
        return false
    }
    var cloudOnly by mutableStateOf(hasCloud && prefs.getBoolean("cloudOnly",false))
        private set
    var usingCloud by mutableStateOf(false)
        private set
    private var cloudVersion by mutableStateOf<String?>(null)
    val connected get()=online || usingCloud
    val readOnly get()=cloudOnly || cloudVersion!=null
    val cloudLabel get()=if(cloudOnly) "Cloud edition" else "Cloud fallback"
    val connection get()=when {
        usingCloud -> cloudLabel
        online && streamConnected -> "Live"
        online -> "Connected"
        refreshing -> "Connecting…"
        else -> "Disconnected"
    }
    val defaultBase=service.defaultBase
    val hosted get()=service.community!=null
    var base by mutableStateOf(if (BuildConfig.PUBLIC_EDITION) defaultBase else prefs.getString("service",null)?.let(::serviceURL)?.let(service::canonicalService) ?: defaultBase)
        private set
    val community get()=base==service.community && !cloudOnly
    var linked by mutableStateOf(service.isLinked(base))
        private set
    var storageKey by mutableStateOf(service.dataKey(base))
        private set
    internal var library by mutableStateOf<LibrarySync?>(null)
        private set
    var switchingAccount by mutableStateOf(false)
        private set
    private var streamConnected by mutableStateOf(false)
    private var revision=-1L
    private var loadedRevision=-1L
    private var meJob:Job?=null
    private var changeID=0L
    private val discussions=mutableStateMapOf<String,Long>()
    var detailVersion by mutableLongStateOf(0)
        private set
    fun commentVersion(id:String,root:String)=maxOf(detailVersion,discussions[id] ?: 0,discussions[root] ?: 0)
    private val flags=mutableStateMapOf<String,Boolean>()
    var cacheMB by mutableIntStateOf(prefs.getInt("cacheMB",64))
        private set
    var me by mutableStateOf(JSONObject())
        private set
    val verified get()=me.str("status")=="verified"
    var online by mutableStateOf(false)
        private set
    var refreshing by mutableStateOf(false)
        private set
    var lastError by mutableStateOf("")
        private set
    var interests by mutableStateOf(prefs.getStringSet("topics",null)?.toSet() ?: topics.keys.toSet())
        private set
    internal var alerts by mutableStateOf(WireAlerts())
        private set
    private var stories by mutableStateOf<List<JSONObject>>(emptyList())
    val news by derivedStateOf { stories.filter { it.currentAt(clock) } }
    internal var wire by mutableStateOf<List<WireItem>?>(null)
        private set
    internal var liveTopics by mutableStateOf(emptySet<String>())
        private set
    var bookmarks by mutableStateOf<List<JSONObject>>(emptyList())
        private set
    private var ids by mutableStateOf<List<String>>(emptyList())
    private val extra=mutableStateMapOf<String,JSONObject>()
    private var available by mutableStateOf<List<JSONObject>>(emptyList())
    var updated by mutableStateOf<Instant?>(null)
        private set
    private var editionOrigin by mutableStateOf("")
    private var editionStatus by mutableStateOf<JSONObject?>(null)
    internal var syncedAt by mutableStateOf<Instant?>(null)
        private set
    internal var clock by mutableStateOf(Instant.now())
    val networks get(): List<JSONObject> {
        val names = if (available.isEmpty()) listOf("Sina","X","Truth Social","Weibo","TikTok","Douyin","RedNote","Bluesky")
            else postPlatforms
        return available + (names - available.map { it.str("platform") }.toSet()).map { JSONObject().put("platform", it) }
    }
    val top by derivedStateOf {
        edition(news.filter { it.currentAt(clock, home = true) }, ids, pref("preferEnglish"))
    }
    internal val editionInfo by derivedStateOf {
        EditionInfo(editionOrigin,connected,updated,syncedAt,editionStatus,top.mapNotNull {it.instant("publishedAt")}.maxOrNull(),clock)
    }
    val voting=mutableStateMapOf<String,Boolean>()
    private val prompted=mutableSetOf<String>()
    private val savedKey get()="saved-"+storageKey.keyDigest()
    private val cacheRoot get()=File(app.cacheDir,"newsman")
    private val feedFile get()=File(cacheRoot,storageKey.keyDigest()+".json")
    private val pictures get()=File(cacheRoot,"photos")
    private val imageMemory=object:LruCache<String,Bitmap>(16*1024*1024){
        override fun sizeOf(key:String, value:Bitmap)=value.byteCount
    }
    private var serial=0
    private var feedValidator:FeedValidator?=null
    private var cacheMinimum:Instant?=null
    private val hiddenKey get()="hidden-media-"+storageKey.keyDigest()
    internal var hiddenMedia by mutableStateOf(emptySet<String>())
        private set

    private fun rememberHidden(ids:Set<String>) {
        if(ids==hiddenMedia) return
        hiddenMedia=ids
        prefs.edit { putStringSet(hiddenKey,ids) }
    }
    @Volatile private var generation=0
    @Volatile private var cacheWrite=0
    private var refreshingJob:Job?=null
    private var pending=false

    private fun scoped(key:String) = if(base==service.community) "reader-"+storageKey.keyDigest()+"-"+key else key
    private var libraryRanking = LibraryRanking()
    private val localDismissalsKey get() = "dismissed-" + storageKey.keyDigest()
    internal var dismissedIDs by mutableStateOf(emptySet<String>())
        private set
    internal var gemmaEditorEnabled by mutableStateOf(false)
        private set

    internal fun dismissStory(id: String, hide: Boolean) {
        if (switchingAccount || !wireAlertID.matches(id)) return
        val sync = library
        if (sync != null) {
            sync.dismiss(id, hide)
            dismissedIDs = sync.dismissedIDs
        } else {
            dismissedIDs = if (hide) dismissedIDs + id else dismissedIDs - id
            prefs.edit { putStringSet(localDismissalsKey, dismissedIDs) }
        }
    }
    internal var supportsPersonalizedNews by mutableStateOf(false)
        private set

    // restore() writes the library feature flags. Initialize their Compose state first.
    init {
        flags["cacheNews"]=prefs.getBoolean("cacheNews",true)
        restore()
    }

    private fun restoreLibrary() {
        libraryRanking = LibraryRanking()
        supportsPersonalizedNews = false
        val hostedAccount=base==service.community
        val original=hostedAccount && storageKey==(service.legacy ?: base)
        val legacy=original && !prefs.contains("migrated-reader")
        val oldSettings=mutableMapOf<String,Boolean>()
        val edit=prefs.edit()
        for(key in readerSettings) {
            val source=if(legacy) key else scoped(key)
            val value=prefs.getBoolean(source,true)
            flags[key]=value
            if(prefs.contains(source)) {
                oldSettings[key]=value
                if(legacy) edit.putBoolean(scoped(key),value)
            }
        }
        val oldTopics=prefs.getStringSet(if(legacy) "topics" else scoped("topics"),null)?.intersect(topics.keys)
        interests=oldTopics ?: topics.keys.toSet()
        liveTopics=prefs.getStringSet(scoped("liveTopics"),null).orEmpty().intersect(topics.keys)
        alerts=runCatching {
            WireAlerts.parse(JSONObject(prefs.getString(scoped("push"),null)!!))
        }.getOrDefault(WireAlerts())
        if(legacy) {
            if(oldTopics!=null) edit.putStringSet(scoped("topics"),oldTopics)
            edit.putBoolean("migrated-reader",true).apply()
        }
        library=if(hostedAccount) LibrarySync(app,viewModelScope,service,base,storageKey,
            bookmarks,oldTopics,oldSettings,::applyLibrary) else null
        dismissedIDs = library?.dismissedIDs ?: prefs.getStringSet(localDismissalsKey, null).orEmpty()
        gemmaEditorEnabled = false
    }
    private fun applyLibrary(snapshot:JSONObject) {
        val edit=prefs.edit()
        val settings=snapshot.getJSONObject("settings")
        gemmaEditorEnabled = snapshot.opt("gemmaEditorEnabled") == true
        library?.let { dismissedIDs = it.dismissedIDs }
        val personalization = snapshot.accountPersonalization()
        supportsPersonalizedNews = personalization != null
        if (personalization != null && !settings.has("personalizedNews")) {
            flags["personalizedNews"] = personalization
            edit.remove(scoped("personalizedNews"))
        }
        for(key in readerSettings) {
            if(!settings.has(key)) continue
            val value=settings.getBoolean(key)
            flags[key]=value
            edit.putBoolean(scoped(key),value)
        }
        snapshot.optJSONArray("topics")?.let { selected ->
            interests=List(selected.length()) {selected.getString(it)}.intersect(topics.keys)
            edit.putStringSet(scoped("topics"),interests)
        }
        snapshot.optJSONObject("push")?.let {
            alerts=WireAlerts.parse(it)
            edit.putString(scoped("push"),alerts.json().toString())
        }
        DevicePush.remember(app,storageKey,alerts,interests,snapshot.getLong("revision"))
        bookmarks=snapshot.getJSONArray("bookmarks").objects().mapNotNull { it.readerStory() }.distinctBy {it.str("id")}
        edit.putString(savedKey,JSONArray(bookmarks).toString()).apply()
        if (community && !readOnly && libraryRanking.needsRefresh(snapshot)) {
            // Invalidate a conditional request that started before the account edit.
            serial++
            refresh()
        }
    }
    internal fun retryLibrary() {
        if(community && online) library?.retryNow() else refresh()
    }
    fun pref(key:String,default:Boolean=true)=flags[key] ?: prefs.getBoolean(key,default)
    fun setPref(key:String,value:Boolean) {
        if (key == "personalizedNews" && !supportsPersonalizedNews) return
        flags[key]=value
        val accountSetting=key in readerSettings
        prefs.edit().putBoolean(if(accountSetting) scoped(key) else key,value).apply()
        if(accountSetting) library?.setting(key,value)
        if(key=="cacheNews") { if(!value) clearCache() else refresh() }
    }
    fun setTopics(chosen:Set<String>) {
        interests=chosen.intersect(topics.keys)
        prefs.edit().putStringSet(scoped("topics"),interests).apply()
        library?.interests(interests)
        if(community) DevicePush.remember(app,storageKey,alerts,interests)
    }
    // A local view filter must never rewrite interests, push settings or the cached full wire.
    internal fun setLiveTopics(chosen: Set<String>) {
        liveTopics=chosen.intersect(topics.keys)
        prefs.edit { putStringSet(scoped("liveTopics"), liveTopics) }
    }
    internal fun setAlerts(value:WireAlerts) {
        if(!community || switchingAccount) return
        alerts=value
        prefs.edit().putString(scoped("push"),value.json().toString()).apply()
        DevicePush.remember(app,storageKey,value,interests)
        library?.alerts(value)
    }
    fun setCacheLimit(mb:Int) {
        cacheMB=mb.coerceIn(16,256)
        prefs.edit().putInt("cacheMB",cacheMB).apply()
        viewModelScope.launch(Dispatchers.IO){trim()}
    }
    fun cacheBytes()=listOf(cacheRoot, File(app.cacheDir,"share")).sumOf { dir -> dir.walkTopDown().filter {it.isFile}.sumOf {it.length()} }+imageMemory.size()
    @Synchronized fun clearCache() {
        generation++
        imageMemory.evictAll()
        cacheRoot.deleteRecursively()
        File(app.cacheDir,"share").deleteRecursively()
    }
    @Synchronized private fun trim() {
        val all=pictures.listFiles()?.filter {it.isFile && !it.name.endsWith(".new")}?:return
        var used=all.sumOf {it.length()}
        if(used<=cacheMB*1024L*1024) return
        for(f in all.sortedBy {it.lastModified()}) {
            val bytes=f.length()
            if(f.delete()) used-=bytes
            if(used<=cacheMB*1024L*1024) break
        }
    }
    private fun write(file:File,bytes:ByteArray) {
        file.parentFile?.mkdirs()
        val atomic=AtomicFile(file)
        val output=atomic.startWrite()
        try { output.write(bytes); atomic.finishWrite(output) }
        catch(error:Throwable){ atomic.failWrite(output); throw error }
    }
    suspend fun bitmap(path:String):Bitmap? {
        val url=base
        val fromCloud=readOnly
        val safeKey = CloudEdition.photoKey(path)
        val publicPhoto = safeKey != null && cloud != null && (fromCloud || community) &&
            news.any { it.str("imageURL") == path && it.coverPath() == path }
        val viaCloud = fromCloud && publicPhoto
        val key=((if(viaCloud) "public-" else "")+url+path).keyDigest()
        val gen=generation
        val enabled=pref("cacheNews")
        if(enabled) imageMemory[key]?.let {return it}
        return withContext(Dispatchers.IO) {
            val file=File(pictures,key)
            val cached = if (enabled && file.isFile) runCatching { file.readBytes() }.getOrNull() else null
            if (cached == null && fromCloud && !viaCloud) return@withContext null
            val (bytes, bitmap) = loadImage(
                safeKey, cached,
                primary = {
                    if (fromCloud && !viaCloud) null
                    else if (viaCloud) requireNotNull(cloud).photo(path) else service.media(url, path)
                },
                // Only a reviewed publisher image in the current edition may use Firebase.
                fallback = if (publicPhoto && !viaCloud) ({ requireNotNull(cloud).photo(path,useMirror=false) }) else null,
                decode = ::decodeImage
            ) ?: return@withContext null
            if(enabled && generation==gen && url==base) {
                imageMemory.put(key,bitmap)
                runCatching {
                    if(bytes !== cached) { synchronized(this@NewsVM){if(gen==generation) write(file,bytes)}; trim() }
                    else file.setLastModified(System.currentTimeMillis())
                }
            }
            bitmap
        }
    }
    internal suspend fun uploadVideo(slot: String, bytes: ByteArray): String {
        check(community && verified && online && !switchingAccount && slot == storageKey)
        val id = service.uploadVideo(slot, bytes)
        if (!community || switchingAccount || slot != storageKey) throw CancellationException()
        return id
    }

    internal suspend fun loadVideo(slot: String, id: String, file: File, progress: (VideoProgress) -> Unit) {
        check(community && online && !switchingAccount && slot == storageKey)
        service.downloadVideo(slot, id, file, progress)
        if (!community || switchingAccount || slot != storageKey) throw CancellationException()
    }

    fun useCloud(only:Boolean) {
        if(!hasCloud || only==cloudOnly || switchingAccount) return
        cloudOnly=only
        prefs.edit().putBoolean("cloudOnly",only).apply()
        restore()
        refresh()
    }
    fun changeService(url:String):Boolean {
        if (BuildConfig.PUBLIC_EDITION) return false
        if(switchingAccount) return false
        val checked=serviceURL(url)?.let(service::canonicalService) ?: return false
        if(cloudOnly || checked!=base) {
            cloudOnly=false
            prefs.edit().putBoolean("cloudOnly",false).putString("service",checked).apply()
            base=checked
            restore()
        }
        refresh()
        return true
    }
    private fun restore() {
        library?.close()
        serial++
        refreshingJob?.cancel()
        meJob?.cancel()
        revision=-1L
        loadedRevision=-1L
        streamConnected=false
        linked=service.isLinked(base)
        storageKey=service.dataKey(base)
        feedValidator=null
        hiddenMedia=prefs.getStringSet(hiddenKey,null).orEmpty().toSet()
        DevicePush.restore(app,storageKey.takeIf {community})
        discussions.clear()
        detailVersion=++changeID
        refreshing=false
        lastError=""
        pending=false
        online=false
        usingCloud=false
        cloudVersion=null
        wire=null
        me=JSONObject()
        updated=null
        editionOrigin=""
        editionStatus=null
        syncedAt=null
        clock=Instant.now()
        available=emptyList()
        extra.clear()
        voting.clear()
        prompted.clear()
        val savedRows = runCatching { JSONArray(prefs.getString(savedKey,"[]")).objects() }.getOrDefault(emptyList())
        bookmarks = savedRows.mapNotNull { it.readerStory() }.distinctBy { it.str("id") }
        if (savedRows != bookmarks) {
            discardOldCovers(savedRows)
            if (bookmarks.size == savedRows.size) persistSaved()
        }
        restoreLibrary()
        val edition=if(pref("cacheNews") && feedFile.exists()) runCatching {JSONObject(feedFile.readText())}.getOrNull() else null
        val version=edition?.str("cloudVersion")?.takeIf {it.isNotBlank()}
        val allowed=if(version==null) !cloudOnly else hasCloud && (cloudOnly || base==defaultBase)
        val cached = edition?.optJSONArray("stories").objects()
        // Even when manually switching to read-only, retain the previous
        // authenticated edition's timestamp without displaying its private rows.
        cacheMinimum=edition?.takeIf { it.str("server")==base && it.liveEdition() }?.instant("updatedAt")
        if (allowed && edition != null && cacheMinimum != null) {
            stories=edition.readerStories().filter {it.currentAt(clock) && it.canonical() !in hiddenMedia}
            wire=edition.readerWire()?.filterNot { it.hiddenBy(hiddenMedia) }
            ids=edition.optJSONArray("top").objects().map {it.str("id")}
            updated=edition.instant("updatedAt")
            editionOrigin=edition.str("editionOrigin")
            editionStatus=edition.optJSONObject("editionStatus")
            syncedAt=edition.instant("syncedAt")
            cloudVersion=version
            available=edition.optJSONArray("platforms").objects()
            if (cached != stories || wire?.size != edition.optJSONArray("wire")?.length()) {
                discardOldCovers(cached)
                saveEdition(cleaningCache=true)
            }
        } else {
            if (edition != null && !edition.liveEdition()) {
                discardOldCovers(cached)
                feedFile.delete()
            }
            stories=emptyList()
            ids=emptyList()
        }
    }
    // Retire only obsolete downloaded covers. Author photos, avatars and draft storage are separate.
    private fun discardOldCovers(rows: List<JSONObject>) {
        val endpoint = base
        val paths = rows.mapNotNull { row ->
            row.str("imageURL").takeIf { CloudEdition.photoKey(it) != null && row.coverPath() == null }
        }.distinct()
        if (paths.isEmpty()) return
        viewModelScope.launch(Dispatchers.IO) {
            for (path in paths) for (prefix in listOf("", "public-")) {
                File(pictures, (prefix + endpoint + path).keyDigest()).delete()
            }
        }
    }

    private fun saveEdition(cleaningCache: Boolean = false) {
        if(!pref("cacheNews") || (!connected && !cleaningCache) || editionOrigin!="live") return
        val attempt=++cacheWrite
        val dest=feedFile
        val gen=generation
        val data=JSONObject().put("server",base).put("updatedAt",updated?.toString())
            .put("cloudVersion",cloudVersion).put("platforms",JSONArray(available))
            .put("editionOrigin",editionOrigin).put("editionStatus",editionStatus).put("syncedAt",syncedAt?.toString())
            .put("top",JSONArray(ids.map { JSONObject().put("id",it) }))
            .put("wire",wire?.cacheWire())
            .put("stories",JSONArray(news.filter {it.ownerId().isEmpty()}))
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val bytes=data.toString().toByteArray()
                synchronized(this@NewsVM){ if(gen==generation && attempt==cacheWrite && dest==feedFile) write(dest,bytes) }
            }
        }
    }
    fun message(text:String) {
        viewModelScope.launch(Dispatchers.Main.immediate) {Toast.makeText(app,text,Toast.LENGTH_LONG).show()}
    }
    suspend fun request(path:String,method:String="GET",body:JSONObject?=null):JSONObject {
        if(switchingAccount) throw CancellationException("Switching account")
        if (requiresApproval(method, path) && !contributionAllowed) throw ServiceError(403, "Review Privacy & consent in Profile.")
        if(readOnly) throw ServiceError(403,"The cloud edition is read-only. Connect to the community service to continue.")
        val endpoint=base
        val user=storageKey
        val res=try { service.call(endpoint,path,method,body) }
        catch(e:ServiceError) {
            if(e.code==401 && base==endpoint && !switchingAccount) refresh()
            throw e
        }
        if(base!=endpoint || user!=storageKey || readOnly || switchingAccount) throw CancellationException("Service changed")
        if(method!="GET") {
            serial++
            if(path=="profile") me=res
            if(path.matches(Regex("""stories/[\w-]+/report""")) || (method=="DELETE" && path.matches(Regex("""stories/[\w-]+""")))) {
                val id=path.split("/")[1]
                if(community && wireAlertID.matches(id)) rememberHidden(hiddenMedia+id)
                val related: (JSONObject)->Boolean = {it.str("id")==id || it.canonical()==id}
                bookmarks.filter(related).forEach {library?.bookmark(it,false)}
                bookmarks=bookmarks.filterNot(related)
                stories=stories.filterNot(related)
                wire=wire?.filterNot { it.id==id || it.voice?.id==id }
                extra.remove(id)
                persistSaved()
                saveEdition()
            }
        }
        return res
    }
    internal suspend fun issueCode():LinkCode {
        check(community && online && !switchingAccount)
        return LinkCode.parse(request("pair","POST",JSONObject()))
    }
    internal suspend fun issueRecoveryKey():String {
        check(community && online && !switchingAccount)
        return request("recovery","POST",JSONObject()).getString("key").also { require(it.matches(RECOVERY_KEY)) }
    }
    // A null code releases this device's linked session. Its original encrypted
    // session remains available while the other account is active.
    internal suspend fun chooseAccount(code:String?,recovery:Boolean=false) {
        check(community && !switchingAccount && linked==(code==null))
        transition {
            if(code==null) service.signOut(base) else service.link(base,code,recovery)
        }
    }
    private suspend fun transition(work:suspend ()->Unit) {
        switchingAccount=true
        DevicePush.detach(app)
        library?.close()
        refreshingJob?.cancel()
        refreshing=false
        pending=false
        meJob?.cancel()
        serial++
        try { withContext(NonCancellable) {work()} }
        finally {
            switchingAccount=false
            restore()
            refresh()
        }
    }

    private fun refreshMe() {
        val start=serial
        meJob?.cancel()
        meJob=viewModelScope.launch {
            try {
                delay(80)
                val profile=request("me")
                if(start==serial && profile.str("id")==me.str("id")) me=profile
            } catch(c:CancellationException) {throw c}
            catch(_:Exception) {refresh()}
        }
    }

    // Connect only in the foreground. A missed revision invalidates the complete
    // reader view. Small updates do not redownload the entire news edition.
    private fun onCommunityEvent(event:CommunityEvent) {
        if(event.hello || event.kind=="library" || event.libraryRevision>=0)
            library?.signal(event.libraryRevision,event.hello || (event.kind=="library" && event.libraryRevision<0))
        val action=event.updateAfter(revision)
        revision=event.revision
        when {
            !online || readOnly -> if(!refreshing) refresh()
            action==CommunityEvent.Update.None -> Unit
            action==CommunityEvent.Update.All -> refresh()
            action==CommunityEvent.Update.Account -> refreshMe()
            action==CommunityEvent.Update.Comments -> {
                val id=requireNotNull(event.storyID)
                if(discussions.size>=128) discussions.clear()
                discussions[id]=++changeID
                if(news.any { it.canonical()==id && it.ownerId()==me.str("id") }) refreshMe()
            }
        }
    }

    suspend fun watchCommunity() {
        val endpoint=base
        val user=storageKey
        fun active()=community && !switchingAccount && base==endpoint && storageKey==user
        var retryMs=1000L
        while(currentCoroutineContext().isActive && active()) {
            try {
                service.events(endpoint).collect { event ->
                    currentCoroutineContext().ensureActive()
                    if(active()) {
                        streamConnected=true
                        retryMs=1000L
                        onCommunityEvent(event)
                    }
                }
            } catch(c:CancellationException) {throw c}
            catch(e:Exception) {
                if(active() && e is ServiceError && e.code==401 && !refreshing) refresh()
            } finally {
                if(base==endpoint && storageKey==user) streamConnected=false
            }
            delay(retryMs+kotlin.random.Random.nextLong(300))
            retryMs=(retryMs*2).coerceAtMost(30_000L)
        }
    }

    suspend fun checkForUpdates() {
        if(refreshing || switchingAccount) return
        if(!community || !online) {
            if(pref("autoRefresh") || community) refresh()
            return
        }
        try {
            val state=request("revision")
            library?.signal(state.optLong("libraryRevision",-1L))
            val version=state.optLong("revision",-1L)
            if(version<0 || version!=revision || (pref("autoRefresh") && updated!=state.instant("updatedAt")))
                refresh()
            else syncedAt=Instant.now()
        } catch(c:CancellationException) {throw c}
        catch(_:Exception) {refresh()}
    }
    fun refresh() {
        if(switchingAccount) return
        if(refreshing){pending=true;return}
        val endpoint=base
        val start=serial
        val only=cloudOnly
        val priorRevision=revision
        val minimum=updated.takeIf { editionOrigin=="live" } ?: cacheMinimum
        val condition=feedValidator?.takeIf {
            community && online && !readOnly && stories.isNotEmpty() && editionOrigin=="live" &&
                it.matches(me.str("id"),start,revision,updated)
        }
        refreshing=true
        refreshingJob=viewModelScope.launch {
            var usedCloud=only
            try {
                val local=if(only) null else try {
                    service.feed(endpoint,condition,start,minimum)
                } catch(cancel:CancellationException) { throw cancel }
                catch(error:Exception) {
                    // An authenticated refusal or rate limit is not an outage.
                    if(cloud==null || endpoint!=defaultBase || error !is IOException || !error.unavailable()) throw error
                    usedCloud=true
                    null
                }
                val remote=if(usedCloud) cloud!!.newerThan(cloudVersion,minimum) else null
                val feed=local?.feed ?: remote?.feed
                val content = feed?.let {
                    withContext(Dispatchers.Default) { it.readerStories() to it.readerWire() }
                }
                if(start!=serial || only!=cloudOnly){ pending=true; return@launch }
                if(service.dataKey(endpoint)!=storageKey) {
                    // A linked account may have been deleted on the other device.
                    restore()
                    refresh()
                    return@launch
                }
                if(local!=null && feed==null) {
                    // A socket invalidation can arrive during the conditional request.
                    // Keep the current view alive and reload if it was superseded.
                    if(condition==null || local.validator!==condition ||
                        !condition.matches(me.str("id"),serial,revision,updated)) {
                        feedValidator=null
                        pending=true
                        return@launch
                    }
                    clock=Instant.now()
                    syncedAt=clock
                    lastError=""
                    return@launch
                }
                if(feed==null) {
                    feedValidator=null
                    online=false
                    usingCloud=true
                    clock=Instant.now()
                    syncedAt=clock
                    lastError=""
                    return@launch
                }
                val (items, bulletins) = requireNotNull(content)
                val topIDs=feed.getJSONArray("top").objects().filter {it.eligible()}.map {it.str("id")}
                val reader=feed.getJSONObject("me")
                val fromRevision=feed.optLong("revision",-1L)
                if(community && !usedCloud && fromRevision>=0) {
                    // A notification might overtake a slow feed response. Only
                    // retry when a new notification arrived during this read.
                    if (fromRevision < revision && priorRevision != revision) {
                        pending=true
                        return@launch
                    }
                    revision=fromRevision
                    if(!online || fromRevision>loadedRevision || pending) {
                        discussions.clear()
                        detailVersion=++changeID
                    }
                    loadedRevision=fromRevision
                }
                feedValidator=local?.validator
                // Only authenticated snapshots can replace account-specific hides.
                // The anonymous fallback must never restore a reported publisher item.
                if(community && !usedCloud) feed.hiddenPublisherIDs()?.let { hidden ->
                    // The server reports only IDs in this edition. Keep older hides
                    // until an authenticated view explicitly shows the story again.
                    val visible=items.mapTo(mutableSetOf()) { it.canonical() }
                    bulletins?.mapTo(visible) { it.id }
                    rememberHidden((hiddenMedia-visible)+hidden)
                }
                updated=feed.instant("updatedAt")
                editionOrigin=if(feed.liveEdition()) "live" else ""
                editionStatus=feed.optJSONObject("editionStatus")
                clock=Instant.now()
                syncedAt=clock
                available=feed.optJSONArray("platforms").objects()
                stories=items.filterNot { it.canonical() in hiddenMedia }
                wire=bulletins?.filterNot { it.hiddenBy(hiddenMedia) }
                ids=topIDs.filterNot { it in hiddenMedia }
                me=reader
                online=!usedCloud
                usingCloud=usedCloud
                cloudVersion=remote?.version
                lastError=""
                val byID=items.associateBy {it.str("id")}
                if(community && !usedCloud) {
                    DevicePush.attach(app,storageKey,reader.str("id"),alerts,interests)
                    libraryRanking.feedRevision = feed.optLong("libraryRevision", -1L)
                    library?.let {
                        it.feed(libraryRanking.feedRevision, feed)
                        dismissedIDs = it.dismissedIDs
                    }
                }
                else if(!usedCloud) {
                    bookmarks=bookmarks.mapNotNull {byID[it.str("id")] ?: it.takeIf {old->old.ownerId().isBlank()}}
                    persistSaved()
                }
                saveEdition()
            } catch(cancel:CancellationException) { throw cancel }
            catch(error:Exception) {
                if(endpoint==base){
                    online=false
                    usingCloud=false
                    lastError=when {
                        usedCloud -> "The cloud edition is unavailable. Try refreshing in a moment."
                        error is ServiceError -> error.message.orEmpty()
                        else -> "Could not reach the news service. Check your connection and server address."
                    }
                }
            } finally {
                if(endpoint==base && isActive) {
                    refreshing=false
                    if(pending){pending=false;refresh()}
                }
            }
        }
    }
    fun story(id:String)=news.find {it.str("id")==id} ?: extra[id] ?: bookmarks.find {it.str("id")==id}
    fun saved(story:JSONObject)=bookmarks.any {it.str("id")==story.str("id")}
    fun toggleSave(story:JSONObject) {
        val adding=!saved(story)
        bookmarks=if(adding) listOf(story)+bookmarks else bookmarks.filterNot {it.str("id")==story.str("id")}
        library?.bookmark(story,adding)
        persistSaved()
    }
    private fun persistSaved() { prefs.edit().putString(savedKey,JSONArray(bookmarks).toString()).apply() }
    fun updateStory(input:JSONObject) {
        val story=input.readerStory() ?: return
        val id=story.str("id")
        val root=story.canonical()
        fun replace(row:JSONObject):JSONObject {
            if(row.str("id")==id) return story
            if(row.canonical()!=root) return row
            return JSONObject(row.toString()).apply {
                if(story.has("hasReposted")) put("hasReposted",story.opt("hasReposted"))
                story.correction()?.let {put("correction",it)}
            }
        }
        serial++
        extra[id]=story
        stories=stories.map(::replace)
        bookmarks=bookmarks.map(::replace)
        persistSaved()
        saveEdition()
    }
    internal suspend fun rate(story: JSONObject, score: Int) {
        val reader = me.str("id")
        val root = story.canonical()
        check(online && !readOnly && reader.isNotBlank() && story.eligible() && !story.ownStory(reader))
        val response = request("stories/${story.str("id")}/rating", "POST", ratingBody(score))
        check(StoryRating.parse(response)?.mine == score && reader == me.str("id"))
        fun applyRating(item: JSONObject) = if (item.canonical() == root)
            JSONObject(item.toString()).put("rating", response) else item
        stories = stories.map(::applyRating)
        bookmarks = bookmarks.map(::applyRating)
        extra.keys.toList().forEach { key -> extra[key]?.let { extra[key] = applyRating(it) } }
        persistSaved()
        saveEdition()
        refresh()
    }

    fun canEvaluate(story:JSONObject) = online && !readOnly && story.canEvaluate(me.str("id"))
    fun claimJudgment(story:JSONObject) = canEvaluate(story) && story.needsJudgment() &&
        prompted.add(story.str("id"))
    fun vote(story:JSONObject, choice:String) {
        if(!canEvaluate(story)) return
        val root=story.canonical()
        if(voting[root]==true) return
        voting[root]=true
        viewModelScope.launch {
            try {
                updateStory(request("stories/${story.str("id")}/vote","POST",JSONObject().put("vote",choice)))
                refresh()
            } catch(e:CancellationException) { throw e }
            catch(e:Exception) { message((e as? ServiceError)?.message ?: "Connect to the news service to vote.") }
            finally { voting.remove(root) }
        }
    }
    // Never turn the address of a local service, a private pairing, or its
    // authorization headers into a public URL or QR code.
    internal val publicEdition get() = community || cloudOnly || usingCloud
    fun permalink(story: JSONObject): String = StoryLinks.permalink(story, publicEdition)

    suspend fun deleteAccount() {
        check(!switchingAccount && !readOnly)
        transition {
            val key=storageKey
            val result=service.call(base,"account","DELETE",JSONObject())
            check(result.optBoolean("ok"))
            if (BuildConfig.PUBLIC_EDITION) consent.set(me.str("id"), false)
            service.signOut(base)
            library?.erase()
            val edit=prefs.edit().remove("saved-"+key.keyDigest()).remove(hiddenKey).remove(localDismissalsKey)
            for(field in readerSettings+listOf("topics","push","liveTopics")) edit.remove(scoped(field))
            edit.apply()
            app.highlights(key).edit().clear().apply()
            clearEditorialDraft(app,key)
            clearCache()
        }
    }
}
