package com.fieldnews.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.TrendingUp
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
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import kotlinx.coroutines.delay
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import org.json.JSONObject
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale

import androidx.compose.foundation.lazy.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextAlign

import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.ui.semantics.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction

private val regions=mapOf("全球" to "Global","非洲" to "Africa","亚洲" to "Asia","欧洲" to "Europe","中东" to "Middle East","北美洲" to "North America","南美洲" to "South America","大洋洲" to "Oceania","本地" to "Local")
internal fun matches(story:JSONObject,term:String):Boolean {
    if(term.isBlank()) return true
    return listOf(story.str("title"),topics[story.str("topic")],story.str("topic"),byline(story),story.str("source"),
        regions[story.str("region")],story.str("region"),story.str("summary"),story.str("body"),story.optJSONObject("forwardedBy")?.str("name"))
        .any { it?.contains(term,ignoreCase=true)==true }
}
internal fun from(story:JSONObject,source:String)=when(source) {
    "All sources" -> true
    "Publishers" -> !story.isSocial() && story.optJSONObject("author")==null
    "Social" -> story.isSocial() || story.includesPost()
    "Creators" -> story.ownerId().isNotBlank()
    else -> story.matchesPlatform(source)
}
// Filtering is stable. The account feed already contains the server's order.
internal fun List<JSONObject>.interestRows(chosen: Set<String>, active: String, source: String) =
    filter { it.str("topic") in chosen && (active == "All" || active == it.str("topic")) && from(it, source) }

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Library(vm:NewsVM,page:String,go:(String)->Unit,back:()->Unit) {
    var term by rememberSaveable { mutableStateOf("") }
    var active by rememberSaveable(vm.interests) { mutableStateOf("All") }
    var source by rememberSaveable { mutableStateOf("All sources") }
    val chosen=vm.interests
    if(active!="All" && active !in chosen) LaunchedEffect(active){active="All"}
    val reader=vm.me.str("id")
    val dismissed = vm.dismissedIDs
    val session = vm.library
    val slot = vm.storageKey
    var undo by remember(slot, session, page) { mutableStateOf<String?>(null) }
    fun setHidden(id: String, hide: Boolean) {
        if (vm.switchingAccount || vm.storageKey != slot || vm.library !== session) return
        vm.dismissStory(id, hide)
        undo = if (hide) id else null
    }
    val timeout = LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(
        8_000, containsText = true, containsControls = true) ?: 8_000L
    LaunchedEffect(undo) { if (undo != null) { delay(timeout); undo = null } }
    val rows=remember(vm.news,vm.bookmarks,page,term,source,active,chosen,reader,dismissed) { when(page){
        "search" -> (vm.news+vm.bookmarks).distinctBy {it.str("id")}.filter {matches(it,term.trim())}
        "posts" -> vm.news.filter { reader.isNotBlank() && it.ownerId()==reader }
        "saved" -> vm.bookmarks
        else -> vm.news.interestRows(chosen, active, source)
    }.filterNot { it.str("id") in dismissed && it.dismissibleIn(page) } }
    val covers=remember(rows) { rows.visibleCovers() }
    Column(Modifier.widthIn(max=750.dp).fillMaxSize()) {
        if(page=="search" || page=="posts" || page=="saved") {
            Row(Modifier.fillMaxWidth().heightIn(min=56.dp).padding(horizontal=6.dp),verticalAlignment=Alignment.CenterVertically){
                TextButton(back){Text("Back")}
                Text(when(page) {"saved" -> "Saved"; "search" -> "Search stories"; else -> "My posts"},Modifier.weight(1f),fontWeight=FontWeight.Bold,fontSize=17.sp,textAlign=TextAlign.Center)
                if(page=="saved") SearchButton(go) else Spacer(Modifier.width(66.dp))
            }
            if(page=="search") OutlinedTextField(term,{term=it},Modifier.fillMaxWidth().padding(horizontal=20.dp).testTag("query"),singleLine=true,
                placeholder={Text("Title, source, region or author",fontSize=15.sp)},leadingIcon={Icon(Icons.Outlined.Search,null)},
                keyboardOptions=KeyboardOptions(imeAction=ImeAction.Search),shape=RoundedCornerShape(16.dp))
        }
        val list=rememberLazyListState()
        if(page=="search") LaunchedEffect(term) {list.scrollToItem(0)}
        PullToRefreshBox(vm.refreshing,onRefresh=vm::refresh,modifier=Modifier.fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize().testTag("library"),state=list,contentPadding=PaddingValues(start=20.dp,end=20.dp,top=10.dp,bottom=32.dp),
                verticalArrangement=Arrangement.spacedBy(14.dp)){
                if(page=="saved") item { Offline(vm,go) }
                if(page=="interests") item {
                    Column(verticalArrangement=Arrangement.spacedBy(13.dp)) {
                        PageHead("Interests") {
                            Row(Modifier.testTag("edit.interests").clip(CircleShape).background(Signal.copy(alpha=.08f)).clickable{go("topics")}
                                .heightIn(min=40.dp).padding(horizontal=14.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(7.dp)) {
                                Icon(Icons.Outlined.Tune,null,Modifier.size(18.dp),Signal)
                                Text("Edit topics",color=Signal,fontWeight=FontWeight.SemiBold,fontSize=15.sp)
                            }
                        }
                        Offline(vm,go)
                        if(chosen.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(9.dp)){
                            (listOf("All")+topics.keys.filter {it in chosen}).forEach { topic ->
                                val name=topics[topic] ?: topic
                                val on=topic==active
                                Text(name,Modifier.testTag("filter.$name").semantics{selected=on}.clip(CircleShape).background(if(on) Ink else Paper)
                                    .clickable{active=topic}.padding(horizontal=16.dp,vertical=9.dp),color=if(on) Color.White else Ink,fontSize=15.sp,lineHeight=18.sp,fontWeight=FontWeight.SemiBold)
                            }
                        }
                        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
                            Box(Modifier.weight(1f)){
                                var expanded by remember { mutableStateOf(false) }
                                Row(Modifier.testTag("source.filter").clickable {expanded=true}.heightIn(min=39.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(5.dp)){
                                    Icon(Icons.Filled.FilterList,null,Modifier.size(19.dp))
                                    Text(platformName(source),Modifier.weight(1f,false),fontSize=15.sp,fontWeight=FontWeight.SemiBold,maxLines=1,overflow=TextOverflow.Ellipsis)
                                    Icon(Icons.Filled.ExpandMore,null,Modifier.size(16.dp))
                                }
                                DropdownMenu(expanded,{expanded=false},containerColor=Color.White){
                                    (listOf("All sources","Publishers","Social","Creators")+vm.networks.map {it.str("platform")}).distinct().forEachIndexed {i,item->
                                        if(i==4) HorizontalDivider(color=Hairline)
                                        DropdownMenuItem(text={Text(platformName(item),color=if(item==source) Signal else Ink)},onClick={expanded=false;source=item},modifier=Modifier.testTag("source.$item"))
                                    }
                                    HorizontalDivider(color=Hairline)
                                    DropdownMenuItem(text={Text("Source details")},onClick={expanded=false;go("ranking")})
                                }
                            }
                            if(!vm.readOnly) Row(Modifier.testTag("share.link").clickable{go(if(vm.verified) "link" else "verify")}.heightIn(min=40.dp),verticalAlignment=Alignment.CenterVertically) {
                                Icon(Icons.Outlined.AddLink,null,Modifier.size(21.dp),Signal)
                                Text(" Share link",color=Signal,fontWeight=FontWeight.SemiBold,fontSize=15.sp)
                            }
                        }
                        HorizontalDivider(color=Hairline)
                    }
                }
                if(rows.isEmpty()) item {
                    when(page){
                        "saved" -> EmptyEdition("No saved stories","Tap the bookmark next to a story to save it here.")
                        "posts" -> EmptyEdition("No posts yet","Verify your profile to publish or repost stories.")
                        "search" -> EmptyEdition("No results","Try another title, publisher, region or author.")
                        else -> {
                            val disconnected=!vm.readOnly && vm.networks.any {it.str("platform")==source && !it.optBoolean("configured")}
                            EmptyEdition(if(chosen.isEmpty()) "Choose your topics" else "No matching stories",if(disconnected)
                                "Automatic access is not connected. Verified creators can share a public post link." else "Try another source or change your topics.")
                            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.Center){
                                if(source!="All sources") TextButton({source="All sources"}){Text("All sources")}
                                TextButton({go("topics")}){Text("Choose topics")}
                            }
                        }
                    }
                }
                items(rows,key={s->s.str("id")}) { story ->
                    val id = story.str("id")
                    if (story.dismissibleIn(page)) key(slot, session) {
                        SwipeStory(id, hide = { setHidden(id, true) }) { modifier ->
                            StoryRow(vm, story, covers[id], go, modifier)
                        }
                    } else StoryRow(vm, story, covers[id], go)
                }
            }
            undo?.takeIf { it in dismissed }?.let { id ->
                Snackbar(modifier = Modifier.align(Alignment.BottomCenter).padding(12.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite },
                    action = {
                        TextButton(onClick = { setHidden(id, false) },
                            modifier = Modifier.testTag("undo.dismiss")) { Text("Undo", color = Color.White) }
                    }, containerColor = Ink, contentColor = Color.White) {
                    Text("Not interested · Story hidden")
                }
            }
        }
    }
}

