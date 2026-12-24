package com.convx.music.playback.deepwave

import com.convx.music.playback.CrossfadeEnvelope
import com.convx.music.playback.DeepFadeCurve
import com.convx.music.playback.smart.TrackAnalysis
import com.convx.music.playback.smart.TransitionTrackInfo
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.roundToLong

/**
 * DeepWave's user-facing transition modes.
 *
 * The mode is stored as its own preference and mapped onto the engine's
 * existing crossfade / smart-AutoMix / DJ machinery in the Android service,
 * so older installs (and the queue-screen toggles) keep working: choosing a
 * mode here rewrites those underlying switches, and reading them when no
 * mode has been stored yet derives the mode from them.
 */
enum class DeepWaveTransitionMode {
    /** No fades at all: each track ends, silence (if any) happens, the next begins. */

    OFF,

    /**
     * True gapless playback with a 120 ms click-suppression micro-fade —
     * the right choice for live albums, classical works and gapless mixes
     * whose tracks were mastered as one continuous piece.
     */
    GAPLESS,

    /**
     * A shaped equal-power crossfade at the user-chosen length, beat-quantized
     * and silence-trimmed when analysis is available. Predictable and musical
     * for pop/rock queues where AutoMix's phrase matching has nothing to hold on to.
     */
    CROSSFADE,

    /**
     * DeepWave AutoMix, in the manner of Apple Music's AutoMix: the transition
     * is placed on the outgoing track's phrase/downbeat grid, the incoming
     * track is cued past its lead-in silence onto its first musical event,
     * fade length is sized in whole beats, loudness is matched across the
     * overlap, and the gain ride is smootherstep-eased so neither track has
     * an audible onset or cut-off edge. Where the evidence supports it, the
     * full smart planner (tempo matching, bass swap, vocal separation) takes
     * over the timing; this planner then supplies the curve and gains.
     */
    AUTOMIX,

    /** AutoMix plus the creative DJ layer (echo tails, filter rides, reverb washes). */
    DJ,
}

/**
 * Fade-length preset: scales the user's base fade (and, in AutoMix modes, the
 * minimum blend length in beats). Short keeps transitions snappy; Long lets
 * AutoMix stretch blends toward phrase-length overlaps.
 */
enum class DeepFadePreset(val scale: Double) {
    SHORT(0.55),
    CLASSIC(1.0),
    LONG(1.6),
}

/** Everything the planner needs from settings, in plain units. */
data class DeepWaveTransitionSettings(
    val mode: DeepWaveTransitionMode = DeepWaveTransitionMode.AUTOMIX,
    /** User-chosen base fade length in seconds (the Crossfade slider). AutoMix treats it as a floor. */
    val fadeSeconds: Double = 6.0,
    /** Short/Classic/Long multiplier over [fadeSeconds]. */
    val fadePreset: DeepFadePreset = DeepFadePreset.CLASSIC,
    /** Snap fade lengths to whole beats/bars and start fades on downbeats. */
    val beatSync: Boolean = true,
    /** Cue the incoming track past leading silence and anchor the fade to real content end. */
    val silenceTrim: Boolean = true,
    /** Balance the two tracks' loudness against each other across the overlap. */
    val loudnessMatch: Boolean = true,
    /** Fraction (0..1) of the measured loudness difference to correct. Partial on purpose. */
    val loudnessStrength: Double = 0.7,
    /** Use the smootherstep gain ride instead of linear-progress equal power. */
    val smoothFade: Boolean = true,
) {
    fun normalized(): DeepWaveTransitionSettings = copy(
        fadeSeconds = fadeSeconds.takeIf { it.isFinite() }?.coerceIn(MIN_FADE_SECONDS, MAX_FADE_SECONDS)
            ?: DEFAULT_FADE_SECONDS,
        loudnessStrength = loudnessStrength.takeIf { it.isFinite() }?.coerceIn(0.0, 1.0) ?: 0.7,
    )

    companion object {
        const val DEFAULT_FADE_SECONDS = 6.0
        const val MIN_FADE_SECONDS = 1.0
        const val MAX_FADE_SECONDS = 12.0
    }
}

