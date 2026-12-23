package com.fieldnews.reader

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private const val safetyNotice = "Cloudflare Workers AI checks submissions for abuse. It receives titles, summaries, text, captions, linked authors’ names, images, portraits, comments and voice transcripts. We don’t send it your contact details, credentials, audio or video files. Human moderators review videos."
private const val termsNotice = "Only share content you have the right to publish. Harassment, sexual material, graphic violence and child exploitation are prohibited. You can report posts and block contributors."

@Composable
private fun PolicyLink(vm: NewsVM, title: String, path: String) {
    val context = LocalContext.current
    TextButton(onClick = { openWeb(context, vm, "$publicSite/$path") },
        modifier = Modifier.testTag("policy.$path")) {
        Text(title, color = Ocean)
    }
}

@Composable
internal fun PrivacyChoices(vm: NewsVM, done: () -> Unit) {
    val id = vm.me.str("id")
    val approved = vm.contributionAllowed
    AccountSection("Community participation",
        "Reading and on-device translation work without permission. You can change your choices here at any time. Withdrawing stops future submissions on this device.") {
        AccountValue("AI safety checks", if (approved) "Allowed" else "Off")
        HorizontalDivider(color = Hairline)
        Text(safetyNotice, Modifier.padding(vertical = 10.dp), fontSize = 15.sp, lineHeight = 21.sp, color = Ink)
        if (approved) TextButton(onClick = { vm.consent.set(id, false) }, modifier = Modifier.testTag("consent.withdraw")) {
            Text("Withdraw permission", color = Signal)
        } else TextButton(onClick = { done(); vm.allowContribution() }, modifier = Modifier.testTag("consent.review")) {
            Text("Review permissions", color = Ocean)
        }
    }
    AccountSection("Policies & help") {
        for ((label, path) in listOf(
            "Privacy policy" to "privacy",
            "Community terms" to "terms",
            "Contact the newsroom" to "support",
            "Report a copyright issue" to "copyright",
            "Account deletion help" to "delete-account"
        )) PolicyLink(vm, label, path)
    }
}

@Composable
private fun ConsentOption(label: String, tag: String, checked: Boolean, change: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
        .toggleable(checked, role = Role.Checkbox, onValueChange = change).testTag(tag).padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Checkbox(checked, onCheckedChange = null)
        Text(label, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, lineHeight = 19.sp, color = Ink)
    }
}

@Composable
internal fun ConsentPrompt(vm: NewsVM) {
    val reader = vm.consent.requestedFor ?: return
    if (vm.me.str("id") != reader || vm.switchingAccount) {
        LaunchedEffect(reader) { vm.consent.dismiss() }
        return
    }
    var terms by remember(reader) { mutableStateOf(false) }
    var safety by remember(reader) { mutableStateOf(false) }
    val dismiss = { vm.consent.dismiss() }
    AlertDialog(onDismissRequest = dismiss, containerColor = Color.White,
        title = { Text("Before you contribute", color = Ink) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                Text("You can keep reading without agreeing.", color = Muted)
                Text(termsNotice, color = Ink)
                Text(safetyNotice, color = Ink)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    PolicyLink(vm, "Terms", "terms")
                    PolicyLink(vm, "Privacy policy", "privacy")
                }
                ConsentOption("I agree to the Community terms", "consent.terms", terms) { terms = it }
                ConsentOption("I consent to AI safety checks by Cloudflare Workers AI", "consent.ai", safety) { safety = it }
            }
        },
        confirmButton = {
            Button(onClick = {
                if (terms && safety && reader == vm.me.str("id") && !vm.switchingAccount) {
                    vm.consent.set(reader, true)
                    vm.message("Permissions saved. Submit again when ready.")
                }
            }, enabled = terms && safety, modifier = Modifier.testTag("consent.accept")) { Text("Agree and continue") }
        },
        dismissButton = { TextButton(onClick = dismiss, modifier = Modifier.testTag("consent.decline")) { Text("Continue reading") } })
}
