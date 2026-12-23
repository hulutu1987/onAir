package com.fieldnews.reader

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.util.Base64
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

private data class PortraitUpload(val preview: Bitmap, val encoded: String)

// Decode just the scaled, correctly oriented portrait. Never forward the source file or its EXIF data.
private suspend fun portraitUpload(context: Context, source: Uri): PortraitUpload = withContext(Dispatchers.IO) {
    val preview = ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, source)) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val scale = minOf(1f, 1024f / maxOf(info.size.width, info.size.height))
        val width = (info.size.width * scale).roundToInt()
        val height = (info.size.height * scale).roundToInt()
        require(minOf(width, height) >= 140)
        decoder.setTargetSize(width, height)
    }
    val bytes = ByteArrayOutputStream()
    check(preview.compress(Bitmap.CompressFormat.JPEG, 85, bytes))
    PortraitUpload(preview, Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP))
}

@Composable
fun VerifyProfile(vm: NewsVM, back: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(vm.me.str("name")) }
    var contact by remember { mutableStateOf(vm.me.str("contact")) }
    var portrait by remember { mutableStateOf<PortraitUpload?>(null) }
    var agreed by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var submitted by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { uri ->
        if (uri != null) {
            portrait = null
            loading = true
            agreed = false
            error = ""
            scope.launch {
                try {
                    portrait = portraitUpload(context, uri)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    error = "Choose a clear portrait at least 140 pixels wide and tall."
                } finally {
                    loading = false
                }
            }
        }
    }
    val longName = name.trim().editorCount() > 60
    val longContact = contact.trim().editorCount() > 254
    val valid = !busy && !submitted && portrait != null && vm.online && agreed &&
        !longName && !longContact && name.isNotBlank() && contact.isNotBlank()
    BackHandler(enabled = busy) {}
    AccountForm("Creator verification", back, "Close", enabled = !busy) {
        AccountSection("Your details", "Your name and photo will appear on your posts after verification. Only reviewers can see your contact details.") {
            when (vm.me.str("status")) {
                "pending" -> AccountNote("Submitted for review.", Modifier.padding(top = 10.dp), warning = true)
                "verified" -> AccountNote("Verified. Changes require a new review.", Modifier.padding(top = 10.dp))
                "rejected" -> AccountNote("Verification declined. Please check your details.", Modifier.padding(top = 10.dp), warning = true)
            }
            Row(Modifier.fillMaxWidth().testTag("profile.photo").clickable(enabled = !busy && !loading) {
                picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
            }.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                val photo = portrait
                when {
                    loading -> Box(Modifier.size(70.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(24.dp), color = Signal)
                    }
                    photo != null -> Image(photo.preview.asImageBitmap(), "Selected photo",
                        Modifier.size(70.dp).clip(CircleShape), contentScale = ContentScale.Crop)
                    else -> Avatar(vm, vm.me.str("avatarURL").ifBlank { null }, 70.dp)
                }
                Text(if (photo == null) "Choose a clear photo of your face" else "Change photo",
                    Modifier.weight(1f), color = Signal)
                Icon(Icons.Outlined.PhotoCamera, null, tint = Signal)
            }
            AccountDivider()
            OutlinedTextField(name, { name = it; agreed = false }, Modifier.fillMaxWidth().testTag("profile.name"),
                label = { Text("Full legal name") }, singleLine = true, isError = longName, enabled = !busy,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, autoCorrectEnabled = false))
            if (longName) AccountNote("The name can have up to 60 characters.", warning = true)
            OutlinedTextField(contact, { contact = it; agreed = false },
                Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("profile.contact"),
                label = { Text("Phone number or email") }, singleLine = true, isError = longContact, enabled = !busy,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, autoCorrectEnabled = false))
            if (longContact) AccountNote("Contact details can have up to 254 characters.", warning = true)
        }
        AccountSection(footer = "A reviewer checks your identity and contact details before you can publish or repost. You can write and save a draft while you wait.") {
            AccountSwitch("I confirm these are my details and agree to their use as described.",
                agreed, "profile.agreed", !busy) { agreed = it }
        }
        if (!vm.online) AccountNote("Connect to the news service in Profile to submit your details.")
        if (error.isNotBlank()) AccountNote(error, warning = true)
        AccountSection {
            TextButton(onClick = {
                if (!vm.allowContribution()) return@TextButton
                val photo = portrait ?: return@TextButton
                if (!valid || busy) return@TextButton
                busy = true
                error = ""
                scope.launch {
                    try {
                        vm.request("profile", "PUT", JSONObject().put("name", name.trim()).put("contact", contact.trim())
                            .put("avatar", photo.encoded).put("declaration", true))
                        submitted = true
                        vm.refresh()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        error = e.localizedMessage ?: "Unable to submit your details."
                    } finally {
                        busy = false
                    }
                }
            }, modifier = Modifier.fillMaxWidth().testTag("profile.submit"), enabled = valid) {
                if (busy) CircularProgressIndicator(Modifier.size(22.dp), color = Signal)
                else Text("Submit for review", fontSize = 16.sp)
            }
        }
    }
    if (submitted) AlertDialog(onDismissRequest = back, containerColor = Color.White,
        title = { Text("Details submitted") }, text = { Text("Refresh your profile to check your status.") },
        confirmButton = { TextButton(onClick = back) { Text("Done") } })
}