/**
 * A fully-resolved transition between two tracks, ready for the audio engine.
 *
 * [incomingGain] / [outgoingGain] are the loudness-balancing multipliers to
 * apply *on top of* the fade envelope. They are pair-normalized (the louder
 * side is attenuated, never the quieter side pushed past unity) because a
 * player volume stage cannot exceed 1.0; steady-state loudness after the
 * handoff remains the job of the platform loudness enhancer.
 */
data class DeepWaveTransitionPlan(
    val mode: DeepWaveTransitionMode,
    val fadeMs: Long = 0L,
    /** On the outgoing track's timeline. */
    val transitionStartMs: Long = 0L,
    /** On the outgoing track's timeline; trailing silence is already excluded when trimming. */
    val transitionEndMs: Long = 0L,
    /** Where incoming playback starts; leading silence already excluded when trimming. */
    val incomingCueMs: Long = 0L,
    val curve: DeepFadeCurve = DeepFadeCurve.EQUAL_POWER,
    val incomingGain: Float = 1f,
    val outgoingGain: Float = 1f,
    /** Relative loudness correction applied to the incoming side, in dB (informational). */
    val incomingGainDb: Double = 0.0,
    val beatAligned: Boolean = false,
    val fadeBeats: Int = 0,
    val reason: String = "",
) {
    val isTransition: Boolean get() = fadeMs > 0L && mode != DeepWaveTransitionMode.OFF
}

/**
 * Plans DeepWave transitions from track analysis alone — no platform types.
 *
 * Degradation ladder, in order:
 *  1. Album played through in order (AutoMix/DJ modes) -> gapless micro-fade.
 *  2. Trusted tempo evidence -> beat-quantized fade, downbeat-snapped start.
 *  3. No usable analysis -> the user's timed fade, still silence-trimmed and
 *     loudness-matched when the curves needed for those are present.
 *  4. Nothing known about either track -> plain timed fade anchored to the
 *     file duration. A transition is never *blocked* into dead air: the
 *     failure mode of every rung is a shorter, simpler fade, not a gap.
 */
object DeepWaveTransitionPlanner {

