package com.convx.music.data.settings

import com.convx.music.playback.deepwave.DeepFadePreset
import com.convx.music.playback.deepwave.DeepWaveTransitionMode
import com.convx.music.playback.deepwave.DeepWaveTransitionSettings

/**
 * Playback speed multiplier exposed to the UI. MutableState so
 * CrossfadeController can read it without a settings round-trip.
 */
object PlaybackSettings {
    val playbackSpeed = androidx.compose.runtime.mutableFloatStateOf(1f)
    val crossfadeSeconds = androidx.compose.runtime.mutableFloatStateOf(0f)
    val smartFadeEnabled = androidx.compose.runtime.mutableStateOf(true)
    val smartMixInProgress = androidx.compose.runtime.mutableStateOf(false)
    val smartTransitionWindow = androidx.compose.runtime.mutableStateOf<TransitionWindow?>(null)
    val smartAnalysis = androidx.compose.runtime.mutableStateOf(SmartAnalysis())

    // DeepWave transition system: kept as plain mutable state next to the
    // legacy fields above so CrossfadeController can snapshot a complete
    // DeepWaveTransitionSettings on every tick without Flow plumbing.
    // MusicService's transition-preference observer is the only writer.
    val transitionMode = androidx.compose.runtime.mutableStateOf(DeepWaveTransitionMode.CROSSFADE)
    val beatSyncTransitions = androidx.compose.runtime.mutableStateOf(true)
    val silenceTrimTransitions = androidx.compose.runtime.mutableStateOf(true)
    val loudnessMatchTransitions = androidx.compose.runtime.mutableStateOf(true)
    val loudnessMatchStrength = androidx.compose.runtime.mutableFloatStateOf(0.7f)
    val smoothFadeTransitions = androidx.compose.runtime.mutableStateOf(true)
    val fadePreset = androidx.compose.runtime.mutableStateOf(DeepFadePreset.CLASSIC)

    // A-B loop points for the current track (-1 = unset). Written by
    // MusicService's setAbLoopStart/End (which also stamp the track id);
    // the service ticker performs the loop seek.
    val abLoopStartMs = androidx.compose.runtime.mutableLongStateOf(-1L)
    val abLoopEndMs = androidx.compose.runtime.mutableLongStateOf(-1L)

    /** Snapshot of the current DeepWave transition settings for the planner. */
    fun deepWaveSettings(): DeepWaveTransitionSettings = DeepWaveTransitionSettings(
        mode = transitionMode.value,
        fadeSeconds = crossfadeSeconds.floatValue.toDouble(),
        fadePreset = fadePreset.value,
        beatSync = beatSyncTransitions.value,
        silenceTrim = silenceTrimTransitions.value,
        loudnessMatch = loudnessMatchTransitions.value,
        loudnessStrength = loudnessMatchStrength.floatValue.toDouble(),
        smoothFade = smoothFadeTransitions.value,
    )

    /** Cache budget for AudioCache in bytes. */
    val audioCacheLimitBytes = androidx.compose.runtime.mutableLongStateOf(512L * 1024 * 1024)
}
