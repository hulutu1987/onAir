package com.fieldnews.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

private val accountBackground = Color(0xfff2f2f7)
private val accountLine = Color(0xffe3e3e7)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Profile(vm: NewsVM, go: (String) -> Unit) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    val me = vm.me
    var panel by rememberSaveable { mutableStateOf("") }
    var deleting by remember { mutableStateOf(false) }
    val readerId = me.str("id")
    val ownPosts = if (readerId.isBlank()) 0 else vm.news.count { it.ownerId() == readerId }
    val supervisor = me.optJSONObject("supervisor")?.str("status")?.replaceFirstChar { it.uppercase() }
    PullToRefreshBox(isRefreshing = vm.refreshing, onRefresh = { vm.refresh() }, modifier = Modifier.fillMaxSize()) {
        Column(
            Modifier.align(Alignment.TopCenter).widthIn(max = 654.dp).fillMaxSize()
                .verticalScroll(rememberScrollState()).padding(horizontal = 22.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)
        ) {
            PageHead("Profile") {
                IconButton(onClick = { panel = "settings" }, modifier = Modifier.testTag("open.settings")) {
                    Icon(Icons.Outlined.Settings, "Settings", tint = Ink)
                }
            }
            if (BuildConfig.PUBLIC_EDITION) AccountSection {
                ProfileRow("Privacy & consent", Icons.Outlined.VerifiedUser, "", "open.privacy") { panel = "privacy" }
                HorizontalDivider(color = Hairline)
                ProfileRow("Contact the newsroom", Icons.Outlined.Info, "", "open.support") {
                    openWeb(context, vm, "$publicSite/support")
                }
            }
            if (vm.readOnly) {
                AccountSection("Reading mode",
                    "Connect to your community service to access your account, posts, comments and points. Your bookmarks and drafts are still on this device.") {
                    ProfileRow("News service", Icons.Outlined.Cloud, vm.connection, "open.service") { panel = "service" }
                    AccountDivider()
                    ProfileRow("My interests", Icons.Outlined.GridView, "${vm.interests.size} topics", "open.interests") { go("topics") }
                    AccountDivider()
                    ProfileRow("Ranking and sources", Icons.Outlined.Info, "", "open.ranking") { go("ranking") }
                }
                ReadingShortcuts(vm, go)
                return@Column
            }
            if (!vm.online && !vm.refreshing) {
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Paper)
                        .clickable { panel = "service" }.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(Icons.Outlined.WifiOff, null, Modifier.size(17.dp), tint = Muted)
                    Text("Offline edition · Reconnect", Modifier.weight(1f), fontSize = 13.sp, color = Muted)
                    ProfileChevron()
                }
            }
            Row(
                Modifier.fillMaxWidth().testTag("open.profile").clickable { go("verify") },
                horizontalArrangement = Arrangement.spacedBy(15.dp), verticalAlignment = Alignment.CenterVertically
            ) {
                Avatar(vm, me.str("avatarURL").ifBlank { null }, 66.dp)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(me.str("name").ifBlank { "Reader" }, fontSize = 22.sp, fontWeight = FontWeight.Bold,
                        color = Ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(if (vm.verified) Icons.Outlined.Verified else Icons.Outlined.Badge,
                            null, Modifier.size(18.dp), tint = Ink)
                        Text(when (me.str("status")) {
                            "verified" -> "Verified creator"
                            "pending" -> "Verification pending"
                            "rejected" -> "Resubmit verification"
                            else -> "Verify your profile"
                        }, fontSize = 15.sp, color = Ink)
                    }
                }
                ProfileChevron()
            }
            BalanceCard(me) { panel = "points" }
            Column {
                ProfileRow("Supervisor", Icons.Outlined.VerifiedUser, supervisor ?: "Apply", "open.supervisor") {
                    panel = "supervisor"
                }
                AccountDivider()
                ProfileRow("My posts", Icons.Outlined.Newspaper, ownPosts.toString(), "open.posts") { go("posts") }
                AccountDivider()
                ReadingShortcuts(vm, go)
                AccountDivider()
                ProfileRow("My interests", Icons.Outlined.GridView, "${vm.interests.size} topics", "open.interests") { go("topics") }
                AccountDivider()
                ProfileRow("Blocked users", Icons.Outlined.PersonOff, "", "open.blocks") { panel = "blocks" }
                AccountDivider()
                if (vm.community) {
                    ProfileRow("Library sync", Icons.Outlined.CloudSync, vm.library?.status ?: vm.connection,
                        "open.library.sync", vm::retryLibrary)
                    AccountDivider()
                    ProfileRow("Link devices", Icons.Outlined.Devices, if (vm.linked) "Linked" else "", "open.devices") {
                        panel = "devices"
                    }
                    AccountDivider()
                }
                ProfileRow("News service", Icons.Outlined.Language, if (vm.online) vm.connection else "Check connection", "open.service") {
                    panel = "service"
                }
                AccountDivider()
                ProfileRow("Ranking and sources", Icons.Outlined.Info, "", "open.ranking") { go("ranking") }
            }
            AccountNote(if(vm.community) "Use Link devices to share this account with your other phone. Keep sign-in codes private."
                else "This account is tied to this device. Keep your sign-in details private.")
            if (readerId.isNotEmpty()) {
                TextButton(onClick = { panel = "delete" }, enabled = !deleting,
                    contentPadding = PaddingValues(0.dp), modifier = Modifier.testTag("delete.account")) {
                    Text(if (deleting) "Deleting…" else "Delete account", color = Signal, fontSize = 13.sp)
                }
            }
        }
    }
    val done = { panel = "" }
    when (panel) {
        "privacy" -> AccountSheet("Privacy & consent", done) { PrivacyChoices(vm, done) }
        "settings" -> AccountSheet("Settings", done) { ProfileSettings(vm) { panel = "notifications" } }
        "notifications" -> AccountSheet("News notifications", { panel = "settings" }) { AlertSettings(vm) }
        "points" -> AccountSheet("Creator points", done) { BalanceDetails(me) }
        "blocks" -> AccountSheet("Blocked users", done) { BlockedAccounts(vm) }
        "service" -> AccountSheet("News service", done) { ServerConnection(vm, done) }
        "devices" -> if(vm.community) AccountSheet("Link devices", { if (!vm.switchingAccount) done() }, secure = true) {
            LinkDevices(vm, done)
        }
        "supervisor" -> AccountSheet("Supervisor", done) {
            SupervisorProfile(vm) { id -> done(); go("story/$id") }
        }
        "delete" -> AccountConfirm(
            if(vm.community) "Delete this account, posts, comments, votes, bookmarks, drafts and preferences across all linked devices?"
            else "Permanently delete your account, posts, comments, votes, bookmarks and draft?",
            "Delete permanently", done
        ) {
            done()
            deleting = true
            scope.launch {
                try {
                    vm.deleteAccount()
                    vm.message("Account deleted")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    vm.message(e.localizedMessage ?: "Unable to delete the account.")
                } finally {
                    deleting = false
                }
            }
        }
    }
}

