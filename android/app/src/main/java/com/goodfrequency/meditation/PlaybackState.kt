package com.goodfrequency.meditation

import java.util.Locale

data class PlaybackState(
    val mode: String = "strike",
    val timbre: String = "fork",
    val timbreLabel: String = "튜닝 포크",
    val freq: Double = 432.0,
    val intervalSeconds: Int = 14,
    val sustainActive: Boolean = false,
    val intervalActive: Boolean = false,
    val hasActiveAudio: Boolean = false,
    val stopping: Boolean = false,
    val canPlayFromNotification: Boolean = false
) {
    companion object {
        private val STRING_REGEX = """"([a-zA-Z0-9_]+)"\s*:\s*"((?:\\.|[^"\\])*)"""".toRegex()
        private val BOOL_REGEX = """"([a-zA-Z0-9_]+)"\s*:\s*(true|false)""".toRegex()
        private val NUMBER_REGEX = """"([a-zA-Z0-9_]+)"\s*:\s*(-?\d+(?:\.\d+)?)""".toRegex()

        fun fromJson(raw: String): PlaybackState {
            if (raw.isBlank()) {
                return PlaybackState()
            }
            val strings = HashMap<String, String>()
            for (match in STRING_REGEX.findAll(raw)) {
                strings[match.groupValues[1]] = unescapeJson(match.groupValues[2])
            }
            val bools = HashMap<String, Boolean>()
            for (match in BOOL_REGEX.findAll(raw)) {
                bools[match.groupValues[1]] = match.groupValues[2] == "true"
            }
            val numbers = HashMap<String, Double>()
            for (match in NUMBER_REGEX.findAll(raw)) {
                match.groupValues[2].toDoubleOrNull()?.let { numbers[match.groupValues[1]] = it }
            }

            val rawMode = strings["mode"] ?: "strike"
            val mode = if (rawMode == "sustain" || rawMode == "interval" || rawMode == "strike") rawMode else "strike"
            val rawTimbre = strings["timbre"] ?: "fork"
            val timbre = if (rawTimbre == "bowl" || rawTimbre == "bell" || rawTimbre == "fork") rawTimbre else "fork"
            val defaultLabel = when (timbre) {
                "bowl" -> "싱잉볼"
                "bell" -> "청동 종소리"
                else -> "튜닝 포크"
            }
            val freq = (numbers["freq"] ?: 432.0).coerceIn(40.0, 1024.0)
            val intervalSec = (numbers["intervalSeconds"]?.toInt() ?: 14).coerceIn(1, 30)
            val canPlay = bools["canPlayFromNotification"] ?: (mode == "sustain" || mode == "interval")

            return PlaybackState(
                mode = mode,
                timbre = timbre,
                timbreLabel = strings["timbreLabel"]?.takeIf { it.isNotBlank() } ?: defaultLabel,
                freq = freq,
                intervalSeconds = intervalSec,
                sustainActive = bools["sustainActive"] ?: false,
                intervalActive = bools["intervalActive"] ?: false,
                hasActiveAudio = bools["hasActiveAudio"] ?: false,
                stopping = bools["stopping"] ?: false,
                canPlayFromNotification = canPlay
            )
        }

        private fun unescapeJson(value: String): String {
            if (!value.contains('\\')) {
                return value
            }
            val out = StringBuilder(value.length)
            var i = 0
            while (i < value.length) {
                val ch = value[i]
                if (ch == '\\' && i + 1 < value.length) {
                    val next = value[i + 1]
                    when (next) {
                        '"' -> out.append('"')
                        '\\' -> out.append('\\')
                        '/' -> out.append('/')
                        'n' -> out.append('\n')
                        'r' -> out.append('\r')
                        't' -> out.append('\t')
                        'u' -> {
                            if (i + 5 < value.length) {
                                val hex = value.substring(i + 2, i + 6)
                                hex.toIntOrNull(16)?.let { out.append(it.toChar()) }
                                i += 4
                            }
                        }
                        else -> out.append(next)
                    }
                    i += 2
                } else {
                    out.append(ch)
                    i += 1
                }
            }
            return out.toString()
        }
    }
}

enum class NotificationActionKind {
    PLAY,
    STOP_GENTLE,
    EXIT
}

data class NotificationActionSpec(
    val kind: NotificationActionKind,
    val label: String
)

data class NotificationUiSpec(
    val title: String,
    val contentText: String,
    val ongoing: Boolean,
    val needsWakeLock: Boolean,
    val needsIntervalHeartbeat: Boolean,
    val actions: List<NotificationActionSpec>
)

object NotificationSpecBuilder {
    fun build(state: PlaybackState): NotificationUiSpec {
        val freqText = String.format(Locale.US, "%.1f", state.freq)
        val title = "$freqText Hz · ${state.timbreLabel}"

        val contentText = when {
            state.stopping -> "조용히 멈추는 중 (3.3초)…"
            state.sustainActive -> "지속 울림 재생 중"
            state.intervalActive -> "자동 반복 중 (${state.intervalSeconds}초 간격)"
            state.hasActiveAudio -> "여운 울림 중"
            state.mode == "sustain" -> "대기 중 · 지속 울림"
            state.mode == "interval" -> "대기 중 · 자동 반복 (${state.intervalSeconds}초)"
            else -> "대기 중 · 단발 타격"
        }

        val needsWakeLock = state.sustainActive || state.intervalActive || state.hasActiveAudio || state.stopping
        val needsIntervalHeartbeat = state.intervalActive
        val canPlay = state.canPlayFromNotification && (state.mode == "sustain" || state.mode == "interval")

        val actions = if (canPlay) {
            listOf(
                NotificationActionSpec(NotificationActionKind.PLAY, "재생"),
                NotificationActionSpec(NotificationActionKind.STOP_GENTLE, "정지"),
                NotificationActionSpec(NotificationActionKind.EXIT, "프로그램 끄기")
            )
        } else {
            listOf(
                NotificationActionSpec(NotificationActionKind.STOP_GENTLE, "정지"),
                NotificationActionSpec(NotificationActionKind.EXIT, "프로그램 끄기")
            )
        }

        return NotificationUiSpec(
            title = title,
            contentText = contentText,
            ongoing = needsWakeLock,
            needsWakeLock = needsWakeLock,
            needsIntervalHeartbeat = needsIntervalHeartbeat,
            actions = actions
        )
    }

    fun shouldKeepServiceRunning(
        state: PlaybackState,
        isActivityInForeground: Boolean,
        keepPausedWidgetInBackground: Boolean
    ): Boolean {
        val spec = build(state)
        if (spec.needsWakeLock) {
            return true
        }
        if (isActivityInForeground) {
            return false
        }
        val canPlay = state.canPlayFromNotification && (state.mode == "sustain" || state.mode == "interval")
        return keepPausedWidgetInBackground && canPlay
    }
}
