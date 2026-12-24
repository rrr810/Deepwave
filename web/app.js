/* DeepWave Web player
 * Two-deck crossfade engine + a JavaScript port of Android's
 * DeepWaveTransitionPlanner rules (fade presets 0.55/1.0/1.6, whole-beat
 * fades 4–32 beats, unknown-tier fade cap, 120 ms gapless micro-fade,
 * smootherstep / equal-power curves) and a simplified port of
 * DeepWaveDjSetPlanner ordering.
 */
'use strict';

/* ---------------- helpers ---------------- */
const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const fmtTime = (s) => {
  if (!isFinite(s) || s == null || s < 0) return '--:--';
  s = Math.floor(s);
  const m = Math.floor(s / 60), sec = s % 60;
  return m + ':' + String(sec).padStart(2, '0');
};
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let toastTimer = null;
function toast(msg, ms = 3200) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 't' + Date.now() + Math.random().toString(16).slice(2));

/* ---------------- settings (parity with Android prefs) ---------------- */
const PRESET_SCALE = { SHORT: 0.55, CLASSIC: 1.0, LONG: 1.6 };
const MODE_LABEL = { OFF: 'Off', GAPLESS: 'Gapless', CROSSFADE: 'Crossfade', AUTOMIX: 'AutoMix', DJ: 'DJ' };
const DEFAULT_SETTINGS = { mode: 'AUTOMIX', preset: 'CLASSIC', fadeSeconds: 6.0, beatSync: true, smoothFade: true, volume: 0.9 };
let settings = { ...DEFAULT_SETTINGS };
try {
  const saved = JSON.parse(localStorage.getItem('deepwave-web-settings-v1') || 'null');
  if (saved) settings = { ...DEFAULT_SETTINGS, ...saved };
} catch (e) { /* private mode — defaults are fine */ }
function saveSettings() { try { localStorage.setItem('deepwave-web-settings-v1', JSON.stringify(settings)); } catch (e) {} }

function applySettingsToUI() {
  $('modeSel').value = settings.mode;
  document.querySelectorAll('input[name="preset"]').forEach((r) => { r.checked = r.value === settings.preset; });
  $('fadeRange').value = settings.fadeSeconds;
  $('fadeValue').textContent = Number(settings.fadeSeconds).toFixed(1) + 's';
  $('beatSyncToggle').checked = !!settings.beatSync;
  $('smoothToggle').checked = !!settings.smoothFade;
  $('volumeRange').value = Math.round(settings.volume * 100);
  $('modeChip').textContent = MODE_LABEL[settings.mode] || settings.mode;
}
function readSettingsFromUI() {
  settings.mode = $('modeSel').value;
  const p = document.querySelector('input[name="preset"]:checked');
  if (p) settings.preset = p.value;
  settings.fadeSeconds = clamp(parseFloat($('fadeRange').value) || 6, 1, 12);
  settings.beatSync = $('beatSyncToggle').checked;
  settings.smoothFade = $('smoothToggle').checked;
  settings.volume = clamp(parseInt($('volumeRange').value, 10) / 100 || 0, 0, 1);
  $('fadeValue').textContent = settings.fadeSeconds.toFixed(1) + 's';
  $('modeChip').textContent = MODE_LABEL[settings.mode] || settings.mode;
  saveSettings();
}

/* ---------------- tag reading: ID3v2 / ID3v1 / FLAC Vorbis ---------------- */
function decodeLatin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return s;
}
function decodeTextFrame(bytes) {
  if (!bytes.length) return '';
  const enc = bytes[0]; const body = bytes.subarray(1); let s = '';
  try {
    if (enc === 3) s = new TextDecoder('utf-8').decode(body);
    else if (enc === 1) {
      let view = body, label = 'utf-16le';
      if (body[0] === 0xFF && body[1] === 0xFE) { view = body.subarray(2); label = 'utf-16le'; }
      else if (body[0] === 0xFE && body[1] === 0xFF) { view = body.subarray(2); label = 'utf-16be'; }
      s = new TextDecoder(label).decode(view);
    } else if (enc === 2) s = new TextDecoder('utf-16be').decode(body);
    else s = decodeLatin1(body);
  } catch (e) { s = decodeLatin1(body); }
  return s.replace(/\u0000+$/g, '').trim();
}
function synchsafeInt(b, o) { return ((b[o] & 0x7F) << 21) | ((b[o + 1] & 0x7F) << 14) | ((b[o + 2] & 0x7F) << 7) | (b[o + 3] & 0x7F); }
function beInt(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }

