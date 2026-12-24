package com.convx.music.playback.deepwave

import com.convx.music.playback.DeepFadeCurve
import com.convx.music.playback.smart.EnergySample
import com.convx.music.playback.smart.TrackAnalysis
import com.convx.music.playback.smart.TransitionTrackInfo
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DeepWaveTransitionPlannerTest {
    private fun settings(
        mode: DeepWaveTransitionMode = DeepWaveTransitionMode.CROSSFADE,
        fadeSeconds: Double = 6.0,
        beatSync: Boolean = true,
        silenceTrim: Boolean = true,
        loudnessMatch: Boolean = true,
    ) = DeepWaveTransitionSettings(
        mode = mode,
        fadeSeconds = fadeSeconds,
        beatSync = beatSync,
        silenceTrim = silenceTrim,
        loudnessMatch = loudnessMatch,
    )

    private fun analyzed(
        bpm: Double = 120.0,
        confidence: Double = 0.9,
        downbeatOffset: Double = 0.0,
        duration: Double = 200.0,
        contentEndTime: Double = 0.0,
        audibleStartTime: Double? = null,
        energy: Double? = null,
    ) = TrackAnalysis(
        status = TrackAnalysis.STATUS_READY,
        duration = duration,
        bpm = bpm,
        beatInterval = 60.0 / bpm,
        beatConfidence = confidence,
        downbeats = if (bpm > 0) (0..120).map { downbeatOffset + it * 4 * 60.0 / bpm } else emptyList(),
        audibleStartTime = audibleStartTime,
        contentEndTime = contentEndTime,
        energyCurve = energy?.let { e -> (0..20).map { EnergySample(time = it.toDouble(), energy = e) } } ?: emptyList(),
    )

    private fun albumTrack(id: String) = TransitionTrackInfo(
        id = id,
        durationMs = 200_000L,
        title = id,
        artist = "The Waves",
        album = "Deep End",
        albumId = "album-1",
    )

    @Test
    fun offModeNeverTransitions() {
        val plan = DeepWaveTransitionPlanner.plan(
            currentDurationMs = 200_000L,
            settings = settings(mode = DeepWaveTransitionMode.OFF),
        )
        assertFalse(plan.isTransition)
        assertEquals(0L, plan.fadeMs)
    }

    @Test
    fun unknownDurationNeverTransitions() {
        val plan = DeepWaveTransitionPlanner.plan(settings = settings())
        assertFalse(plan.isTransition)
    }

    @Test
    fun timedCrossfadeWithoutAnalysisUsesUserLengthAtTrackEnd() {
        val plan = DeepWaveTransitionPlanner.plan(
            currentDurationMs = 200_000L,
            settings = settings(),
        )
        assertEquals(6_000L, plan.fadeMs)
        assertEquals(200_000L, plan.transitionEndMs)
        assertEquals(194_000L, plan.transitionStartMs)
        assertEquals(0L, plan.incomingCueMs)
        assertEquals(DeepFadeCurve.SMOOTHERSTEP, plan.curve)
        assertFalse(plan.beatAligned)
    }

    @Test
    fun silenceTrimAnchorsToContentEndAndCuesPastLeadingSilence() {
        val plan = DeepWaveTransitionPlanner.plan(
            current = analyzed(contentEndTime = 195.0),
            next = analyzed(audibleStartTime = 2.5),
            currentDurationMs = 200_000L,
            nextDurationMs = 180_000L,
            settings = settings(),
        )
        assertEquals(195_000L, plan.transitionEndMs)
        assertEquals(2_500L, plan.incomingCueMs)
    }

    @Test
    fun beatSyncSizesFadeInWholeBarsAndSnapsStartToDownbeat() {
        val plan = DeepWaveTransitionPlanner.plan(
            current = analyzed(downbeatOffset = 0.4),
            currentDurationMs = 200_000L,
            settings = settings(),
        )
        // 6 s at 120 bpm is exactly 12 beats; the nearest bar line to the
        // 194.0 s target is 194.4 s, inside tolerance, so the fade shortens
        // to 5.6 s rather than starting mid-beat.
        assertTrue(plan.beatAligned)
        assertEquals(194_400L, plan.transitionStartMs)
        assertEquals(5_600L, plan.fadeMs)
        assertEquals(200_000L, plan.transitionEndMs)
    }

    @Test
    fun beatSyncOffKeepsTimedFadeEvenWithAnalysis() {
        val plan = DeepWaveTransitionPlanner.plan(
            current = analyzed(),
            currentDurationMs = 200_000L,
            settings = settings(beatSync = false),
        )
        assertFalse(plan.beatAligned)
        assertEquals(6_000L, plan.fadeMs)
        assertEquals(194_000L, plan.transitionStartMs)
    }

    @Test
    fun metadataTempoWithoutGridNeverBeatQuantizes() {
        val metadataOnly = TrackAnalysis(
            status = TrackAnalysis.STATUS_READY,
            duration = 200.0,
            bpm = 121.0,
            beatConfidence = 0.0,
        )
        val plan = DeepWaveTransitionPlanner.plan(
            current = metadataOnly,
            currentDurationMs = 200_000L,
            settings = settings(),
        )
        assertFalse(plan.beatAligned)
        assertEquals(6_000L, plan.fadeMs)
    }

    @Test
    fun shortTracksDoNotSpendAThirdOfTheirLifeFading() {
        val plan = DeepWaveTransitionPlanner.plan(
            currentDurationMs = 12_000L,
            settings = settings(),
        )
        assertTrue(plan.fadeMs <= 3_000L, "fade was ${plan.fadeMs}ms")
        assertTrue(plan.fadeMs >= 100L)
    }

    @Test
    fun gaplessModeUsesMicroFadeAndTrimsCue() {
        val plan = DeepWaveTransitionPlanner.plan(
            next = analyzed(audibleStartTime = 1.25),
            currentDurationMs = 200_000L,
            nextDurationMs = 180_000L,
            settings = settings(mode = DeepWaveTransitionMode.GAPLESS),
        )
        assertEquals(DeepWaveTransitionPlanner.GAPLESS_FADE_MS, plan.fadeMs)
        assertEquals(1_250L, plan.incomingCueMs)
        assertEquals("deepwave-gapless", plan.reason)
    }

    @Test
    fun automixPlaysAlbumsThroughGaplesslyButExplicitCrossfadeDoesNot() {
        val automix = DeepWaveTransitionPlanner.plan(
            currentTrack = albumTrack("a"),
            nextTrack = albumTrack("b"),
            currentDurationMs = 200_000L,
            settings = settings(mode = DeepWaveTransitionMode.AUTOMIX),
            albumSequential = true,
        )
        assertEquals(DeepWaveTransitionPlanner.GAPLESS_FADE_MS, automix.fadeMs)
        assertEquals("deepwave-album-gapless", automix.reason)

        val crossfade = DeepWaveTransitionPlanner.plan(
            currentTrack = albumTrack("a"),
            nextTrack = albumTrack("b"),
            currentDurationMs = 200_000L,
            settings = settings(mode = DeepWaveTransitionMode.CROSSFADE),
            albumSequential = true,
        )
        assertEquals(6_000L, crossfade.fadeMs)
    }

    @Test
    fun loudnessMatchAttenuatesTheLouderSideOfThePair() {
        // Outgoing mean energy 100 vs incoming 25: incoming is ~6 dB quieter in
        // proxy terms; at 0.7 strength the outgoing side is ducked ~4.2 dB.
        val quietIncoming = DeepWaveTransitionPlanner.plan(
            current = analyzed(energy = 100.0),
            next = analyzed(energy = 25.0),
            currentDurationMs = 200_000L,
            settings = settings(),
        )
        assertEquals(1f, quietIncoming.incomingGain)
        assertTrue(quietIncoming.outgoingGain in 0.55f..0.70f, "outgoingGain=${quietIncoming.outgoingGain}")
        assertTrue(quietIncoming.incomingGainDb > 0.0)

        // Reversed: the incoming track is the loud one and is pulled down.
        val loudIncoming = DeepWaveTransitionPlanner.plan(
            current = analyzed(energy = 25.0),
            next = analyzed(energy = 100.0),
            currentDurationMs = 200_000L,
            settings = settings(),
        )
        assertEquals(1f, loudIncoming.outgoingGain)
        assertTrue(loudIncoming.incomingGain in 0.55f..0.70f, "incomingGain=${loudIncoming.incomingGain}")
        assertTrue(abs(loudIncoming.incomingGainDb + quietIncoming.incomingGainDb) < 0.01)
    }

    @Test
    fun loudnessMatchOffLeavesGainsAtUnity() {
        val plan = DeepWaveTransitionPlanner.plan(
            current = analyzed(energy = 100.0),
            next = analyzed(energy = 1.0),
            currentDurationMs = 200_000L,
            settings = settings(loudnessMatch = false),
        )
        assertEquals(1f, plan.incomingGain)
        assertEquals(1f, plan.outgoingGain)
    }

    @Test
    fun fadePresetsScaleTheRequestedFade() {
        val short = DeepWaveTransitionPlanner.plan(
            current = TrackAnalysis(
                status = TrackAnalysis.STATUS_READY,
                duration = 200.0,
                energyCurve = listOf(EnergySample(time = 0.0, energy = 10.0)),
            ),
            currentDurationMs = 200_000L,
            settings = settings().copy(fadePreset = DeepFadePreset.SHORT),
        )
        // 6 s x 0.55 = 3.3 s (energy curve present, so no unknown-tier cap).
        assertEquals(3_300L, short.fadeMs)

        val long = DeepWaveTransitionPlanner.plan(
            current = TrackAnalysis(
                status = TrackAnalysis.STATUS_READY,
                duration = 200.0,
                energyCurve = listOf(EnergySample(time = 0.0, energy = 10.0)),
            ),
            currentDurationMs = 200_000L,
            settings = settings().copy(fadePreset = DeepFadePreset.LONG),
        )
        // 6 s x 1.6 = 9.6 s.
        assertEquals(9_600L, long.fadeMs)
    }

    @Test
    fun unanalyzedShortTracksGetTierCappedFade() {
        val plan = DeepWaveTransitionPlanner.plan(
            currentDurationMs = 30_000L,
            settings = settings(),
        )
        // No tempo and no energy curve: fade caps at 8% of 30 s = 2.4 s
        // instead of the user's 6 s (which the one-third rule allows).
        assertEquals(2_400L, plan.fadeMs)
    }

    @Test
    fun smoothFadeOffRestoresEqualPowerCurve() {
        val plan = DeepWaveTransitionPlanner.plan(
            currentDurationMs = 200_000L,
            settings = DeepWaveTransitionSettings(
                mode = DeepWaveTransitionMode.CROSSFADE,
                smoothFade = false,
            ),
        )
        assertEquals(DeepFadeCurve.EQUAL_POWER, plan.curve)
    }
}
