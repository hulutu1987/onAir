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

@Composable fun Ranking(vm:NewsVM,back:()->Unit) {
    val media=vm.news.filter { !it.isSocial() && it.ownerId().isBlank() }
    val sources=media.flatMap {line->listOf(line.str("source"))+line.optJSONArray("related").objects().filter { it.str("platform") !in postPlatforms }.map{it.str("source")} }
        .filter {it.isNotBlank()}.distinct().sorted()
    val top=vm.top
    val info=vm.editionInfo
    val publishers=top.map { if(it.str("source") in listOf("BBC News","BBC Sport")) "BBC" else it.str("source") }.distinct()
    val recent=(info.homeSince ?: vm.updated)?.let {updated -> top.count {
        runCatching {Duration.between(Instant.parse(it.str("publishedAt")),updated).seconds in 0..1800}.getOrDefault(false)
    }}
    AccountForm("Sources & ranking",back) {
        AccountSection("Home language","Prioritize English reports. Turn this off for all languages. Interests always includes all languages.") {
            AccountSwitch("Prefer English",vm.pref("preferEnglish"),"edition.english") {vm.setPref("preferEnglish",it)}
        }
        AccountSection("Feed activity",info.description) {
            AccountValue("Edition",info.name)
            AccountValue("News service",vm.connection)
            info.synced?.let { AccountValue("Last synced",it.formatLocal("MMM d, HH:mm z")) }
            info.lastFetch?.let { AccountValue("Last successful fetch",it.formatLocal("MMM d, HH:mm z")) }
            info.status?.let { status ->
                status.instant("lastAttemptAt")?.let { AccountValue("Last check",it.formatLocal("MMM d, HH:mm z")) }
                if(!status.isNull("feedCount")) AccountValue("Publisher feeds with results",
                    status.str("feedCount") + if(status.isNull("feedTotal")) "" else " of "+status.str("feedTotal"))
                if(!status.isNull("sourceCount")) AccountValue("Sources included",status.str("sourceCount"))
                if(!status.isNull("storyCount")) AccountValue("Stories collected",status.str("storyCount"))
                if(!status.isNull("coverCount")) AccountValue("Source images",vm.news.filter { it.ownerId().isBlank() }.visibleCovers().size.toString())
            }
        }
        AccountSection("${info.header(top)} · Top 10"){
            info.homeSince?.let { AccountValue("Edition published", it.formatLocal("MMM d, HH:mm z")) }
            info.homeRefreshAfter?.let { AccountValue("Next edition no earlier than", it.formatLocal("MMM d, HH:mm z")) }
            if(recent!=null && top.isNotEmpty()){
                AccountValue("Publishers",publishers.size.toString())
                AccountDivider()
                AccountValue("Under 30 min at refresh","$recent of ${top.size}")
                AccountDivider()
            }
            val method = if (top.firstOrNull()?.trendRanked() == true)
                "We rank recent stories by how coverage grows across publishers and regions. When available, public search trends also count. Markets show where related searches are trending."
            else "Coverage by multiple outlets can help a recent event enter the list. We limit repeated publishers and mix topics and regions."
            listOf(method,
                "Source activity and verified reader engagement can give a small boost. Neither proves accuracy. Reposts keep the original publication date.",
                "The Top 10 stays in order for at least two hours. Corrections and removals can still take effect. For the latest reports, open 24h Live.").forEach {
                Text(it,Modifier.padding(vertical=8.dp),fontSize=16.sp,lineHeight=22.sp)
            }
        }
        AccountSection("Platforms","X and Truth Social counts include reports with a related original post. Open Related sources in a report to view the post. Creators write their own summaries for shared links.") {
            vm.networks.forEachIndexed {i,source ->
                val platform=source.str("platform")
                val count=vm.news.count {it.optJSONObject("forwardedBy")==null && it.matchesPlatform(platform)}
                val state=when {
                    !vm.connected -> if(count>0) "$count saved" else "Offline"
                    count>0 -> if(count==1) "1 item" else "$count items"
                    source.optBoolean("configured") -> "No recent posts"
                    else -> "Links & imports"
                }
                if(i>0) AccountDivider()
                AccountValue(platformName(platform),state)
            }
        }
        AccountSection("Attribution") {
            Text("Open the original for the full story and corrections. If another publisher covered the same event, the photo credit links to that publisher’s report.",Modifier.padding(vertical=12.dp))
        }
        val rows=info.status?.optJSONArray("sources").objects()
        if(rows.isNotEmpty()) AccountSection("Stories by source") {
            rows.forEachIndexed { index,row ->
                if(index>0) AccountDivider()
                AccountValue(row.str("name"),row.str("count"))
            }
        } else AccountSection("Publishers in this edition · ${sources.size}"){
            sources.forEachIndexed {index,name->
                if(index>0) AccountDivider()
                Text(name,Modifier.padding(vertical=12.dp))
            }
        }
    }
}
