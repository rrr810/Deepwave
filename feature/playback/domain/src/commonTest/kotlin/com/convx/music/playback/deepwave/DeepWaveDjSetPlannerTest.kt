package com.convx.music.playback.deepwave

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class DeepWaveDjSetPlannerTest {
    private fun track(
        id: String,
        bpm: Double = 120.0,
        confidence: Double = 0.9,
        key: String = "C major",
        keyConfidence: Double = 0.9,
        energy: Double? = 10.0,
        loudnessDb: Double? = 10.0,
        durationMs: Long = 200_000L,
        artist: String = "",
    ) = DjSetTrack(
        id = id,
        durationMs = durationMs,
        bpm = bpm,
        beatConfidence = confidence,
        key = key,
        keyConfidence = keyConfidence,
        loudnessDb = loudnessDb,
        energy = energy,
        artist = artist,
    )

    private val unknown = DjSetTrack(id = "unknown")

    @Test
    fun seedPlaysFirst() {
        val ordered = DeepWaveDjSetPlanner.order(
            tracks = listOf(track("a"), track("b", bpm = 121.0), track("c", bpm = 90.0)),
            seedId = "b",
        )
        assertEquals("b", ordered.first())
        assertEquals(3, ordered.size)
    }

    @Test
    fun nearestTempoIsPickedNext() {
        val ordered = DeepWaveDjSetPlanner.order(
            tracks = listOf(
                track("seed", bpm = 120.0),
                track("far", bpm = 90.0),
                track("near", bpm = 121.0),
                unknown,
            ),
            seedId = "seed",
        )
        assertEquals("near", ordered[1])
        // The unanalyzed track is placed, but after known-good neighbours.
        assertEquals("unknown", ordered.last())
        assertEquals(4, ordered.size)
    }

    @Test
    fun compatibleKeyBeatsClashingKeyAtSimilarTempo() {
        val ordered = DeepWaveDjSetPlanner.order(
            tracks = listOf(
                track("seed", bpm = 120.0, key = "C major"),
                // Same key, tempo 2 bpm off.
                track("samekey", bpm = 122.0, key = "C major"),
                // Tempo-perfect but a tritone away.
                track("clash", bpm = 120.0, key = "F♯ major"),
            ),
            seedId = "seed",
        )
        assertEquals("samekey", ordered[1])
    }

    @Test
    fun energyCliffIsAvoidedWhenAlternativesExist() {
        val ordered = DeepWaveDjSetPlanner.order(
            tracks = listOf(
                track("seed", bpm = 120.0, energy = 10.0, loudnessDb = 10.0),
                track("similar", bpm = 121.0, energy = 11.0, loudnessDb = 10.4),
                track("cliff", bpm = 121.0, energy = 100.0, loudnessDb = 20.0),
            ),
            seedId = "seed",
        )
        assertEquals("similar", ordered[1])
    }

    @Test
    fun sameArtistIsNotPlayedBackToBackWhenAlternativesExist() {
        val ordered = DeepWaveDjSetPlanner.order(
            tracks = listOf(
                track("seed", bpm = 120.0, artist = "Waves"),
                track("sametwin", bpm = 120.5, artist = "Waves"),
                track("other", bpm = 119.0, artist = "Tides"),
            ),
            seedId = "seed",
        )
        assertEquals("other", ordered[1])
    }

    @Test
    fun targetCountAndDurationAreRespected() {
        val tracks = (0..9).map { track("t$it", bpm = 120.0 + it) }
        val byCount = DeepWaveDjSetPlanner.order(tracks, options = DjSetOptions(targetCount = 4))
        assertEquals(4, byCount.size)

        val byDuration = DeepWaveDjSetPlanner.order(
            tracks,
            options = DjSetOptions(targetCount = 30, targetDurationMs = 450_000L),
        )
        // 200 s tracks: seed + two more reaches 600 s >= 450 s, then stops.
        assertEquals(3, byDuration.size)
    }

    @Test
    fun emptyAndSingletonInputsAreSafe() {
        assertEquals(emptyList(), DeepWaveDjSetPlanner.order(emptyList()))
        assertEquals(listOf("only"), DeepWaveDjSetPlanner.order(listOf(track("only"))))
    }

    @Test
    fun orderingIsDeterministic() {
        val tracks = listOf(
            track("seed", bpm = 120.0),
            track("b", bpm = 120.0),
            track("a", bpm = 120.0),
            unknown.copy(id = "u"),
        )
        val first = DeepWaveDjSetPlanner.order(tracks, seedId = "seed")
        val second = DeepWaveDjSetPlanner.order(tracks.reversed(), seedId = "seed")
        assertEquals(first, second)
        assertTrue(first.size == 4)
    }
}
