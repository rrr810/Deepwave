package com.convx.music.playback.deepwave

import com.convx.music.playback.smart.TrackAnalysis
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.min

/**
 * One candidate track for a DeepWave DJ set, reduced to the features the
 * ordering actually scores: tempo, key, loudness and mean energy.
 * Unanalyzed tracks carry zeroes/nulls and score neutrally everywhere —
 * they are placed, but never preferred over a track that is known to mix.
 */
data class DjSetTrack(
    val id: String,
    val durationMs: Long = 0L,
    val bpm: Double = 0.0,
    val beatConfidence: Double = 0.0,
    val key: String = "",
    val keyConfidence: Double = 0.0,
    /** Relative loudness proxy in dB (see [DeepWaveTransitionPlanner.loudnessProxyDb]). */
    val loudnessDb: Double? = null,
    /** Mean energy-curve value in the analyzer's own scale; only ratios matter. */
    val energy: Double? = null,
    val artist: String = "",
) {
    /** Tempo evidence strong enough to order by. Mirrors the transition planner's bar. */
    val isAnalysed: Boolean
        get() = bpm.isFinite() && bpm in 40.0..220.0 && beatConfidence >= MIN_BEAT_CONFIDENCE

    /** A key we may actually mix by: present and past the planner's trust bar. */
    val hasTrustedKey: Boolean
        get() = key.isNotBlank() && keyConfidence >= MIN_KEY_CONFIDENCE

    companion object {
        const val MIN_BEAT_CONFIDENCE = 0.2
        const val MIN_KEY_CONFIDENCE = 0.25
    }
}

/** Builds a [DjSetTrack] from a track analysis, preferring the measured beat interval. */
fun djSetTrack(
    id: String,
    analysis: TrackAnalysis,
    durationMs: Long = 0L,
    artist: String = "",
): DjSetTrack {
    val interval = analysis.beatInterval
    val bpm = when {
        interval.isFinite() && interval > 0.0 -> 60.0 / interval
        analysis.bpm.isFinite() && analysis.bpm > 0.0 -> analysis.bpm
        else -> 0.0
    }
    val energies = analysis.energyCurve.map { it.energy }.filter { it.isFinite() && it > 0.0 }
    return DjSetTrack(
        id = id,
        durationMs = durationMs,
        bpm = bpm,
        beatConfidence = analysis.beatConfidence,
        key = analysis.key,
        keyConfidence = analysis.keyConfidence,
        loudnessDb = DeepWaveTransitionPlanner.loudnessProxyDb(analysis),
        energy = if (energies.isEmpty()) null else energies.sum() / energies.size,
        artist = artist,
    )
}

data class DjSetOptions(
    /** How many tracks the set should contain at most. */
    val targetCount: Int = 30,
    /** Stop once the cumulative duration reaches this (0 = unlimited). */
    val targetDurationMs: Long = 0L,
)

/**
 * Orders a library into a DJ set where every consecutive pair is chosen to
 * transition well: close (octave-folded) tempi first, harmonically related
 * keys, gradual loudness/energy movement instead of cliffs, and no
 * same-artist back-to-backs when anything else qualifies.
 *
 * Greedy nearest-neighbour from the seed with deterministic tie-breaking
 * (score, then id), so the same library always produces the same set.
 * This is the offline sibling of the AI set builder: no network, no prompt —
 * just the analyses the transition engine already trusts.
 */
object DeepWaveDjSetPlanner {

    fun order(
        tracks: List<DjSetTrack>,
        seedId: String? = null,
        options: DjSetOptions = DjSetOptions(),
    ): List<String> {
        if (tracks.isEmpty()) return emptyList()
        val byId = tracks.associateBy { it.id }
        val remaining = tracks.toMutableList()

        val seed = seedId?.let { byId[it] }
            ?: remaining.maxWithOrNull(
                compareBy<DjSetTrack> { if (it.isAnalysed) 1 else 0 }
                    .thenBy { it.beatConfidence }
                    .thenBy { it.durationMs }
                    .thenBy { it.id },
            )
            ?: return emptyList()

        val ordered = mutableListOf<String>()
        var current = seed
        remaining.remove(seed)
        ordered += seed.id
        var cumulativeMs = seed.durationMs

        val maxCount = options.targetCount.coerceAtLeast(1)
        while (remaining.isNotEmpty() && ordered.size < maxCount) {
            if (options.targetDurationMs > 0L && cumulativeMs >= options.targetDurationMs) break
            var best: DjSetTrack? = null
            var bestScore = Double.NEGATIVE_INFINITY
            for (candidate in remaining) {
                val score = pairScore(current, candidate)
                if (score > bestScore || (score == bestScore && best != null && candidate.id < best.id)) {
                    bestScore = score
                    best = candidate
                }
            }
            val next = best ?: break
            ordered += next.id
            cumulativeMs += next.durationMs
            current = next
            remaining.remove(next)
        }
        return ordered
    }