function parseID3v2(buf) {
  const out = {}; const b = new Uint8Array(buf);
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return out; // "ID3"
  const major = b[3]; const size = synchsafeInt(b, 6); const end = Math.min(10 + size, b.length);
  let o = 10;
  while (o + 10 <= end) {
    const id = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    if (id === '\u0000\u0000\u0000\u0000') break;
    const fsize = major >= 4 ? synchsafeInt(b, o + 4) : beInt(b, o + 4);
    if (fsize <= 0 || o + 10 + fsize > end + 10) break;
    const payload = b.subarray(o + 10, o + 10 + fsize);
    if (id === 'TIT2') out.title = decodeTextFrame(payload);
    else if (id === 'TPE1' || id === 'TPE2') { if (!out.artist) out.artist = decodeTextFrame(payload); }
    else if (id === 'TALB') out.album = decodeTextFrame(payload);
    else if (id === 'TBPM') out.bpm = parseFloat(decodeTextFrame(payload));
    else if (id === 'TKEY') out.key = decodeTextFrame(payload);
    else if (id === 'TCON') out.genre = decodeTextFrame(payload);
    else if (id === 'TXXX') {
      const txt = decodeTextFrame(payload); const parts = txt.split('\u0000');
      if (parts.length >= 2) {
        const k = parts[0].trim().toLowerCase();
        if (k === 'bpm') out.bpm = parseFloat(parts[1]);
        else if (k === 'key' || k === 'musical key' || k === 'initialkey') out.key = parts[1].trim();
      }
    }
    o += 10 + fsize;
  }
  return out;
}
function parseFLAC(buf) {
  const out = {}; const b = new Uint8Array(buf);
  if (b.length < 8 || !(b[0] === 0x66 && b[1] === 0x4C && b[2] === 0x61 && b[3] === 0x43)) return out; // "fLaC"
  let o = 4;
  while (o + 4 <= b.length) {
    const last = (b[o] & 0x80) !== 0; const type = b[o] & 0x7F;
    const len = (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
    const start = o + 4; const stop = Math.min(start + len, b.length);
    if (type === 4) { // Vorbis comment
      const dv = new DataView(buf, start, stop - start); let p = 0;
      const u32 = () => { const v = dv.getUint32(p, true); p += 4; return v; };
      try {
        p += u32(); const count = u32();
        for (let i = 0; i < count && p + 4 <= dv.byteLength; i++) {
          const l = u32(); const raw = new Uint8Array(buf, start + p, Math.min(l, dv.byteLength - p));
          const s = new TextDecoder('utf-8').decode(raw); p += l;
          const eq = s.indexOf('='); if (eq < 0) continue;
          const k = s.slice(0, eq).trim().toUpperCase(); const v = s.slice(eq + 1).trim();
          if (k === 'TITLE') out.title = v; else if (k === 'ARTIST') out.artist = v;
          else if (k === 'ALBUM') out.album = v; else if (k === 'BPM') out.bpm = parseFloat(v);
          else if (k === 'KEY' || k === 'INITIALKEY') out.key = v; else if (k === 'GENRE') out.genre = v;
        }
      } catch (e) { /* malformed comment — fall through */ }
    }
    o = stop; if (last) break;
  }
  return out;
}
async function parseID3v1(file) {
  const out = {};
  try {
    if (file.size < 128) return out;
    const buf = await file.slice(file.size - 128).arrayBuffer();
    const b = new Uint8Array(buf);
    if (!(b[0] === 0x54 && b[1] === 0x41 && b[2] === 0x47)) return out; // "TAG"
    const txt = (a, z) => decodeLatin1(b.subarray(a, z)).replace(/\u0000+$/g, '').trim();
    out.title = txt(3, 33); out.artist = txt(33, 63); out.album = txt(63, 93);
  } catch (e) {}
  return out;
}
async function readTags(file) {
  let tags = {};
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
      const size = synchsafeInt(head, 6);
      const buf = await file.slice(0, Math.min(10 + size, file.size)).arrayBuffer();
      tags = parseID3v2(buf);
    } else {
      const buf = await file.slice(0, Math.min(262144, file.size)).arrayBuffer();
      tags = parseFLAC(buf);
    }
  } catch (e) { /* unreadable tags — filename fallback below */ }
  if (!tags.title || !tags.artist || !tags.album) {
    const v1 = await parseID3v1(file);
    tags.title = tags.title || v1.title; tags.artist = tags.artist || v1.artist; tags.album = tags.album || v1.album;
  }
  const bpm = tags.bpm;
  return {
    title: tags.title || file.name.replace(/\.[^.]+$/, '').replace(/^\d+\s*[-–—]\s*/, ''),
    artist: tags.artist || 'Unknown artist',
    album: tags.album || '',
    genre: tags.genre || '',
    bpm: (isFinite(bpm) && bpm >= 40 && bpm <= 220) ? Math.round(bpm * 10) / 10 : null,
    key: tags.key ? String(tags.key).trim() : '',
  };
}
function probeDuration(url) {
  return new Promise((resolve) => {
    const a = new Audio(); let done = false;
    const finish = (v) => { if (!done) { done = true; a.src = ''; resolve(v); } };
    a.preload = 'metadata';
    a.onloadedmetadata = () => finish(a.duration);
    a.onerror = () => finish(null);
    setTimeout(() => finish(null), 5000);
    a.src = url;
  });
}

