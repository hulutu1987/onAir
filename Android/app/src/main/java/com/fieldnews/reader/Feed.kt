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

import androidx.compose.foundation.lazy.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextAlign

@Composable fun Offline(vm:NewsVM,go:(String)->Unit) {
    val info=vm.editionInfo
    val notice=listOfNotNull(
        if(vm.readOnly) vm.cloudLabel+" · Read-only" else null,
        info.description.takeIf {it.isNotBlank()}
    ).joinToString("\n")
    if(notice.isNotEmpty()) {
        Row(Modifier.padding(vertical=10.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Paper)
            .clickable { go("service") }.padding(12.dp),verticalAlignment=Alignment.CenterVertically) {
            val symbol=when {
                vm.usingCloud -> Icons.Outlined.Cloud
                vm.connected -> Icons.Outlined.Schedule
                else -> Icons.Outlined.WifiOff
            }
            Icon(symbol,null,Modifier.size(18.dp),Muted)
            Text(notice,Modifier.weight(1f).padding(horizontal=9.dp),fontSize=14.sp,lineHeight=19.sp,color=Muted)
            Icon(Icons.Outlined.ChevronRight,null,Modifier.size(20.dp),Muted)
        }
    }
}

@Composable fun SearchButton(go:(String)->Unit) {
    IconButton({go("search")},Modifier.size(43.dp).background(Paper,CircleShape).testTag("search")) {
        Icon(Icons.Outlined.Search,"Search stories",Modifier.size(26.dp),tint=Ink)
    }
}
@Composable fun EmptyEdition(title:String,note:String) {
    Column(Modifier.fillMaxWidth().padding(top=75.dp,start=12.dp,end=12.dp),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(10.dp)) {
        Icon(Icons.Outlined.Newspaper,null,Modifier.size(46.dp),Muted)
        Text(title,color=Ink,fontWeight=FontWeight.Bold,fontSize=22.sp,textAlign=TextAlign.Center)
        Text(note,color=Muted,fontSize=16.sp,textAlign=TextAlign.Center)
    }
}
@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Home(vm:NewsVM,go:(String)->Unit) {
    val top=vm.top
    val covers=remember(top) { top.visibleCovers() }
    val info=vm.editionInfo
    val time=(info.homeSince ?: vm.updated)?.let {it.formatLocal(if(it.atZone(ZoneId.systemDefault()).toLocalDate()==LocalDate.now()) "HH:mm" else "MMM d, HH:mm")}.orEmpty()
    val state=rememberLazyListState()
    val pastHeader by remember {derivedStateOf {state.firstVisibleItemIndex>0}}
    PullToRefreshBox(isRefreshing=vm.refreshing && pastHeader,onRefresh=vm::refresh,
        modifier=Modifier.widthIn(max=730.dp).fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize().testTag("edition"),state,contentPadding=PaddingValues(horizontal=20.dp)){
            item("head"){
                Row(Modifier.fillMaxWidth().padding(vertical=13.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(9.dp)) {
                    Image(painterResource(R.drawable.mark),null,Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)))
                    Text("onAir",Modifier.weight(1f),fontWeight=FontWeight.Black,color=Ink,fontSize=30.sp,letterSpacing=(-1.4).sp,maxLines=1)
                    Text(vm.clock.formatLocal("EEE, MMM d"),fontWeight=FontWeight.Medium,color=Muted,fontSize=12.sp,maxLines=1)
                    SearchButton(go)
                }
                HorizontalDivider(color=Ink.copy(alpha=.60f),thickness=.7.dp)
                Offline(vm,go)
                Row(Modifier.fillMaxWidth().heightIn(min=54.dp),verticalAlignment=Alignment.CenterVertically) {
                    Row(Modifier.testTag("edition.settings").clickable{go("ranking")}.heightIn(min=48.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                        Text(info.header(top),fontWeight=FontWeight.ExtraBold,color=Ink,fontSize=20.sp)
                        Text("TOP 10",fontSize=14.sp,fontWeight=FontWeight.Black,fontStyle=FontStyle.Italic,color=Signal)
                        Icon(Icons.Outlined.Info,"How we select today’s stories",Modifier.size(14.dp),tint=Muted)
                    }
                    Spacer(Modifier.weight(1f))
                    Row(Modifier.clickable(onClick=vm::refresh).heightIn(min=48.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(4.dp)){
                        if(vm.refreshing && info.homeSince == null) CircularProgressIndicator(Modifier.size(13.dp),strokeWidth=1.5.dp,color=Muted)
                        else Icon(Icons.Outlined.Refresh,"Refresh stories",Modifier.size(15.dp),Muted)
                        val status=when {
                            vm.refreshing && info.homeSince == null -> "Syncing"
                            !vm.connected -> "Offline"
                            time.isBlank() -> "Refresh"
                            info.homeSince != null -> "Edition $time"
                            else -> "Updated $time"
                        }
                        Text(status,color=Muted,fontSize=12.sp,maxLines=1)
                    }
                }
                if(top.isEmpty()) when {
                    vm.refreshing -> EmptyEdition("Loading stories…","Checking the latest reports.")
                    !vm.connected -> EmptyEdition("No recent stories offline","Reconnect and pull down to load the latest news.")
                    else -> EmptyEdition("No recent stories","Pull down to refresh.")
                }
            }
            itemsIndexed(top,key={_,item->item.str("id")}) { i,story ->
                Column(Modifier.fillMaxWidth().testTag("rank.${i+1}").clickable {go("story/"+story.str("id"))}) {
                    HomeCover(vm, story, covers[story.str("id")], i+1)
                    Text(story.str("title"),Modifier.padding(top=9.dp),color=Ink,fontSize=if(i==0) 24.sp else 22.sp,lineHeight=if(i==0) 32.sp else 29.sp,
                        letterSpacing=(-.45).sp,fontWeight=FontWeight.Bold)
                    val brief=story.displayBrief()
                    if(brief.isNotBlank() && brief!=story.str("title")) Text(brief,Modifier.padding(top=8.dp),color=Ink.copy(alpha=.73f),
                        fontSize=16.sp,lineHeight=23.sp,maxLines=3,overflow=TextOverflow.Ellipsis)
                }
                Origin(vm,story)
                if(i<top.lastIndex) HorizontalDivider(Modifier.padding(top=19.dp,bottom=22.dp),color=Hairline)
            }
            if(top.isNotEmpty()) item { Text(if(info.name=="Latest") "You’re caught up" else "End of this edition",Modifier.fillMaxWidth().padding(vertical=32.dp),fontSize=14.sp,color=Muted,textAlign=TextAlign.Center) }
        }
    }
}

