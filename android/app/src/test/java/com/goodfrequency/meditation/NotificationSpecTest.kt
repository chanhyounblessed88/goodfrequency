package com.goodfrequency.meditation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationSpecTest {

    @Test
    fun parseSustainPlayingState_returnsThreeButtonsAndWakeLock() {
        val raw = """
            {"mode":"sustain","timbre":"bowl","timbreLabel":"싱잉볼","freq":432.0,"intervalSeconds":20,"sustainActive":true,"intervalActive":false,"hasActiveAudio":true,"stopping":false,"canPlayFromNotification":true}
        """.trimIndent()
        val state = PlaybackState.fromJson(raw)
        val spec = NotificationSpecBuilder.build(state)

        assertEquals("432.0 Hz · 싱잉볼", spec.title)
        assertEquals("지속 울림 재생 중", spec.contentText)
        assertTrue(spec.ongoing)
        assertTrue(spec.needsWakeLock)
        assertFalse(spec.needsIntervalHeartbeat)
        assertEquals(3, spec.actions.size)
        assertEquals(listOf("재생", "정지", "프로그램 끄기"), spec.actions.map { it.label })
    }

    @Test
    fun parseIntervalPlayingState_enablesHeartbeatAndThreeButtons() {
        val raw = """
            {"mode":"interval","timbre":"bell","timbreLabel":"청동 종소리","freq":136.1,"intervalSeconds":26,"sustainActive":false,"intervalActive":true,"hasActiveAudio":true,"stopping":false,"canPlayFromNotification":true}
        """.trimIndent()
        val state = PlaybackState.fromJson(raw)
        val spec = NotificationSpecBuilder.build(state)

        assertEquals("136.1 Hz · 청동 종소리", spec.title)
        assertTrue(spec.contentText.contains("26초"))
        assertTrue(spec.needsWakeLock)
        assertTrue(spec.needsIntervalHeartbeat)
        assertEquals(3, spec.actions.size)
        assertEquals(NotificationActionKind.PLAY, spec.actions[0].kind)
        assertEquals(NotificationActionKind.STOP_GENTLE, spec.actions[1].kind)
        assertEquals(NotificationActionKind.EXIT, spec.actions[2].kind)
    }

    @Test
    fun sustainStoppingState_showsGentleStopCopyAndKeepsWakeLock() {
        val raw = """
            {"mode":"sustain","timbre":"fork","timbreLabel":"튜닝 포크","freq":528.0,"intervalSeconds":14,"sustainActive":false,"intervalActive":false,"hasActiveAudio":true,"stopping":true,"canPlayFromNotification":true}
        """.trimIndent()
        val spec = NotificationSpecBuilder.build(PlaybackState.fromJson(raw))

        assertTrue(spec.contentText.contains("3.3초"))
        assertTrue(spec.needsWakeLock)
        assertTrue(spec.ongoing)
        assertEquals(3, spec.actions.size)
    }

    @Test
    fun sustainIdleState_releasesWakeLockWhileKeepingThreeButtons() {
        val raw = """
            {"mode":"sustain","timbre":"bowl","timbreLabel":"싱잉볼","freq":432.0,"intervalSeconds":20,"sustainActive":false,"intervalActive":false,"hasActiveAudio":false,"stopping":false,"canPlayFromNotification":true}
        """.trimIndent()
        val spec = NotificationSpecBuilder.build(PlaybackState.fromJson(raw))

        assertFalse(spec.needsWakeLock)
        assertFalse(spec.ongoing)
        assertEquals(3, spec.actions.size)
        assertEquals(listOf("재생", "정지", "프로그램 끄기"), spec.actions.map { it.label })
    }

    @Test
    fun strikeMode_omitsPlayButtonAndShowsTwoButtons() {
        val raw = """
            {"mode":"strike","timbre":"fork","timbreLabel":"튜닝 포크","freq":432.0,"intervalSeconds":14,"sustainActive":false,"intervalActive":false,"hasActiveAudio":true,"stopping":false,"canPlayFromNotification":false}
        """.trimIndent()
        val spec = NotificationSpecBuilder.build(PlaybackState.fromJson(raw))

        assertEquals(2, spec.actions.size)
        assertEquals(listOf("정지", "프로그램 끄기"), spec.actions.map { it.label })
        assertTrue(spec.needsWakeLock)
    }

    @Test
    fun malformedJson_fallsBackSafely() {
        val state = PlaybackState.fromJson("{broken")
        assertEquals("strike", state.mode)
        assertEquals(432.0, state.freq, 0.01)
        assertEquals(2, NotificationSpecBuilder.build(state).actions.size)
    }
}
