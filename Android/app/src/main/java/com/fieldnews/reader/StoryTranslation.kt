package com.fieldnews.reader

import com.google.mlkit.nl.languageid.LanguageIdentification
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.Translator
import com.google.mlkit.nl.translate.TranslatorOptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

// The detector can return a region/script tag, a tentative match or "und" on short headlines.
internal fun storySource(
    sample: String, tag: String?, confidence: Float, englishEdition: Boolean
): String? {
    val code = tag?.substringBefore('-')?.lowercase()?.takeUnless { it.isBlank() || it == "und" }
    val letters = sample.filter(Char::isLetter)
    if (letters.isEmpty()) return null
    val han = letters.count { it in '\u3400'..'\u9FFF' }
    val kana = letters.count { it in '\u3040'..'\u30FF' }
    val hangul = letters.count { it in '\uAC00'..'\uD7AF' }
    if (hangul * 3 >= letters.length) return "ko"
    if (kana > 0 && (han + kana) * 2 >= letters.length) return "ja"
    if (han * 2 >= letters.length && kana + hangul == 0) {
        return if (code == "ja" && confidence >= .8f) "ja" else "zh"
    }
    if (code != null && confidence >= .50f) return code
    // englishRank applies to the lead article only, never to a related publisher's excerpt.
    if (englishEdition && letters.all { it in 'a'..'z' || it in 'A'..'Z' || it in '\u00C0'..'\u024F' }) return "en"
    return code?.takeIf { confidence >= .35f }
}

internal data class StoryTranslation(
    val text: Map<String, String> = emptyMap(),
    val loading: Boolean = false,
    val preparing: Boolean = false,
    val retry: Boolean = false,
    val unsupported: Boolean = false
) {
    fun display(source: String, original: Boolean): String =
        if (original) source else text[source]?.takeIf { it.isNotBlank() } ?: source
}

// Detect the headline together with its lead. Names, timestamps, credits and publisher
// attributions never enter the model. Preserve section identity and paragraph breaks.
internal suspend fun translateSections(
    main: List<String>, excerpts: List<String>, target: String, englishEdition: Boolean,
    identify: suspend (String, Boolean) -> String?,
    translate: suspend (String, String) -> String,
    update: (StoryTranslation) -> Unit,
    alternate: List<String> = emptyList()
) {
    var state = StoryTranslation(loading = true)
    // A second newsroom's headline and paragraphs form their own language
    // sample. In particular, they cannot inherit the first story's English rank.
    val sections = buildList {
        add(main)
        if (alternate.isNotEmpty()) add(alternate)
        excerpts.distinct().filterNot { it in main || it in alternate }.forEach { add(listOf(it)) }
    }
    for ((index, parts) in sections.withIndex()) {
        currentCoroutineContext().ensureActive()
        val sample = parts.joinToString("\n").take(3000)
        if (sample.none(Char::isLetter)) continue
        try {
            val source = identify(sample, index == 0 && englishEdition)
            if (source == null) {
                state = state.copy(unsupported = true)
                continue
            }
            if (source == target) continue
            for (part in parts) {
                val result = part.lines().map { line ->
                    when {
                        line.none(Char::isLetter) -> line
                        source == "en" && target == "zh" -> {
                            HeadlineTranslation.translate(line) { prepared -> translate(source, prepared) }
                        }
                        else -> translate(source, line).also { check(it.isNotBlank()) }
                    }
                }.joinToString("\n")
                currentCoroutineContext().ensureActive()
                if (result != part) state = state.copy(text = state.text + (part to result))
                update(state)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            state = state.copy(retry = true)
        }
    }
    currentCoroutineContext().ensureActive()
    update(state.copy(loading = false))
}

internal suspend fun translateStory(
    main: List<String>, excerpts: List<String>, language: String, englishEdition: Boolean,
    alternate: List<String> = emptyList(),
    update: (StoryTranslation) -> Unit
) {
    val target = TranslateLanguage.fromLanguageTag(language)
    if (target == null) {
        update(StoryTranslation(unsupported = true))
        return
    }
    val detector = LanguageIdentification.getClient()
    val translators = mutableMapOf<String, Translator>()
    val unavailable = mutableSetOf<String>()
    var state = StoryTranslation(loading = true)
    try {
        translateSections(main, excerpts, target, englishEdition,
            identify = { sample, english ->
                val best = detector.identifyPossibleLanguages(sample).await().maxByOrNull { it.confidence }
                storySource(sample, best?.languageTag, best?.confidence ?: 0f, english)
                    ?.let { TranslateLanguage.fromLanguageTag(it) }
            },
            translate = { source, line ->
                check(source !in unavailable)
                val translator = translators.getOrPut(source) {
                    val options = TranslatorOptions.Builder().setSourceLanguage(source).setTargetLanguage(target).build()
                    Translation.getClient(options).also { client ->
                        update(state.copy(preparing = true))
                        try {
                            // This also checks the local model. A newly installed phone must
                            // not need a second, manual translation request to prepare it.
                            withTimeoutOrNull(120_000L) {
                                try { client.downloadModelIfNeeded().await() }
                                catch (cancelled: CancellationException) { throw cancelled }
                                catch (_: Exception) { delay(1500); client.downloadModelIfNeeded().await() }
                                true
                            } ?: error("Model not ready")
                        } catch (failure: Exception) {
                            unavailable += source
                            client.close()
                            throw failure
                        }
                        update(state)
                    }
                }
                translator.translate(line).await()
            },
            update = { state = it; update(it) }, alternate = alternate)
    } finally {
        translators.values.forEach { it.close() }
        detector.close()
    }
}