/* ---------------- IndexedDB library persistence ---------------- */
const DB = {
  db: null,
  open() {
    return new Promise((resolve) => {
      if (!('indexedDB' in window)) return resolve(false);
      const req = indexedDB.open('deepwave-web', 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('tracks', { keyPath: 'id' }); };
      req.onsuccess = () => { DB.db = req.result; resolve(true); };
      req.onerror = () => resolve(false);
    });
  },
  tx(mode) { return DB.db ? DB.db.transaction('tracks', mode).objectStore('tracks') : null; },
  async all() {
    if (!DB.db) return [];
    return new Promise((res) => { const r = DB.tx('readonly').getAll(); r.onsuccess = () => res(r.result || []); r.onerror = () => res([]); });
  },
  put(t) { const s = DB.tx('readwrite'); if (s) s.put(t); },
  del(id) { const s = DB.tx('readwrite'); if (s) s.delete(id); },
  clear() { const s = DB.tx('readwrite'); if (s) s.clear(); },
};

/* ---------------- library state ---------------- */
let tracks = [];            // {id,title,artist,album,bpm,key,genre,duration,blob,_url}
let currentIdx = -1;
let isPlaying = false;
let shuffle = false;
let repeatMode = 0;         // 0 off, 1 all, 2 one

function trackURL(t) { if (!t._url) t._url = URL.createObjectURL(t.blob); return t._url; }
function tileHue(t) { let h = 0; const s = (t.title || '') + (t.artist || ''); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; }
function tileText(t) { const s = (t.title || '?').trim(); return (s[0] || '?').toUpperCase(); }

/* ---------------- transition planner (Android port) ---------------- */
const GAPLESS_MS = 120, MIN_FADE_MS = 100, SHORT_TRACK_SEC = 20;
function smootherstep(p) { p = clamp(p, 0, 1); return p * p * p * (p * (p * 6 - 15) + 10); }
function curveGains(p, curve) {
  p = clamp(p, 0, 1);
  const s = curve === 'SMOOTHERSTEP' ? smootherstep(p) : p;
  return { in: Math.sin(s * Math.PI / 2), out: Math.cos(s * Math.PI / 2) };
}
function trustedBpm(t) { return (settings.beatSync && t && t.bpm >= 40 && t.bpm <= 220) ? t.bpm : null; }

/* Mirrors DeepWaveTransitionPlanner.plan() for the data the web has:
 * duration + BPM tag (+ album). No energy curve / loudness analysis on web,
 * so the "unanalysed" tier cap applies whenever there is no BPM. */
function planTransition(cur, next, curDurSec, albumSequential) {
  const mode = settings.mode;
  if (mode === 'OFF' || !curDurSec || !isFinite(curDurSec)) return { fadeSec: 0, startAt: Infinity, reason: 'off-or-no-duration', curve: 'EQUAL_POWER' };
  const curve = settings.smoothFade ? 'SMOOTHERSTEP' : 'EQUAL_POWER';
  if (mode === 'GAPLESS' || ((mode === 'AUTOMIX' || mode === 'DJ') && albumSequential)) {
    const fadeSec = GAPLESS_MS / 1000;
    return { fadeSec, startAt: Math.max(0, curDurSec - fadeSec), curve: 'EQUAL_POWER', beats: 0, reason: mode === 'GAPLESS' ? 'deepwave-gapless' : 'deepwave-album-gapless' };
  }
  const baseFade = settings.fadeSeconds * (PRESET_SCALE[settings.preset] || 1);
  const bpm = trustedBpm(cur);
  let fadeSec, beats = 0, reason;
  if (bpm) {
    const minBeats = mode === 'CROSSFADE' ? 4 : settings.preset === 'SHORT' ? 4 : settings.preset === 'LONG' ? 12 : 8;
    beats = clamp(Math.round(baseFade * bpm / 60), minBeats, 32);
    fadeSec = beats * 60 / bpm; reason = 'deepwave-beat-quantized';
  } else {
    fadeSec = baseFade; reason = 'deepwave-timed';
    const tierCap = clamp(curDurSec * 0.08, 1.5, 8);   // UNKNOWN_TIER_* on Android
    if (fadeSec > tierCap) { fadeSec = tierCap; reason = 'deepwave-timed-capped'; }
  }
  if (curDurSec < SHORT_TRACK_SEC) fadeSec = Math.min(fadeSec, Math.max(MIN_FADE_MS / 1000, curDurSec * 0.25));
  fadeSec = clamp(fadeSec, MIN_FADE_MS / 1000, Math.max(MIN_FADE_MS / 1000, curDurSec));
  return { fadeSec, startAt: Math.max(0, curDurSec - fadeSec), curve, beats, reason };
}