@Composable
private fun PostedDate(millis: Long, enabled: Boolean, changed: (Long) -> Unit) {
    val context = LocalContext.current
    val zone = ZoneId.systemDefault()
    val local = Instant.ofEpochMilli(millis).atZone(zone)
    val date = local.toLocalDate()
    val clock = local.toLocalTime().withSecond(0).withNano(0)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("Posted", Modifier.weight(1f), color = Ink)
        TextButton(onClick = {
            DatePickerDialog(context, { _, year, month, day ->
                changed(LocalDate.of(year, month + 1, day).atTime(clock).atZone(zone).toInstant().toEpochMilli())
            }, date.year, date.monthValue - 1, date.dayOfMonth).apply {
                datePicker.minDate = 1
                datePicker.maxDate = System.currentTimeMillis()
            }.show()
        }, enabled = enabled, modifier = Modifier.testTag("share.date")) {
            Text(date.format(DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.ENGLISH)))
        }
        TextButton(onClick = {
            TimePickerDialog(context, { _, hour, minute ->
                changed(date.atTime(hour, minute).atZone(zone).toInstant().toEpochMilli())
            }, clock.hour, clock.minute, android.text.format.DateFormat.is24HourFormat(context)).show()
        }, enabled = enabled, modifier = Modifier.testTag("share.time")) {
            Text(clock.format(DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH)))
        }
    }
}