@Composable
internal fun SwipeStory(id: String, hide: () -> Unit, content: @Composable (Modifier) -> Unit) {
    // Never save the swipe offset. An undone row must come back at rest.
    val density = LocalDensity.current
    val state = remember(density) {
        SwipeToDismissBoxState(SwipeToDismissBoxValue.Settled, density, positionalThreshold = { it * 0.35f })
    }
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    LaunchedEffect(state.currentValue) {
        if (state.currentValue != SwipeToDismissBoxValue.Settled) hide()
    }
    SwipeToDismissBox(state, enableDismissFromStartToEnd = rtl, enableDismissFromEndToStart = !rtl,
        modifier = Modifier.testTag("dismiss.$id"),
        backgroundContent = {
            Box(Modifier.fillMaxSize().clip(RoundedCornerShape(12.dp)).background(Ink).padding(14.dp),
                contentAlignment = AbsoluteAlignment.CenterRight) {
                Column(Modifier.clearAndSetSemantics {}, horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Outlined.VisibilityOff, null, tint = Color.White)
                    Text("Not interested", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }) {
        Column(Modifier.fillMaxWidth().background(Color.White)) {
            content(Modifier.semantics {
                customActions = listOf(CustomAccessibilityAction("Not interested") { hide(); true })
            })
        }
    }
}

@Composable fun TopicPicker(vm:NewsVM,back:()->Unit) {
    var edits by rememberSaveable(vm.storageKey) { mutableStateOf<List<String>?>(null) }
    val pending=edits ?: vm.interests.toList()
    Column(Modifier.widthIn(max=740.dp).fillMaxSize().padding(horizontal=16.dp)){
        Row(Modifier.fillMaxWidth().heightIn(min=62.dp),verticalAlignment=Alignment.CenterVertically) {
            TextButton(back){Text("Cancel",fontSize=16.sp)}
            Text("Choose topics",Modifier.weight(1f),fontSize=17.sp,fontWeight=FontWeight.SemiBold,textAlign=TextAlign.Center)
            TextButton({edits?.let {vm.setTopics(it.toSet())};back()},Modifier.testTag("save.topics")){Text("Save",fontSize=16.sp,fontWeight=FontWeight.SemiBold)}
        }
        Row(Modifier.fillMaxWidth().padding(start=4.dp,bottom=6.dp),verticalAlignment=Alignment.CenterVertically) {
            Text("${pending.size} selected",Modifier.weight(1f),color=Muted,fontSize=17.sp)
            val all=pending.size==topics.size
            TextButton({ edits=if(all) arrayListOf() else ArrayList(topics.keys) }){Text(if(all) "Clear" else "Select all",fontSize=16.sp)}
        }
        LazyVerticalGrid(columns=GridCells.Adaptive(138.dp),contentPadding=PaddingValues(start=4.dp,end=4.dp,bottom=20.dp),
            verticalArrangement=Arrangement.spacedBy(12.dp),horizontalArrangement=Arrangement.spacedBy(12.dp)){
            items(topics.keys.toList(),key={it}) {key->
                val name=topics.getValue(key)
                val on=key in pending
                val icon = when (key) {
                    "国际" -> Icons.Outlined.Public
                    "财经" -> Icons.AutoMirrored.Outlined.TrendingUp
                    "科技" -> Icons.Outlined.Memory
                    "社会" -> Icons.Outlined.Groups
                    "文化" -> Icons.Outlined.Palette
                    "体育" -> Icons.Outlined.SportsBasketball
                    "健康" -> Icons.Outlined.MonitorHeart
                    "环境" -> Icons.Outlined.Eco
                    "科学" -> Icons.Outlined.Science
                    "政治" -> Icons.Outlined.HowToVote
                    "金融" -> Icons.Outlined.AccountBalance
                    "游戏" -> Icons.Outlined.SportsEsports
                    "加密币" -> Icons.Outlined.CurrencyBitcoin
                    "娱乐" -> Icons.Outlined.Movie
                    "动漫" -> Icons.Outlined.MenuBook
                    else -> Icons.Outlined.Coffee
                }
                // Let long category names and larger accessibility text grow below the icon.
                Column(Modifier.heightIn(min = 100.dp).clip(RoundedCornerShape(13.dp)).background(if(on) Ink else Paper)
                    .semantics{selected=on}.testTag("topic.$name")
                    .clickable {edits=ArrayList(if(on) pending-key else pending+key)}
                    .padding(12.dp), verticalArrangement=Arrangement.SpaceBetween) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement=Arrangement.SpaceBetween) {
                        Icon(icon,null,Modifier.size(28.dp),tint=if(on) Color.White else Muted)
                        Box(Modifier.size(25.dp).background(if(on) Signal else Color.Transparent,CircleShape)
                            .border(1.7.dp,if(on) Signal else Muted,CircleShape),contentAlignment=Alignment.Center){
                            if(on) Icon(Icons.Filled.Check,null,Modifier.size(18.dp),Color.White)
                        }
                    }
                    Text(name,Modifier.padding(top=6.dp),color=if(on) Color.White else Ink,fontWeight=FontWeight.Bold,
                        fontSize=if(name.length > 12) 17.sp else 19.sp,lineHeight=22.sp)
                }
            }
        }
    }
}