/* ---------------- DJ-set ordering (simplified Android port) ---------------- */
/* Camelot wheel -> pitch-class root (index = wheel number - 1). */
const CAMELOT_MINOR_ROOTS = [8, 3, 10, 5, 0, 7, 2, 9, 4, 11, 6, 1];  // 1A=Ab … 8A=A …
const CAMELOT_MAJOR_ROOTS = [11, 6, 1, 8, 3, 10, 5, 0, 7, 2, 9, 4];  // 1B=B … 8B=C …
function parseKey(k) {
  if (!k) return null;
  const s = String(k).trim().toUpperCase();
  const cam = s.match(/^(\d{1,2})([AB])$/);
  if (cam) {
    const n = parseInt(cam[1], 10);
    if (n >= 1 && n <= 12) return { root: (cam[2] === 'A' ? CAMELOT_MINOR_ROOTS : CAMELOT_MAJOR_ROOTS)[n - 1], minor: cam[2] === 'A' };
    return null;
  }
  const m = s.match(/^([A-G])(#|B)?(M|MIN|MAJ)?$/);
  if (!m) return null;
  const roots = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const r = roots[m[1]] + (m[2] === '#' ? 1 : m[2] === 'B' ? -1 : 0);
  return { root: ((r % 12) + 12) % 12, minor: !!(m[3] && m[3] !== 'MAJ') };
}
function keyDistance(a, b) {
  const ka = parseKey(a), kb = parseKey(b);
  if (!ka || !kb) return null;
  /* Circle-of-fifths distance (C→G is close for DJ mixing), with minor keys
   * mapped to their relative major so Am→C counts as adjacent. */
  const fifth = (k) => (((k.minor ? (k.root + 3) % 12 : k.root) * 7) % 12);
  const d = Math.abs(fifth(ka) - fifth(kb));
  return Math.min(d, 12 - d) + (ka.minor === kb.minor ? 0 : 1);
}
function foldRatio(r) { while (r < 0.7071) r *= 2; while (r > 1.4142) r /= 2; return r; }
function djScore(from, to) {
  let score = 0, w = 0;
  if (from.bpm && to.bpm) { const d = Math.abs(Math.log2(foldRatio(from.bpm / to.bpm))); score += 0.50 * clamp(1 - d / 0.12, 0, 1); w += 0.50; }
  const kd = keyDistance(from.key, to.key);
  if (kd !== null) { score += 0.30 * (kd === 0 ? 1 : kd === 1 ? 0.7 : kd === 2 ? 0.45 : 0.15); w += 0.30; }
  if (w < 0.99) score += (0.99 - w) * 0.4; // neutral for unknown evidence
  if (from.artist && to.artist && from.artist.toLowerCase() === to.artist.toLowerCase()) score -= 0.15;
  return score;
}
function djOrder(list) {
  if (list.length < 2) return list.slice();
  /* Seed near the median tempo (a DJ set starts mid-energy), longer track wins ties. */
  const tagged = list.filter((t) => t.bpm);
  let seed = list[0];
  if (tagged.length) {
    const sorted = tagged.map((t) => t.bpm).sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    seed = tagged.reduce((best, t) => {
      const dNew = Math.abs(t.bpm - median), dBest = Math.abs(best.bpm - median);
      if (dNew < dBest) return t;
      if (dNew === dBest && (t.duration || 0) > (best.duration || 0)) return t;
      return best;
    }, tagged[0]);
  }
  const ordered = [seed]; const remaining = list.filter((t) => t !== seed);
  while (remaining.length) {
    const from = ordered[ordered.length - 1]; let best = 0, bestScore = -Infinity;
    remaining.forEach((t, i) => { const s = djScore(from, t) + 1e-9 * (1 / (i + 1)); if (s > bestScore) { bestScore = s; best = i; } });
    ordered.push(remaining.splice(best, 1)[0]);
  }
  return ordered;
}

/* ---------------- two-deck engine ---------------- */
const decks = [new Audio(), new Audio()];
decks.forEach((d) => { d.preload = 'auto'; });
let activeDeck = 0;
let fade = null;            // {plan, incomingIdx, incomingDeck}
let lastPlanKey = '';

function seekWhenReady(deck, t) {
  const apply = () => { try { deck.currentTime = t; } catch (e) {} };
  if (deck.readyState >= 1) apply();
  else deck.addEventListener('loadedmetadata', apply, { once: true });
}
function applyVolumes() {
  const v = settings.volume;
  decks.forEach((d, i) => { if (!fade || i !== fade.incomingDeck) { try { d.volume = fade && i === activeDeck ? d.volume : v; } catch (e) {} } });
  if (fade) {
    const cur = decks[activeDeck];
    const p = clamp((cur.currentTime - fade.plan.startAt) / Math.max(fade.plan.fadeSec, 0.001), 0, 1);
    const g = curveGains(p, fade.plan.curve);
    try { cur.volume = clamp(v * g.out, 0, 1); decks[fade.incomingDeck].volume = clamp(v * g.in, 0, 1); } catch (e) {}
  }
}
function cancelFade() {
  if (!fade) return;
  const d = decks[fade.incomingDeck];
  try { d.pause(); d.volume = settings.volume; } catch (e) {}
  fade = null; lastPlanKey = '';
}
function nextIndex(manual) {
  if (tracks.length === 0) return -1;
  if (repeatMode === 2 && !manual) return currentIdx;
  if (shuffle && tracks.length > 1) { let n; do { n = Math.floor(Math.random() * tracks.length); } while (n === currentIdx); return n; }
  if (currentIdx < tracks.length - 1) return currentIdx + 1;
  if (repeatMode === 1) return 0;
  return -1;
}
function albumSequential(fromIdx, toIdx) {
  const a = tracks[fromIdx], b = tracks[toIdx];
  return !!(a && b && a.album && b.album && a.album === b.album && toIdx === fromIdx + 1);
}
function startFade(incomingIdx, plan) {
  const inDeckIdx = 1 - activeDeck; const inDeck = decks[inDeckIdx]; const t = tracks[incomingIdx];
  inDeck.src = trackURL(t); inDeck.volume = 0; seekWhenReady(inDeck, 0);
  const p = inDeck.play(); if (p) p.catch(() => {});
  fade = { plan, incomingIdx, incomingDeck: inDeckIdx };
  updatePlanReadout(plan, t, true);
}
function finishFade() {
  const out = decks[activeDeck];
  try { out.pause(); } catch (e) {}
  activeDeck = fade.incomingDeck; currentIdx = fade.incomingIdx;
  fade = null; lastPlanKey = '';
  decks[activeDeck].volume = settings.volume;
  onTrackChanged();
}
function playTrack(idx, opts = {}) {
  if (idx < 0 || idx >= tracks.length) return;
  const wasCurrentId = currentIdx >= 0 ? tracks[currentIdx].id : null;
  cancelFade();
  const deck = decks[activeDeck]; const other = decks[1 - activeDeck];
  try { other.pause(); } catch (e) {}
  if (tracks[idx].id !== wasCurrentId) {
    deck.src = trackURL(tracks[idx]); seekWhenReady(deck, opts.startAt || 0);
  } else if (opts.startAt != null) seekWhenReady(deck, opts.startAt);
  deck.volume = settings.volume;
  currentIdx = idx;
  if (opts.autoplay !== false) {
    const p = deck.play(); if (p) p.catch(() => toast('Playback was blocked — press play.'));
    isPlaying = true;
  }
  onTrackChanged();
}
function stopPlayback() {
  cancelFade();
  decks.forEach((d) => { try { d.pause(); } catch (e) {} });
  isPlaying = false; currentIdx = -1; lastPlanKey = '';
  onTrackChanged();
}
function togglePlay() {
  if (currentIdx < 0) { if (tracks.length) playTrack(0); return; }
  const d = decks[activeDeck];
  if (d.paused) { const p = d.play(); if (p) p.catch(() => {}); isPlaying = true; }
  else { d.pause(); isPlaying = false; }
  updatePlayBtn();
}
function handleEnded(deckIdx) {
  if (deckIdx !== activeDeck || fade) return;
  const n = nextIndex(false);
  if (n === currentIdx && repeatMode === 2) { const d = decks[activeDeck]; d.currentTime = 0; d.play().catch(() => {}); return; }
  if (n < 0) { isPlaying = false; updatePlayBtn(); return; }
  playTrack(n);
}
decks.forEach((d, i) => d.addEventListener('ended', () => handleEnded(i)));

/* ---------------- UI updates ---------------- */
function updatePlayBtn() {
  $('playBtn').textContent = isPlaying ? '❚❚' : '▶';
  document.body.classList.toggle('paused', !isPlaying);
}
function onTrackChanged() {
  const t = tracks[currentIdx];
  if (t) {
    $('npTitle').textContent = t.title; $('npArtist').textContent = t.artist || 'Unknown artist';
    const tile = $('npTile'); tile.textContent = tileText(t);
    tile.style.background = 'linear-gradient(135deg,hsl(' + tileHue(t) + ' 85% 62%),hsl(' + ((tileHue(t) + 60) % 360) + ' 85% 48%))';
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || '', album: t.album || '' });
      } catch (e) {}
    }
  } else {
    $('npTitle').textContent = 'Nothing playing'; $('npArtist').textContent = tracks.length ? 'Press play' : 'Drop in some music to start';
    $('npTile').textContent = '🌊'; $('npTile').style.background = '';
  }
  $('previewBtn').disabled = !(t && nextIndex(true) >= 0 && currentIdx >= 0);
  updatePlayBtn(); renderTracks();
}
function updatePlanReadout(plan, nextTrack, live) {
  const el = $('planReadout'); if (!el || !plan) return;
  if (plan.fadeSec <= 0) { el.textContent = 'Transitions are off — tracks play back-to-back.'; return; }
  const beats = plan.beats ? ' · ' + plan.beats + ' beats' : '';
  el.textContent = (live ? 'Transitioning now → ' : 'Next transition → ') + nextTrack.title +
    ' · fade ' + plan.fadeSec.toFixed(2) + 's' + beats + ' · ' + plan.curve.toLowerCase().replace('_', ' ') +
    ' curve · ' + plan.reason.replace('deepwave-', '');
}
function renderTracks() {
  const tb = $('trackList'); tb.innerHTML = '';
  $('trackCount').textContent = tracks.length + (tracks.length === 1 ? ' track' : ' tracks');
  $('sideCount').textContent = tracks.length;
  $('djSetBtn').disabled = tracks.length < 2;
  $('sideDjBtn').disabled = tracks.length < 2;
  $('clearBtn').disabled = tracks.length === 0;
  if (!tracks.length) {
    tb.innerHTML = '<tr id="emptyRow"><td colspan="7" class="empty">No tracks yet — drop some audio files above, or load the demo tones to hear a transition instantly.</td></tr>';
    return;
  }
  tracks.forEach((t, i) => {
    const tr = document.createElement('tr');
    tr.className = 'track-row' + (i === currentIdx ? ' playing' : '');
    const numCell = i === currentIdx
      ? '<span class="playing-bars"><i></i><i></i><i></i></span>'
      : (i + 1);
    tr.innerHTML =
      '<td class="t-num">' + numCell + '</td>' +
      '<td><div class="t-title">' + esc(t.title) + '</div><div class="t-artist">' + esc(t.artist || 'Unknown artist') + '</div></td>' +
      '<td>' + esc(t.album || '—') + '</td>' +
      '<td>' + (t.bpm ? '<span class="tagchip">' + t.bpm + '</span>' : '—') + '</td>' +
      '<td>' + (t.key ? '<span class="tagchip">' + esc(t.key) + '</span>' : '—') + '</td>' +
      '<td class="t-time">' + fmtTime(t.duration) + '</td>' +
      '<td><button class="row-remove" data-remove="' + i + '" aria-label="Remove track" title="Remove">✕</button></td>';
    tr.addEventListener('click', (e) => {
      if (e.target.closest('[data-remove]')) return;
      if (i === currentIdx) togglePlay(); else playTrack(i);
    });
    tb.appendChild(tr);
  });
  tb.querySelectorAll('[data-remove]').forEach((btn) => btn.addEventListener('click', () => removeTrack(parseInt(btn.dataset.remove, 10))));
}
async function removeTrack(idx) {
  const t = tracks[idx]; if (!t) return;
  if (idx === currentIdx) { decks.forEach((d) => { try { d.pause(); } catch (e) {} }); cancelFade(); currentIdx = -1; isPlaying = false; }
  else if (idx < currentIdx) currentIdx--;
  tracks.splice(idx, 1);
  DB.del(t.id);
  if (t._url) { URL.revokeObjectURL(t._url); t._url = null; }
  onTrackChanged(); toast('Removed “' + t.title + '”');
}

