package com.convx.music.playback

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.roundToLong
import kotlin.math.sin

/**
 * How fade progress is eased before it becomes gain.
 *
 * [EQUAL_POWER] is the classic constant-power curve on linear progress: correct
 * total energy for uncorrelated material, but its slope jumps at both ends of
 * the fade, which listeners hear as a faint "step" when a track enters or
 * leaves underneath the other one.
 *
 * [SMOOTHERSTEP] runs the same equal-power law over a quintic S-curve
 * (6t^5 - 15t^4 + 10t^3). The eased progress has zero first *and* second
 * derivative at both ends, so the incoming track arrives with no audible
 * onset and the outgoing track leaves with no audible tail-off edge. This is
 * the curve DeepWave AutoMix uses by default.
 *
 * [RAISED_COSINE] eases with a Hann-shaped ramp: gentler than linear at the
 * ends, without slowing the middle as much as the quintic.
 */
enum class DeepFadeCurve {
    EQUAL_POWER,
    SMOOTHERSTEP,
    RAISED_COSINE,
}

/**
 * Equal-power gains and duration rules shared by platform audio engines.
 *
 * DeepWave additions on top of the original equal-power behaviour:
 *  - [easeProgress] / curve-aware gain overloads for shaped fades,
 *  - [beatQuantizedDurationMs] so a fade can be sized in whole beats/phrases
 *    instead of an arbitrary number of seconds,
 *  - [dbToLinear] for loudness-matching gains expressed in decibels.
 *
 * The original no-curve overloads keep their exact original behaviour.
 */
object CrossfadeEnvelope {
    fun incomingGain(progress: Float): Float = sin(safeProgress(progress) * PI.toFloat() / 2f)

    fun outgoingGain(progress: Float): Float = cos(safeProgress(progress) * PI.toFloat() / 2f)

    /** Equal-power incoming gain for an already-eased [progress] value. */
    fun incomingGain(progress: Float, curve: DeepFadeCurve): Float =
        incomingGain(easeProgress(progress, curve))

    /** Equal-power outgoing gain for an already-eased [progress] value. */
    fun outgoingGain(progress: Float, curve: DeepFadeCurve): Float =
        outgoingGain(easeProgress(progress, curve))

    /**
     * Maps linear fade progress onto the curve's eased progress.
     * [DeepFadeCurve.EQUAL_POWER] is the identity, preserving legacy behaviour.
     */
    fun easeProgress(progress: Float, curve: DeepFadeCurve): Float {
        val t = safeProgress(progress)
        return when (curve) {
            DeepFadeCurve.EQUAL_POWER -> t
            DeepFadeCurve.SMOOTHERSTEP -> {
                // Quintic smootherstep: 6t^5 - 15t^4 + 10t^3, factored for stability.
                val t2 = t * t
                val t3 = t2 * t
                (t3 * (t * (t * 6f - 15f) + 10f)).coerceIn(0f, 1f)
            }
            DeepFadeCurve.RAISED_COSINE -> {
                val eased = 0.5f - 0.5f * cos(t * PI.toFloat())
                eased.coerceIn(0f, 1f)
            }
        }
    }

    fun progress(elapsedMs: Long, durationMs: Long): Float {
        if (durationMs <= 0L) return 1f
        return (elapsedMs.coerceAtLeast(0L).toFloat() / durationMs).coerceIn(0f, 1f)
    }

    fun durationMs(configuredMs: Long, outgoingDurationMs: Long): Long {
        val configured = configuredMs.coerceAtLeast(0L)
        if (outgoingDurationMs <= 0L) return configured
        return minOf(configured, outgoingDurationMs / 3L)
    }

    /**
     * Sizes a fade in whole beats/phrases near [requestedMs].
     *
     * Beat-quantized fades land on bar lines instead of mid-beat, which is the
     * single biggest difference between a "fade" and a "transition": the ear
     * forgives a long blend, but not one that uncouples the two grids halfway
     * through a beat. The result is snapped to a multiple of [beatsPerPhrase]
     * beats (one 4/4 bar by default), clamped to [[minBeats], [maxBeats]], and
     * finally capped by [durationMs]'s one-third-of-track rule when the
     * outgoing length is known.
     *
     * Returns [requestedMs] (duration-capped) when [bpm] is unusable, so
     * callers can treat "no tempo evidence" as "plain timed fade".
     */
    fun beatQuantizedDurationMs(
        requestedMs: Long,
        bpm: Double,
        outgoingDurationMs: Long = 0L,
        minBeats: Int = 4,
        maxBeats: Int = 32,
        beatsPerPhrase: Int = 4,
    ): Long {
        val plain = durationMs(requestedMs, outgoingDurationMs)
        if (!bpm.isFinite() || bpm <= 0.0 || plain <= 0L) return plain
        val beatMs = 60_000.0 / bpm
        val requestedBeats = (plain / beatMs).toDouble()
        val phrase = beatsPerPhrase.coerceAtLeast(1)
        val snappedBeats = (kotlin.math.round(requestedBeats / phrase) * phrase)
            .toInt()
            .coerceIn(minBeats.coerceAtLeast(1), maxBeats.coerceAtLeast(minBeats.coerceAtLeast(1)))
        val quantized = (snappedBeats * beatMs).roundToLong()
        // Never let quantization stretch a short track past the plain cap by much:
        // re-apply the duration cap, but allow one phrase of slack for very short fades.
        return if (outgoingDurationMs > 0L) {
            minOf(quantized, durationMs(requestedMs, outgoingDurationMs) + (phrase * beatMs).roundToLong())
                .coerceAtLeast(1L)
        } else {
            quantized.coerceAtLeast(1L)
        }
    }

    /** Amplitude multiplier for a gain expressed in decibels, clamped to a sane ±24 dB. */
    fun dbToLinear(db: Double): Double {
        if (!db.isFinite()) return 1.0
        val clamped = db.coerceIn(-24.0, 24.0)
        return 10.0.pow10(clamped / 20.0)
    }

    /** Linear amplitude multiplier [dbToLinear] needs a power-of-ten helper on every platform. */
    private fun Double.pow10(exponent: Double): Double = kotlin.math.exp(exponent * ln(10.0))

    private fun safeProgress(progress: Float): Float =
        if (progress.isNaN()) 0f else progress.coerceIn(0f, 1f)
}
