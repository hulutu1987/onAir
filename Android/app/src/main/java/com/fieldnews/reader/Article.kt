package com.fieldnews.reader

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.ManageSearch
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.mlkit.nl.translate.TranslateLanguage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import java.util.Locale

private val areas = mapOf(
    "全球" to "Global", "非洲" to "Africa", "亚洲" to "Asia", "欧洲" to "Europe",
    "中东" to "Middle East", "北美洲" to "North America", "南美洲" to "South America",
    "大洋洲" to "Oceania", "本地" to "Local"
)
internal fun openWeb(context: Context, vm: NewsVM, url: String) {
    runCatching {
        val uri = Uri.parse(url)
        require(uri.scheme in setOf("http", "https") && !uri.host.isNullOrBlank() && uri.userInfo == null)
        context.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
    }.onFailure { vm.message("This link could not be opened.") }
}

@Composable
internal fun SharedStory(vm: NewsVM, id: String, back: () -> Unit, live: (String) -> Unit, verify: () -> Unit) {
    val context = LocalContext.current
    val found = vm.story(id) != null
    val wire = !found && vm.wire?.any { it.id == id && it.publishedAt > vm.clock.minusSeconds(86_400) } == true
    when {
        !vm.publicEdition -> {
            Column(Modifier.padding(22.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                TextButton(onClick = back) { Text("Back") }
                Text("This story is on the public edition of onAir.", color = Ink)
                StoryLinks.web(id)?.let { url ->
                    Button(onClick = { openWeb(context, vm, url) }) { Text("Read in browser") }
                }
            }
        }
        wire -> LaunchedEffect(id) { live(id) }
        !found && vm.refreshing && !vm.connected -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator()
        }
        else -> Article(vm, id, back, shared = true, verify = verify)
    }
}

@Composable
fun Article(vm: NewsVM, id: String, back: () -> Unit, shared: Boolean = false, verify: () -> Unit) {
    key(id, vm.storageKey) {
        val context = LocalContext.current
        var retained by remember { mutableStateOf(vm.story(id)) }
        var bulletin by remember { mutableStateOf<WireItem?>(null) }
        var waiting by remember { mutableStateOf(false) }
        var issue by remember { mutableStateOf("") }
        var unavailable by remember { mutableStateOf(false) }
        var retry by remember { mutableIntStateOf(0) }
        LaunchedEffect(id, vm.online, retry, vm.detailVersion) {
            if(vm.online && vm.news.any { it.str("id")==id }) unavailable=false
            if ((vm.story(id) == null || vm.online && vm.news.none { it.str("id") == id }) &&
                id.matches(Regex("""(?:feed|post|share|link)-[\w-]+"""))) {
                waiting = true
                bulletin = null
                try {
                    val fetched = vm.request("stories/$id").readerStory()
                    if (fetched != null && fetched.str("id") == id) {
                        unavailable = false
                        retained = fetched
                        vm.updateStory(fetched)
                    } else throw ServiceError(404, "Story unavailable")
                } catch (e: CancellationException) { throw e }
                catch (e: ServiceError) {
                    if (e.code == 404 || e.code == 410) {
                        vm.story(id)?.takeIf { vm.saved(it) }?.let { vm.toggleSave(it) }
                        retained = null
                        unavailable = true
                        if (shared && vm.community && wireAlertID.matches(id) && e.code == 404) {
                            try {
                                bulletin = vm.request("wire/$id").sharedWire(id, vm.clock)?.takeUnless { it.hiddenBy(vm.hiddenMedia) }
                            } catch (cancel: CancellationException) { throw cancel }
                            catch (_: Exception) { /* Keep the original error and offer web access. */ }
                        }
                    }
                    issue = e.message ?: "Story unavailable"
                }
                catch (e: Exception) { issue = e.message ?: "Story unavailable" }
                finally { waiting = false }
            }
        }
        val item = if (unavailable) null else vm.story(id) ?: retained
        val update = bulletin
        if (item == null && update != null) {
            SharedBulletin(vm, update, back)
        } else if (item == null) {
            Column(Modifier.fillMaxSize().padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                TextButton(onClick = back, modifier = Modifier.align(Alignment.Start)) { Text("Back") }
                Spacer(Modifier.height(52.dp))
                if (waiting) CircularProgressIndicator() else {
                    Text(issue.ifBlank { "Story unavailable" }, color = Muted)
                    TextButton(onClick = { retry++ }) { Text("Try again") }
                    if (shared) StoryLinks.web(id)?.let { page ->
                        OutlinedButton(onClick = { openWeb(context, vm, page) }) { Text("Read in browser") }
                    }
                }
            }
        } else {
            LaunchedEffect(item) { retained = item }
            StoryPage(vm, item, back, verify)
        }
    }
}