@Composable
private fun BalanceCard(me: JSONObject, open: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Ink).clickable(onClick = open).padding(22.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(me.optInt("points").toString(), color = Color.White, fontSize = 40.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.alignByBaseline())
            Spacer(Modifier.width(8.dp))
            Text("Creator points", Modifier.weight(1f).alignByBaseline(), color = Color.White,
                fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
            IconButton(onClick = open, modifier = Modifier.size(40.dp).testTag("points.details")) {
                Icon(Icons.Outlined.Info, "How points work", tint = Color.White, modifier = Modifier.size(22.dp))
            }
        }
        HorizontalDivider(color = Color.White.copy(alpha = 0.28f))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((name, value) in listOf("Original" to "+50", "Repost" to "+5", "Quality" to "Up to +20")) {
                Column(Modifier.weight(if (name == "Quality") 1.35f else 1f),
                    verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(name, color = Color.White.copy(alpha = .78f), fontSize = 13.sp)
                    Text(value, color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
        me.optJSONObject("pointBreakdown")?.let { totals ->
            Text("Quality bonus earned · ${totals.optInt("quality")} points", color = Color.White,
                fontSize = 13.sp, modifier = Modifier.testTag("points.quality"))
        }
    }
    Row(Modifier.fillMaxWidth().testTag("points.today").clickable(onClick = open),
        verticalAlignment = Alignment.CenterVertically) {
        val totals = me.optJSONObject("pointBreakdown")
        val daily = if (totals == null) "How creator points work" else
            "Today · ${totals.optInt("todayOriginals")}/3 originals · ${totals.optInt("todayShares")}/10 shares"
        Text(daily, Modifier.weight(1f), color = Muted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
        ProfileChevron()
    }
}

@Composable
private fun ProfileRow(title: String, icon: ImageVector, value: String, tag: String, click: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 57.dp).testTag(tag).clickable(onClick = click)
        .padding(vertical = 9.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(23.dp), tint = Ink)
        Text(title, Modifier.weight(1f), fontSize = 17.sp, color = Ink)
        if (value.isNotBlank()) Text(value, color = Muted, fontSize = 14.sp, modifier = Modifier.widthIn(max = 136.dp))
        ProfileChevron()
    }
}

@Composable
internal fun ProfileChevron() {
    Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, Modifier.size(18.dp), tint = Muted)
}