@Composable
fun ShareLink(vm: NewsVM, back: () -> Unit, open: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var url by rememberSaveable { mutableStateOf("") }
    var handle by rememberSaveable { mutableStateOf("") }
    var millis by rememberSaveable { mutableLongStateOf(System.currentTimeMillis()) }
    var checked by rememberSaveable { mutableStateOf(false) }
    var topic by rememberSaveable { mutableStateOf(topics.keys.first()) }
    var title by rememberSaveable { mutableStateOf("") }
    var summary by rememberSaveable { mutableStateOf("") }
    var chooseTopic by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf(false) }
    var publishing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val longURL = remember(url) { url.trim().editorCount() > 2048 }
    val longHandle = remember(handle) { handle.editorCount() > 80 }
    val titleCount = remember(title) { title.editorCount() }
    val summaryCount = remember(summary) { summary.editorCount() }
    val invalidDate = millis <= 0 || millis > System.currentTimeMillis()
    val valid = vm.online && vm.verified && !publishing && checked && !invalidDate &&
        listOf(url, handle, title, summary).all { it.isNotBlank() } &&
        !longURL && !longHandle && titleCount <= 120 && summaryCount <= 300
    val plainKeyboard = KeyboardOptions(autoCorrectEnabled = false)
    BackHandler(enabled = publishing) {}
    AccountForm("Share a post", back, "Cancel", enabled = !publishing, trailing = {
        TextButton(onClick = { confirm = true }, enabled = valid, modifier = Modifier.testTag("share.submit")) {
            if (publishing) CircularProgressIndicator(Modifier.size(22.dp), color = Signal)
            else Text("Share")
        }
    }) {
        AccountSection("Original post", "Paste a full X, Weibo, TikTok, Douyin, RedNote (Xiaohongshu) or Bluesky link. Use your local time. Short links and profiles are not supported.") {
            OutlinedTextField(url, { url = it; checked = false }, Modifier.fillMaxWidth().testTag("share.url"),
                label = { Text("Full public post URL") }, singleLine = true, enabled = !publishing, isError = longURL,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
            if (longURL) AccountNote("The post URL can have up to 2048 characters.", warning = true)
            OutlinedTextField(handle, { handle = it; checked = false },
                Modifier.fillMaxWidth().padding(top = 5.dp).testTag("share.handle"),
                label = { Text("Original author or @handle") }, singleLine = true, enabled = !publishing,
                isError = longHandle, keyboardOptions = plainKeyboard)
            if (longHandle) AccountNote("The original author can have up to 80 characters.", warning = true)
            PostedDate(millis, !publishing) { millis = it; checked = false }
            if (invalidDate) AccountNote("Check the original date and time. It must be in the past.", warning = true)
            AccountDivider()
            AccountSwitch("I checked the author and original date.", checked, "share.checked", !publishing) { checked = it }
        }
        AccountSection("Your summary", "Your name and photo will appear on this repost. If the original is already indexed, the source’s own preview will be used.") {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = !publishing) { chooseTopic = true },
                verticalAlignment = Alignment.CenterVertically) {
                Text("Topic", Modifier.weight(1f), color = Ink)
                Box {
                    Text(topics[topic].orEmpty(), color = Muted)
                    DropdownMenu(expanded = chooseTopic, onDismissRequest = { chooseTopic = false }) {
                        topics.forEach { (key, label) ->
                            DropdownMenuItem(text = { Text(label, color = if (key == topic) Signal else Ink) },
                                onClick = { topic = key; chooseTopic = false })
                        }
                    }
                }
                ProfileChevron()
            }
            OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth().testTag("share.title"),
                label = { Text("Headline") }, singleLine = true, enabled = !publishing, isError = titleCount > 120)
            OutlinedTextField(summary, { summary = it },
                Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("share.summary"),
                placeholder = { Text("Summarize the post in your own words.") }, minLines = 4, maxLines = 12,
                enabled = !publishing, isError = summaryCount > 300)
            Row(Modifier.fillMaxWidth().padding(bottom = 6.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                AccountNote("Title $titleCount/120", warning = titleCount > 120)
                AccountNote("Summary $summaryCount/300", warning = summaryCount > 300)
            }
        }
        if (!vm.online) AccountNote("Connect to the news service in Profile to share a post.")
        else if (!vm.verified) AccountNote("Verify your profile before sharing a post.")
        if (error.isNotBlank()) AccountNote(error, warning = true)
    }
    if (confirm) AccountConfirm("Share this post to Interests?", "Confirm share", { confirm = false }) {
        confirm = false
        if (valid && !publishing && vm.allowContribution()) {
            publishing = true
            error = ""
            scope.launch {
                try {
                    val body = JSONObject().put("url", url.trim()).put("handle", handle.trim())
                        .put("publishedAt", Instant.ofEpochMilli(millis).toString()).put("topic", topic)
                        .put("title", title.trim()).put("summary", summary.trim())
                    val result = vm.request("links", "POST", body)
                    vm.updateStory(result)
                    vm.refresh()
                    open(result.getString("id"))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e.localizedMessage ?: "Unable to share this post."
                } finally {
                    publishing = false
                }
            }
        }
    }
}