private enum class StoryAction { Report, Remove, Block, Repost, True, False }

@Composable
private fun StoryPage(vm: NewsVM, story: JSONObject, back: () -> Unit, verify: () -> Unit) {
    val id = story.str("id")
    val author = story.optJSONObject("author")
    val forwarder = story.optJSONObject("forwardedBy")
    val contributor = story.optJSONObject("submittedBy")
    val owner = forwarder ?: author
    val user = vm.me.str("id")
    var menu by remember { mutableStateOf(false) }
    var share by remember { mutableStateOf(false) }
    var download by remember { mutableStateOf(false) }
    var report by remember(story) { mutableStateOf<DownloadReport?>(null) }
    var translate by remember { mutableStateOf(false) }
    var reason by rememberSaveable { mutableStateOf("") }
    var person by remember { mutableStateOf<JSONObject?>(null) }
    var action by remember { mutableStateOf<StoryAction?>(null) }
    var busy by remember { mutableStateOf(false) }
    val canJudge = vm.canEvaluate(story)
    var showBallot by rememberSaveable(id, user) { mutableStateOf(false) }
    LaunchedEffect(canJudge, id, user) {
        if (!canJudge) showBallot = false
        else if (vm.claimJudgment(story)) showBallot = true
    }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val marks = rememberStoryHighlights(vm, story)
    val people = listOfNotNull(author, contributor, forwarder).distinctBy { it.str("id") }.filter { it.str("id") != user }
    Column(Modifier.fillMaxSize().background(Color.White)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Ink) }
            Text("Story", fontWeight = FontWeight.Bold, color = Ink, fontSize = 18.sp, modifier = Modifier.weight(1f))
            HighlightsButton(marks)
            if (report != null) IconButton(onClick = { download = true },
                modifier = Modifier.testTag("article.download")) {
                Icon(Icons.Outlined.Download, "Download story", tint = Ink)
            }
            if (vm.pref("showShareTools")) {
                IconButton(onClick = { share = true }, modifier = Modifier.testTag("article.share")) {
                    Icon(Icons.Outlined.Share, "Share story", tint = Signal)
                }
            }
            IconButton(onClick = { vm.toggleSave(story) }) {
                val saved = vm.saved(story)
                Icon(if (saved) Icons.Outlined.Bookmark else Icons.Outlined.BookmarkBorder,
                    if (saved) "Remove bookmark" else "Save story", tint = if (saved) Signal else Ink)
            }
            Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreHoriz, "More actions", tint = Ink) }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text("Translate story") }, onClick = { menu = false; translate = true })
                    if (BuildConfig.PUBLIC_EDITION) DropdownMenuItem(text = { Text("Report a copyright issue") }, onClick = {
                        menu = false
                        openWeb(context, vm, "$publicSite/copyright")
                    })
                    if (!vm.readOnly) for (p in people) {
                        DropdownMenuItem(text = { Text("Block " + p.str("name"), color = Signal) }, onClick = {
                            menu = false; person = p; action = StoryAction.Block
                        })
                    }
                    if (!vm.readOnly && owner?.str("id") == user) {
                        DropdownMenuItem(text = { Text("Delete post", color = Signal) }, onClick = {
                            menu = false; action = StoryAction.Remove
                        })
                    } else if (!vm.readOnly) {
                        DropdownMenuItem(text = { Text("Report content or copyright", color = Signal) }, onClick = {
                            menu = false; action = StoryAction.Report
                        })
                    }
                }
            }
        }
        if (busy) LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = Signal)
        Column(
            Modifier.align(Alignment.CenterHorizontally).widthIn(max = 742.dp).fillMaxWidth().imePadding()
                .verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)
        ) {
            ArticleReading(vm, story, marks, translate, { report = it }) { translate = it }
            val signals = story.optJSONObject("ranking")
            if (signals != null && vm.top.any { it.str("id") == id }) {
                RankReason(story, signals)
            }
            SourceInfo(vm, story)
            if (canJudge) {
                OutlinedButton(onClick = { showBallot = true }, enabled = !busy,
                    modifier = Modifier.fillMaxWidth().testTag("judgment.open")) {
                    Text(if (story.needsJudgment()) "Check this story’s accuracy" else "View or change your vote")
                }
            }
            val related = story.visibleSources()
            if (related.isNotEmpty()) {
                Text("Related sources", color = Ink, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                for (item in related) {
                    HorizontalDivider()
                    Row(Modifier.fillMaxWidth().clickable { openWeb(context, vm, item.str("url")) },
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                            Text(item.str("source"), fontWeight = FontWeight.Bold, color = Signal, fontSize = 13.sp)
                            if (item.str("publishedAt").isNotBlank()) SmallNote(stamp(item.str("publishedAt"), true))
                            Text(item.str("title"), color = Ink)
                        }
                        Icon(Icons.Outlined.NorthEast, "Open source", tint = Muted, modifier = Modifier.size(19.dp))
                    }
                }
            }
            if (vm.readOnly) {
                Row(Modifier.testTag("article.readOnly"), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Outlined.Lock, null, Modifier.size(17.dp), tint = Muted)
                    SmallNote("Connect to your news service to comment or repost.")
                }
            } else if (author?.str("id") != user) {
                val already = story.optBoolean("hasReposted") || forwarder?.str("id") == user
                OutlinedButton(
                    onClick = { if (vm.verified) action = StoryAction.Repost else verify() },
                    enabled = !busy && !already, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                    shape = RoundedCornerShape(13.dp)
                ) {
                    Icon(if (already) Icons.Outlined.Check else Icons.Outlined.Repeat, null)
                    Spacer(Modifier.width(7.dp))
                    Text(if (already) "Reposted" else "Repost to Interests")
                }
            }
            if (!vm.readOnly && vm.pref("showComments")) {
                HorizontalDivider()
                ArticleComments(vm, id, story.canonical())
            }
            RatingPanel(vm, story)
        }
    }
    if (share) ArticleShare(vm, story, report) { share = false }
    if (download) report?.let { content ->
        AlertDialog(onDismissRequest = { download = false }, containerColor = Color.White,
            title = { Text("Download story", color = Ink, fontWeight = FontWeight.Bold) },
            text = { DownloadActions(vm, content) },
            confirmButton = { TextButton(onClick = { download = false }) { Text("Done", color = Signal) } })
    }
    if (showBallot && canJudge && !share && !menu && action == null && !translate) {
        OriginalJudgment(vm, story, dismiss = { showBallot = false }) {
            showBallot = false
            action = it
        }
    }
    action?.takeIf { it !in listOf(StoryAction.True, StoryAction.False) || canJudge }?.let { choice ->
        val (title, confirmation, description) = when (choice) {
            StoryAction.Report -> Triple("Report this story", "Submit", "We’ll hide this story for you and send the report to a reviewer.")
            StoryAction.Remove -> Triple("Delete this post?", "Delete", "The post and its points will be removed.")
            StoryAction.Block -> Triple("Block " + person?.str("name") + "?", "Block", "Their posts and reposts will be hidden.")
            StoryAction.Repost -> Triple("Repost to Interests?", "Confirm repost", "Your name and photo appear with the source. An eligible first share earns 5 points, up to 10 shares per UTC day.")
            else -> Triple("Submit a local supervisor judgment?", if (choice == StoryAction.True) "Confirm True" else "Confirm False",
                "Confirm that you checked the source. This replaces your regular vote and carries 3× weight.")
        }
        AlertDialog(onDismissRequest = { action = null }, title = { Text(title) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(description)
                    if (choice == StoryAction.Report) {
                        OutlinedTextField(reason, { if (it.length <= 500) reason = it },
                            label = { Text("Describe the issue") }, maxLines = 4)
                    }
                }
            },
            dismissButton = { TextButton(onClick = { action = null }) { Text("Cancel") } },
            confirmButton = {
                TextButton(enabled = !busy && (choice != StoryAction.Report || reason.isNotBlank()), onClick = {
                    action = null
                    if (choice == StoryAction.Repost && !vm.allowContribution()) return@TextButton
                    busy = true
                    scope.launch {
                        try {
                            val path = "stories/$id"
                            when (choice) {
                                StoryAction.Report -> vm.request("$path/report", "POST", JSONObject().put("reason", reason.trim()))
                                StoryAction.Block -> vm.request("users/" + person!!.str("id") + "/block", "POST", JSONObject())
                                StoryAction.Remove -> vm.request(path, "DELETE")
                                StoryAction.Repost -> {
                                    val repost = vm.request("$path/repost", "POST", JSONObject())
                                    vm.updateStory(repost)
                                    vm.message("Reposted to Interests")
                                }
                                else -> {
                                    if (!vm.canEvaluate(story) || story.optJSONObject("oversight")?.optBoolean("eligible") != true)
                                        throw ServiceError(403, "This post is unavailable for local review.")
                                    val vote = if (choice == StoryAction.True) "yes" else "no"
                                    vm.updateStory(vm.request("$path/verdict", "POST", JSONObject().put("vote", vote)))
                                }
                            }
                            val hide = choice in listOf(StoryAction.Block, StoryAction.Remove, StoryAction.Report)
                            if (hide && vm.saved(story)) vm.toggleSave(story)
                            vm.refresh()
                            if (hide) back()
                        } catch (e: CancellationException) { throw e }
                        catch (e: Exception) { vm.message(e.message ?: "Please try again.") }
                        finally { busy = false }
                    }
                }) { Text(confirmation, color = if (choice == StoryAction.False) Ocean else Signal) }
            })
    }
}