@Composable fun Origin(vm:NewsVM,story:JSONObject) {
    Row(Modifier.fillMaxWidth().padding(top=6.dp,bottom=6.dp),verticalAlignment=Alignment.CenterVertically) {
        Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(6.dp)){
                val author=story.optJSONObject("author")
                if(author!=null) Avatar(vm,author.str("avatarURL"),22.dp)
                else if(story.isSocial()) Icon(Icons.Outlined.AlternateEmail,null,Modifier.size(15.dp),Signal)
                else Box(Modifier.size(6.dp).background(Signal,CircleShape))
                Text(byline(story),Modifier.weight(1f,false),color=Ink,fontSize=13.sp,lineHeight=17.sp,fontWeight=FontWeight.SemiBold,maxLines=1,overflow=TextOverflow.Ellipsis)
                val count=story.optJSONArray("related")?.length() ?:0
                val label=when(story.str("format")) {"long"->"Feature";"short"->"Brief";"medium"->"Report";else->null}
                if(label!=null) Text(label,color=Signal,fontSize=13.sp)
                else if(count>0) Text("+$count more",color=Muted,fontSize=13.sp)
            }
            if(story.correction()!=null) Text("Correction available",color=Signal,fontSize=13.sp)
            Text(stamp(story.str("publishedAt")),Modifier.testTag("published."+story.str("id")),color=Muted,fontSize=12.sp,lineHeight=16.sp)
            story.optJSONObject("forwardedBy")?.let { who ->
                Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(6.dp)){
                    Avatar(vm,who.str("avatarURL"),20.dp)
                    Text("Reposted by "+who.str("name"),fontSize=13.sp,color=Muted,fontWeight=FontWeight.Medium)
                }
            }
        }
        val saved=vm.saved(story)
        IconButton({vm.toggleSave(story)},Modifier.size(38.dp).testTag("save."+story.str("id"))) {
            Icon(if(saved) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder,if(saved) "Remove bookmark" else "Save story",tint=if(saved) Signal else Ink)
        }
    }
}

