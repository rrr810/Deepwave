package com.convx.music.playback

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class CrossfadeEnvelopeCommonTest {
    @Test
    fun gainsAreEqualPowerAcrossTheFade() {
        val incoming = CrossfadeEnvelope.incomingGain(0.5f)
        val outgoing = CrossfadeEnvelope.outgoingGain(0.5f)

        assertTrue(abs(incoming * incoming + outgoing * outgoing - 1f) < 0.00001f)
    }

    @Test
    fun gainsReachTheirEndpointsAndClampProgress() {
        assertGain(0f, CrossfadeEnvelope.incomingGain(-1f))
        assertGain(1f, CrossfadeEnvelope.outgoingGain(-1f))
        assertGain(1f, CrossfadeEnvelope.incomingGain(2f))
        assertGain(0f, CrossfadeEnvelope.outgoingGain(2f))
    }

    @Test
    fun durationIsCappedToOneThirdOfKnownOutgoingTrackLength() {
        assertEquals(10_000L, CrossfadeEnvelope.durationMs(12_000L, 30_000L))
        assertEquals(5_000L, CrossfadeEnvelope.durationMs(5_000L, 30_000L))
        assertEquals(12_000L, CrossfadeEnvelope.durationMs(12_000L, -1L))
        assertEquals(0L, CrossfadeEnvelope.durationMs(-1L, 30_000L))
    }

    @Test
    fun progressClampsNegativeElapsedTimeAndCompletesForInvalidDuration() {
        assertEquals(0f, CrossfadeEnvelope.progress(-100L, 1_000L))
        assertEquals(0.5f, CrossfadeEnvelope.progress(500L, 1_000L))
        assertEquals(1f, CrossfadeEnvelope.progress(1_500L, 1_000L))
        assertEquals(1f, CrossfadeEnvelope.progress(0L, 0L))
    }

    @Test
    fun smootherstepEaseIsIdentityAtEndpointsAndMidpoint() {
        assertGain(0f, CrossfadeEnvelope.easeProgress(0f, DeepFadeCurve.SMOOTHERSTEP))
        assertGain(1f, CrossfadeEnvelope.easeProgress(1f, DeepFadeCurve.SMOOTHERSTEP))
        assertGain(0.5f, CrossfadeEnvelope.easeProgress(0.5f, DeepFadeCurve.SMOOTHERSTEP))
    }

    @Test
    fun smootherstepEaseSoftensBothEndsOfTheFade() {
        // Zero slope at the ends: progress runs slower than linear early and late.
        assertTrue(CrossfadeEnvelope.easeProgress(0.25f, DeepFadeCurve.SMOOTHERSTEP) < 0.25f)
        assertTrue(CrossfadeEnvelope.easeProgress(0.75f, DeepFadeCurve.SMOOTHERSTEP) > 0.75f)
        // And it clamps like the plain progress value does.
        assertGain(0f, CrossfadeEnvelope.easeProgress(-1f, DeepFadeCurve.SMOOTHERSTEP))
        assertGain(1f, CrossfadeEnvelope.easeProgress(2f, DeepFadeCurve.SMOOTHERSTEP))
    }

    @Test
    fun curveAwareGainsRemainEqualPower() {
        val incoming = CrossfadeEnvelope.incomingGain(0.3f, DeepFadeCurve.SMOOTHERSTEP)
        val outgoing = CrossfadeEnvelope.outgoingGain(0.3f, DeepFadeCurve.SMOOTHERSTEP)
        assertTrue(abs(incoming * incoming + outgoing * outgoing - 1f) < 0.00001f)
    }

    @Test
    fun raisedCosineEaseReachesEndpointsAndStaysInRange() {
        assertGain(0f, CrossfadeEnvelope.easeProgress(0f, DeepFadeCurve.RAISED_COSINE))
        assertGain(1f, CrossfadeEnvelope.easeProgress(1f, DeepFadeCurve.RAISED_COSINE))
        assertGain(0.5f, CrossfadeEnvelope.easeProgress(0.5f, DeepFadeCurve.RAISED_COSINE))
        assertTrue(CrossfadeEnvelope.easeProgress(0.25f, DeepFadeCurve.RAISED_COSINE) < 0.25f)
    }

    @Test
    fun equalPowerEaseIsTheIdentity() {
        assertGain(0.37f, CrossfadeEnvelope.easeProgress(0.37f, DeepFadeCurve.EQUAL_POWER))
    }

    @Test
    fun beatQuantizedDurationSnapsToWholeBars() {
        // 6 s at 120 bpm = 12 beats exactly.
        assertEquals(6_000L, CrossfadeEnvelope.beatQuantizedDurationMs(6_000L, 120.0))
        // 5 s at 100 bpm = 8.33 beats -> snapped down to 2 bars = 4.8 s.
        assertEquals(4_800L, CrossfadeEnvelope.beatQuantizedDurationMs(5_000L, 100.0))
        // Unusable tempo falls back to the plain duration rule.
        assertEquals(6_000L, CrossfadeEnvelope.beatQuantizedDurationMs(6_000L, 0.0))
        assertEquals(6_000L, CrossfadeEnvelope.beatQuantizedDurationMs(6_000L, Double.NaN))
    }

    @Test
    fun dbToLinearConvertsAndClamps() {
        assertTrue(abs(CrossfadeEnvelope.dbToLinear(0.0) - 1.0) < 0.000001)
        assertTrue(abs(CrossfadeEnvelope.dbToLinear(6.0206) - 2.0) < 0.001)
        assertTrue(abs(CrossfadeEnvelope.dbToLinear(-6.0206) - 0.5) < 0.001)
        // Clamped at +24 dB rather than exploding for a bogus value.
        assertTrue(abs(CrossfadeEnvelope.dbToLinear(100.0) - 15.8489) < 0.01)
        assertTrue(abs(CrossfadeEnvelope.dbToLinear(Double.NaN) - 1.0) < 0.000001)
    }

    private fun assertGain(expected: Float, actual: Float) {
        assertTrue(abs(expected - actual) < 0.00001f, "Expected gain $expected, got $actual")
    }
}