@Composable
internal fun SmallNote(text: String) {
    Text(text, fontSize = 13.sp, lineHeight = 18.sp, color = Muted)
}

@Composable
private fun RankReason(story: JSONObject, signals: JSONObject) {
    var open by rememberSaveable { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
        Row(Modifier.fillMaxWidth().clickable { open = !open }.padding(vertical = 8.dp).testTag("story.ranking"),
            verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.BarChart, null, tint = Signal)
            Spacer(Modifier.width(6.dp))
            Text("Why this story?", Modifier.weight(1f), color = Ink, fontWeight = FontWeight.SemiBold)
            Icon(if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, null, tint = Signal)
        }
        if (open) {
            SmallNote("Published " + stamp(story.str("publishedAt"), true))
            val count = signals.optInt("recentSources")
            if (count > 1) SmallNote("Related coverage from at least $count publishers within 30 minutes of this report.")
            val markets = story.searchMarkets()
            if (markets > 0) SmallNote("This story matches trending searches in " +
                if (markets == 1) "1 market." else "$markets markets.")
            if (signals.optBoolean("networkMomentum")) SmallNote("More early interactions than other recent posts from this account.")
            if (signals.optBoolean("readerInterest")) SmallNote("Several verified readers engaged in the last 30 minutes.")
            SmallNote("We balance recent reporting across publishers, topics and regions. Popularity does not verify a claim.")
        }
    }
}

