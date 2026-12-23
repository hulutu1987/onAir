package com.fieldnews.reader

import android.Manifest
import android.app.Application
import android.app.TimePickerDialog
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.launch
import java.util.Locale

@Composable
internal fun AlertSettings(vm: NewsVM) {
    val context = LocalContext.current
    val app = context.applicationContext as Application
    val scope = rememberCoroutineScope()
    val available = DevicePush.configured(app)
    var optedIn by remember { mutableStateOf(DevicePush.enabled(app)) }
    var permission by remember { mutableStateOf(DevicePush.permitted(app)) }
    var denied by rememberSaveable { mutableStateOf(false) }
    var testing by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf("") }
    val state by DevicePush.status.collectAsState()
    val prefs = vm.alerts
    val authorized = optedIn && permission
    fun optIn(allow: Boolean) {
        optedIn = allow
        result = ""
        DevicePush.setEnabled(app, allow)
    }

    val prompt = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permission = granted
        denied = !granted
        if (granted && vm.community) optIn(true)
    }
    LifecycleResumeEffect(Unit) {
        permission = DevicePush.permitted(app)
        if (permission) denied = false
        onPauseOrDispose { }
    }
    val info = when {
        !available -> "This version is missing a push configuration."
        !vm.community -> "Connect to the cloud community to receive news notifications."
        !permission && (optedIn || denied) -> "Notifications are blocked in Android settings."
        !optedIn -> "Allow notifications on this phone. Android controls lock screen visibility and sound."
        state == DevicePush.State.Active -> "This phone is connected. Android controls lock screen visibility and sound."
        state == DevicePush.State.Retry -> "Could not connect. We’ll try again when online."
        else -> "Connecting this phone…"
    }
    AccountSection("This phone", info) {
        AccountSwitch("Allow notifications", authorized, "notifications.allow",
            optedIn || (available && vm.community)) { enable ->
            when {
                !enable -> optIn(false)
                DevicePush.permitted(app) -> optIn(true)
                Build.VERSION.SDK_INT >= 33 -> prompt.launch(Manifest.permission.POST_NOTIFICATIONS)
                else -> denied = true
            }
        }
        if (authorized) {
            AccountDivider()
            TextButton(onClick = {
                testing = true
                result = ""
                scope.launch {
                    try { result = DevicePush.test(app, vm.me.str("id")) }
                    finally { testing = false }
                }
            }, enabled = vm.online && vm.community && state == DevicePush.State.Active && !testing,
                modifier = Modifier.testTag("notifications.test")) {
                Text(if (testing) "Sending…" else "Send test notification")
            }
            if (result.isNotBlank()) AccountNote(result, Modifier.padding(bottom = 10.dp))
            if (state == DevicePush.State.Retry) TextButton(onClick = {
                DevicePush.reconcile(app, true)
                vm.refresh()
            }) { Text("Retry") }
        }
        if (optedIn && !permission) TextButton(onClick = { optIn(false) }) {
            Text("Stop notifications on this phone")
        }
        if (authorized || denied || !permission && optedIn) {
            AccountDivider()
            TextButton(onClick = {
                context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
            }) { Text("Open system settings") }
        }
    }
    if (!vm.community) return
    AccountSection("24h Live",
        "Breaking news covers all topics. Important news follows your interests and the topics you select below. These choices sync across your account.") {
        AccountSwitch("Breaking news", prefs.breaking, "notifications.breaking") {
            vm.setAlerts(prefs.copy(breaking = it))
        }
        AccountDivider()
        AccountSwitch("Important news", prefs.important, "notifications.important") {
            vm.setAlerts(prefs.copy(important = it))
        }
        AccountDivider()
        AccountValue("Library sync", vm.library?.status ?: vm.connection)
    }
    val count = vm.interests.intersect(prefs.selected).size
    AccountSection("Important news by topic", when {
        !prefs.important -> "Important news is off."
        count == 0 -> "No topics match. Select a topic here and in Interests to get important news."
        else -> "Matching interests · $count of ${topics.size}"
    }) {
        topics.entries.forEachIndexed { index, (key, name) ->
            if (index > 0) AccountDivider()
            val label = if (key in vm.interests) name else "$name · Outside your interests"
            AccountSwitch(label, key in prefs.selected, "notifications.topic.$index", prefs.important) {
                vm.setAlerts(prefs.copy(selected = if (it) prefs.selected + key else prefs.selected - key))
            }
        }
    }
    var error by remember { mutableStateOf(false) }
    AccountSection("Do not disturb",
        "Pause breaking and important news during these hours in each phone’s local time. Overnight schedules are supported. Tests are still delivered.") {
        AccountSwitch("Quiet hours", prefs.quiet, "notifications.quiet") {
            error = false
            vm.setAlerts(prefs.copy(quiet = it))
        }
        if (prefs.quiet) {
            AccountDivider()
            AlertTime("From", prefs.start) {
                error = it == vm.alerts.end
                if (!error) vm.setAlerts(vm.alerts.copy(start = it))
            }
            AccountDivider()
            AlertTime("To", prefs.end) {
                error = it == vm.alerts.start
                if (!error) vm.setAlerts(vm.alerts.copy(end = it))
            }
            if (error) AccountNote("Choose two different times.", Modifier.padding(vertical = 8.dp), warning = true)
        }
    }
}

@Composable
private fun AlertTime(label: String, minute: Int, set: (Int) -> Unit) {
    val context = LocalContext.current
    var choosing by rememberSaveable { mutableStateOf(false) }
    val update by rememberUpdatedState(set)
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("notifications.time.$label")
        .clickable { choosing = true }, verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), fontSize = 16.sp, color = Ink)
        Text(String.format(Locale.US, "%02d:%02d", minute / 60, minute % 60), color = Signal)
    }
    if (choosing) DisposableEffect(context) {
        val picker = TimePickerDialog(context, { _, hour, minutes -> update(hour * 60 + minutes) },
            minute / 60, minute % 60, true)
        picker.setOnDismissListener { choosing = false }
        picker.show()
        onDispose { picker.dismiss() }
    }
}
