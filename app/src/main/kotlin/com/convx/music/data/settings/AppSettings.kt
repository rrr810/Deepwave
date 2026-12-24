package com.convx.music.data.settings

/**
 * Convenience object that re-exports PlaybackSettings properties so
 * CrossfadeController's `AppSettings.crossfadeSeconds` calls resolve
 * without changing every call site.
 */
object AppSettings {
    val crossfadeSeconds get() = PlaybackSettings.crossfadeSeconds
    val playbackSpeed get() = PlaybackSettings.playbackSpeed
    val smartFadeEnabled get() = PlaybackSettings.smartFadeEnabled
    val smartMixInProgress get() = PlaybackSettings.smartMixInProgress
    val smartTransitionWindow get() = PlaybackSettings.smartTransitionWindow
    val smartAnalysis get() = PlaybackSettings.smartAnalysis
    val audioCacheLimitBytes get() = PlaybackSettings.audioCacheLimitBytes

    // DeepWave transition system (see PlaybackSettings).
    val transitionMode get() = PlaybackSettings.transitionMode
    val beatSyncTransitions get() = PlaybackSettings.beatSyncTransitions
    val silenceTrimTransitions get() = PlaybackSettings.silenceTrimTransitions
    val loudnessMatchTransitions get() = PlaybackSettings.loudnessMatchTransitions
    val loudnessMatchStrength get() = PlaybackSettings.loudnessMatchStrength
    val smoothFadeTransitions get() = PlaybackSettings.smoothFadeTransitions
    val fadePreset get() = PlaybackSettings.fadePreset
    val abLoopStartMs get() = PlaybackSettings.abLoopStartMs
    val abLoopEndMs get() = PlaybackSettings.abLoopEndMs

    fun deepWaveSettings() = PlaybackSettings.deepWaveSettings()

    const val DEFAULT_CACHE_LIMIT_BYTES = 512L * 1024 * 1024
}