@Composable
internal fun AccountDivider() {
    HorizontalDivider(thickness = 0.6.dp, color = accountLine)
}

@Composable
internal fun AccountConfirm(question: String, confirm: String, cancel: () -> Unit, action: () -> Unit) {
    AlertDialog(onDismissRequest = cancel, containerColor = Color.White,
        title = { Text(question, color = Ink, fontSize = 19.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold) },
        confirmButton = { TextButton(onClick = action) { Text(confirm, color = Signal) } },
        dismissButton = { TextButton(onClick = cancel) { Text("Cancel", color = Ink) } })
}

/** A separate Android window keeps the app bar and bottom navigation out of modal forms. */
@Composable
internal fun AccountSheet(title: String, close: () -> Unit, secure: Boolean = false, content: @Composable () -> Unit) {
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false,
        securePolicy = if (secure) SecureFlagPolicy.SecureOn else SecureFlagPolicy.Inherit)) {
        Box(Modifier.fillMaxSize().navigationBarsPadding().imePadding(), contentAlignment = Alignment.BottomCenter) {
            Surface(shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp), color = accountBackground,
                modifier = Modifier.widthIn(max = 650.dp).fillMaxWidth().fillMaxHeight(0.94f)) {
                AccountForm(title, close, content = content)
            }
        }
    }
}

@Composable
internal fun AccountForm(
    title: String,
    close: () -> Unit,
    closeTitle: String = "Done",
    enabled: Boolean = true,
    trailing: (@Composable () -> Unit)? = null,
    content: @Composable () -> Unit
) {
    Column(Modifier.fillMaxSize().background(accountBackground).imePadding(),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.widthIn(max = 650.dp).fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.width(84.dp), contentAlignment = Alignment.CenterStart) {
                if (trailing != null) TextButton(onClick = close, enabled = enabled) { Text(closeTitle, color = Signal) }
            }
            Text(title, Modifier.weight(1f), textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                color = Ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            Box(Modifier.width(84.dp), contentAlignment = Alignment.CenterEnd) {
                if (trailing != null) trailing()
                else TextButton(onClick = close, enabled = enabled) { Text(closeTitle, color = Signal) }
            }
        }
        Column(Modifier.widthIn(max = 650.dp).fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
            .padding(start = 18.dp, end = 18.dp, top = 8.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp)) { content() }
    }
}

@Composable
internal fun AccountSection(
    title: String = "",
    footer: String = "",
    content: @Composable ColumnScope.() -> Unit
) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(7.dp)) {
        if (title.isNotBlank()) Text(title, Modifier.padding(start = 14.dp), color = Muted,
            fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(21.dp)).background(Color.White)
            .padding(horizontal = 16.dp, vertical = 6.dp), content = content)
        if (footer.isNotBlank()) AccountNote(footer, modifier = Modifier.padding(horizontal = 12.dp))
    }
}

@Composable
internal fun AccountNote(text: String, modifier: Modifier = Modifier, warning: Boolean = false) {
    Text(text, modifier, color = if (warning) Signal else Muted, fontSize = 13.sp, lineHeight = 18.sp)
}

