<div align="center">
  <h1>DeepWave</h1>
  <p><strong>by VirrTech</strong></p>
  <p><strong>An open-source Android music player with a calm, glass-inspired interface — and transitions that land on the music, not on the clock.</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Download-Latest%20release-5268D8?style=for-the-badge&logo=android&logoColor=white" alt="Download DeepWave">
    <img src="https://img.shields.io/badge/License-GPL--3.0-blue?style=for-the-badge" alt="GPL-3.0 license">
    <img src="https://img.shields.io/badge/Android-8.0%2B-3DDC84?style=for-the-badge&logo=android&logoColor=white" alt="Android 8.0 and later">
  </p>
</div>

> **DeepWave is a fork of [Convx](https://github.com/cosmictaserdev-creator/Convx)** by VirrTech, rebranded and retuned — most importantly with a rebuilt song-to-song transition engine (see [Transitions](#deepwave-transitions)). Convx remains the base project and is fully credited below; DeepWave is a separate app (`com.virrtech.deepwave`), so it installs alongside Convx rather than replacing it. The full upstream feature set (streaming, downloads, lyrics, Listen Together, Spotify import, network storage…) comes along unchanged.

DeepWave brings music discovery, playback, lyrics, and your library together in one Android app. It is built with Kotlin, Jetpack Compose, and Media3, with custom Cupertino-style controls and Liquid Glass surfaces.

## DeepWave transitions

Most players crossfade the same fixed number of seconds at the end of every track, cue the next song from its first byte (silence included), and let the volume jump wherever the mastering put it. DeepWave instead chooses **how** songs hand off to each other, in *Settings → Song transitions → DeepWave transition mode*:

| Mode | What happens between songs |
| --- | --- |
| **Off** | Nothing. Tracks play back to back with their natural endings. |
| **Gapless** | A 120 ms click-suppression micro-fade and zero dead air. For live albums, classical works and continuous mixes. |
| **Crossfade** | A shaped equal-power fade at your chosen length (1–12 s), beat-quantized and silence-trimmed when analysis is available. |
| **DeepWave AutoMix** (default) | Apple-Music-style automatic mixing: transitions are placed on phrase/downbeat boundaries, the incoming track is cued past its lead-in silence onto its first musical event, tempo matching and bass-swap/vocal separation apply where the evidence supports them, and the gain ride is smootherstep-eased with loudness matched across the overlap — so neither song has an audible onset or cut-off edge. |
| **DJ transitions** | AutoMix plus the creative layer: echo tails, filter rides and reverb washes. |

Under every mode, four tuning switches refine the handoff:

- **Beat-synced fades** — fade lengths snap to whole beats/bars and start on downbeats instead of mid-beat.
- **Trim silence** — fades end at the last real sound of the outgoing track, and the next track is cued past its leading silence.
- **Match loudness** — levels are balanced across the overlap (partial, strength-adjustable) so a quiet master doesn't enter at half volume next to a loud one.
- **Smooth fades** — a quintic smootherstep gain ride replaces the linear-progress equal-power curve, removing the audible "step" at both ends of a fade.

The degradation ladder is deliberate: trusted analysis → beat-aligned AutoMix; tempo only → beat-quantized, trimmed, loudness-matched fade; no analysis → your timed fade. A transition is never *blocked* into dead air — the failure mode is always a simpler fade, never a gap.

Also new: the **sleep timer fades out** gently over its last 10 seconds instead of cutting mid-phrase (toggle in the same screen).

The planner (`feature/playback/domain/.../playback/deepwave/`) is pure Kotlin with unit tests (`DeepWaveTransitionPlannerTest`), and the fade curves live in `CrossfadeEnvelope` alongside the original equal-power behaviour they extend.

## Features

### Playback

- Browse and stream music through the InnerTube client.
- Keep listening in the background with notification, lock-screen, and Android Auto controls.
- Save music for offline listening and manage a local library.
- Build queues and playlists, set a sleep timer (now with fade-out), change playback speed, and use the equalizer.
- DeepWave transition modes: Off / Gapless / Crossfade / AutoMix / DJ, with beat-sync, silence trim and loudness matching.

### Lyrics and artwork

- Follow synchronized lyrics with word-level highlighting.
- Explore animated artwork and album-inspired colors.
- Browse lyrics from multiple providers.

### Library and integrations

- Browse local music and network shares, including SMB and WebDAV.
- Import playlists from Spotify.
- Connect Discord Rich Presence, Last.fm, music recognition, and Listen Together.

### Interface

- Frosted, refractive glass surfaces for menus, sheets, and floating controls.
- Cupertino-style controls built for the app's HIG and Android interaction patterns.
- Adaptive themes and layouts for phones and wider screens.
- New DeepWave launcher icon: layered waves on deep navy.

## Download

Get the latest build from [GitHub Releases](https://github.com/rrr810/Deepwave/releases). DeepWave supports Android 8.0 (API 26) and later. Install APKs only from sources you trust. Android may ask you to allow installation from the app you used to download the APK.

## Project structure

DeepWave is a Gradle multi-module Android project, inherited from Convx. Keep code in the module that owns the capability, and use its existing public APIs when another module needs it.

| Path | Responsibility |
| --- | --- |
| `app/` | Android application, screens, ViewModels, navigation, playback service, persistence, and app wiring. |
| `core/hig` (`:hig`) | Shared Cupertino-style controls, theme primitives, accessibility helpers, and glass utilities. |
| `core/innertube` (`:innertube`) | InnerTube client and related models. |
| `feature/lyrics` | Lyrics providers, parsing, and lyrics support. |
| `feature/playback` | Playback domain: crossfade envelope, DeepWave/smart transition planners, DJ engine. |
| `canvas/` | Animated canvas and catalog features. |
| `artwork/` | Artwork loading, caching, and transitions. |
| `spotify/` | Spotify authentication and playlist import. |
| `integrations/` | Discord, Last.fm, music recognition, and related integrations. |
| `feature/network-storage` | SMB and WebDAV music sources. |
| `feature/modules` (`:spine` host) | Add-on module hosting and lifecycle. |
| `listen-together-server/` | Server component for Listen Together. |

The Android app uses Jetpack Compose for UI, Media3 for playback, Room for the local library, and DataStore for preferences. App modules are wired through the existing Hilt setup.

> **A note on names for contributors:** the *application id* is `com.virrtech.deepwave` and the user-visible name is DeepWave, but the internal Kotlin packages still use the inherited `com.convx.music` namespace. Renaming thousands of internal packages would churn every file for no user benefit; the namespace is kept stable on purpose.

## Build locally

### Requirements

- JDK 21
- Android Studio with Android SDK 37 installed
- Android NDK for native components

Clone the repository, open it in Android Studio, and let Gradle sync. To build a debug APK or run unit tests from a terminal:

```bash
./gradlew :app:assembleUniversalFossDebug
./gradlew :app:testUniversalFossDebugUnitTest
./gradlew :playback-domain:allTests            # transition planner + envelope tests
```

On Windows, use `gradlew.bat` with the same task names. The `Foss` build omits Google Play services; the `Gms` build includes Google Cast support.

## Credits

DeepWave exists because Convx does. Please star the upstream projects too.

- **Convx** by [CosmicTaser](https://github.com/cosmictaserdev-creator) ([Repository](https://github.com/cosmictaserdev-creator/Convx)) — the base app DeepWave was forked from, including its playback engine, Smart AutoMix planner (ported from Orchard), DJ engine, stem separation, and UI. Thank you.
- **Vivi Music** by [vivizzz007](https://github.com/vivizzz007) ([Repository](https://github.com/vivizzz007/vivi-music)) — the base app Convx was forked from.
- **Mochy Music** by [realidkroo](https://github.com/realidkroo) ([Repository](https://github.com/realidkroo/Mochy-Music)) — the player sheet handle, flow lyrics page, and player motion, adapted from Mochy, along with design inspiration for several features.
- **BitChord** by [kushagrasinghx](https://github.com/kushagrasinghx) ([Repository](https://github.com/kushagrasinghx/BitChord)) — the lyrics providers and parsers, and the lyrics panel, adapted from BitChord.
- **Flamingo** by [Yos-X](https://github.com/shouryadixitisverycool) ([Repository](https://github.com/shouryadixitisverycool/Flamingo)) — the lyrics renderer and player chrome values.
- **MeloX-Android** by [lladlam](https://github.com/lladlam) ([Repository](https://github.com/lladlam/MeloX-Android)) — the artwork transition timing in `artwork/`.
- **Square** by [Lelonio](https://github.com/Lelonio) ([Repository](https://github.com/Lelonio/Square)) — official music video matching.
- **compose-hig** by [ienground](https://github.com/ienground) ([Repository](https://github.com/ienground/compose-hig)) — portions of the `hig/` module.
- **librespot** by [librespot-org](https://github.com/librespot-org) ([Repository](https://github.com/librespot-org/librespot)) — the Spotify Connect core vendored under `spotify/native/vendor/`.
- **Orchard** by [SFG5453](https://github.com/SFG5453/Orchard) — the original transition planner the Smart AutoMix path is ported from (see the file headers in `feature/playback/domain/.../smart/`).

The full license and attribution details live in [NOTICE](NOTICE).

## Legal

DeepWave is an independent project by VirrTech and is not affiliated with, endorsed by, or connected to Convx's author, YouTube, Google, Apple, or their affiliates beyond the upstream credits above. Some features use unofficial third-party interfaces that may change or stop working. Users are responsible for following applicable laws and service terms.

DeepWave is licensed under the GNU General Public License v3.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for license and third-party attribution details.
