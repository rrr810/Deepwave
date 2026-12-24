/**
 * Convx Project (C) 2026
 * Licensed under GPL-3.0 | See git history for contributors
 */

package com.convx.music.playback

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import com.convx.music.playback.PlaybackSleepTimer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.pow

/**
 * Sleep timer with a gentle fade-out (DeepWave): in the last
 * [FADE_OUT_MS] before a timed timer expires, playback volume ramps down
 * instead of cutting to silence mid-phrase. The ramp only ever touches the
 * player while [fadingOut] is owned by this timer, clearing/starting the
 * timer restores full volume immediately, and after the timer pauses
 * playback the volume is restored so a manual resume is not silent.
 *
 * Crossfade note: during a transition the crossfade controller owns both
 * players' volumes. If a fade-out and a transition overlap, the controller's
 * per-tick volume writes win while it is FADING; the sleep ramp resumes
 * afterwards on whichever player is current.
 */
class SleepTimer(
    private val scope: CoroutineScope,
    var player: Player,
    private val fadeOutEnabled: () -> Boolean = { true },
) : Player.Listener {
    private val policy = PlaybackSleepTimer(
        scope = scope,
        nowMillis = System::currentTimeMillis,
        pausePlayback = { pauseAndRestore() },
    )
    val sharedPolicy: PlaybackSleepTimer get() = policy

    var triggerTime by mutableLongStateOf(-1L)
        private set
    var pauseWhenSongEnd by mutableStateOf(false)
        private set
    val isActive: Boolean
        get() = policy.state.value.isActive

    /** True only while this timer is actively ramping volume down. */
    private var fadingOut = false

    init {
        scope.launch {
            policy.state.collect { state ->
                triggerTime = state.triggerTimeMs
                pauseWhenSongEnd = state.pauseWhenTrackEnds
            }
        }
        scope.launch {
            while (isActive) {
                tickFadeOut()
                delay(FADE_TICK_MS)
            }
        }
    }

    fun start(minute: Int) {
        restoreVolume()
        policy.start(minute)
    }

    /** Also called when crossfade swaps the session player. */
    fun notifySongTransition() = pauseAtSongEnd()

    fun clear() {
        policy.clear()
        restoreVolume()
    }

    override fun onMediaItemTransition(
        mediaItem: MediaItem?,
        reason: Int,
    ) {
        pauseAtSongEnd()
    }

    override fun onPlaybackStateChanged(
        @Player.State playbackState: Int,
    ) {
        if (playbackState == Player.STATE_ENDED) pauseAtSongEnd()
    }

    private fun pauseAtSongEnd() {
        policy.onTrackEnded()
    }

    private fun tickFadeOut() {
        if (!fadeOutEnabled()) {
            if (fadingOut) restoreVolume()
            return
        }
        val trigger = triggerTime
        if (trigger < 0L) {
            if (fadingOut) restoreVolume()
            return
        }
        if (!player.isPlaying) {
            if (fadingOut) restoreVolume()
            return
        }
        val remainingMs = trigger - System.currentTimeMillis()
        when {
            remainingMs <= 0L -> Unit // The policy pause is imminent; pauseAndRestore owns the tail.
            remainingMs < FADE_OUT_MS -> {
                fadingOut = true
                val fraction = (remainingMs.toFloat() / FADE_OUT_MS).coerceIn(0f, 1f)
                // Ease-in ramp: most of the audible drop happens late, so the
                // last seconds feel like the music receding rather than a switch.
                val volume = fraction.toDouble().pow(1.5).toFloat().coerceIn(0f, 1f)
                runCatching { player.volume = volume }
            }
            fadingOut -> restoreVolume()
        }
    }

    private fun pauseAndRestore() {
        runCatching { player.pause() }
        if (!fadingOut) return
        fadingOut = false
        scope.launch {
            delay(RESTORE_AFTER_PAUSE_MS)
            runCatching { player.volume = 1f }
        }
    }

    private fun restoreVolume() {
        if (!fadingOut) return
        fadingOut = false
        runCatching { player.volume = 1f }
    }

    private companion object {
        const val FADE_OUT_MS = 10_000L
        const val FADE_TICK_MS = 250L
        const val RESTORE_AFTER_PAUSE_MS = 600L
    }
}