@Composable
internal fun AccountValue(title: String, value: String) {
    Row(Modifier.heightIn(min = 46.dp).fillMaxWidth().padding(vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(title, Modifier.weight(1f), color = Ink, fontSize = 16.sp)
        Text(value, Modifier.widthIn(max = 168.dp), color = Muted, fontSize = 15.sp)
    }
}

@Composable
internal fun AccountProgress(title: String, count: Int, cap: Int, tag: String) {
    Column(Modifier.fillMaxWidth().padding(vertical = 11.dp).testTag(tag).semantics(mergeDescendants = true) {
        stateDescription = "$count of $cap used"
    }, verticalArrangement = Arrangement.spacedBy(9.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(title, fontSize = 16.sp, color = Ink)
            Text("$count / $cap", fontSize = 15.sp, color = Muted)
        }
        LinearProgressIndicator(progress = { (count.toFloat() / cap.coerceAtLeast(1)).coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth().height(5.dp), color = Signal, trackColor = Color(0xffe5e5ea))
    }
}

@Composable
private fun BalanceDetails(me: JSONObject) {
    val totals = me.optJSONObject("pointBreakdown")
    AccountSection("Your balance") {
        Row(Modifier.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(me.optInt("points").toString(), Modifier.alignByBaseline(), fontSize = 38.sp,
                fontWeight = FontWeight.Bold, color = Ink)
            Text(" points", Modifier.alignByBaseline(), fontSize = 17.sp, color = Ink, fontWeight = FontWeight.SemiBold)
        }
        if (totals != null) {
            listOf("Original stories" to "originals", "Reposts and links" to "shares",
                "Quality bonus" to "quality", "Reader participation" to "participation", "Supervisor reviews" to "review").forEach { (title, key) ->
                AccountDivider()
                AccountValue(title, totals.optInt(key).toString())
            }
        } else AccountNote("Refresh your profile while online to see the breakdown.", Modifier.padding(vertical = 8.dp))
    }
    if (totals != null) {
        AccountSection("Today’s rewards",
            "Resets at midnight UTC. You can keep posting after reaching a limit. Extra posts earn no points.") {
            AccountProgress("Originals", totals.optInt("todayOriginals"), 3, "quota.originals")
            AccountDivider()
            AccountProgress("Reposts and links", totals.optInt("todayShares"), 10, "quota.shares")
        }
    }
    AccountSection("Original · up to 90") {
        RewardRule(50, "Publish an eligible original story. Changing the title or spacing on an old story does not count.")
        AccountDivider()
        RewardRule(20, "After three different verified readers rate an eligible original, each point above a 5/10 average earns 4 bonus points. We round to the nearest point and recalculate when ratings change.", maximum = true)
        AccountDivider()
        RewardRule(2, "Each verified reader who comments or votes on an original counts once, up to 10 points per story. Either vote counts. Your own activity and formal reviews are excluded.")
        AccountDivider()
        RewardRule(10, "At least two eligible local supervisors judge the original true with no opposing formal review.")
    }
    AccountSection("Reposts and links") {
        RewardRule(5, "Share a distinct story in Interests. Sending a card or link outside onAir does not earn points.")
    }
    AccountSection {
        AccountNote("Rewards follow current eligibility. Removed stories and stories corrected as false lose their points, including repost rewards. Daily slots stay used.",
            Modifier.padding(vertical = 10.dp))
        AccountDivider()
        AccountNote("Points do not change voting weight or guarantee a place in the Top 10.", Modifier.padding(vertical = 10.dp))
    }
}

@Composable
private fun RewardRule(points: Int, description: String, maximum: Boolean = false) {
    Row(Modifier.fillMaxWidth().padding(vertical = 11.dp), horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        Column(Modifier.width(46.dp)) {
            if (maximum) Text("Up to", color = Muted, fontSize = 12.sp)
            Text("+$points", color = Signal, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
        }
        Text(description, Modifier.weight(1f), color = Ink, fontSize = 15.sp, lineHeight = 21.sp)
    }
}

@Composable
private fun ReadingShortcuts(vm: NewsVM, go: (String) -> Unit) {
    Column {
        ProfileRow("Saved", Icons.Outlined.BookmarkBorder, vm.bookmarks.size.toString(), "open.saved") { go("saved") }
        AccountDivider()
        ProfileRow("Write", Icons.Outlined.Edit, "", "open.write") { go("write") }
    }
}