    fun plan(
        current: TrackAnalysis = TrackAnalysis(),
        next: TrackAnalysis = TrackAnalysis(),
        currentDurationMs: Long = 0L,
        nextDurationMs: Long = 0L,
        settings: DeepWaveTransitionSettings = DeepWaveTransitionSettings(),
        currentTrack: TransitionTrackInfo? = null,
        nextTrack: TransitionTrackInfo? = null,
        albumSequential: Boolean = false,
        currentLoudnessDb: Double? = null,
        nextLoudnessDb: Double? = null,
    ): DeepWaveTransitionPlan {
        val cfg = settings.normalized()
        val durationSec = durationSeconds(current, currentDurationMs)
        if (durationSec <= 0.0 || cfg.mode == DeepWaveTransitionMode.OFF) {
            return DeepWaveTransitionPlan(mode = cfg.mode, reason = "deepwave-off-or-no-duration")
        }
        val nextDurationSec = durationSeconds(next, nextDurationMs)

        val gains = loudnessGains(current, next, cfg, currentLoudnessDb, nextLoudnessDb)
        val curve = if (cfg.smoothFade) DeepFadeCurve.SMOOTHERSTEP else DeepFadeCurve.EQUAL_POWER
        val cueSec = if (cfg.silenceTrim) incomingCueSeconds(next, nextDurationSec) else 0.0
        val contentEndSec = contentEndSeconds(current, durationSec, trim = cfg.silenceTrim)

        if (cfg.mode == DeepWaveTransitionMode.GAPLESS || isAlbumPlayThrough(cfg, current, currentTrack, nextTrack, albumSequential)) {
            val fadeMs = GAPLESS_FADE_MS
            return DeepWaveTransitionPlan(
                mode = cfg.mode,
                fadeMs = fadeMs,
                transitionStartMs = ((contentEndSec * 1000.0).roundToLong() - fadeMs).coerceAtLeast(0L),
                transitionEndMs = (contentEndSec * 1000.0).roundToLong(),
                incomingCueMs = (cueSec * 1000.0).roundToLong(),
                curve = DeepFadeCurve.EQUAL_POWER,
                incomingGain = gains.incoming,
                outgoingGain = gains.outgoing,
                incomingGainDb = gains.incomingDb,
                beatAligned = false,
                fadeBeats = 0,
                reason = if (cfg.mode == DeepWaveTransitionMode.GAPLESS) "deepwave-gapless" else "deepwave-album-gapless",
            )
        }

        // Analyzed anchors win over the naive "end of file" anchor when present.
        val mixOutSec = current.mixOutTime.takeIf {
            it.isFinite() && it > 0.0 && it < contentEndSec + 0.05 && it >= 5.0
        }
        val endSec = mixOutSec ?: contentEndSec
        // mixInTime defaults to 0.0 ("no analysis"), so 0 must not win over
        // the silence-trim cue — only a real analyzed mix-in point counts.
        val analyzedCueSec = next.mixInTime.takeIf {
            cfg.silenceTrim && it.isFinite() && it > 0.0 && (nextDurationSec <= 0.0 || it < nextDurationSec - 5.0)
        }
        val effectiveCueSec = analyzedCueSec ?: cueSec

        val bpm = trustedBpm(current)
        val beatSyncUsable = cfg.beatSync && bpm != null

        // Fade presets scale the requested length; AutoMix modes also raise
        // their minimum blend size (in whole beats) with the preset.
        val baseFadeSeconds = cfg.fadeSeconds * cfg.fadePreset.scale
        var fadeMs: Long
        var fadeBeats = 0
        if (beatSyncUsable) {
            val minBeats = when {
                cfg.mode == DeepWaveTransitionMode.CROSSFADE -> 4
                cfg.fadePreset == DeepFadePreset.SHORT -> 4
                cfg.fadePreset == DeepFadePreset.LONG -> 12
                else -> 8
            }
            fadeMs = CrossfadeEnvelope.beatQuantizedDurationMs(
                requestedMs = (baseFadeSeconds * 1000.0).roundToLong(),
                bpm = bpm,
                outgoingDurationMs = (durationSec * 1000.0).roundToLong(),
                minBeats = minBeats,
                maxBeats = 32,
            )
            fadeBeats = (fadeMs / (60_000.0 / bpm)).roundToLong().toInt()
        } else {
            fadeMs = CrossfadeEnvelope.durationMs(
                (baseFadeSeconds * 1000.0).roundToLong(),
                (durationSec * 1000.0).roundToLong(),
            )
            // Unanalyzed local files (no tempo, not even an energy curve):
            // cap the fade to a modest slice of the track instead of the
            // full user length, so a 30-second clip or interlude isn't
            // mostly crossfade. Analyzed-but-tempoless tracks keep the
            // user's length — their outro shape is known, just not the grid.
            if (bpm == null && current.energyCurve.isEmpty()) {
                val tierCapMs = (durationSec * UNKNOWN_TIER_FRACTION * 1000.0).roundToLong()
                    .coerceIn(UNKNOWN_TIER_MIN_MS, UNKNOWN_TIER_MAX_MS)
                fadeMs = minOf(fadeMs, tierCapMs)
            }
        }

        // Short tracks must not spend a third of their life fading.
        if (durationSec < SHORT_TRACK_SECONDS) {
            fadeMs = minOf(fadeMs, maxOf(MIN_FADE_MS, (durationSec * 1000.0 * 0.25).roundToLong()))
        }
        fadeMs = fadeMs.coerceIn(MIN_FADE_MS, (endSec * 1000.0).roundToLong().coerceAtLeast(MIN_FADE_MS))

        var startSec = endSec - fadeMs / 1000.0
        var beatAligned = false
        if (beatSyncUsable) {
            val snapped = snapToDownbeat(current, bpm, startSec, endSec, fadeMs / 1000.0)
            if (snapped != null) {
                startSec = snapped
                beatAligned = true
                fadeMs = ((endSec - startSec) * 1000.0).roundToLong().coerceAtLeast(MIN_FADE_MS)
                fadeBeats = (fadeMs / (60_000.0 / bpm)).roundToLong().toInt()
            }
        }
        startSec = startSec.coerceIn(0.0, max(0.0, endSec - MIN_FADE_MS / 1000.0))

        return DeepWaveTransitionPlan(
            mode = cfg.mode,
            fadeMs = fadeMs,
            transitionStartMs = (startSec * 1000.0).roundToLong(),
            transitionEndMs = (endSec * 1000.0).roundToLong(),
            incomingCueMs = (effectiveCueSec * 1000.0).roundToLong().coerceAtLeast(0L),
            curve = curve,
            incomingGain = gains.incoming,
            outgoingGain = gains.outgoing,
            incomingGainDb = gains.incomingDb,
            beatAligned = beatAligned,
            fadeBeats = fadeBeats,
            reason = when {
                beatSyncUsable && beatAligned -> "deepwave-beat-aligned"
                beatSyncUsable -> "deepwave-beat-quantized"
                else -> "deepwave-timed"
            },
        )
    }

