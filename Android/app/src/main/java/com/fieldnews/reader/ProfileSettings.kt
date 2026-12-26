package com.fieldnews.reader

import android.text.format.Formatter
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.Locale

@Composable
internal fun AccountSwitch(
    label: String, checked: Boolean, tag: String, enabled: Boolean = true, change: (Boolean) -> Unit
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(tag)
            .toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = change)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text(label, Modifier.weight(1f), fontSize = 16.sp, color = if (enabled) Ink else Muted)
        Switch(checked = checked, onCheckedChange = null, enabled = enabled,
            colors = SwitchDefaults.colors(checkedTrackColor = Signal))
    }
}

@Composable
private fun CloudSwitch(vm: NewsVM) {
    AccountSection("News source",
        "Read-only mode pauses community features. Edits are saved locally. Reconnect to the cloud community to sync this account.") {
        AccountSwitch(if(vm.hosted) "Read-only edition" else "Cloud edition", vm.cloudOnly, "service.cloud", change = vm::useCloud)
        if (!vm.cloudOnly && vm.base == vm.defaultBase)
            AccountNote("If the community service is unavailable, onAir will load the read-only edition automatically.", Modifier.padding(bottom = 8.dp))
    }
}

@Composable
internal fun ProfileSettings(vm: NewsVM, notifications: () -> Unit) {
    val context = LocalContext.current
    val comments = vm.pref("showComments")
    val cache = vm.pref("cacheNews")
    val locale = android.content.res.Resources.getSystem().configuration.locales[0] ?: Locale.getDefault()
    var clear by remember { mutableStateOf(false) }
    var cleared by remember { mutableStateOf(false) }
    var showPicker by remember { mutableStateOf(false) }
    var bytes by remember { mutableLongStateOf(0L) }
    LaunchedEffect(vm.cacheMB, cache, cleared, vm.refreshing) {
        bytes = withContext(Dispatchers.IO) { vm.cacheBytes() }
    }
    if (vm.hasCloud) CloudSwitch(vm)
    if (vm.hosted) AccountSection {
        Row(Modifier.fillMaxWidth().heightIn(min = 50.dp).testTag("settings.notifications")
            .clickable(onClick = notifications), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(Icons.Outlined.Notifications, null, Modifier.size(21.dp), tint = Signal)
            Text("News notifications", Modifier.weight(1f), fontSize = 16.sp, color = Ink)
            Text(if (DevicePush.enabled(context) && DevicePush.permitted(context)) "On" else "Off",
                fontSize = 15.sp, color = Muted)
            ProfileChevron()
        }
    }
    AccountSection("Reading",
        "Stories translate on this device. Auto-translate downloads language packs as needed. You can switch back to the original on each story. Home syncs on launch. Community updates are live while the app is open.") {
        AccountSwitch("Prefer English on Home", vm.pref("preferEnglish"), "settings.english") {
            vm.setPref("preferEnglish", it)
        }
        AccountDivider()
        AccountSwitch("Auto-translate stories", vm.pref("autoTranslate"), "settings.translation") {
            vm.setPref("autoTranslate", it)
        }
        AccountDivider()
        AccountValue("Device language", locale.getDisplayName(Locale.ENGLISH))
        AccountDivider()
        AccountSwitch(if(vm.community) "Refresh news automatically" else "Refresh every minute", vm.pref("autoRefresh"), "settings.refresh") {
            vm.setPref("autoRefresh", it)
        }
        if (vm.community && vm.online && !vm.readOnly && vm.supportsPersonalizedNews) {
            AccountDivider()
            AccountSwitch("Personalize news", vm.pref("personalizedNews"), "settings.personalizedNews") {
                vm.setPref("personalizedNews", it)
            }
            AccountNote("onAir uses saves, ratings, comments, reposts, reports and Not interested to rank Interests and select important alerts. With this off, swiping left still hides stories in Interests and Search. Breaking alerts, topics and quiet hours stay the same.",
                Modifier.padding(bottom = 8.dp))
        }
    }
    AccountSection("Community",
        "Only recordings you choose to post are uploaded. Safety checks and source notices stay on for everyone.") {
        AccountSwitch("Show comments", comments, "settings.comments") { vm.setPref("showComments", it) }
        AccountDivider()
        AccountSwitch("Voice comments", vm.pref("enableVoice"), "settings.voice", comments) {
            vm.setPref("enableVoice", it)
        }
        AccountDivider()
        AccountSwitch("Show sharing tools", vm.pref("showShareTools"), "settings.share") {
            vm.setPref("showShareTools", it)
        }
    }
    AccountSection("Storage",
        "Clearing cached stories and images keeps your account, bookmarks and drafts.") {
        AccountSwitch("Cache news and images", cache, "settings.cache") {
            vm.setPref("cacheNews", it)
            cleared = false
        }
        AccountDivider()
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("settings.limit")
                .clickable(enabled = cache) { showPicker = true },
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Image cache limit", Modifier.weight(1f), fontSize = 16.sp, color = if (cache) Ink else Muted)
            Box {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("${vm.cacheMB} MB", color = if (cache) Signal else Muted, fontSize = 15.sp)
                    Icon(Icons.Outlined.UnfoldMore, null, Modifier.size(18.dp), tint = if (cache) Signal else Muted)
                }
                DropdownMenu(expanded = showPicker, onDismissRequest = { showPicker = false }) {
                    listOf(16, 32, 64, 128, 256).forEach { size ->
                        DropdownMenuItem(
                            text = { Text("$size MB", color = if (size == vm.cacheMB) Signal else Ink) },
                            onClick = {
                                showPicker = false
                                vm.setCacheLimit(size)
                                cleared = false
                            }
                        )
                    }
                }
            }
        }
        AccountDivider()
        AccountValue("Cache in use", Formatter.formatFileSize(context, bytes))
        AccountDivider()
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("cache.clear").clickable { clear = true },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)
        ) {
            Icon(Icons.Outlined.Delete, null, Modifier.size(21.dp), tint = Signal)
            Text("Clear cache", color = Signal)
        }
        if (cleared) AccountNote("Cache cleared", Modifier.padding(bottom = 10.dp))
    }
    if (clear) AccountConfirm("Clear cached stories and images?", "Clear now", { clear = false }) {
        clear = false
        vm.clearCache()
        bytes = 0L
        cleared = true
    }
}

