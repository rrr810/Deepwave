# DeepWave Web — by VirrTech

The web version of DeepWave, in the same spirit as Spotify's app / desktop / web trio:

| Platform | What it is | Where |
|---|---|---|
| 📱 Android app | The full DeepWave (library scan, on-device analysis, smart AutoMix + DJ layers) | Repository root (`app/`) — APK from GitHub Actions / Releases |
| 🌐 Web player | This folder — playable in any browser | Static files, deploy anywhere |
| 🖥️ Desktop app | This same web app installed as a PWA (own window, dock/taskbar icon, offline shell) | Browser "Install DeepWave" (Chrome/Edge) |

## Run it locally

No build step — plain HTML/CSS/JS. Any static server works:

```bash
cd web
python3 -m http.server 5173
# open http://localhost:5173
```

> PWA install + offline service worker need `https://` (or `localhost`).

## Deploy (permanent URL)

**Vercel (recommended):** import the repo, set **Root Directory = `web`**, framework preset *Other* — deploy. The Drive APK link in `index.html` is the current anyone-with-link download; swap it for the GitHub Release URL once a signed release is published (repo → Settings → Secrets, then tag `v1.0.0`).

Any static host (Netlify, Cloudflare Pages, GitHub Pages serving `web/`) works identically.

## How it works

- **Two-deck engine** (`app.js`): two `Audio` decks; the next track cues during the fade and the hand-over follows the planned curve (equal-power or smootherstep).
- **Planner port:** `planTransition()` mirrors Android's `DeepWaveTransitionPlanner` — preset scaling (Short 0.55× / Classic 1.0× / Long 1.6× over the base fade), whole-beat fades (4–32 beats; AutoMix minimums 4/8/12 by preset), unknown-tier cap for unanalysed files (fade ≤ clamp(8% of track, 1.5s, 8s)), short-track protection (<20s → ≤25%), and the 120 ms gapless micro-fade for album play-through.
- **DJ Set:** greedy ordering ported from `DeepWaveDjSetPlanner` (tempo folded-ratio closeness, circle-of-fifths key harmony incl. Camelot notation, same-artist spacing), seeded near the median tempo.
- **Tags:** minimal ID3v2 / ID3v1 / FLAC-Vorbis reader (title, artist, album, BPM, key) — beat sync on web uses embedded BPM tags, since browsers don't run Android's on-device analysis.
- **Library:** files are stored as blobs in IndexedDB, so your playlist survives reloads. Nothing is uploaded anywhere. Settings persist in `localStorage`.
- **Real music out of the box:** the Audius open catalog (trending loads on start; search queries the full catalog) streams full tracks free using the DeepWave Audius developer app API key (sent as the `x-api-key` header). Only streamable full-length tracks are kept, with artwork and BPM/key tags when creators set them. SoundHelix songs (by T. Schürger, free with credit) remain as an offline fallback. Any direct stream URL works the same way (Internet Archive Netlabels, etc.).
- **Demo Library:** 8 built-in songs (4 albums, 3 artists) synthesized in-browser with `OfflineAudioContext` (pad chords, bass, drums, seeded melodies), rendered to WAV on demand — they work fully offline and carry BPM/key metadata for beat sync, gapless pairs and DJ Set ordering.
- **Media Session API:** lock-screen / OS media controls hook into the same transport.

## Honest limits vs. the Android app

- Browsers can't scan a device music library — you pick files/folders (folder picking is Chromium-only; file picking works everywhere).
- Playback stops if the tab is fully closed; there's no background service like Android's.
- No DJ echo/filter/reverb layers, no loudness analysis, no A–B loop yet (roadmap).
- No licensed streaming catalogue — DeepWave plays your files plus the open Audius catalog, on every platform. (A Spotify-style catalogue would need music licences and servers.)

## Files

- `index.html` — dark neumorphism UI: flat surfaces with raised/pressed soft shadows only (no gradients, no glass), Manrope + Lucide icons, one 420px column, top-bar Home/Library/Search, Home shelves + track rows, album view with heart/download, click-wheel full player, Song Transitions page
- `styles.css` — DeepWave dark theme (matching the Android icon palette)
- `app.js` — engine, planner port, DJ ordering, tag reader, IndexedDB library
- `manifest.webmanifest`, `sw.js`, `icon-192.png`, `icon-512.png` — PWA (desktop install + offline shell)

DeepWave is a VirrTech fork of Convx (GPL-3.0) — see the repository README for credits and licences.
