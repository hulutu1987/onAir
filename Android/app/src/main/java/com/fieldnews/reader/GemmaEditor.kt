package com.fieldnews.reader

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun GemmaEditor(
    request: GemmaEdit, available: Boolean, current: Boolean,
    send: suspend (GemmaEdit) -> EditorText, discard: () -> Unit, apply: (EditorText) -> Unit
) {
    // Keep consent and suggestions in this dialog only. Rotation, cancellation
    // and account changes never resend the manuscript or apply a suggestion.
    val scope = rememberCoroutineScope()
    var working by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var suggestion by remember { mutableStateOf<EditorText?>(null) }
    val proposal = suggestion
    val issue = when {
        !current -> "Your draft changed. Close this window to review the latest version."
        !available -> "Gemma is unavailable. Your draft hasn’t changed."
        else -> failure
    }
    AlertDialog(
        onDismissRequest = discard,
        title = { Text(if (proposal == null) "Edit with Gemma" else "Review Gemma’s suggestion") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                when {
                    issue != null -> Text(issue)
                    working -> {
                        LinearProgressIndicator(Modifier.fillMaxWidth(), color = Signal)
                        Text("Preparing a suggestion…")
                    }
                    proposal == null -> {
                        Text("Send this headline, story text and format to Cloudflare through onAir so Google Gemma 4 can suggest edits? Photos, video and profile details are excluded.")
                        Text("Remove sensitive information from the text first. You’ll review the result before applying it.")
                        Text("${request.text.gemmaBytes()} / 9,600 UTF-8 bytes", color = Muted)
                    }
                    else -> {
                        Text("Check names, facts and quotes before using this edit. Gemma can make mistakes.")
                        if (proposal == request.text) Text("No changes suggested.")
                        else Text("Suggested text", fontWeight = FontWeight.SemiBold, color = Signal)
                        ReviewText(proposal)
                        if (proposal != request.text) {
                            HorizontalDivider()
                            Text("Original", fontWeight = FontWeight.SemiBold, color = Muted)
                            ReviewText(request.text)
                        }
                    }
                }
            }
        },
        dismissButton = { TextButton(onClick = discard) { Text(if (proposal != null) "Discard" else "Cancel") } },
        confirmButton = {
            if (issue == null && !working) {
                if (proposal == null) TextButton(onClick = {
                    if (working) return@TextButton
                    working = true
                    scope.launch {
                        try { suggestion = send(request) }
                        catch (error: CancellationException) { throw error }
                        catch (error: Exception) {
                            failure = when ((error as? ServiceError)?.code) {
                                413 -> "Shorten the headline and story to 9,600 UTF-8 bytes combined. Your draft hasn’t changed."
                                429 -> "Gemma’s request limit was reached. Try later. Your draft hasn’t changed."
                                else -> "No usable suggestion was returned. Your draft hasn’t changed."
                            }
                        } finally { working = false }
                    }
                }) { Text("Send to Gemma") }
                else if (proposal != request.text)
                    TextButton(onClick = { apply(proposal) }) { Text("Apply changes") }
            }
        }
    )
}

@Composable
private fun ReviewText(text: EditorText) {
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(text.title, fontWeight = FontWeight.Bold)
            Text(text.body)
        }
    }
}