/* ---------------- playback loop ---------------- */
let seeking = false, lastSecond = -1;
function tick() {
  const deck = decks[activeDeck];
  const t = tracks[currentIdx];
  if (t && deck && isFinite(deck.duration) && deck.duration > 0) {
    const dur = deck.duration;
    if (!t.duration || Math.abs(t.duration - dur) > 0.5) { t.duration = dur; renderTracks(); }
    if (fade) {
      const p = clamp((deck.currentTime - fade.plan.startAt) / Math.max(fade.plan.fadeSec, 0.001), 0, 1);
      const g = curveGains(p, fade.plan.curve);
      try { deck.volume = clamp(settings.volume * g.out, 0, 1); decks[fade.incomingDeck].volume = clamp(settings.volume * g.in, 0, 1); } catch (e) {}
      if (p >= 1 || deck.currentTime >= dur) finishFade();
    } else if (isPlaying && repeatMode !== 2) {
      const n = nextIndex(false);
      if (n >= 0 && n !== currentIdx) {
        const plan = planTransition(t, tracks[n], dur, albumSequential(currentIdx, n));
        const key = currentIdx + '>' + n + '|' + plan.fadeSec.toFixed(2) + '|' + settings.mode + settings.preset;
        if (key !== lastPlanKey) { lastPlanKey = key; updatePlanReadout(plan, tracks[n], false); }
        if (plan.fadeSec > 0 && deck.currentTime >= plan.startAt) startFade(n, plan);
      }
    }
    if (!seeking) {
      $('seekRange').value = Math.round(deck.currentTime / dur * 1000);
      const sec = Math.floor(deck.currentTime);
      if (sec !== lastSecond) { lastSecond = sec; $('curTime').textContent = fmtTime(deck.currentTime); $('durTime').textContent = fmtTime(dur); }
    }
  } else if (!seeking) {
    $('seekRange').value = 0;
  }
  requestAnimationFrame(tick);
}