    /**
     * How well [next] follows [current] in a mix, 0..~1. Tempo dominates
     * (half the weight), then key, then energy/loudness smoothness.
     */
    fun pairScore(current: DjSetTrack, next: DjSetTrack): Double {
        var score = 0.0

        val tempoScore = if (current.isAnalysed && next.isAnalysed) {
            val ratio = foldedTempoRatio(current.bpm, next.bpm)
            1.0 - (abs(1.0 - ratio) / TEMPO_TOLERANCE).coerceIn(0.0, 1.0)
        } else {
            NEUTRAL
        }
        score += W_TEMPO * tempoScore

        val keyScore = if (current.hasTrustedKey && next.hasTrustedKey) {
            val distance = keyDistance(current.key, next.key)
            if (distance == null) NEUTRAL else 1.0 - (distance / 6.0).coerceIn(0.0, 1.0)
        } else {
            NEUTRAL
        }
        score += W_KEY * keyScore

        val currentEnergy = current.energy
        val nextEnergy = next.energy
        val energyScore = if (currentEnergy != null && nextEnergy != null && currentEnergy > 0.0 && nextEnergy > 0.0) {
            val dbDiff = abs(10.0 * log10(nextEnergy / currentEnergy))
            1.0 - (dbDiff / ENERGY_TOLERANCE_DB).coerceIn(0.0, 1.0)
        } else {
            NEUTRAL
        }
        score += W_ENERGY * energyScore

        val currentLoudness = current.loudnessDb
        val nextLoudness = next.loudnessDb
        val loudnessScore = if (currentLoudness != null && nextLoudness != null) {
            val dbDiff = abs(nextLoudness - currentLoudness)
            1.0 - (dbDiff / LOUDNESS_TOLERANCE_DB).coerceIn(0.0, 1.0)
        } else {
            NEUTRAL
        }
        score += W_LOUDNESS * loudnessScore

        // Known-good mixes beat unknown ones at equal feature scores, and
        // back-to-back same-artist is saved for when nothing else qualifies.
        if (next.isAnalysed) score += ANALYSED_BONUS
        if (current.artist.isNotBlank() && next.artist.isNotBlank() && current.artist == next.artist) {
            score -= SAME_ARTIST_PENALTY
        }
        return score
    }

    private fun foldedTempoRatio(currentBpm: Double, nextBpm: Double): Double {
        var ratio = nextBpm / currentBpm
        while (ratio > 1.5) ratio /= 2.0
        while (ratio < 0.67) ratio *= 2.0
        return ratio
    }

    private val KEY_INDEX = mapOf(
        "C" to 0, "C♯" to 1, "D♭" to 1, "D" to 2, "D♯" to 3, "E♭" to 3,
        "E" to 4, "F" to 5, "F♯" to 6, "G♭" to 6, "G" to 7, "G♯" to 8,
        "A♭" to 8, "A" to 9, "A♯" to 10, "B♭" to 10, "B" to 11,
    )

    private fun keyDistance(left: String, right: String): Int? {
        fun split(key: String): Pair<Int?, String?> {
            val parts = key.trim().split(' ')
            return KEY_INDEX[parts.firstOrNull()] to parts.getOrNull(1)
        }
        val (leftIndex, leftMode) = split(left)
        val (rightIndex, rightMode) = split(right)
        if (leftIndex == null || rightIndex == null) return null
        val pitch = min((leftIndex - rightIndex + 12) % 12, (rightIndex - leftIndex + 12) % 12)
        return pitch + if (leftMode != null && rightMode != null && leftMode != rightMode) 1 else 0
    }

    private const val NEUTRAL = 0.5
    private const val W_TEMPO = 0.45
    private const val W_KEY = 0.25
    private const val W_ENERGY = 0.20
    private const val W_LOUDNESS = 0.10
    private const val TEMPO_TOLERANCE = 0.08
    private const val ENERGY_TOLERANCE_DB = 6.0
    private const val LOUDNESS_TOLERANCE_DB = 6.0
    private const val ANALYSED_BONUS = 0.05
    private const val SAME_ARTIST_PENALTY = 0.15
}