@Composable
private fun SourceInfo(vm: NewsVM, story: JSONObject) {
    val review = story.optJSONObject("review")
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().background(Paper, RoundedCornerShape(16.dp)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        story.correction()?.let { note ->
            Text("Editorial correction",
                color = Signal, fontSize = 17.sp, fontWeight = FontWeight.Bold)
            SelectionContainer { Text(note.str("note")) }
            Text("View evidence ↗", Modifier.clickable { openWeb(context, vm, note.str("sourceURL")) },
                color = Signal, fontWeight = FontWeight.SemiBold)
            SmallNote(stamp(note.str("date"), true))
            HorizontalDivider()
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.AutoMirrored.Outlined.ManageSearch, null, tint = Ink)
            Spacer(Modifier.width(5.dp))
            Text(when (review?.str("sourceStatus")) {
                "matched" -> "Source matches publisher"
                "account" -> if (story.optJSONObject("author") != null) "Verified creator account" else "Source account matched"
                else -> "Source not confirmed"
            }, modifier = Modifier.testTag("source.status"), color = Ink, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        }
    }
}

@Composable
private fun OriginalJudgment(vm: NewsVM, story: JSONObject, dismiss: () -> Unit, act: (StoryAction) -> Unit) {
    if (!vm.canEvaluate(story)) return
    val oversight = story.optJSONObject("oversight")
    val yes = story.optInt("yes")
    val no = story.optInt("no")
    val red = oversight?.optInt("weightedYes", yes) ?: yes
    val blue = oversight?.optInt("weightedNo", no) ?: no
    val total = red + blue
    val busy = vm.voting[story.canonical()] == true
    AlertDialog(
        onDismissRequest = dismiss,
        containerColor = Color.White,
        title = { Text("Is this report accurate?", fontWeight = FontWeight.Bold, fontSize = 20.sp) },
        confirmButton = { TextButton(onClick = dismiss, modifier = Modifier.testTag("judgment.dismiss")) {
            Text(if (story.needsJudgment()) "Not now" else "Done")
        } },
        text = {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).testTag("judgment"),
                verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(story.str("title"), color = Ink, fontWeight = FontWeight.SemiBold, maxLines = 3,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                SmallNote(if (oversight?.str("myVerdict").isNullOrBlank())
                    "Reader opinions only. Check the source before voting."
                    else "Switching to the opposite reader vote removes your supervisor judgment.")
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (choice in listOf("yes", "no")) {
                        val tint = if (choice == "yes") Signal else Ocean
                        val checked = story.str("vote") == choice
                        Button(onClick = { vm.vote(story, choice); dismiss() }, enabled = !busy,
                            modifier = Modifier.weight(1f).heightIn(min = 46.dp).testTag("vote.$choice." + story.str("id")),
                            contentPadding = PaddingValues(6.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = if (checked) tint else tint.copy(alpha = .09f),
                                contentColor = if (checked) Color.White else tint)) {
                            Text((if (checked) "✓ " else "") + (if (choice == "yes") "True  $yes" else "False  $no"),
                                fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                if (total > 0) Row(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(4.dp)),
                    horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    if (red > 0) Spacer(Modifier.weight(red.toFloat()).fillMaxHeight().background(Signal))
                    if (blue > 0) Spacer(Modifier.weight(blue.toFloat()).fillMaxHeight().background(Ocean))
                }
                if (total != yes + no) SmallNote("Weighted result · $red True / $blue False")
                if (oversight != null && (oversight.optBoolean("eligible") || oversight.optInt("yes") + oversight.optInt("no") > 0)) {
                    HorizontalDivider()
                    val code = oversight.str("country")
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.VerifiedUser, null, tint = Ink, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(5.dp))
                        Text("Supervisors", Modifier.weight(1f), fontWeight = FontWeight.SemiBold, color = Ink)
                        if (code.isNotBlank()) SmallNote(countryLabel(code))
                    }
                    val y = oversight.optInt("yes")
                    val n = oversight.optInt("no")
                    if (y + n == 0) {
                        SmallNote(if (code.isBlank()) "No single country identified. Local review unavailable." else "No local judgments yet.")
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("True $y", color = Signal, fontWeight = FontWeight.Bold)
                            Text("False $n", color = Ocean, fontWeight = FontWeight.Bold)
                            Spacer(Modifier.weight(1f))
                            SmallNote("3× weight")
                        }
                    }
                    if (oversight.optBoolean("corrected")) SmallNote("Recounted after invalid reviews were removed.")
                    if (oversight.optBoolean("eligible") && vm.online) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            for (yes in listOf(true, false)) {
                                val value = if (yes) "yes" else "no"
                                val checked = oversight.str("myVerdict") == value
                                OutlinedButton(onClick = { act(if (yes) StoryAction.True else StoryAction.False) }, enabled = !busy,
                                    modifier = Modifier.weight(1f).testTag("review.$value"), contentPadding = PaddingValues(6.dp)) {
                                    Text((if (checked) "✓ " else "") + (if (yes) "Rate True" else "Rate False"), color = if (yes) Signal else Ocean)
                                }
                            }
                        }
                    }
                }
            }
        }
    )
}

