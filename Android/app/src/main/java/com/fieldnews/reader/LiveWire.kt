package com.fieldnews.reader

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Check
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.ZoneId

@Composable
internal fun LiveWire(vm: NewsVM, target: String?, consumed: () -> Unit) {
    val scheme = if (isSystemInDarkTheme())
        darkColorScheme(primary = Color(0xFFFF928B), surface = Color(0xFF13171D), onSurface = Color(0xFFF1F4F8))
    else MaterialTheme.colorScheme
    MaterialTheme(colorScheme = scheme) {
        Surface(Modifier.fillMaxSize(), color = scheme.surface) { WireContent(vm, target, consumed) }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
private fun WireContent(vm: NewsVM, target: String?, consumed: () -> Unit) {
    val ink = MaterialTheme.colorScheme.onSurface
    val secondary = if (MaterialTheme.colorScheme.surface.luminance() < .45f) Color(0xFFBDC4CF) else Muted
    val now = vm.clock
    val zone = ZoneId.systemDefault()
    val today = now.atZone(zone).toLocalDate()
    val wire = vm.wire
    val fallback = if (wire == null) vm.news else emptyList()
    val all = remember(wire, fallback, now) { wireEdition(wire, fallback, now) }
    val selected = vm.liveTopics
    val entries = remember(all, selected) { all.matchingLiveTopics(selected) }
    var outside by rememberSaveable(vm.storageKey) { mutableStateOf<String?>(null) }
    val latest = entries.firstOrNull()
    val context = LocalContext.current
    var sharing by remember(vm.storageKey) { mutableStateOf<String?>(null) }
    var highlight by remember { mutableStateOf<String?>(null) }
    val allowSharing = vm.pref("showShareTools")
    LaunchedEffect(highlight) {
        if (highlight != null) {
            delay(7000)
            highlight = null
        }
    }
    val list = rememberLazyListState()
    val atTop by remember { derivedStateOf { !list.canScrollBackward } }
    val scope = rememberCoroutineScope()
    // Freeze insertions while reading. Never keep expired or withdrawn stories on screen.
    var reading by rememberSaveable(vm.storageKey, selected) { mutableStateOf<List<String>?>(null) }
    val visible = remember(entries, reading) { reading?.toHashSet()?.let { ids ->
        entries.filter { it.id in ids }.ifEmpty { entries }
    } ?: entries }
    val pending = entries.size - visible.size
    LaunchedEffect(atTop, vm.storageKey, selected) {
        if (atTop) reading = null
        else if (reading == null) reading = entries.map { it.id }
    }
    val byDay = remember(visible, zone) { visible.groupBy { it.publishedAt.atZone(zone).toLocalDate() } }
    val header = with(androidx.compose.ui.platform.LocalDensity.current) { 54.dp.roundToPx() }
    LaunchedEffect(target, all, selected, vm.refreshing) {
        if (target == null) return@LaunchedEffect
        // A direct link or notification for another topic opens by itself. Do not
        // change the reader's filter or let an unrelated update into its counts.
        outside = all.firstOrNull { it.id == target && it !in entries }?.id
        if (outside != null) {
            consumed()
            return@LaunchedEffect
        }
        reading = null
        val index = entries.indexOfFirst { it.id == target }
        if (target != "latest" && index < 0 && vm.refreshing) return@LaunchedEffect
        if (index < 0) {
            list.scrollToItem(0)
            if (target != "latest") vm.message("This update is no longer in 24h Live.")
        } else {
            val headers = entries.take(index + 1).map { it.publishedAt.atZone(zone).toLocalDate() }.distinct().size
            list.scrollToItem(index + headers, -header)
            highlight = target
            reading = entries.map { it.id }
        }
        consumed()
    }
    val info = vm.editionInfo
    var selectionChanges by remember(vm.storageKey) { mutableIntStateOf(0) }
    LaunchedEffect(selectionChanges, vm.storageKey) {
        if (selectionChanges > 0) {
            list.scrollToItem(0)
            // Keep multiple taps responsive, then check for new matching reports once.
            delay(450)
            if (!vm.refreshing) vm.refresh()
        }
    }
    val automatic = vm.pref("autoRefresh")
    val time = info.lastFetch?.let { " · " + it.formatLocal("HH:mm:ss") }.orEmpty()
    val status = when {
        vm.refreshing -> "Checking for updates…"
        !vm.connected -> "Offline$time"
        info.name == "Delayed" -> "Delayed$time"
        info.lastFetch == null -> "Last update unknown"
        else -> "Updated$time"
    }
    Column(Modifier.widthIn(max = 750.dp).fillMaxSize()) {
        Column(Modifier.padding(horizontal = 18.dp).padding(top = 6.dp)) {
            PageHead("24h Live") {
                Text("Auto-refresh", color = secondary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.width(8.dp))
                Switch(checked = automatic, onCheckedChange = { vm.setPref("autoRefresh", it) },
                    modifier = Modifier.testTag("wire.auto").semantics { contentDescription = "Auto-refresh" })
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (selected.isEmpty()) "English · Local time" else "${entries.size} of ${all.size} · Local time",
                    Modifier.weight(1f), fontSize = 12.sp, color = secondary)
                TextButton(onClick = vm::refresh, enabled = !vm.refreshing, contentPadding = PaddingValues(0.dp),
                    modifier = Modifier.testTag("wire.refresh")) {
                    Text(status, fontSize = 12.sp)
                    Spacer(Modifier.width(6.dp))
                    Icon(Icons.Outlined.Refresh, "Refresh news", Modifier.size(15.dp))
                }
            }
            LiveTopicPicker(selected) { choice ->
                val next = selected.togglingLiveTopic(choice)
                if (selected != next) {
                    highlight = null
                    reading = null
                    vm.setLiveTopics(next)
                    selectionChanges++
                }
            }
        }
        HorizontalDivider(color = ink)
        PullToRefreshBox(isRefreshing = vm.refreshing && atTop, onRefresh = vm::refresh,
            modifier = Modifier.fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize().testTag("wire"), state = list, contentPadding = PaddingValues(bottom = 24.dp)) {
                if (entries.isEmpty()) item {
                    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 70.dp).testTag("wire.empty"),
                        horizontalAlignment = Alignment.CenterHorizontally) {
                        if (vm.refreshing) Text("Loading updates…", color = secondary) else {
                            Text(if (selected.isEmpty()) "No updates in the last 24 hours" else "No updates for these topics",
                                color = ink, fontWeight = FontWeight.SemiBold,
                                textAlign = TextAlign.Center, fontSize = 16.sp)
                            Text(if (vm.connected) "Pull down to check for new English reports."
                                else "Reconnect to load the latest news.", Modifier.padding(vertical = 8.dp),
                                color = secondary, textAlign = TextAlign.Center)
                            OutlinedButton(onClick = vm::refresh) { Text("Refresh") }
                            if (selected.isNotEmpty()) TextButton(onClick = {
                                vm.setLiveTopics(emptySet())
                                selectionChanges++
                            }) { Text("Show all topics") }
                        }
                    }
                }
                byDay.forEach { (day, stories) ->
                    stickyHeader(key = if (day == byDay.keys.first()) "date:first" else "date:$day") {
                        val name = when (day) {
                            today -> "Today"
                            today.minusDays(1) -> "Yesterday"
                            else -> stories.first().publishedAt.formatLocal("EEEE")
                        }
                        Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 18.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(name, color = ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                            Text(stories.first().publishedAt.formatLocal("EEE, MMM d"), color = secondary, fontSize = 12.sp)
                            HorizontalDivider(Modifier.weight(1f), color = ink.copy(alpha = .2f))
                        }
                    }
                    items(stories, key = { "item:" + it.id }) { item ->
                        WireRow(item, item.id == latest?.id, item.id == stories.last().id,
                            item.id == highlight, if (allowSharing) ({ sharing = item.id }) else null) {
                            openWeb(context, vm, item.url)
                        }
                    }
                }
                if (entries.isNotEmpty()) item {
                    Text("End of the last 24 hours", Modifier.fillMaxWidth().padding(vertical = 22.dp),
                        color = secondary, textAlign = TextAlign.Center, fontSize = 13.sp)
                }
            }
            if (pending > 0) Button(onClick = {
                scope.launch { list.scrollToItem(0); reading = null }
            }, modifier = Modifier.align(Alignment.TopCenter).padding(top = 6.dp).testTag("wire.new"),
                shape = CircleShape) {
                Text(if (pending == 1) "↑ 1 new update" else "↑ $pending new updates")
            }
        }
    }
    outside?.let { id ->
        val event = all.firstOrNull { it.id == id }
        if (event == null) LaunchedEffect(id) { outside = null }
        else AlertDialog(onDismissRequest = { outside = null },
            title = { Text("24h Live · " + (topics[event.topic] ?: event.topic)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(event.title, fontWeight = FontWeight.Bold)
                    if (event.brief.isNotBlank() && event.brief != event.title) Text(event.brief)
                    Text(event.source + " · " + event.publishedAt.formatLocal("MMM d, HH:mm"), color = secondary)
                }
            },
            confirmButton = { TextButton(onClick = { openWeb(context, vm, event.url) }) { Text("Read original") } },
            dismissButton = { TextButton(onClick = { outside = null }) { Text("Close") } })
    }
    sharing?.let { id ->
        val item = entries.firstOrNull { it.id == id }
        if (item != null && allowSharing) ArticleShare(vm, item.json()) { sharing = null }
        else LaunchedEffect(id) { sharing = null }
    }
}