    /** Gains-only view used when the smart planner owns the timing (AutoMix/DJ modes). */
    fun loudnessGains(
        current: TrackAnalysis,
        next: TrackAnalysis,
        settings: DeepWaveTransitionSettings = DeepWaveTransitionSettings(),
        currentLoudnessDb: Double? = null,
        nextLoudnessDb: Double? = null,
    ): LoudnessGains {
        if (!settings.loudnessMatch) return LoudnessGains()
        val outDb = currentLoudnessDb?.takeIf { it.isFinite() } ?: loudnessProxyDb(current) ?: return LoudnessGains()
        val inDb = nextLoudnessDb?.takeIf { it.isFinite() } ?: loudnessProxyDb(next) ?: return LoudnessGains()
        val strength = settings.loudnessStrength.coerceIn(0.0, 1.0)
        if (strength <= 0.0) return LoudnessGains()
        // Positive correctionDb means the incoming track is the quieter one and
        // wants to come up; negative means it wants to come down. Player volume
        // cannot exceed unity, so the pair is normalized by attenuating the
        // louder side instead — the *relative* balance the listener hears is
        // identical, and the platform enhancer owns the absolute level.
        val correctionDb = ((outDb - inDb) * strength).coerceIn(-MAX_LOUDNESS_CORRECTION_DB, MAX_LOUDNESS_CORRECTION_DB)
        return if (correctionDb >= 0.0) {
            LoudnessGains(
                incoming = 1f,
                outgoing = CrossfadeEnvelope.dbToLinear(-correctionDb).toFloat().coerceIn(0f, 1f),
                incomingDb = correctionDb,
            )
        } else {
            LoudnessGains(
                incoming = CrossfadeEnvelope.dbToLinear(correctionDb).toFloat().coerceIn(0f, 1f),
                outgoing = 1f,
                incomingDb = correctionDb,
            )
        }
    }

    data class LoudnessGains(
        val incoming: Float = 1f,
        val outgoing: Float = 1f,
        val incomingDb: Double = 0.0,
    )

    /**
     * Relative loudness proxy in dB from the full-band energy curve.
     * The analyzer's energy scale is arbitrary, so only *differences* between
     * two curves are meaningful — which is all loudness matching needs.
     */
    fun loudnessProxyDb(analysis: TrackAnalysis): Double? {
        val curve = analysis.energyCurve
        if (curve.isEmpty()) return null
        var sum = 0.0
        var count = 0
        for (sample in curve) {
            val e = sample.energy
            if (e.isFinite() && e > 0.0) {
                sum += e
                count++
            }
        }
        if (count == 0 || sum <= 0.0) return null
        val mean = sum / count
        return 10.0 * log10(mean)
    }

    private fun isAlbumPlayThrough(
        cfg: DeepWaveTransitionSettings,
        current: TrackAnalysis,
        currentTrack: TransitionTrackInfo?,
        nextTrack: TransitionTrackInfo?,
        albumSequential: Boolean,
    ): Boolean {
        // Only the hands-off modes earn automatic gapless albums; an explicit
        // CROSSFADE choice is always honoured.
        if (cfg.mode != DeepWaveTransitionMode.AUTOMIX && cfg.mode != DeepWaveTransitionMode.DJ) return false
        if (!albumSequential) return false
        val sameAlbum = when {
            currentTrack != null && nextTrack != null -> {
                (currentTrack.albumId.isNotBlank() && currentTrack.albumId == nextTrack.albumId) ||
                    (currentTrack.album.isNotBlank() && currentTrack.album == nextTrack.album && currentTrack.artist == nextTrack.artist)
            }
            else -> false
        }
        if (!sameAlbum) return false
        // An analyzed interior mix-out means this album track was mastered to
        // be mixed out of early; respect the analysis over the album rule.
        val durationSec = durationSeconds(current, 0L)
        val contentEnd = contentEndSeconds(current, durationSec, trim = true)
        val mixOut = current.mixOutTime
        val hasInteriorMixOut = mixOut.isFinite() && mixOut > 0.0 && mixOut < contentEnd - 1.0
        return !hasInteriorMixOut
    }