private data class Excerpt(val credit: String, val text: String)

@Composable
private fun ArticleReading(vm: NewsVM, story: JSONObject, marks: StoryHighlights, picker: Boolean,
                           export: (DownloadReport?) -> Unit, show: (Boolean) -> Unit) {
    val context = LocalContext.current
    val format = story.str("format")
    val title = story.str("title")
    val directory = remember(context) { PublisherReader.directory(context) }
    // Local and hosted collectors use identical publisher IDs and review fields.
    // Permalink routing must not decide whether a verified article can be read.
    val publisher = remember(story, directory, vm.hiddenMedia) {
        PublisherArticle.from(story, directory, hidden = vm.hiddenMedia)
    }
    var attempt by remember(publisher) { mutableIntStateOf(0) }
    var page by remember(publisher, attempt) {
        mutableStateOf<ArticleRead?>(publisher?.let {
            it.supplied?.let { text -> ArticleRead.Ready(text) } ?: ArticleRead.Loading
        })
    }
    LaunchedEffect(publisher, attempt) {
        if (publisher != null && page == ArticleRead.Loading) page = PublisherReader.read(context, publisher)
    }
    val ready = page as? ArticleRead.Ready
    val article = ready?.article
    val alternate = ready?.alternate
    val lead = remember(story, ready) {
        story.displayBrief().takeUnless {
            alternate != null || it == title || format.isNotBlank() || article?.repeatsLead(it) == true
        }.orEmpty()
    }
    val report = remember(story, page, publisher, lead) { story.downloadReport(page, publisher, lead) }
    SideEffect { export(report) }
    val body = story.str("body")
    val excerpts = remember(body, format, alternate) {
        if (format.isNotBlank() || body.isBlank()) emptyList() else body.split("\n\n").map {
            Excerpt(it.substringBefore('\n', ""), it.substringAfter('\n'))
        }.filterNot { alternate != null && it.credit.substringBefore(" · ") == alternate.source }
    }
    val mainParts = remember(title, lead, body, format, ready) {
        val paragraphs = if (alternate == null) article?.paragraphs.orEmpty() else emptyList()
        (listOf(title, lead, if (format.isNotEmpty()) body else "") + paragraphs)
            .filter { it.isNotBlank() }.distinct()
    }
    val reportParts = remember(ready) {
        if (alternate == null) emptyList() else listOf(alternate.title) + article?.paragraphs.orEmpty()
    }
    val device = LocalConfiguration.current.locales[0]?.language ?: Locale.getDefault().language
    val id = story.str("id")
    val automatic = vm.pref("autoTranslate")
    val englishEdition = story.optInt("englishRank") in 1..10
    var target by rememberSaveable(id, device, automatic) { mutableStateOf(device) }
    var request by rememberSaveable(id, device, automatic) { mutableIntStateOf(0) }
    var original by rememberSaveable(id, device, automatic) { mutableStateOf(false) }
    val language = Locale.forLanguageTag(target).getDisplayLanguage(Locale.ENGLISH)
    // A previous article or language cannot paint this one while a new model is preparing.
    val reading = remember(id, mainParts, reportParts, excerpts, englishEdition, target, request, automatic) {
        mutableStateOf(StoryTranslation(loading = automatic || request > 0))
    }
    val result = reading.value
    val active = result.text.isNotEmpty() && !original
    fun translated(text: String): String = result.display(text, original)
    fun languageFor(text: String) = if (active && !result.text[text].isNullOrBlank()) target else ""

    LaunchedEffect(reading) {
        if (!automatic && request == 0) return@LaunchedEffect
        try {
            translateStory(mainParts, excerpts.map { it.text }, target, englishEdition, reportParts) {
                reading.value = it
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            reading.value = reading.value.copy(loading = false, preparing = false, retry = true)
        }
    }
    Column {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Translate, null, tint = Muted, modifier = Modifier.size(19.dp))
            Spacer(Modifier.width(7.dp))
            Text(when {
                original -> "Original"
                result.preparing -> "Preparing $language translation…"
                result.loading -> "Translating to $language…"
                active -> "AI translation · $language"
                else -> "Original"
            }, Modifier.weight(1f), fontSize = 14.sp, color = Muted)
            if (result.loading) CircularProgressIndicator(Modifier.size(17.dp), strokeWidth = 2.dp)
            if (!result.loading || result.text.isNotEmpty()) TextButton(
                onClick = {
                    if (result.text.isNotEmpty()) original = !original else show(true)
                }, modifier = Modifier.testTag("article.language"),
                contentPadding = PaddingValues(horizontal = 4.dp)
            ) {
                Text(when {
                    active -> "Show original"
                    result.text.isNotEmpty() -> "Show translation"
                    else -> "Translate…"
                }, color = Signal, fontWeight = FontWeight.SemiBold)
            }
        }
        if (active) SmallNote("Machine translation may miss names or details. Check the original before sharing.")
        if (!result.loading && !original) {
            when {
                result.retry -> {
                    SmallNote(if (active) "Some sections could not be translated."
                        else "Could not finish the translation. Check your connection and try again.")
                    TextButton(onClick = { request++ }, modifier = Modifier.testTag("article.translation.retry")) {
                        Text("Retry translation", color = Signal)
                    }
                }
                result.unsupported -> SmallNote(if (active) "Some languages could not be identified or translated."
                    else "This language pair could not be identified or translated. The original is shown.")
                !active && request > 0 -> SmallNote("Original shown. Choose another language to translate.")
            }
        }
    }
    if (picker) {
        val languages = remember { TranslateLanguage.getAllLanguages().sortedBy { Locale.forLanguageTag(it).getDisplayLanguage(Locale.ENGLISH) } }
        AlertDialog(onDismissRequest = { show(false) }, title = { Text("Translate story") },
            text = {
                Column {
                    SmallNote("Translation runs on this device. Choosing a language may download language files.")
                    Column(Modifier.heightIn(max = 400.dp).verticalScroll(rememberScrollState())) {
                        for (code in languages) {
                            val label = Locale.forLanguageTag(code).getDisplayLanguage(Locale.ENGLISH)
                            Text(if (target == code) "✓  $label" else label,
                                Modifier.fillMaxWidth().clickable {
                                    target = code; request++; original = false; show(false)
                                }.padding(vertical = 13.dp), color = if (target == code) Signal else Ink)
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { show(false) }) { Text("Cancel") } })
    }
    val region = story.str("region")
    val topic = topics[story.str("topic")] ?: story.str("topic")
    val description = when (format) {
        "long" -> "Feature"
        "medium" -> "Report"
        "short" -> "Brief"
        else -> areas[region] ?: region
    }
    val photos = story.optJSONArray("pictures").objects().distinctBy { it.str("url") }
    val picture = if (format == "long" || format.isBlank()) remote(vm, story.coverPath()) else null
    val immersive = format == "long" && picture != null
    if (immersive) {
        Box(Modifier.fillMaxWidth().heightIn(min = 336.dp).clip(RoundedCornerShape(12.dp))
            .background(Ink), contentAlignment = Alignment.BottomStart) {
            Image(picture, null, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
            Box(Modifier.matchParentSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xEA000000)))))
            Column(Modifier.padding(22.dp).padding(top = 88.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("$topic  /  Feature", color = Color.White, fontWeight = FontWeight.SemiBold)
                SelectionContainer {
                    Text(translated(title), fontSize = 32.sp, lineHeight = 38.sp, fontFamily = FontFamily.Serif, fontWeight = FontWeight.Bold, color = Color.White)
                }
            }
        }
        photos.firstOrNull()?.str("caption")?.takeIf { it.isNotBlank() }?.let { SmallNote(it) }
    } else {
        if (format == "medium") photos.firstOrNull()?.let { ArticlePhoto(vm, it) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(topic, color = Signal, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Text("/", color = Muted, fontSize = 14.sp)
            Text(description, fontSize = 14.sp, color = Ink)
        }
        SelectionContainer {
            Text(translated(title), color = Ink, fontWeight = FontWeight.Bold, fontSize = 28.sp,
                lineHeight = 34.sp, fontFamily = if (format == "long") FontFamily.Serif else FontFamily.Default)
        }
    }
    val platform = story.str("platform")
    val social = platform.isNotBlank() && platform != "Sina"
    val author = story.optJSONObject("author")
    val forwarder = story.optJSONObject("forwardedBy")
    val contributor = story.optJSONObject("submittedBy")
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (author != null) Avatar(vm, author.str("avatarURL"), 24.dp)
            else if (social) Text("@", color = Signal, fontWeight = FontWeight.Bold)
            else Box(Modifier.size(7.dp).background(Signal, RoundedCornerShape(50)))
            Text(byline(story), color = Ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        }
        SmallNote("Published " + stamp(story.str("publishedAt"), true))
        if (contributor != null && contributor.str("id") != forwarder?.str("id")) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Avatar(vm, contributor.str("avatarURL"), 22.dp)
                Spacer(Modifier.width(5.dp))
                SmallNote("Summary by " + contributor.str("name"))
            }
        }
        if (forwarder != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Avatar(vm, forwarder.str("avatarURL"), 22.dp)
                Spacer(Modifier.width(5.dp))
                SmallNote("Reposted by " + forwarder.str("name"))
            }
            if (story.str("repostedAt").isNotBlank()) SmallNote(stamp(story.str("repostedAt"), true))
        }
        if (story.optBoolean("linkShared")) SmallNote("Contributor summary. Check the original post for the author, date and context.")
    }
    if (format.isBlank()) {
        if (picture != null) {
            Image(picture, null, Modifier.fillMaxWidth().aspectRatio(picture.width.toFloat() / picture.height)
                .clip(RoundedCornerShape(13.dp)), contentScale = ContentScale.Fit)
        }
        val credit = story.photoAttribution()
        val photoUrl = story.str("imageSourceURL")
        if (picture != null && credit.isNotBlank() && photoUrl.isNotBlank()) {
            Text("$credit  ↗", Modifier.clickable { openWeb(context, vm, photoUrl) }, color = Signal, fontSize = 13.sp)
        }
        StoryVideo(vm, story)
        if (lead.isNotBlank()) {
            val summaryBy = contributor?.str("name")?.takeIf { it.isNotBlank() }
            val credit = if (summaryBy == null) byline(story) else "Summary by $summaryBy · " + byline(story)
            QuoteText(marks, "lead", credit, story.str("url"), translated(lead), languageFor(lead),
                size = 19, leading = 28, medium = true)
        }
        if (publisher != null) {
            when (page) {
                ArticleRead.Loading -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                    SmallNote(if (publisher.alternatives.isEmpty()) "Loading the story from " + publisher.source + "…"
                        else "Looking for the full story…")
                }
                ArticleRead.Restricted ->
                    SmallNote("Continue reading on " + publisher.source + ". Access may require a subscription.")
                ArticleRead.Unavailable -> Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("The full article couldn’t load. Open the publisher’s page or retry.",
                        Modifier.weight(1f).testTag("article.unavailable"), color = Muted, fontSize = 14.sp)
                    TextButton(onClick = { attempt++ }, modifier = Modifier.testTag("article.retry")) {
                        Text("Try again", color = Signal)
                    }
                }
                else -> Unit
            }
            if (article != null) {
                HorizontalDivider()
                val reporter = alternate ?: publisher
                Text(if (alternate == null) "Full story" else "Full story from " + reporter.source,
                    color = Ink, fontWeight = FontWeight.Bold, fontSize = 20.sp,
                    modifier = Modifier.testTag("article.full"))
                if (alternate != null) {
                    SelectionContainer {
                        Text(translated(reporter.title), color = Ink, fontWeight = FontWeight.SemiBold,
                            fontSize = 19.sp, lineHeight = 26.sp, modifier = Modifier.testTag("article.report.title"))
                    }
                }
                val paragraphs = remember(article.paragraphs, result.text, original) {
                    article.paragraphs.joinToString("\n\n") { translated(it) }
                }
                val translatedBody = active && article.paragraphs.any { languageFor(it).isNotEmpty() }
                QuoteText(marks, "body", article.credit(reporter.source), reporter.url.toString(),
                    paragraphs, if (translatedBody) target else "")
                Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Text(article.credit(reporter.source), fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                        color = Ink, modifier = Modifier.testTag("article.report.credit"))
                    if (alternate != null) SmallNote("Published " + stamp(reporter.publishedAt, true))
                    if (article.licenseURL.isNotBlank()) Text(article.license + " ↗",
                        Modifier.testTag("article.license").clickable {
                            openPublisher(context, vm, article.licenseURL.toHttpUrl())
                        }, color = Signal, fontSize = 14.sp)
                }
            }
            if (alternate != null) {
                OriginalButton("Read original · " + alternate.source, "article.report.original") {
                    openPublisher(context, vm, alternate.url)
                }
                Text("Headline source · " + publisher.source + " ↗",
                    Modifier.testTag("article.original").clickable { openPublisher(context, vm, publisher.url) },
                    color = Signal, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            } else OriginalButton("Read original · " + publisher.source) { openPublisher(context, vm, publisher.url) }
            if ((page == ArticleRead.Restricted || page == ArticleRead.Unavailable) &&
                publisher.alternatives.isNotEmpty()) {
                SmallNote("Same event · Other publishers")
                publisher.alternatives.forEachIndexed { index, report ->
                    OriginalButton(report.source + " · " + report.title, "article.other.$index") {
                        openPublisher(context, vm, report.url)
                    }
                }
            }
        }
        val link = story.str("url")
        if (link.isNotBlank() && (publisher == null || social)) {
            val label = if (social) "Open post on " + platformName(platform) else "Read original · " + story.str("source")
            OriginalButton(label, if (publisher == null) "article.original" else "article.social") {
                openWeb(context, vm, link)
            }
        }
        if (excerpts.isNotEmpty()) {
            HorizontalDivider()
            Text("More coverage", color = Ink, fontWeight = FontWeight.Bold, fontSize = 20.sp)
            for ((index, part) in excerpts.withIndex()) {
                Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    if (part.credit.isNotBlank()) SmallNote(part.credit)
                    val source = part.credit.substringBefore(" · ")
                    val origin = story.visibleSources().firstOrNull { it.str("source") == source }
                    QuoteText(marks, "coverage.$index", part.credit.ifBlank { byline(story) },
                        origin?.str("url").orEmpty(), translated(part.text), languageFor(part.text),
                        size = 16, leading = 24)
                }
            }
        }
        SmallNote(if (article == null) "See the original for the full story and corrections. Rights belong to the original publishers."
            else "Check the publisher’s site for updates and corrections.")
    } else {
        StoryVideo(vm, story)
        if (format == "short") Box(Modifier.width(38.dp).height(3.dp).background(Signal)) else HorizontalDivider()
        QuoteText(marks, "creator", byline(story), story.str("url"), translated(body), languageFor(body),
            size = if (format == "short") 20 else 17, leading = if (format == "long") 29 else 26,
            serif = format == "long")
        for (photo in photos.drop(if (format == "medium" || immersive) 1 else 0)) ArticlePhoto(vm, photo)
    }
}

@Composable
private fun OriginalButton(label: String, tag: String = "article.original", open: () -> Unit) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Ink)
        .testTag(tag).clickable(onClick = open).padding(15.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Newspaper, null, tint = Color.White)
        Spacer(Modifier.width(9.dp))
        Text(label, color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        Icon(Icons.Outlined.NorthEast, "Open original", tint = Color.White)
    }
}

@Composable
private fun ArticlePhoto(vm: NewsVM, photo: JSONObject) {
    val image = remote(vm, photo.str("url")) ?: return
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Image(image, null, Modifier.fillMaxWidth().heightIn(min = 156.dp, max = 460.dp).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.Crop)
        if (photo.str("caption").isNotBlank()) SmallNote(photo.str("caption"))
    }
}