@Composable
internal fun ServerConnection(vm: NewsVM, close: () -> Unit) {
    var address by rememberSaveable { mutableStateOf(vm.base) }
    var error by remember { mutableStateOf("") }
    var requested by remember { mutableStateOf(false) }
    LaunchedEffect(vm.base, vm.online, vm.refreshing, requested) {
        if (requested && vm.online && !vm.refreshing) close()
    }
    AccountSection("Connection") {
        Row(Modifier.heightIn(min = 46.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(
                if (vm.connected) Icons.Outlined.CheckCircle else Icons.Outlined.WifiOff,
                null, tint = if (vm.connected) Ink else Muted
            )
            Text(vm.connection, color = Ink)
        }
        if (vm.lastError.isNotEmpty()) AccountNote(vm.lastError, Modifier.padding(bottom = 8.dp))
        AccountDivider()
        TextButton(onClick = { vm.refresh() }, enabled = !vm.refreshing) {
            Text(if (vm.refreshing) "Connecting…" else "Reconnect")
        }
    }
    if (vm.hasCloud) CloudSwitch(vm)
    if (vm.cloudOnly || BuildConfig.PUBLIC_EDITION) return
    AccountSection("Server address",
        "Only connect to trusted HTTPS servers. Accounts and drafts are separate for each service. Library sync is available on the cloud community.") {
        OutlinedTextField(
            value = address, onValueChange = { address = it; error = ""; requested = false },
            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("service.url"),
            placeholder = { Text("https://") }, singleLine = true, isError = error.isNotEmpty(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false)
        )
        if (error.isNotEmpty()) AccountNote(error, warning = true)
        TextButton(onClick = {
            requested = vm.changeService(address.trim())
            if (!requested) error = "Enter a trusted HTTPS address or the local test server."
        }, enabled = !vm.refreshing && address.isNotBlank(), modifier = Modifier.testTag("service.save")) {
            Text("Save and connect")
        }
        AccountDivider()
        TextButton(onClick = { address = vm.defaultBase; error = ""; requested = false }) {
            Text(if(vm.hosted) "Use cloud community" else "Use local server")
        }
    }
}

@Composable
internal fun BlockedAccounts(vm: NewsVM) {
    val scope = rememberCoroutineScope()
    var list by remember(vm.base) { mutableStateOf<List<JSONObject>>(emptyList()) }
    var issue by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var pending by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(vm.storageKey, vm.detailVersion, attempt) {
        loading = true
        issue = ""
        try {
            list = vm.request("blocks").optJSONArray("users").objects()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            issue = e.localizedMessage ?: "Could not load blocked users."
        } finally {
            loading = false
        }
    }
    AccountSection {
        if (loading) CircularProgressIndicator(Modifier.padding(12.dp).size(24.dp), color = Signal)
        if (!loading && list.isEmpty() && issue.isEmpty()) {
            Text("You haven’t blocked anyone.", Modifier.padding(vertical = 13.dp), color = Ink)
        }
        if (issue.isNotBlank()) {
            AccountNote(issue, Modifier.padding(vertical = 8.dp), warning = true)
            TextButton(onClick = { attempt++ }) { Text("Retry") }
        }
        list.forEachIndexed { index, person ->
            val id = person.str("id")
            if (index != 0) AccountDivider()
            Row(Modifier.fillMaxWidth().heightIn(min = 57.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Avatar(vm, person.str("avatarURL").ifBlank { null }, 32.dp)
                Text(person.str("name", "Reader"), Modifier.weight(1f), color = Ink)
                TextButton(onClick = {
                    pending = id
                    issue = ""
                    scope.launch {
                        try {
                            vm.request("users/${android.net.Uri.encode(id)}/block", "DELETE")
                            list = list.filterNot { it.str("id") == id }
                            vm.refresh()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            issue = e.localizedMessage ?: "Unable to unblock this account."
                        } finally {
                            pending = ""
                        }
                    }
                }, enabled = pending.isEmpty()) {
                    Text(if (pending == id) "Unblocking…" else "Unblock")
                }
            }
        }
    }
}