    private fun durationSeconds(analysis: TrackAnalysis, durationMs: Long): Double = when {
        durationMs > 0L -> durationMs / 1000.0
        analysis.duration.isFinite() && analysis.duration > 0.0 -> analysis.duration
        else -> 0.0
    }

    private fun contentEndSeconds(analysis: TrackAnalysis, durationSec: Double, trim: Boolean): Double {
        if (!trim || durationSec <= 0.0) return durationSec
        val contentEnd = analysis.contentEndTime
        if (!contentEnd.isFinite() || contentEnd <= 0.0) return durationSec
        // Guard against a bogus anchor discarding half the track.
        if (contentEnd < durationSec * 0.5) return durationSec
        return minOf(contentEnd, durationSec)
    }

    private fun incomingCueSeconds(next: TrackAnalysis, nextDurationSec: Double): Double {
        val candidates = listOfNotNull(next.audibleStartTime, next.pickupTime, next.firstBeat.takeIf { it.isFinite() && it >= 0.0 })
        val cue = candidates.firstOrNull { it.isFinite() && it >= 0.0 } ?: 0.0
        if (cue <= 0.0) return 0.0
        // A cue past halfway into the track is a bad analysis, not an intro.
        if (nextDurationSec > 0.0 && cue > nextDurationSec * 0.5) return 0.0
        return cue
    }

    private fun trustedBpm(analysis: TrackAnalysis): Double? {
        val interval = analysis.beatInterval
        val bpm = when {
            interval.isFinite() && interval > 0.0 -> 60.0 / interval
            analysis.bpm.isFinite() && analysis.bpm > 0.0 -> analysis.bpm
            else -> 0.0
        }
        if (bpm < MIN_BPM || bpm > MAX_BPM) return null
        // A tempo with neither confidence nor a measured grid is metadata, not
        // evidence: never beat-quantize on it. A measured grid (interval +
        // downbeats) may still be used at low confidence — sizing a fade in
        // whole beats is a forgiving use of a shaky grid.
        val confidence = analysis.beatConfidence.takeIf { it.isFinite() } ?: 0.0
        val hasMeasuredGrid = analysis.beatInterval.isFinite() && analysis.beatInterval > 0.0 && analysis.downbeats.isNotEmpty()
        if (confidence < BEAT_SYNC_MIN_CONFIDENCE && !hasMeasuredGrid) return null
        return bpm
    }

    private fun snapToDownbeat(
        analysis: TrackAnalysis,
        bpm: Double,
        targetStartSec: Double,
        endSec: Double,
        fadeSec: Double,
    ): Double? {
        val downbeats = analysis.downbeats.filter { it.isFinite() && it >= 0.0 }
        if (downbeats.isEmpty()) return null
        val beatSec = 60.0 / bpm
        val tolerance = max(1.0, beatSec * 2)
        val earliest = max(0.0, endSec - fadeSec * 1.5)
        var best: Double? = null
        var bestDistance = Double.POSITIVE_INFINITY
        for (downbeat in downbeats) {
            if (downbeat < earliest) continue
            if (downbeat > endSec - 0.25) continue
            val distance = abs(downbeat - targetStartSec)
            if (distance <= tolerance && distance < bestDistance) {
                best = downbeat
                bestDistance = distance
            }
        }
        return best
    }

    const val GAPLESS_FADE_MS = 120L
    const val MIN_FADE_MS = 100L
    const val MAX_LOUDNESS_CORRECTION_DB = 6.0

    private const val UNKNOWN_TIER_FRACTION = 0.08
    private const val UNKNOWN_TIER_MIN_MS = 1_500L
    private const val UNKNOWN_TIER_MAX_MS = 8_000L

    private const val SHORT_TRACK_SECONDS = 20.0
    private const val MIN_BPM = 40.0
    private const val MAX_BPM = 220.0
    private const val BEAT_SYNC_MIN_CONFIDENCE = 0.2
}
