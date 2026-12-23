package com.fieldnews.reader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EditorVideoTest {
    private val video = "video/avc" to 9_136_989L
    private val audio = "audio/mp4a-latm" to 9_136_000L
    private val metadata = "application/octet-stream" to 0L

    @Test fun recorderMetadataIsNeverSentToTheMuxer() {
        assertEquals(listOf(0), videoTrackIndices(listOf(video, metadata, metadata)))
        assertEquals(listOf(0), videoTrackIndices(listOf(video)))
        assertEquals(listOf(1, 3), videoTrackIndices(listOf(metadata, audio, metadata, video)))
        assertEquals(listOf(0, 1), videoTrackIndices(listOf(video, audio, "text/vtt" to 0L)))
    }

    @Test fun metadataDoesNotHideInvalidMediaOrSilentlyMuteAudio() {
        for (tracks in listOf(
            listOf(metadata), listOf(metadata, audio), listOf(video, video, metadata),
            listOf(video, metadata, audio, audio), listOf(video, "audio/opus" to 1L),
            listOf(video, "audio/mp4a-latm" to 0L), listOf("video/hevc" to 1L, metadata),
            listOf("video/avc" to 30_000_001L, metadata), listOf(video, "" to 0L)
        )) assertTrue(videoTrackIndices(tracks).isEmpty())
    }

    @Test fun exportedBrandsMustMatchServerAllowList() {
        assertTrue(mp4Header("0000ftypmp420001".toByteArray()))
        assertTrue(mp4Header("0000ftypiso60001".toByteArray()))
        assertFalse(mp4Header("0000ftypiso70001".toByteArray()))
    }
}
