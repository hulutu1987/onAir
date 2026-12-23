package com.fieldnews.reader

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.Locale

fun countryLabel(code: String): String = if (code.length != 2 || !code.all { it in 'A'..'Z' }) code else
    Locale.Builder().setRegion(code).build().getDisplayCountry(Locale.ENGLISH).ifBlank { code }

private val countries: List<Pair<String, String>> by lazy {
    Locale.getISOCountries().map { it to countryLabel(it) }.sortedBy { it.second }
}

@Composable
fun CountryPicker(selected: String, onPick: (String) -> Unit, close: () -> Unit) {
    CountrySelection("Story location", "Global or unknown", selected, onPick, close)
}

@Composable
private fun CountrySelection(title: String, unset: String, selected: String, onPick: (String) -> Unit, close: () -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val choices = remember(query, unset) {
        val filter = query.trim()
        if (filter.isEmpty()) listOf("" to unset) + countries else countries.filter { (code, name) ->
            code.contains(filter, ignoreCase = true) || name.contains(filter, ignoreCase = true)
        }
    }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().navigationBarsPadding().imePadding(), contentAlignment = Alignment.BottomCenter) {
            Surface(
                shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
                color = Color.White,
                modifier = Modifier.widthIn(max = 650.dp).fillMaxWidth().fillMaxHeight(0.94f)
            ) {
                Column(Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
                    Box(Modifier.fillMaxWidth().heightIn(min = 60.dp)) {
                        TextButton(onClick = close, modifier = Modifier.align(Alignment.CenterStart)) {
                            Text("Cancel", color = Signal)
                        }
                        Text(title, Modifier.align(Alignment.Center), color = Ink, fontSize = 17.sp,
                            fontWeight = FontWeight.SemiBold)
                    }
                    OutlinedTextField(query, { query = it }, singleLine = true,
                        placeholder = { Text("Country or code") },
                        leadingIcon = { Icon(Icons.Outlined.Search, null) },
                        modifier = Modifier.fillMaxWidth().testTag("country.search"))
                    if (choices.isEmpty()) AccountNote("No countries found.", Modifier.padding(vertical = 20.dp))
                    key(query) {
                        LazyColumn(Modifier.fillMaxWidth().weight(1f), contentPadding = PaddingValues(vertical = 14.dp)) {
                            items(choices, key = { it.first }) { (code, country) ->
                                Row(
                                    Modifier.fillMaxWidth().heightIn(min = 50.dp).testTag("country.$code")
                                        .clickable { onPick(code); close() }.padding(vertical = 9.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(country, Modifier.weight(1f), fontSize = 16.sp, color = Ink)
                                    if (code == selected) Icon(Icons.Outlined.Check, "Selected", tint = Signal)
                                }
                                AccountDivider()
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun SupervisorProfile(vm: NewsVM, open: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var profile by remember(vm.base) { mutableStateOf(vm.me.optJSONObject("supervisor")) }
    var loading by remember { mutableStateOf(true) }
    var selectedCountry by rememberSaveable { mutableStateOf("") }
    var choosing by rememberSaveable { mutableStateOf(false) }
    var confirmed by rememberSaveable { mutableStateOf(false) }
    var submitting by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(vm.storageKey, vm.detailVersion, attempt) {
        loading = true
        error = ""
        try {
            profile = vm.request("supervisor")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.localizedMessage ?: "Connect to your news service to see your review history."
        } finally {
            loading = false
        }
    }

    profile?.let { info ->
        val status = info.str("status", "reader")
        val residence = info.str("country")
        val due = info.str("dueAt")
        AccountSection {
            Row(
                Modifier.heightIn(min = 53.dp).fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)
            ) {
                Icon(if (status == "active") Icons.Outlined.VerifiedUser else Icons.Outlined.Shield,
                    null, tint = Ink)
                Text(status.replaceFirstChar { it.uppercase() }, Modifier.weight(1f).testTag("supervisor.status"), color = Ink,
                    fontSize = 22.sp, fontWeight = FontWeight.Bold)
                if (loading) CircularProgressIndicator(Modifier.size(22.dp), color = Signal)
                else IconButton(enabled = !submitting, onClick = { attempt++; vm.refresh() }) {
                    Icon(Icons.Outlined.Refresh, "Refresh review status", tint = Muted)
                }
            }
            if (residence.isNotEmpty()) {
                AccountDivider()
                AccountValue("Country", countryLabel(residence))
            }
            if (due.isNotEmpty() && status in setOf("active", "paused")) {
                AccountDivider()
                AccountValue("Review by", stamp(due, true))
            }
            if (info.str("reason").isNotEmpty()) AccountNote(info.str("reason"), Modifier.padding(vertical = 8.dp))
            if (status == "pending") {
                AccountNote("Waiting for a reviewer to confirm your country of residence and an available seat.",
                    Modifier.padding(vertical = 8.dp))
                SelectionContainer {
                    AccountNote("Application ID · " + vm.me.str("id"), Modifier.padding(bottom = 10.dp))
                }
            }
        }
        AccountSection(
            "Eligibility",
            "Evaluate 10 different original posts in 30 days. Your own work, repeat votes and reposts of the same story do not count. Up to 10% of active voters can supervise. If no seat is available, applications wait."
        ) {
            AccountProgress("Distinct evaluations", info.optInt("streak"), info.optInt("required", 10),
                "supervisor.progress")
            AccountDivider()
            AccountValue("Seats filled", "${info.optInt("occupied")} of ${info.optInt("capacity")}")
        }

        if (status in setOf("reader", "rejected", "expired")) {
            AccountSection("Application") {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("supervisor.country")
                        .clickable(enabled = !submitting) { choosing = true },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(Icons.Outlined.LocationOn, null, tint = Signal, modifier = Modifier.size(21.dp))
                    Text("Residence", fontSize = 15.sp, color = Signal, modifier = Modifier.weight(1f))
                    Text(countryLabel(selectedCountry).ifBlank { "Choose country" }, fontSize = 14.sp,
                        color = Muted, modifier = Modifier.widthIn(max = 150.dp))
                    ProfileChevron()
                }
                AccountDivider()
                AccountSwitch("I live in this country and agree to review sources fairly.",
                    confirmed, "supervisor.confirmed", !submitting) { confirmed = it }
                AccountDivider()
                val eligible = info.optBoolean("canApply") && selectedCountry.isNotEmpty() && confirmed &&
                    !loading && !submitting && vm.online
                TextButton(
                    modifier = Modifier.testTag("supervisor.apply"),
                    enabled = eligible,
                    onClick = {
                        if (eligible) {
                            submitting = true
                            error = ""
                            val body = JSONObject().put("country", selectedCountry).put("confirmed", confirmed)
                            scope.launch {
                                try {
                                    profile = vm.request("supervisor", "POST", body)
                                    vm.refresh()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    error = e.localizedMessage ?: "Unable to submit your application."
                                } finally {
                                    submitting = false
                                }
                            }
                        }
                    }
                ) { Text(if (submitting) "Submitting…" else "Apply for review") }
            }
        }

        if (error.isNotEmpty()) AccountNote(error, warning = true)
        AccountSection("Local reviews") {
            Text(
                "Open a creator’s original post in your approved country and check its source. A supervisor judgment counts as one vote with ${info.optInt("weight", 3)}× weight. Other votes carry normal weight.",
                Modifier.padding(vertical = 10.dp), fontSize = 15.sp, lineHeight = 21.sp, color = Ink
            )
            AccountDivider()
            Text(
                "Review a new local story every 30 days to stay active. Automated mass judgments can revoke your role and trigger a recount. Disagreeing with the majority is allowed.",
                Modifier.padding(vertical = 10.dp), fontSize = 15.sp, lineHeight = 21.sp, color = Ink
            )
            if (status == "active") {
                val stories = vm.news.filter { item ->
                    val oversight = item.optJSONObject("oversight")
                    item.isCreatorOriginal() && oversight?.optBoolean("eligible") == true && oversight.isNull("myVerdict")
                }
                if (stories.isEmpty()) AccountNote("No new local stories to review.", Modifier.padding(vertical = 10.dp))
                stories.forEach { story ->
                    AccountDivider()
                    Text(story.str("title"), Modifier.fillMaxWidth().clickable { open(story.str("id")) }
                        .padding(vertical = 12.dp), fontSize = 15.sp, color = Signal)
                }
            }
        }
    } ?: AccountSection {
        if (loading) CircularProgressIndicator(Modifier.padding(14.dp).size(23.dp), color = Signal)
        else {
            AccountNote(error.ifBlank { "Connect to your news service to see your review history." },
                Modifier.padding(vertical = 12.dp))
            TextButton(onClick = { attempt++ }) { Text("Retry") }
        }
    }
    if (choosing) CountrySelection("Residence", "Choose country", selectedCountry,
        { selectedCountry = it; confirmed = false }, { choosing = false })
}
