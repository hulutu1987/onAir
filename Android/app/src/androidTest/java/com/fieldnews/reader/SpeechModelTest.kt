package com.fieldnews.reader

import android.speech.SpeechRecognizer
import android.util.Log
import android.util.Base64
import org.json.JSONObject
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

// Optional English model check, on a test device only. Never reads the microphone.
// files/test.pcm must contain the synthetic "public library" sample described in README.
@RunWith(AndroidJUnit4::class)
class SpeechModelTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    @Test fun transcribeSyntheticRecording() {
        val app=ui.activity
        val sample=File(app.filesDir, "test.pcm")
        assumeTrue("Needs an English device and PCM test fixture", sample.isFile && android.os.Build.VERSION.SDK_INT>=33)
        assumeTrue("No Android speech provider",SpeechRecognizer.isOnDeviceRecognitionAvailable(app))
        val bytes=sample.readBytes()
        val text=runBlocking {
            withTimeout(205000L) { withContext(Dispatchers.Main) {
                val voice=ArticleVoice(this)
                try { voice.recognize(app,bytes) }
                catch (_:SpeechPackRequired) {
                    // Simulate the user tapping Download, then retrying after the provider reconnects.
                    delay(1500)
                    Log.i("NewsmanSpeechTest",voice.download(app))
                    delay(2500)
                    voice.recognize(app,bytes)
                }
            }}
        }
        Log.i("NewsmanSpeechTest","Synthetic sample recognized: $text")
        assertTrue(text.contains("library",true))
        // Exercise the same comment/media API on a new guest in the in-memory fixture only.
        val endpoint="http://127.0.0.1:18791"
        val vm=app.vm
        val prior=vm.base
        try {
            ui.runOnIdle { assertTrue(vm.changeService(endpoint)) }
            ui.waitUntil(15_000) { vm.online && !vm.refreshing && vm.base==endpoint && vm.top.isNotEmpty() }
            val path="stories/"+vm.top.first().str("id")+"/comments"
            val wave=articleWave(bytes)
            runBlocking(Dispatchers.Main) {
                assertEquals(endpoint,vm.base)
                val body=JSONObject().put("text","").put("transcript",text)
                    .put("voice",Base64.encodeToString(wave,Base64.NO_WRAP))
                val page=vm.request(path,"POST",body)
                val comment=page.optJSONArray("comments").objects().first { it.str("transcript")==text }
                val row=path+"/"+comment.getString("id")
                try {
                    val recovered=vm.request(row+"/voice").getString("voice")
                    assertArrayEquals(wave,Base64.decode(recovered,Base64.NO_WRAP))
                    assertEquals(wave.size-44,bytes.size)
                } finally { vm.request(row,"DELETE") }
            }
        } finally {ui.runOnIdle {vm.changeService(prior)}}
    }
}