@Composable
internal fun VideoBadge(story: JSONObject, modifier: Modifier = Modifier) {
    if (story.storyVideo() == null) return
    Row(modifier.testTag("video." + story.str("id")).background(Signal, CircleShape)
        .padding(start = 5.dp, end = 8.dp, top = 3.dp, bottom = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.PlayArrow, null, Modifier.size(15.dp), tint = Color.White)
        Text("Video", color = Color.White, fontSize = 12.sp, lineHeight = 15.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable fun StoryRow(vm:NewsVM,story:JSONObject,path:String?,go:(String)->Unit,modifier:Modifier=Modifier) {
    val title=story.str("title")
    val brief=story.displayBrief().takeUnless {it==title}.orEmpty()
    val picture=remote(vm, path)
    Column(modifier.fillMaxWidth().clickable {go("story/"+story.str("id"))},verticalArrangement=Arrangement.spacedBy(9.dp)) {
        when(story.str("format")){
            "long" -> {
                Box {
                    Cover(picture, Modifier.fillMaxWidth().aspectRatio(2.18f))
                    VideoBadge(story, if (picture == null) Modifier else Modifier.align(Alignment.TopEnd).padding(10.dp))
                }
                Text(title,fontWeight=FontWeight.Bold,fontFamily=FontFamily.Serif,fontSize=24.sp,lineHeight=30.sp)
                if(brief.isNotBlank()) Text(brief,color=Muted,fontSize=17.sp,maxLines=3,overflow=TextOverflow.Ellipsis)
            }
            "short" -> Row(Modifier.height(IntrinsicSize.Min),horizontalArrangement=Arrangement.spacedBy(11.dp)){
                Spacer(Modifier.fillMaxHeight().width(3.dp).background(Signal))
                Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(7.dp)) {
                    VideoBadge(story)
                    Text(title,fontWeight=FontWeight.Bold,fontSize=17.sp)
                    if(brief.isNotBlank()) Text(brief,color=Muted,fontSize=15.sp,maxLines=3,overflow=TextOverflow.Ellipsis)
                }
                if(picture!=null) Image(picture,null,Modifier.size(76.dp).clip(RoundedCornerShape(8.dp)),contentScale=ContentScale.Crop)
            }
            else -> Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(14.dp)){
                Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(5.dp)){
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        VideoBadge(story)
                        Text(topics[story.str("topic")].orEmpty(), fontWeight = FontWeight.Bold, color = Signal,
                            fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Text(title,color=Ink,fontWeight=FontWeight.SemiBold,fontSize=18.sp,lineHeight=24.sp,maxLines=4,overflow=TextOverflow.Ellipsis)
                    if((picture==null || story.str("format")=="medium") && brief.isNotBlank())
                        Text(brief,color=Muted,fontSize=15.sp,lineHeight=20.sp,maxLines=2,overflow=TextOverflow.Ellipsis)
                }
                if(picture!=null) Image(picture,null,Modifier.width(112.dp).aspectRatio(1.23f).clip(RoundedCornerShape(10.dp)),contentScale=ContentScale.Crop)
            }
        }
    }
    Origin(vm,story)
    HorizontalDivider(Modifier.padding(top=14.dp),color=Hairline)
}