@Composable
private fun LiveTopicPicker(selected: Set<String>, toggle: (String?) -> Unit) {
    val initial = liveTopicOrder.indexOfFirst { it in selected }.coerceAtLeast(0)
    val scroll = rememberLazyListState(initialFirstVisibleItemIndex = initial)
    val scope = rememberCoroutineScope()
    val ink = MaterialTheme.colorScheme.onSurface
    val paper = MaterialTheme.colorScheme.surface
    val colors = FilterChipDefaults.filterChipColors(
        selectedContainerColor = ink, selectedLabelColor = paper, selectedLeadingIconColor = paper
    )
    Row(Modifier.fillMaxWidth().padding(bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(selected = selected.isEmpty(), onClick = {
            toggle(null)
            scope.launch { scroll.animateScrollToItem(0) }
        }, label = { Text("All") }, colors = colors, shape = CircleShape, modifier = Modifier.testTag("wire.topic.All"))
        LazyRow(Modifier.weight(1f).testTag("wire.topics"), state = scroll,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(liveTopicOrder, key = { it }) { topic ->
                val name = topics.getValue(topic)
                FilterChip(selected = topic in selected, onClick = { toggle(topic) },
                    label = { Text(name) }, colors = colors, shape = CircleShape,
                    leadingIcon = if (topic in selected) {
                        { Icon(Icons.Filled.Check, contentDescription = null, modifier = Modifier.size(14.dp)) }
                    } else null,
                    modifier = Modifier.testTag("wire.topic.$name"))
            }
        }
    }
}

@Composable
private fun WireRow(item: WireItem, newest: Boolean, end: Boolean, highlighted: Boolean,
    share: (() -> Unit)?, open: () -> Unit) {
    val surface = MaterialTheme.colorScheme.surface
    val dark = surface.luminance() < .45f
    val ink = MaterialTheme.colorScheme.onSurface
    val secondary = if (dark) Color(0xFFBDC4CF) else Muted
    val red = if (dark) Color(0xFFFF928B) else Color(0xFFBF211D)
    val featured = item.priority != WirePriority.Normal
    val breaking = item.priority == WirePriority.Breaking
    val accent = if (featured) red else if (newest) ink else secondary
    Row(Modifier.fillMaxWidth().testTag("wire.story." + item.id)
        .background(if (highlighted) red.copy(alpha = .09f) else Color.Transparent)
        .clickable(onClickLabel = if (item.voice != null) "Open original post" else "Open original article", onClick = open)
        .semantics { if (featured && !breaking) stateDescription = "Important update" }
        .padding(horizontal = 15.dp)) {
        Column(horizontalAlignment = Alignment.Start) {
            Text(item.publishedAt.formatLocal("HH:mm:ss"), color = accent, fontFamily = FontFamily.Monospace,
                fontWeight = if (newest) FontWeight.Bold else FontWeight.Medium, fontSize = 13.sp,
                lineHeight = 22.sp, modifier = Modifier.padding(top = 14.dp))
            if (share != null) IconButton(onClick = share, modifier = Modifier.testTag("wire.share." + item.id)) {
                Icon(Icons.Outlined.Share, "Share update", tint = secondary, modifier = Modifier.size(17.dp))
            }
        }
        Column(Modifier.weight(1f).drawBehind {
            val x = 12.dp.toPx()
            val y = 14.dp.toPx() + 11.sp.toPx()
            drawLine(if (dark) Color(0xFF424750) else Hairline, Offset(x, 0f), Offset(x, if (end) y else size.height), 1.dp.toPx())
            drawCircle(if (breaking || newest) accent.copy(alpha = .12f) else surface, 7.dp.toPx(), Offset(x, y))
            drawCircle(accent, if (newest || featured) 4.dp.toPx() else 3.dp.toPx(), Offset(x, y))
        }.padding(start = 25.dp, top = 14.dp, bottom = 15.dp)) {
            if (breaking) {
                Row(Modifier.testTag("wire.breaking").padding(bottom = 3.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.Bolt, null, Modifier.size(18.dp), tint = red)
                    Text("BREAKING", color = red, fontSize = 12.sp, letterSpacing = 1.sp,
                        fontWeight = FontWeight.ExtraBold)
                }
            }
            Text(item.title, color = if (featured) red else ink, fontSize = 16.sp, lineHeight = 22.sp,
                fontWeight = if (featured) FontWeight.Bold else FontWeight.SemiBold)
            if (item.brief.isNotBlank() && !item.brief.equals(item.title, ignoreCase = true)) {
                Text(item.brief, Modifier.padding(top = 4.dp), color = ink.copy(alpha = .78f), fontSize = 15.sp,
                    lineHeight = 21.sp)
            }
            val category = topics[item.topic] ?: item.topic.ifBlank { "World" }
            val byline = item.postByline ?: if (item.platform.isBlank() || item.platform == "Sina") item.source else
                listOf(platformName(item.platform), item.handle.ifBlank { item.source }).distinct().joinToString(" · ")
            val credit = "$byline  ·  $category"
            Text(credit, Modifier.padding(top = 6.dp), color = secondary, fontSize = 12.sp, lineHeight = 17.sp)
        }
    }
}

@Composable
internal fun SharedBulletin(vm: NewsVM, item: WireItem, back: () -> Unit) {
    val context = LocalContext.current
    var sharing by remember { mutableStateOf(false) }
    Column(Modifier.widthIn(max = 742.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = back) { Text("Back") }
            Spacer(Modifier.weight(1f))
            if (vm.pref("showShareTools")) IconButton(onClick = { sharing = true }) {
                Icon(Icons.Outlined.Share, "Share update", tint = Signal)
            }
        }
        Text("onAir  ·  Shared update", color = Signal, fontWeight = FontWeight.Bold)
        Text(item.title, fontSize = 26.sp, lineHeight = 32.sp, color = Ink, fontWeight = FontWeight.Bold)
        Text((item.postByline ?: item.source) + "  ·  " + stamp(item.publishedAt.toString(), true), color = Muted, fontSize = 14.sp)
        if (item.brief.isNotBlank()) Text(item.brief, fontSize = 18.sp, lineHeight = 26.sp, color = Ink)
        Button(onClick = { openWeb(context, vm, item.url) }) { Text(if (item.voice == null) "Read the original" else "Open original post") }
    }
    if (sharing) ArticleShare(vm, item.json()) { sharing = false }
}