/* ---------------- adding files ---------------- */
const AUDIO_RE = /\.(mp3|flac|ogg|oga|opus|wav|m4a|aac|aif|aiff)$/i;
async function addFiles(fileList, label) {
  const files = Array.from(fileList || []).filter((f) => (f.type && f.type.startsWith('audio/')) || AUDIO_RE.test(f.name));
  if (!files.length) { toast('No audio files found in that selection.'); return; }
  toast('Reading ' + files.length + ' file(s)…');
  const added = [];
  for (const f of files) {
    const tags = await readTags(f);
    const url = URL.createObjectURL(f);
    const duration = await probeDuration(url);
    URL.revokeObjectURL(url);
    const track = { id: uid(), ...tags, duration, blob: f, _url: null };
    tracks.push(track); added.push(track);
    DB.put({ id: track.id, title: track.title, artist: track.artist, album: track.album, bpm: track.bpm, key: track.key, genre: track.genre, duration: track.duration, blob: track.blob });
  }
  renderTracks();
  toast('Added ' + added.length + ' track(s) to your DeepWave library.');
  if (currentIdx < 0 && added.length) { /* stay paused — user presses play */ }
}

/* Demo tones: generated in-browser so anyone can hear a transition instantly */
function synthToneBlob(freqs, bpmValue) {
  const sr = 22050, dur = 14, n = Math.floor(sr * dur);
  const data = new Int16Array(n);
  const noteLen = 60 / (bpmValue || 120); // one note per beat
  freqs.forEach((f, i) => { /* placeholder to keep structure clear */ });
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const seg = Math.floor(t / noteLen), local = t - seg * noteLen;
    const f = freqs[seg % freqs.length];
    const env = Math.exp(-2.2 * local / noteLen);
    const bass = freqs[0] / 2 * (1 + 0 * i);
    let s = Math.sin(2 * Math.PI * f * t) * 0.5 * env + Math.sin(2 * Math.PI * f * 2 * t) * 0.18 * env * env;
    s += Math.sin(2 * Math.PI * bass * t) * 0.22 * (0.6 + 0.4 * Math.exp(-local));
    const edge = Math.min(1, t / 0.25, (dur - t) / 0.35);
    data[i] = clamp(s * edge, -1, 1) * 32767;
  }
  const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  wstr(36, 'data'); v.setUint32(40, n * 2, true);
  data.forEach((s, i) => v.setInt16(44 + i * 2, s, true));
  return new Blob([buf], { type: 'audio/wav' });
}
function loadDemoTones() {
  const demos = [
    { title: 'Demo Tone — Sunrise', freqs: [261.6, 329.6, 392.0, 523.3, 392.0, 329.6], bpm: 120, key: 'C' },
    { title: 'Demo Tone — Ocean', freqs: [220.0, 261.6, 329.6, 440.0, 329.6, 261.6], bpm: 122, key: 'Am' },
    { title: 'Demo Tone — Horizon', freqs: [196.0, 246.9, 293.7, 392.0, 293.7, 246.9], bpm: 124, key: 'G' },
  ];
  demos.forEach((d) => {
    const blob = synthToneBlob(d.freqs, d.bpm);
    tracks.push({ id: uid(), title: d.title, artist: 'DeepWave Demo', album: 'Demo Tones', genre: 'Demo', bpm: d.bpm, key: d.key, duration: 14, blob, _url: null });
  });
  renderTracks();
  toast('Demo tones loaded — press play, then Next, and hear the crossfade at the end of a track.');
  document.querySelector('#player').scrollIntoView({ behavior: 'smooth' });
}

