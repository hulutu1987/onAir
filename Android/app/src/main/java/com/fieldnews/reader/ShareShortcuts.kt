package com.fieldnews.reader

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.drawable.toBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** A clickable link is always sent alone. A stream extra can replace it in chat apps. */
internal fun linkIntent(link: String, title: String): Intent {
    require(link.isNotBlank())
    return Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TITLE, title)
        putExtra(Intent.EXTRA_SUBJECT, title)
        putExtra(Intent.EXTRA_TEXT, link)
    }
}

private data class Destination(
    val app: String,
    val mark: ImageBitmap?,
    val chat: String?,
    val launch: Intent?
)

private fun ShareTarget.lookup(context: Context): Destination? {
    val pm = context.packageManager
    for (app in packages) {
        val icon = try { pm.getApplicationIcon(app) } catch (_: PackageManager.NameNotFoundException) { continue }
        val request = Intent(Intent.ACTION_SEND).setPackage(app).setType("text/plain")
        @Suppress("DEPRECATION")
        val advertised = pm.queryIntentActivities(request, PackageManager.MATCH_DEFAULT_ONLY)
            .map { it.activityInfo }.filter { it.packageName == app && it.exported && it.enabled }
            .map { it.name }.distinct()
        val mark = runCatching { icon.toBitmap(144, 144).asImageBitmap() }.getOrNull()
        return Destination(app, mark, receiver(advertised), pm.getLaunchIntentForPackage(app))
    }
    return null
}

@Composable
internal fun ShareShortcuts(
    link: String, title: String, enabled: Boolean, copy: () -> Unit, more: () -> Unit
) {
    val context = LocalContext.current
    val destinations by produceState<Map<ShareTarget, Destination?>?>(null, context) {
        value = withContext(Dispatchers.IO) {
            ShareTarget.entries.associateWith { runCatching { it.lookup(context) }.getOrNull() }
        }
    }
    var fallback by remember(link) { mutableStateOf<ShareTarget?>(null) }
    fun open(target: ShareTarget) {
        if (target == ShareTarget.More) return more()
        val destination = destinations?.get(target)
        if (destination?.chat != null) {
            val started = runCatching {
                context.startActivity(linkIntent(link, title).setClassName(destination.app, destination.chat))
            }
            if (started.isSuccess) return
        }
        fallback = target
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = if (maxWidth < 300.dp || androidx.compose.ui.platform.LocalDensity.current.fontScale > 1.25f) 3 else 4
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            ShareTarget.entries.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth()) {
                    row.forEach { target ->
                        val app = destinations?.get(target)
                        val missing = destinations != null && app == null && target != ShareTarget.More
                        Column(Modifier.weight(1f).clip(RoundedCornerShape(14.dp))
                            .testTag("share.to." + target.name)
                            .clickable(enabled = enabled && (destinations != null || target == ShareTarget.More),
                                role = Role.Button, onClick = { open(target) })
                            .semantics {
                                if (target == ShareTarget.RedNote) contentDescription = "RedNote (Xiaohongshu)"
                                if (missing) stateDescription = "App unavailable"
                            }
                            .padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            if (app?.mark != null) {
                                Image(app.mark, null, Modifier.size(46.dp))
                            } else {
                                Box(Modifier.size(46.dp).background(Paper, RoundedCornerShape(15.dp)),
                                    contentAlignment = Alignment.Center) {
                                    val icon = when (target) {
                                        ShareTarget.WeChat -> Icons.Outlined.Forum
                                        ShareTarget.WhatsApp -> Icons.Outlined.Phone
                                        ShareTarget.Telegram -> Icons.AutoMirrored.Outlined.Send
                                        ShareTarget.RedNote -> Icons.AutoMirrored.Outlined.MenuBook
                                        ShareTarget.Weibo -> Icons.Outlined.Public
                                        ShareTarget.Line -> Icons.Outlined.ChatBubbleOutline
                                        ShareTarget.X -> Icons.Outlined.AlternateEmail
                                        ShareTarget.More -> Icons.Outlined.MoreHoriz
                                    }
                                    Icon(icon, null, Modifier.size(25.dp), tint = if (missing) Muted else Ink)
                                }
                            }
                            Text(target.label, Modifier.padding(top = 5.dp), color = if (missing) Muted else Ink,
                                fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
                        }
                    }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
    fallback?.let { target ->
        val launch = destinations?.get(target)?.launch
        AlertDialog(onDismissRequest = { fallback = null }, containerColor = Color.White,
            title = { Text("Share via ${target.label}", color = Ink) },
            text = {
                Text(if (launch != null) "Direct sharing is unavailable. Copy the link and paste it in a chat in ${target.label}."
                    else "${target.label} is unavailable on this device. Copy the link or choose another app.", color = Ink)
            },
            confirmButton = {
                TextButton(onClick = {
                    copy()
                    fallback = null
                    if (launch != null && runCatching { context.startActivity(launch) }.isFailure) more()
                }) { Text(if (launch == null) "Copy link" else "Copy & open") }
            },
            dismissButton = {
                TextButton(onClick = { fallback = null; more() }) { Text("Other apps") }
            })
    }
}
