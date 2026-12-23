package com.fieldnews.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import org.json.JSONObject
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.*
import androidx.activity.enableEdgeToEdge
import androidx.activity.SystemBarStyle
import androidx.activity.viewModels
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.*
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

class MainActivity:ComponentActivity() {
    val vm by viewModels<NewsVM>()
    private var incoming by mutableStateOf<String?>(null)
    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        // The reader and its system bar backgrounds stay light in either system theme.
        val lightBar = SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = lightBar, navigationBarStyle = lightBar)
        if (savedInstanceState == null) receive(intent) else incoming = savedInstanceState.getString("pendingLink")
        setContent {
            MaterialTheme(colorScheme=lightColorScheme(primary=Signal,onPrimary=Color.White,secondary=Ocean,
                surface=Color.White,background=Color.White,onSurface=Ink,onBackground=Ink,surfaceContainer=Paper)) {
                Surface(Modifier.fillMaxSize(),color=Color.White) {
                    Reader(vm,incoming){incoming=null}
                }
            }
        }
    }
    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("pendingLink", incoming)
        super.onSaveInstanceState(outState)
    }
    override fun onNewIntent(intent:Intent) {
        super.onNewIntent(intent)
        receive(intent)
    }
    override fun onResume() {
        super.onResume()
        DevicePush.reconcile(application)
    }
    private fun receive(intent:Intent) {
        if(intent.action==DevicePush.OPEN) {
            val target=intent.getStringExtra("wire") ?: return
            if(target=="latest" || target.matches(wireAlertID)) incoming="live/$target"
            return
        }
        if (intent.action != Intent.ACTION_VIEW) return
        val id = StoryLinks.parse(intent.dataString ?: return) ?: return
        // A public URL should never trigger a read from a custom/local server.
        incoming = if (intent.data?.scheme == "https" || vm.publicEdition) "shared/$id" else "story/$id"
    }
}

@Composable private fun Reader(vm:NewsVM,incoming:String?,consume:()->Unit) {
    val lifecycle=LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle,vm.community,vm.storageKey,vm.switchingAccount) {
        if(vm.community && !vm.switchingAccount)
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { vm.watchCommunity() }
    }
    LaunchedEffect(lifecycle) {
        var initial = true
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            launch {
                while(isActive) { vm.clock=Instant.now(); delay(30_000) }
            }
            if(initial && !vm.refreshing) vm.refresh() else vm.checkForUpdates()
            initial = false
            while(isActive) {
                delay(if(vm.connected) 60_000 else 30_000)
                vm.checkForUpdates()
            }
        }
    }
    var tab by rememberSaveable { mutableStateOf("home") }
    var target by rememberSaveable { mutableStateOf<String?>(null) }
    var stack by rememberSaveable { mutableStateOf<List<String>>(emptyList()) }
    val state=rememberSaveableStateHolder()
    // Saved is now a child of Profile. Preserve a back path for restored sessions.
    LaunchedEffect(tab) {
        if(tab=="saved") {
            tab="profile"
            stack=ArrayList(listOf("saved")+stack)
        }
    }
    val page=stack.lastOrNull() ?: tab
    fun go(to:String) { if(to!=page) stack=ArrayList(stack+to) }
    fun back() {
        if(stack.isNotEmpty()) {
            state.removeState(page)
            stack=ArrayList(stack.dropLast(1))
        } else tab="home"
    }
    fun showNew(id:String,from:String){
        stack.forEach {state.removeState(it)}
        tab=from
        stack=arrayListOf("story/$id")
    }
    fun showWire(id: String) {
        stack.forEach { state.removeState(it) }
        stack = emptyList()
        tab = "live"
        target = id
    }
    LaunchedEffect(incoming,page) {
        if(incoming!=null && page !in listOf("write","link","verify")) {
            if(incoming.startsWith("live/")) {
                showWire(incoming.substringAfter("/"))
                if(!vm.refreshing) vm.refresh()
            } else go(incoming)
            consume()
        }
    }
    BackHandler(stack.isNotEmpty() || tab!="home"){back()}
    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing),horizontalAlignment=Alignment.CenterHorizontally) {
        Box(Modifier.weight(1f).fillMaxWidth(),contentAlignment=Alignment.TopCenter) {
            state.SaveableStateProvider(page) {
                when(page) {
                    "home" -> Home(vm,::go)
                    "live" -> LiveWire(vm,target) { target=null }
                    "interests","posts","search","saved" -> Library(vm,page,::go,::back)
                    "topics" -> TopicPicker(vm,::back)
                    "ranking" -> Ranking(vm,::back)
                    "service" -> AccountForm("News service",::back) { ServerConnection(vm,::back) }
                    "profile" -> Profile(vm,::go)
                    "verify" -> VerifyProfile(vm,::back)
                    "link" -> ShareLink(vm,::back) { showNew(it,"interests") }
                    "write" -> Editor(vm,::back,{ back(); go("verify") }) { showNew(it,"profile") }
                    else -> if (page.startsWith("shared/")) {
                        SharedStory(vm, page.substringAfter('/'), ::back, ::showWire) { go("verify") }
                    } else Article(vm,page.substringAfter("story/"),::back) { go("verify") }
                }
            }
        }
        if(stack.isEmpty()) {
            HorizontalDivider(color=Hairline)
            BottomBar(tab) { if(it=="write") go(it) else tab=it }
        }
    }
    if (BuildConfig.PUBLIC_EDITION) ConsentPrompt(vm)
}

@Composable private fun BottomBar(tab:String,select:(String)->Unit) {
    Row(Modifier.widthIn(max=750.dp).fillMaxWidth().heightIn(min=65.dp).padding(horizontal=6.dp)
        .wrapContentHeight(),verticalAlignment=Alignment.CenterVertically) {
        val names=listOf("Home","Interests","24h Live","Write","Profile")
        val icons=listOf(Icons.Outlined.Public,Icons.Outlined.GridView,Icons.Filled.GraphicEq,Icons.Outlined.Edit,Icons.Outlined.PersonOutline)
        names.forEachIndexed { index,label ->
            val route=if(index==2) "live" else label.lowercase(Locale.ROOT)
            val active=tab==route
            val color=if(active) Signal else Muted
            Column(Modifier.weight(1f).testTag("tab.$route").semantics {selected=active}
                .clickable {select(route)}.padding(vertical=7.dp),horizontalAlignment=Alignment.CenterHorizontally) {
                Box(Modifier.size(46.dp,29.dp).then(if(index==2) Modifier.background(Signal,RoundedCornerShape(11.dp)) else Modifier),contentAlignment=Alignment.Center){
                    val icon=when {
                        active && index==3 -> Icons.Filled.Edit
                        active && index==4 -> Icons.Filled.Person
                        active && index==1 -> Icons.Filled.GridView
                        else -> icons[index]
                    }
                    Icon(icon,null,Modifier.size(26.dp),tint=if(index==2) Color.White else color)
                }
                Text(label,color=color,fontSize=11.sp,lineHeight=17.sp,fontWeight=if(active) FontWeight.Bold else FontWeight.Medium,maxLines=1)
            }
        }
    }
}
