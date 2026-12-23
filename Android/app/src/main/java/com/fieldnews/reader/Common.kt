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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import org.json.JSONObject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale

val Signal=Color(0xFFD92E28)
val Ocean=Color(0xFF1E61CC)
val Ink=Color(0xFF13161C)
val Muted=Color(0xFF64666D)
val Paper=Color(0xFFF7F7F7)
val Hairline=Color(0xFFE6E7E9)
val topics=linkedMapOf(
    "国际" to "World", "财经" to "Business", "科技" to "Tech", "社会" to "Society", "文化" to "Culture",
    "体育" to "Sports", "健康" to "Health", "环境" to "Climate", "科学" to "Science", "生活" to "Lifestyle",
    "政治" to "Politics", "金融" to "Finance", "游戏" to "Gaming", "加密币" to "Crypto",
    "娱乐" to "Entertainment", "动漫" to "Anime & Manga"
)
fun platformName(raw:String)=when(raw){
    "Sina" -> "Sina News"
    "RedNote" -> "RedNote (Xiaohongshu)"
    else -> raw
}
fun byline(story:JSONObject):String {
    story.optJSONObject("author")?.let {return it.str("name")}
    if(!story.isSocial()) return story.str("source")
    val origin=story.str("handle").ifEmpty {story.str("source")}
    val platform=story.str("platform")
    return if(platform==origin) origin else platformName(platform)+" · "+origin
}
fun Instant.formatLocal(pattern:String):String=DateTimeFormatter.ofPattern(pattern,Locale.US).withZone(ZoneId.systemDefault()).format(this)
fun stamp(iso:String,detailed:Boolean=false):String {
    val date=runCatching { Instant.parse(iso) }.getOrNull() ?:return "Date unavailable"
    if(detailed) return date.formatLocal("MMM d, yyyy · HH:mm z")
    val minutes=Duration.between(date,Instant.now()).toMinutes()
    return date.formatLocal("MMM d, yyyy · HH:mm")+when(minutes){
        0L -> "  ·  Just now"
        in 1..59 -> "  ·  ${minutes}m ago"
        in 60..1439 -> "  ·  ${minutes/60}h ago"
        else -> ""
    }
}
@Composable fun PageHead(title:String,actions:@Composable RowScope.()->Unit={}) {
    Row(Modifier.fillMaxWidth().heightIn(min=48.dp),verticalAlignment=Alignment.CenterVertically){
        Text(title,Modifier.weight(1f),color=MaterialTheme.colorScheme.onSurface,fontSize=29.sp,lineHeight=34.sp,fontWeight=FontWeight.ExtraBold,letterSpacing=(-0.85).sp)
        actions()
    }
}
// A recomposed row must never show the bitmap remembered for an earlier URL.
private data class Picture(val image: ImageBitmap? = null, val loading: Boolean = true)

@Composable private fun picture(vm: NewsVM, path: String?): Picture? {
    if (path.isNullOrBlank()) return null
    return key(vm.base, path, vm.readOnly) {
        produceState(Picture(), vm.online, vm.usingCloud, vm.syncedAt) {
            if (value.image == null) {
                suspend fun load() = try {
                    vm.bitmap(path)?.asImageBitmap()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                var loaded = load()
                if (loaded == null && vm.connected && CloudEdition.photoKey(path) != null) {
                    // One bounded retry when an edition reaches the device before its picture.
                    delay(1600)
                    loaded = load()
                }
                value = Picture(loaded, loading = false)
            }
        }.value
    }
}
@Composable internal fun remote(vm: NewsVM, path: String?): ImageBitmap? = picture(vm, path)?.image
@Composable fun Avatar(vm:NewsVM,path:String?,size:Dp) {
    val image=remote(vm,path)
    Box(Modifier.size(size).clip(CircleShape).background(Paper),contentAlignment=Alignment.Center){
        if(image!=null) Image(image,null,Modifier.fillMaxSize(),contentScale=ContentScale.Crop)
        else Icon(Icons.Filled.Person,null,Modifier.size(size*0.65f),tint=Muted)
    }
}
@Composable private fun StoryRank(rank: Int, story: JSONObject, overlay: Boolean) {
    val badge = if (overlay) Modifier.padding(10.dp) else Modifier
    Row(badge.clip(RoundedCornerShape(8.dp)).background(if (overlay) Ink.copy(alpha=.80f) else Paper),
        verticalAlignment=Alignment.CenterVertically) {
        Text(rank.toString().padStart(2,'0'), Modifier.background(Signal).padding(horizontal=10.dp,vertical=4.dp),
            color=Color.White,fontWeight=FontWeight.ExtraBold,fontSize=17.sp)
        Text(topics[story.str("topic")].orEmpty(), Modifier.padding(horizontal=10.dp),
            color=if (overlay) Color.White else Ink, fontWeight=FontWeight.SemiBold,fontSize=12.sp)
    }
}

@Composable private fun TrendLabel(label: String, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        Icon(Icons.AutoMirrored.Outlined.TrendingUp, null, Modifier.size(16.dp), tint = Signal)
        Text(label, color = Ink, fontWeight = FontWeight.SemiBold, fontSize = 12.sp,
            lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

internal fun homeRatio(width: Int, height: Int): Float =
    if (width > 0 && height > 0) (width.toFloat() / height).coerceIn(1.25f, 2.1f) else 16f / 9

@Composable internal fun HomeCover(vm: NewsVM, story: JSONObject, path: String?, rank: Int) {
    val asset = picture(vm, path)
    val image = asset?.image
    val signal = story.trendLabel()
    if (image == null && asset?.loading != true) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            StoryRank(rank, story, overlay = false)
            VideoBadge(story, Modifier.padding(start = 8.dp))
            Spacer(Modifier.weight(1f))
            if (signal != null) TrendLabel(signal, Modifier.padding(start = 8.dp))
        }
        return
    }
    // Keep the original framing, even when the publisher sends a portrait or panorama.
    val ratio = homeRatio(image?.width ?: 0, image?.height ?: 0)
    Box(Modifier.fillMaxWidth().aspectRatio(ratio).clip(RoundedCornerShape(13.dp)).background(Paper)) {
        if (image != null) {
            Image(image, null, Modifier.matchParentSize().testTag("cover.$rank"), contentScale = ContentScale.Fit)
        }
        StoryRank(rank, story, overlay = true)
        VideoBadge(story, Modifier.align(Alignment.TopEnd).padding(10.dp))
    }
    Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        if (signal != null) TrendLabel(signal, Modifier.padding(end = 10.dp))
        val credit = if (image != null) story.photoAttribution() else ""
        val context = LocalContext.current
        val link = story.str("imageSourceURL")
        val external = credit.isNotBlank() && link != story.str("url")
        val attribution = if (external) Modifier.testTag("cover.source.$rank")
            .clickable(onClickLabel = "Open photo source") { openWeb(context, vm, link) }
            .padding(vertical = 4.dp) else Modifier
        Text(if (external) "$credit  ↗" else credit, Modifier.weight(1f).then(attribution),
            textAlign = TextAlign.End, color = if (external) Ocean else Muted,
            fontSize = 12.sp, lineHeight = 16.sp, maxLines = if (external) 3 else 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable internal fun Cover(picture: ImageBitmap?, modifier: Modifier) {
    if (picture != null) {
        Image(picture, null, modifier.clip(RoundedCornerShape(13.dp)), contentScale = ContentScale.Crop)
    }
}