/* ---------------- DJ set ordering ---------------- */
function applyDjSet() {
  if (tracks.length < 2) return;
  cancelFade();
  const currentId = currentIdx >= 0 ? tracks[currentIdx].id : null;
  tracks = djOrder(tracks);
  if (currentId) currentIdx = tracks.findIndex((t) => t.id === currentId);
  shuffle = false; $('shuffleBtn').classList.remove('on');
  lastPlanKey = '';
  onTrackChanged();
  toast('✨ DeepWave DJ Set applied — queue ordered for smooth tempo & key flow.');
}

/* ---------------- wiring ---------------- */
function wire() {
  const dz = $('dropzone');
  dz.addEventListener('click', (e) => { if (!e.target.closest('button')) $('fileInput').click(); });
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); if (ev === 'drop' || e.relatedTarget === null) dz.classList.remove('drag'); }));
  dz.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  $('browseBtn').addEventListener('click', (e) => { e.stopPropagation(); $('fileInput').click(); });
  $('folderBtn').addEventListener('click', (e) => { e.stopPropagation(); $('folderInput').click(); });
  $('demoBtn').addEventListener('click', (e) => { e.stopPropagation(); loadDemoTones(); });
  $('sideAddBtn').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('folderInput').addEventListener('change', (e) => { addFiles(e.target.files, 'folder'); e.target.value = ''; });

  $('playBtn').addEventListener('click', togglePlay);
  $('nextBtn').addEventListener('click', () => { const n = nextIndex(true); if (n >= 0) playTrack(n, { autoplay: isPlaying || currentIdx >= 0 }); });
  $('prevBtn').addEventListener('click', () => {
    const d = decks[activeDeck];
    if (d && d.currentTime > 3) { d.currentTime = 0; return; }
    if (currentIdx > 0) playTrack(currentIdx - 1, { autoplay: isPlaying || currentIdx >= 0 });
  });
  $('shuffleBtn').addEventListener('click', () => { shuffle = !shuffle; $('shuffleBtn').classList.toggle('on', shuffle); toast('Shuffle ' + (shuffle ? 'on' : 'off')); });
  $('repeatBtn').addEventListener('click', () => {
    repeatMode = (repeatMode + 1) % 3;
    const names = ['off', 'all', 'one'];
    $('repeatBtn').classList.toggle('on', repeatMode !== 0);
    $('repeatBtn').title = 'Repeat: ' + names[repeatMode];
    $('repeatBtn').textContent = repeatMode === 2 ? '🔂' : '🔁';
    toast('Repeat: ' + names[repeatMode]);
  });
  $('volumeRange').addEventListener('input', () => { readSettingsFromUI(); if (!fade) decks.forEach((d) => { try { d.volume = settings.volume; } catch (e) {} }); });
  $('seekRange').addEventListener('input', () => {
    seeking = true;
    const d = decks[activeDeck];
    if (d && isFinite(d.duration) && d.duration > 0) { cancelFade(); d.currentTime = $('seekRange').value / 1000 * d.duration; }
  });
  $('seekRange').addEventListener('change', () => { seeking = false; });

  ['modeSel', 'fadeRange', 'beatSyncToggle', 'smoothToggle'].forEach((id) => $(id).addEventListener('change', () => { readSettingsFromUI(); lastPlanKey = ''; }));
  document.querySelectorAll('input[name="preset"]').forEach((r) => r.addEventListener('change', () => { readSettingsFromUI(); lastPlanKey = ''; }));
  $('fadeRange').addEventListener('input', () => { $('fadeValue').textContent = parseFloat($('fadeRange').value).toFixed(1) + 's'; });

  $('previewBtn').addEventListener('click', () => {
    const d = decks[activeDeck]; const t = tracks[currentIdx];
    const n = nextIndex(true);
    if (!t || n < 0 || !isFinite(d.duration)) return;
    const plan = planTransition(t, tracks[n], d.duration, albumSequential(currentIdx, n));
    cancelFade(); lastPlanKey = '';
    d.currentTime = Math.max(0, plan.startAt - 3);
    if (d.paused) { d.play().catch(() => {}); isPlaying = true; updatePlayBtn(); }
    toast('Previewing the transition into “' + tracks[n].title + '”…');
  });
  $('djSetBtn').addEventListener('click', applyDjSet);
  $('sideDjBtn').addEventListener('click', applyDjSet);
  $('clearBtn').addEventListener('click', () => {
    if (!tracks.length) return;
    stopPlayback();
    tracks.forEach((t) => { if (t._url) URL.revokeObjectURL(t._url); });
    tracks = []; DB.clear(); renderTracks(); onTrackChanged();
    toast('Library cleared from this browser.');
  });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) { e.preventDefault(); togglePlay(); }
  });

  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', () => togglePlay());
    navigator.mediaSession.setActionHandler('pause', () => togglePlay());
    navigator.mediaSession.setActionHandler('nexttrack', () => { const n = nextIndex(true); if (n >= 0) playTrack(n); });
    navigator.mediaSession.setActionHandler('previoustrack', () => { if (currentIdx > 0) playTrack(currentIdx - 1); });
    navigator.mediaSession.setActionHandler('seekto', (d) => { const deck = decks[activeDeck]; if (deck && d.seekTime != null) deck.currentTime = d.seekTime; });
  }
}

/* ---------------- PWA: install + service worker ---------------- */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; });
function installApp() {
  if (deferredInstall) {
    deferredInstall.prompt();
    deferredInstall.userChoice.then(() => { deferredInstall = null; }).catch(() => {});
  } else {
    toast('Desktop install: in Chrome/Edge open ⋮ menu → “Install DeepWave” (or “Add to desktop”). On this page the install icon appears in the address bar.', 5000);
  }
}
['heroInstallBtn', 'sideInstallBtn', 'cardInstallBtn'].forEach((id) => { const el = $(id); if (el) el.addEventListener('click', installApp); });
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------------- init ---------------- */
(async function init() {
  applySettingsToUI();
  wire();
  const hasDb = await DB.open();
  if (hasDb) {
    const saved = await DB.all();
    saved.forEach((t) => tracks.push({ ...t, _url: null }));
  }
  renderTracks(); onTrackChanged(); updatePlayBtn();
  requestAnimationFrame(tick);
  if (tracks.length) toast('Welcome back — ' + tracks.length + ' track(s) restored from your DeepWave library.');
})();
