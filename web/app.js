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
  $('poVolume').value = Math.round(settings.volume * 100);
  $('poModeChip').textContent = MODE_LABEL[settings.mode] || settings.mode;
}
function readSettingsFromUI() {
  settings.mode = $('modeSel').value;
  const p = document.querySelector('input[name="preset"]:checked');
  if (p) settings.preset = p.value;
  settings.fadeSeconds = clamp(parseFloat($('fadeRange').value) || 6, 1, 12);
  settings.beatSync = $('beatSyncToggle').checked;
  settings.smoothFade = $('smoothToggle').checked;
  settings.volume = clamp(parseInt($('poVolume').value, 10) / 100 || 0, 0, 1);
  $('fadeValue').textContent = settings.fadeSeconds.toFixed(1) + 's';
  $('poModeChip').textContent = MODE_LABEL[settings.mode] || settings.mode;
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
let tracks = [];            // {id,title,artist,album,bpm,key,genre,duration,blob,_url,demoDef?}
let currentIdx = -1;
let isPlaying = false;
let shuffle = false;
let repeatMode = 0;         // 0 off, 1 all, 2 one

/* Convx-style library state (persisted): liked ids + play history */
const likedIds = new Set(JSON.parse(localStorage.getItem('deepwave-web-liked-v1') || '[]'));
let historyIds = JSON.parse(localStorage.getItem('deepwave-web-history-v1') || '[]');
let lastHistoryId = null;
function saveLiked() { try { localStorage.setItem('deepwave-web-liked-v1', JSON.stringify([...likedIds])); } catch (e) {} }
function saveHistory() { try { localStorage.setItem('deepwave-web-history-v1', JSON.stringify(historyIds.slice(0, 60))); } catch (e) {} }
function pushHistory(id) {
  if (!id || id === lastHistoryId) return;
  lastHistoryId = id;
  historyIds = [id, ...historyIds.filter((x) => x !== id)];
  saveHistory();
}
function toggleLike(id) {
  if (likedIds.has(id)) likedIds.delete(id); else likedIds.add(id);
  saveLiked(); renderTracks(); onTrackChanged();
  const t = tracks.find((x) => x.id === id);
  toast(likedIds.has(id) ? 'Liked “' + (t ? t.title : '') + '”' : 'Removed from Liked songs');
}

/* UI view state */
const ui = { tab: 'home', dest: 'songs', query: '', filter: null /* {type:'album'|'artist', value} */ };

function trackURL(t) { if (t.streamUrl) return t.streamUrl; if (!t._url && t.blob) t._url = URL.createObjectURL(t.blob); return t._url; }
function tileHue(t) { let h = 0; const s = t.album || t.title || ''; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; }
function tileGradient(t) { return '#2b2b2d'; }
/* Lucide-style thin monochrome icons (inline SVG, currentColor) */
const ICONS = {
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/>',
  more: '<circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none"/>',
};
function icon(name) {
  return '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
}
/* Cover art when present, otherwise a plain surface with a thin music-note icon */
function artInner(t) {
  if (t && t.artwork) return '<img class="art-img" src="' + esc(t.artwork) + '" alt="" loading="lazy" />';
  return icon('music');
}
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
async function startFade(incomingIdx, plan) {
  const inDeckIdx = 1 - activeDeck; const inDeck = decks[inDeckIdx]; const t = tracks[incomingIdx];
  const myFade = { plan, incomingIdx, incomingDeck: inDeckIdx };
  fade = myFade; // set first so the ended-handler does not auto-advance mid-prepare
  updatePlanReadout(plan, t, true);
  if (t.demoDef && !t.blob) { try { await ensureDemoBlob(t); } catch (e) {} }
  if (fade !== myFade) return; // fade was cancelled while preparing
  inDeck.src = trackURL(t); inDeck.volume = 0; seekWhenReady(inDeck, 0);
  const p = inDeck.play(); if (p) p.catch(() => {});
}
function finishFade() {
  const out = decks[activeDeck];
  try { out.pause(); } catch (e) {}
  activeDeck = fade.incomingDeck; currentIdx = fade.incomingIdx;
  fade = null; lastPlanKey = '';
  decks[activeDeck].volume = settings.volume;
  onTrackChanged();
}
let playSeq = 0;
async function playTrack(idx, opts = {}) {
  if (idx < 0 || idx >= tracks.length) return;
  const seq = ++playSeq;
  const target = tracks[idx];
  if (target.demoDef && !target.blob) {
    toast('♪ Preparing “' + target.title + '”…');
    try { await ensureDemoBlob(target); } catch (e) { toast('Could not prepare this demo track.'); return; }
    if (seq !== playSeq || tracks[idx] !== target) return; // superseded by a newer tap
  }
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
decks.forEach((d, i) => d.addEventListener('error', () => { if (i === activeDeck && currentIdx >= 0 && tracks[currentIdx] && tracks[currentIdx].streamUrl) toast('Could not load that stream — check your connection.'); }));

/* ---------------- UI updates ---------------- */
function updatePlayBtn() {
  document.querySelectorAll('.play-toggle').forEach((b) => { b.innerHTML = isPlaying ? icon('pause') : icon('play'); });
  document.body.classList.toggle('paused', !isPlaying);
}
function onTrackChanged() {
  const t = tracks[currentIdx];
  if (t) {
    pushHistory(t.id);
    $('npTitle').textContent = t.title; $('npArtist').textContent = t.artist || 'Unknown artist';
    const tile = $('npTile'); tile.innerHTML = artInner(t); tile.style.background = tileGradient(t);
    /* full-player overlay */
    $('poTitle').textContent = t.title;
    $('poArtist').textContent = t.artist || 'Unknown artist';
    $('poAlbum').textContent = t.album || '';
    $('poTopLabel').textContent = (t.album || 'DeepWave').toUpperCase();
    const art = $('poArt'); art.innerHTML = artInner(t); art.style.background = tileGradient(t);
    $('playerOverlay').style.setProperty('--po-hue', tileHue(t));
    const liked = likedIds.has(t.id);
    $('poLike').innerHTML = icon('heart') + ' <span>' + (liked ? 'Liked' : 'Like') + '</span>';
    $('poLike').classList.toggle('liked', liked);
    $('miniLike').classList.toggle('liked', liked);
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || '', album: t.album || '' });
      } catch (e) {}
    }
  } else {
    $('npTitle').textContent = 'Nothing playing'; $('npArtist').textContent = tracks.length ? 'Pick a song' : 'Add some music';
    $('npTile').innerHTML = icon('music'); $('npTile').style.background = '';
    $('poTitle').textContent = 'Nothing playing'; $('poArtist').textContent = ''; $('poAlbum').textContent = '';
    $('poArt').innerHTML = icon('music'); $('poArt').style.background = '';
  }
  $('previewBtn').disabled = !(t && nextIndex(true) >= 0 && currentIdx >= 0);
  updatePlayBtn(); renderTracks();
}
function updatePlanReadout(plan, nextTrack, live) {
  const el = $('planReadout'); const chip = $('poPlanChip');
  if (!plan) return;
  if (plan.fadeSec <= 0) {
    if (el) el.textContent = 'Transitions are off — tracks play back-to-back.';
    if (chip) chip.textContent = 'Transitions off';
    return;
  }
  const beats = plan.beats ? ' · ' + plan.beats + ' beats' : '';
  const txt = (live ? 'Transitioning now → ' : 'Next transition → ') + nextTrack.title +
    ' · fade ' + plan.fadeSec.toFixed(2) + 's' + beats + ' · ' + plan.curve.toLowerCase().replace('_', ' ') +
    ' curve · ' + plan.reason.replace('deepwave-', '');
  if (el) el.textContent = txt;
  if (chip) chip.textContent = (live ? 'Transitioning → ' : 'Next → ') + nextTrack.title + ' · ' + plan.fadeSec.toFixed(1) + 's fade';
}
/* ---------------- Convx-style rendering ---------------- */
function songRowEl(t, pos) {
  const i = tracks.indexOf(t);
  const row = document.createElement('div');
  row.className = 'song-row' + (i === currentIdx ? ' playing' : '');
  const liked = likedIds.has(t.id);
  const extras = [t.bpm ? t.bpm + ' BPM' : '', t.key || ''].filter(Boolean).join(' \u2022 ');
  row.innerHTML =
    '<span class="s-num">' + (i === currentIdx ? '<span class="playing-bars"><i></i><i></i><i></i></span>' : (pos + 1)) + '</span>' +
    '<div class="s-meta"><div class="s-title">' + esc(t.title) + '</div>' +
    '<div class="s-sub">' + esc(t.artist || 'Unknown artist') + (extras ? ' \u2022 ' + esc(extras) : '') + '</div></div>' +
    '<button class="s-like' + (liked ? ' liked' : '') + '" data-like="' + esc(t.id) + '" aria-label="Like" title="Like">' + icon('heart') + '</button>' +
    '<span class="s-dur">' + fmtTime(t.duration) + '</span>' +
    '<button class="s-remove" data-remove="' + i + '" aria-label="Remove" title="Remove">' + icon('more') + '</button>';
  row.addEventListener('click', (e) => {
    if (e.target.closest('[data-like]') || e.target.closest('[data-remove]')) return;
    if (i === currentIdx) togglePlay(); else playTrack(i);
  });
  return row;
}
function fillSongList(el, list, emptyMsg) {
  if (!el) return;
  el.innerHTML = '';
  if (!list.length) { el.innerHTML = '<div class="empty">' + esc(emptyMsg || 'Nothing here yet.') + '</div>'; return; }
  list.forEach((t, idx) => el.appendChild(songRowEl(t, idx)));
  el.querySelectorAll('[data-like]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); toggleLike(b.dataset.like); }));
  el.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); removeTrack(parseInt(b.dataset.remove, 10)); }));
}
function albumGroups() {
  const m = new Map();
  tracks.forEach((t) => { const k = t.album || 'Unknown album'; if (!m.has(k)) m.set(k, { name: k, artist: t.artist || '', tracks: [] }); m.get(k).tracks.push(t); });
  return [...m.values()];
}
function artistGroups() {
  const m = new Map();
  tracks.forEach((t) => { const k = t.artist || 'Unknown artist'; if (!m.has(k)) m.set(k, { name: k, tracks: [] }); m.get(k).tracks.push(t); });
  return [...m.values()];
}
function groupCardEl(group, kind, inShelf) {
  const card = document.createElement('div');
  card.className = inShelf ? 'album-card' : 'grid-card';
  const fake = { album: kind === 'album' ? group.name : '', title: group.name, artist: group.artist || group.name };
  const artCls = kind === 'artist' && !inShelf ? 'artist-avatar' : 'album-art';
  const sub = kind === 'album' ? (group.artist || '') : group.tracks.length + (group.tracks.length === 1 ? ' song' : ' songs');
  card.innerHTML = '<div class="' + artCls + '" style="background:' + tileGradient(fake) + '">' + (kind === 'artist' && !inShelf ? esc((group.name || '?')[0].toUpperCase()) : artInner(group.tracks[0] || fake)) + '</div>' +
    '<div class="ac-title g-title">' + esc(group.name) + '</div><div class="ac-sub g-sub">' + esc(sub) + '</div>';
  card.addEventListener('click', () => {
    ui.filter = { type: kind, value: group.name };
    ui.dest = 'songs';
    showView('library');
  });
  return card;
}
function trackCardEl(t, inShelf) {
  const card = document.createElement('div');
  card.className = inShelf ? 'album-card' : 'grid-card';
  card.innerHTML = '<div class="album-art" style="background:' + tileGradient(t) + '">' + artInner(t) + '</div>' +
    '<div class="ac-title g-title">' + esc(t.title) + '</div><div class="ac-sub g-sub">' + esc(t.artist || 'Unknown artist') + '</div>';
  card.addEventListener('click', () => { const i = tracks.indexOf(t); if (i === currentIdx) togglePlay(); else playTrack(i); });
  return card;
}
function applyQueryFilter(list) {
  let out = list;
  if (ui.filter) out = out.filter((t) => ui.filter.type === 'album' ? (t.album || 'Unknown album') === ui.filter.value : (t.artist || 'Unknown artist') === ui.filter.value);
  if (ui.query) {
    const q = ui.query.toLowerCase();
    out = out.filter((t) => ((t.title || '') + ' ' + (t.artist || '') + ' ' + (t.album || '') + ' ' + (t.genre || '')).toLowerCase().includes(q));
  }
  return out;
}
function renderHome() {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const recent = historyIds.map((id) => byId.get(id)).filter(Boolean);
  const recentList = (recent.length ? recent : tracks).slice(0, 8);
  const recentRow = $('recentRow'); recentRow.innerHTML = '';
  recentList.forEach((t) => recentRow.appendChild(trackCardEl(t, true)));
  const quick = $('quickGrid'); quick.innerHTML = '';
  tracks.slice(0, 8).forEach((t) => {
    const i = tracks.indexOf(t);
    const b = document.createElement('button');
    b.className = 'quick-row'; b.type = 'button';
    b.innerHTML = '<span class="q-art" style="background:' + tileGradient(t) + '">' + artInner(t) + '</span>' +
      '<span class="q-meta"><span class="q-title">' + esc(t.title) + '</span><br/><span class="q-sub">' + esc(t.artist || 'Unknown artist') + '</span></span>';
    b.addEventListener('click', () => { if (i === currentIdx) togglePlay(); else playTrack(i); });
    quick.appendChild(b);
  });
  const albumRow = $('albumRow'); albumRow.innerHTML = '';
  albumGroups().slice(0, 8).forEach((g) => albumRow.appendChild(groupCardEl(g, 'album', true)));
  const importRow = $('importRow');
  if (importRow) { importRow.innerHTML = ''; tracks.filter((t) => t.imported).slice(0, 16).forEach((t) => importRow.appendChild(trackCardEl(t, true))); }
  fillSongList($('homeSongList'), tracks.slice(0, 8), 'No songs yet — add your own music below.');
}
function renderLibrary() {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const liked = tracks.filter((t) => likedIds.has(t.id));
  const history = historyIds.map((id) => byId.get(id)).filter(Boolean);
  const files = tracks.filter((t) => t.blob && !t.demoDef);
  const imported = tracks.filter((t) => t.imported);
  const albums = albumGroups(), artists = artistGroups();
  const setCount = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  setCount('countLiked', liked.length + (liked.length === 1 ? ' song' : ' songs'));
  setCount('countHistory', history.length + (history.length === 1 ? ' song' : ' songs'));
  setCount('countSongs', tracks.length + (tracks.length === 1 ? ' song' : ' songs'));
  setCount('countAlbums', albums.length + (albums.length === 1 ? ' album' : ' albums'));
  setCount('countArtists', artists.length + (artists.length === 1 ? ' artist' : ' artists'));
  setCount('countFiles', files.length + (files.length === 1 ? ' song' : ' songs'));
  setCount('countImported', imported.length + (imported.length === 1 ? ' song' : ' songs'));
  document.querySelectorAll('#destList [data-dest]').forEach((r) => r.classList.toggle('selected', r.dataset.dest === ui.dest));
  $('clearBtn').disabled = tracks.length === 0;
  const tib = $('testImportsBtn'); if (tib) tib.hidden = !(ui.dest === 'imported' && imported.length);
  const itr = $('importTestResult'); if (itr && ui.dest !== 'imported') itr.hidden = true;
  const chip = $('albumFilterChip');
  if (ui.filter) { chip.hidden = false; chip.textContent = (ui.filter.type === 'album' ? '💿 ' : '🎤 ') + ui.filter.value + ' ✕'; }
  else chip.hidden = true;
  renderAlbumHead();
  const grid = $('libraryGrid'), list = $('libraryList');
  const titles = { liked: 'Liked songs', history: 'History', songs: 'Songs', albums: 'Albums', artists: 'Artists', files: 'Your files', imported: 'Spotify import' };
  $('destTitle').textContent = titles[ui.dest] || 'Songs';
  if (ui.dest === 'albums' || ui.dest === 'artists') {
    const groups = ui.dest === 'albums' ? albums : artists;
    $('destSub').textContent = groups.length + (groups.length === 1 ? ' item' : ' items');
    list.hidden = true; grid.hidden = false; grid.innerHTML = '';
    if (!groups.length) grid.innerHTML = '<div class="empty">Nothing here yet.</div>';
    groups.forEach((g) => grid.appendChild(groupCardEl(g, ui.dest === 'albums' ? 'album' : 'artist', false)));
    return;
  }
  grid.hidden = true; list.hidden = false;
  let items = tracks, emptyMsg = 'No songs here yet.';
  if (ui.dest === 'liked') { items = liked; emptyMsg = 'Songs you like will live here — tap 🤍 on any song.'; }
  else if (ui.dest === 'history') { items = history; emptyMsg = 'Songs you play will show up here.'; }
  else if (ui.dest === 'files') { items = files; emptyMsg = 'No files of your own yet — use “Add music” above.'; }
  else if (ui.dest === 'imported') { items = imported; emptyMsg = 'No imported songs yet.'; }
  else items = applyQueryFilter(tracks);
  $('destSub').textContent = items.length + (items.length === 1 ? ' song' : ' songs') + (ui.query ? ' · matching “' + ui.query + '”' : '');
  fillSongList(list, items, emptyMsg);
}
function renderQueue() {
  const el = $('queueList'); if (!el) return;
  if (currentIdx < 0) { fillSongList(el, [], 'Play a song to see the queue.'); return; }
  const upcoming = [];
  for (let i = currentIdx + 1; i < tracks.length; i++) upcoming.push(tracks[i]);
  if (repeatMode === 1) for (let i = 0; i < currentIdx; i++) upcoming.push(tracks[i]);
  fillSongList(el, upcoming, 'Nothing up next — this is the last song.');
}
function renderAlbumHead() {
  const head = $('albumViewHead');
  if (!head) return;
  const active = !!(ui.filter && ui.filter.type === 'album' && ui.dest === 'songs');
  head.hidden = !active;
  if (!active) return;
  const group = albumGroups().find((g) => g.name === ui.filter.value);
  if (!group) { head.hidden = true; return; }
  $('avArt').innerHTML = artInner(group.tracks[0]);
  $('avTitle').textContent = group.name;
  $('avSub').textContent = (group.artist || '') + ' \u2022 ' + group.tracks.length + (group.tracks.length === 1 ? ' song' : ' songs');
  $('albumHeartBtn').classList.toggle('liked', group.tracks.every((t) => likedIds.has(t.id)));
}

function renderTracks() {
  renderHome();
  renderLibrary();
  renderQueue();
}
/* view switching (Convx tabs: Home | Library, plus Transitions page) */
function showView(view) {
  ui.tab = view;
  $('homeView').hidden = view !== 'home';
  $('libraryView').hidden = view !== 'library';
  $('transitionsView').hidden = view !== 'transitions';
  $('navHomeBtn').classList.toggle('on', view === 'home');
  $('navLibraryBtn').classList.toggle('on', view === 'library');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  renderTracks();
}
function openPlayer() { if (currentIdx >= 0) $('playerOverlay').hidden = false; }
function closePlayer() { $('playerOverlay').hidden = true; }
function openTransitions() { closePlayer(); showView('transitions'); }
async function removeTrack(idx) {
  const t = tracks[idx]; if (!t) return;
  if (idx === currentIdx) { decks.forEach((d) => { try { d.pause(); } catch (e) {} }); cancelFade(); currentIdx = -1; isPlaying = false; }
  else if (idx < currentIdx) currentIdx--;
  tracks.splice(idx, 1);
  if (!tracks.length) { try { localStorage.setItem('deepwave-web-cleared-v1', '1'); } catch (e) {} }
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
        const nextT = tracks[n];
        if (nextT.demoDef && !nextT.blob) ensureDemoBlob(nextT).catch(() => {}); // render ahead of the fade
        const key = currentIdx + '>' + n + '|' + plan.fadeSec.toFixed(2) + '|' + settings.mode + settings.preset;
        if (key !== lastPlanKey) { lastPlanKey = key; updatePlanReadout(plan, tracks[n], false); }
        if (plan.fadeSec > 0 && deck.currentTime >= plan.startAt) startFade(n, plan);
      }
    }
    if (!seeking) {
      const frac = Math.round(deck.currentTime / dur * 1000);
      const srEl = $('seekRange'); if (srEl) srEl.value = frac;
      const poSeek = $('poSeek'); if (poSeek) poSeek.value = frac;
      const sec = Math.floor(deck.currentTime);
      if (sec !== lastSecond) { lastSecond = sec; $('curTime').textContent = fmtTime(deck.currentTime); $('durTime').textContent = fmtTime(dur); }
    }
  } else if (!seeking) {
    const srEl0 = $('seekRange'); if (srEl0) srEl0.value = 0;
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

/* ---------------- Built-in Demo Library (real synthesized songs) ---------------- */
const DEMO_BARS = 16;
const DEMO_SONGS = [
  { n: 1, title: 'Midnight Drive', artist: 'Neon Coast', album: 'Midnight Drive', bpm: 118, key: 'Am', seed: 11, dance: true, scale: 'min', melodyMidi: 69, chords: [[57, 'min'], [53, 'maj'], [60, 'maj'], [55, 'maj']] },
  { n: 2, title: 'Neon Skyline', artist: 'Neon Coast', album: 'Midnight Drive', bpm: 122, key: 'C', seed: 23, dance: true, scale: 'maj', melodyMidi: 72, chords: [[60, 'maj'], [55, 'maj'], [57, 'min'], [53, 'maj']] },
  { n: 3, title: 'Salt & Sun', artist: 'Coral Club', album: 'Sunset Loops', bpm: 104, key: 'G', seed: 37, dance: false, scale: 'maj', melodyMidi: 67, chords: [[55, 'maj'], [50, 'maj'], [52, 'min'], [48, 'maj']] },
  { n: 4, title: 'Golden Hour', artist: 'Coral Club', album: 'Sunset Loops', bpm: 108, key: 'Em', seed: 41, dance: false, scale: 'min', melodyMidi: 64, chords: [[52, 'min'], [48, 'maj'], [55, 'maj'], [50, 'maj']] },
  { n: 5, title: 'Slow Tide', artist: 'VirrTech Studio', album: 'Deep Focus', bpm: 92, key: 'F', seed: 53, dance: false, scale: 'maj', melodyMidi: 65, chords: [[53, 'maj'], [48, 'maj'], [50, 'min'], [58, 'maj']] },
  { n: 6, title: 'Night Paper', artist: 'VirrTech Studio', album: 'Deep Focus', bpm: 96, key: 'Dm', seed: 67, dance: false, scale: 'min', melodyMidi: 62, chords: [[50, 'min'], [58, 'maj'], [53, 'maj'], [48, 'maj']] },
  { n: 7, title: 'Afterglow', artist: 'Neon Coast', album: 'Afterglow', bpm: 124, key: 'G', seed: 71, dance: true, scale: 'maj', melodyMidi: 67, chords: [[55, 'maj'], [52, 'min'], [48, 'maj'], [50, 'maj']] },
  { n: 8, title: 'City Lights', artist: 'Neon Coast', album: 'Afterglow', bpm: 121, key: 'C', seed: 83, dance: true, scale: 'maj', melodyMidi: 72, chords: [[60, 'maj'], [57, 'min'], [53, 'maj'], [55, 'maj']] },
];
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function midiFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
function demoDuration(def) { return DEMO_BARS * 4 * 60 / def.bpm; }
function wavEncode(buffer) {
  const data = buffer.getChannelData(0); const sr = buffer.sampleRate; const n = data.length;
  const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  wstr(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = clamp(data[i], -1, 1); v.setInt16(44 + i * 2, s < 0 ? s * 32768 : s * 32767, true); }
  return new Blob([buf], { type: 'audio/wav' });
}
async function renderDemoSong(def) {
  const sr = 22050, spb = 60 / def.bpm, barDur = spb * 4, dur = barDur * DEMO_BARS;
  const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, Math.ceil(sr * dur), sr);
  const master = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.18;
  master.connect(comp); comp.connect(ctx.destination);
  master.gain.setValueAtTime(0.0001, 0);
  master.gain.exponentialRampToValueAtTime(0.9, Math.min(0.8, dur * 0.05));
  master.gain.setValueAtTime(0.9, Math.max(0, dur - 1.6));
  master.gain.exponentialRampToValueAtTime(0.0001, dur);
  const noiseBuf = ctx.createBuffer(1, sr, sr); const nd = noiseBuf.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  const rand = mulberry32(def.seed * 7919);
  function tone(freq, t0, durN, type, peak) {
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + Math.min(0.06, durN * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + durN);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + durN + 0.05);
  }
  function noiseHit(t0, durN, filterType, freq, peak) {
    const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = filterType; f.frequency.value = freq;
    if (filterType === 'bandpass') f.Q.value = 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + durN);
    src.connect(f); f.connect(g); g.connect(master); src.start(t0); src.stop(t0 + durN + 0.05);
  }
  function kick(t0) {
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(130, t0); o.frequency.exponentialRampToValueAtTime(42, t0 + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.55, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + 0.3);
  }
  const scale = def.scale === 'min' ? [0, 3, 5, 7, 10, 12, 15, 17] : [0, 2, 4, 7, 9, 12, 14, 16];
  let walk = 3;
  for (let b = 0; b < DEMO_BARS; b++) {
    const tBar = b * barDur; const chord = def.chords[b % def.chords.length];
    const rootMidi = chord[0], type = chord[1];
    const third = type === 'min' ? 3 : 4;
    [rootMidi, rootMidi + third, rootMidi + 7].forEach((m) => {
      const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = midiFreq(m);
      const g = ctx.createGain(); const pk = 0.045;
      g.gain.setValueAtTime(0.0001, tBar);
      g.gain.exponentialRampToValueAtTime(pk, tBar + barDur * 0.18);
      g.gain.setValueAtTime(pk, tBar + barDur * 0.75);
      g.gain.exponentialRampToValueAtTime(0.0001, tBar + barDur * 0.98);
      o.connect(g); g.connect(master); o.start(tBar); o.stop(tBar + barDur + 0.05);
    });
    for (let e = 0; e < 8; e++) {
      const oct = (e % 4 === 3) ? 12 : 0;
      tone(midiFreq(rootMidi - 12 + oct), tBar + e * spb / 2, spb * 0.46, 'sine', 0.20);
    }
    (def.dance ? [0, 1, 2, 3] : [0, 2]).forEach((bt) => kick(tBar + bt * spb));
    if (def.bpm >= 100) { noiseHit(tBar + spb, spb * 0.4, 'bandpass', 1800, 0.10); noiseHit(tBar + 3 * spb, spb * 0.4, 'bandpass', 1800, 0.10); }
    for (let e = 1; e < 8; e += 2) noiseHit(tBar + e * spb / 2, 0.05, 'highpass', 7000, 0.045);
    for (let e = 0; e < 8; e++) {
      if (rand() < (def.dance ? 0.35 : 0.55)) continue;
      walk = clamp(walk + (rand() < 0.5 ? -1 : 1) * (rand() < 0.25 ? 2 : 1), 0, scale.length - 1);
      tone(midiFreq(def.melodyMidi + scale[walk]), tBar + e * spb / 2, spb * 0.9, 'triangle', 0.11);
    }
  }
  const buffer = await ctx.startRendering();
  return wavEncode(buffer);
}
function ensureDemoBlob(track) {
  if (track.blob) return Promise.resolve(track.blob);
  if (!track._genPromise) {
    track._genPromise = renderDemoSong(track.demoDef).then((blob) => { track.blob = blob; track._genPromise = null; return blob; });
  }
  return track._genPromise;
}
const FREE_SONGS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
  id: 'free-' + n, title: 'SoundHelix Song ' + n, artist: 'T. Sch\u00fcrger', album: 'SoundHelix Examples',
  bpm: null, key: '', genre: 'Electronic', duration: null, blob: null, _url: null,
  streamUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-' + n + '.mp3',
}));
function seedDemoTracks() {
  const synth = DEMO_SONGS.map((def) => ({
    id: 'demo-' + def.n, title: def.title, artist: def.artist, album: def.album,
    bpm: def.bpm, key: def.key, genre: 'Demo Library', duration: demoDuration(def),
    blob: null, _url: null, _genPromise: null, demoDef: def,
  }));
  return [...FREE_SONGS, ...synth];
}
/* ---------------- Imported Spotify favorites (verified originals, archive.org) ---------------- */
function seedImportedTracks() {
  const list = (typeof window !== 'undefined' && window.DEEPWAVE_IMPORTED) || [];
  return list.map((t) => ({ ...t, blob: null, _url: null, imported: true }));
}
/* ---------------- Audius catalog (free full-track streaming) ---------------- */
const AUDIUS_APP = 'DeepWaveWeb';
/* Audius developer app "deepwave" API Key — frontend-safe by design (the API Secret/Bearer Token must NEVER be in client code). */
const AUDIUS_API_KEY = '0xeeffad00b005e0649bc6e23de16032546b2fbb0f';
async function audiusFetch(path) {
  const ctl = new AbortController();
  const timeout = setTimeout(() => ctl.abort(), 7000);
  try {
    const res = await fetch('https://api.audius.co/v1' + path + (path.includes('?') ? '&' : '?') + 'app_name=' + AUDIUS_APP, { signal: ctl.signal, headers: { 'x-api-key': AUDIUS_API_KEY } });
    if (!res.ok) throw new Error('Audius ' + res.status);
    const json = await res.json();
    return Array.isArray(json.data) ? json.data : [];
  } finally { clearTimeout(timeout); }
}
function mapAudiusTrack(t) {
  if (!t || !t.id || t.is_streamable === false) return null;
  if (t.stream_conditions || t.is_stream_gated) return null;
  const dur = t.duration || 0;
  if (dur < 60 || dur > 1200) return null; // skip previews/short clips and hour-long mixes
  let key = '';
  if (t.musical_key) {
    const m = String(t.musical_key).match(/^([A-Ga-g])\s*(flat|sharp)?\s*(minor|major)?/i);
    if (m) key = m[1].toUpperCase() + (m[2] && m[2].toLowerCase() === 'flat' ? 'b' : m[2] ? '#' : '') + (m[3] && m[3].toLowerCase() === 'minor' ? 'm' : '');
  }
  return {
    id: 'audius-' + t.id, title: t.title || 'Untitled', artist: (t.user && t.user.name) || 'Unknown artist',
    album: t.genre || 'Audius', bpm: (t.bpm >= 40 && t.bpm <= 220) ? t.bpm : null, key,
    genre: t.genre || 'Audius', duration: dur,
    artwork: (t.artwork && (t.artwork['480x480'] || t.artwork['150x150'])) || null,
    blob: null, _url: null,
    streamUrl: 'https://api.audius.co/v1/tracks/' + t.id + '/stream?app_name=' + AUDIUS_APP,
  };
}
async function loadAudiusTrending() {
  const genres = ['Electronic', 'Hip-Hop', 'Pop'];
  const results = await Promise.allSettled(genres.map((g) => audiusFetch('/tracks/trending?genre=' + encodeURIComponent(g) + '&limit=8')));
  const seen = new Set(tracks.map((t) => t.id));
  const fresh = [];
  results.forEach((r) => {
    if (r.status !== 'fulfilled') return;
    r.value.forEach((raw) => { const t = mapAudiusTrack(raw); if (t && !seen.has(t.id)) { seen.add(t.id); fresh.push(t); } });
  });
  if (fresh.length) { tracks = [...fresh, ...tracks]; renderTracks(); }
  return fresh.length;
}
async function audiusSearch(q, token) {
  try {
    const data = await audiusFetch('/tracks/search?query=' + encodeURIComponent(q) + '&limit=12');
    if (token !== ui.audiusToken) return;
    let added = 0;
    data.forEach((raw) => { const t = mapAudiusTrack(raw); if (t && !tracks.some((x) => x.id === t.id)) { tracks.push(t); added++; } });
    if (added) renderTracks();
  } catch (e) { /* offline / API down — local search still works */ }
}

/* Stream tester: proves each imported archive.org file actually loads/decodes
 * in THIS browser (metadata probe, 4 at a time). Exist-checks alone cannot catch
 * extensionless files or formats a browser rejects (e.g. .opus in Safari). */
function probeStreamUrl(url, timeoutMs) {
  return new Promise((resolve) => {
    const a = new Audio();
    let done = false; let timer = null;
    const finish = (res) => {
      if (done) return; done = true; clearTimeout(timer);
      try { a.pause(); a.src = ''; } catch (e) {}
      resolve(res);
    };
    timer = setTimeout(() => finish({ ok: false, why: 'timed out' }), timeoutMs || 9000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => finish({ ok: true, duration: a.duration });
    a.onerror = () => finish({ ok: false, why: 'could not load' });
    a.src = url;
  });
}
async function testImportStreams() {
  const btn = $('testImportsBtn'), box = $('importTestResult');
  const list = tracks.filter((t) => t.imported);
  if (!list.length) { toast('No imported songs to test yet.'); return; }
  if (btn) btn.disabled = true;
  if (box) { box.hidden = false; box.textContent = 'Testing 0/' + list.length + ' imported streams\u2026'; }
  const results = new Array(list.length);
  let next = 0, doneCount = 0;
  async function worker() {
    while (next < list.length) {
      const i = next++;
      results[i] = await probeStreamUrl(list[i].streamUrl);
      doneCount++;
      if (box) box.textContent = 'Testing\u2026 ' + doneCount + '/' + list.length;
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  const failed = list.filter((t, i) => !results[i].ok);
  const okCount = list.length - failed.length;
  if (box) {
    box.innerHTML = '';
    const head = document.createElement('div');
    head.textContent = (failed.length ? '\u26a0\ufe0f ' : '\u2705 ') + okCount + ' of ' + list.length + ' imported streams play in this browser' + (failed.length ? ' \u2014 ' + failed.length + ' failed:' : '.');
    box.appendChild(head);
    failed.forEach((t) => {
      const line = document.createElement('div');
      line.className = 'fail';
      line.textContent = '\u2715 ' + t.title + ' \u2014 ' + t.artist;
      box.appendChild(line);
    });
  }
  if (btn) { btn.disabled = false; btn.textContent = 'Test streams'; }
  toast(failed.length ? okCount + '/' + list.length + ' imports OK \u2014 ' + failed.length + ' failed (details above).' : 'All ' + list.length + ' imported streams play \u2705', 5000);
}
async function pregenerateDemos(list) {
  for (const t of list) { if (t.demoDef && !t.blob) { try { await ensureDemoBlob(t); } catch (e) {} } }
}
/* ---------------- DJ set ordering ---------------- */
function applyDjSet() {
  if (tracks.length < 2) return;
  cancelFade();
  const currentId = currentIdx >= 0 ? tracks[currentIdx].id : null;
  tracks = djOrder(tracks);
  if (currentId) currentIdx = tracks.findIndex((t) => t.id === currentId);
  shuffle = false; $('poShuffle').classList.remove('on');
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
  $('addBtnTop').addEventListener('click', () => $('fileInput').click());
  $('addFilesDestBtn').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('folderInput').addEventListener('change', (e) => { addFiles(e.target.files, 'folder'); e.target.value = ''; });

  /* tabs + views */
  $('navHomeBtn').addEventListener('click', () => showView('home'));
  $('navLibraryBtn').addEventListener('click', () => showView('library'));
  $('searchToggleBtn').addEventListener('click', () => { const r = $('searchRow'); r.hidden = !r.hidden; if (!r.hidden) $('searchInput').focus(); });
  $('albumBackBtn').addEventListener('click', () => { ui.filter = null; ui.dest = 'albums'; renderTracks(); });
  $('albumHeartBtn').addEventListener('click', () => {
    const group = albumGroups().find((g) => g.name === (ui.filter && ui.filter.value));
    if (!group) return;
    const allLiked = group.tracks.every((t) => likedIds.has(t.id));
    group.tracks.forEach((t) => { if (allLiked) likedIds.delete(t.id); else likedIds.add(t.id); });
    saveLiked(); renderTracks(); onTrackChanged();
    toast(allLiked ? 'Removed album from Liked songs' : 'Album added to Liked songs');
  });
  $('albumDownloadBtn').addEventListener('click', () => {
    const group = albumGroups().find((g) => g.name === (ui.filter && ui.filter.value));
    const t = group && group.tracks[0];
    if (!t) return;
    if (t.streamUrl) { window.open(t.streamUrl, '_blank'); toast('Opening stream for \u201c' + t.title + '\u201d'); return; }
    ensureDemoBlob(t).then(() => { const a = document.createElement('a'); a.href = trackURL(t); a.download = t.title + '.wav'; a.click(); }).catch(() => toast('Download unavailable for this track.'));
  });
  $('miniLike').addEventListener('click', (e) => { e.stopPropagation(); const t = tracks[currentIdx]; if (t) toggleLike(t.id); });
  $('poMoreBtn').addEventListener('click', () => { const p = $('queuePanel'); p.hidden = !p.hidden; if (!p.hidden) renderQueue(); });
  document.querySelectorAll('.see-all').forEach((b) => b.addEventListener('click', () => { ui.dest = b.dataset.goto; showView('library'); }));
  $('destList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-dest]');
    if (row) { ui.dest = row.dataset.dest; renderTracks(); }
  });
  $('transitionsBtnTop').addEventListener('click', openTransitions);
  $('destTransitionsBtn').addEventListener('click', openTransitions);
  $('poTransitionsBtn').addEventListener('click', openTransitions);
  $('backFromTransitions').addEventListener('click', () => showView('library'));
  ['installBtnTop', 'installRowBtn', 'footInstallBtn'].forEach((id) => { const el = $(id); if (el) el.addEventListener('click', installApp); });
  $('djSetBtn').addEventListener('click', () => { if (tracks.length < 2) toast('Add at least two songs first — then I\'ll order them like a DJ set.'); else applyDjSet(); });
  $('albumFilterChip').addEventListener('click', () => { ui.filter = null; renderTracks(); });
  const importSeeAll = $('importSeeAll');
  if (importSeeAll) importSeeAll.addEventListener('click', () => { ui.filter = null; ui.query = ''; const si = $('searchInput'); if (si) si.value = ''; ui.dest = 'imported'; showView('library'); });
  const testImportsBtn = $('testImportsBtn');
  if (testImportsBtn) testImportsBtn.addEventListener('click', () => testImportStreams());

  /* search (Convx search overlay behaviour: typing jumps to filtered Songs) */
  let searchTimer = null;
  $('searchInput').addEventListener('input', (e) => {
    ui.query = e.target.value.trim();
    if (ui.query) { ui.dest = 'songs'; if (ui.tab !== 'library') showView('library'); else renderTracks(); }
    else renderTracks();
    clearTimeout(searchTimer);
    if (ui.query.length >= 3) {
      const token = (ui.audiusToken = (ui.audiusToken || 0) + 1);
      const q = ui.query;
      searchTimer = setTimeout(() => audiusSearch(q, token), 600);
    }
  });

  /* transport (mini-player + full player share handlers) */
  document.querySelectorAll('.play-toggle').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); togglePlay(); }));
  const onNext = () => { const n = nextIndex(true); if (n >= 0) playTrack(n, { autoplay: isPlaying || currentIdx >= 0 }); };
  const onPrev = () => {
    const d = decks[activeDeck];
    if (d && d.currentTime > 3) { d.currentTime = 0; return; }
    if (currentIdx > 0) playTrack(currentIdx - 1, { autoplay: isPlaying || currentIdx >= 0 });
  };
  $('poNext').addEventListener('click', onNext);
  $('poPrev').addEventListener('click', onPrev);
  $('poShuffle').addEventListener('click', () => { shuffle = !shuffle; $('poShuffle').classList.toggle('on', shuffle); toast('Shuffle ' + (shuffle ? 'on' : 'off')); });
  $('poRepeat').addEventListener('click', () => {
    repeatMode = (repeatMode + 1) % 3;
    const names = ['off', 'all', 'one'];
    $('poRepeat').classList.toggle('on', repeatMode !== 0);
    $('poRepeat').title = 'Repeat: ' + names[repeatMode];
    $('poRepeat').textContent = repeatMode === 2 ? '🔂' : '🔁';
    lastPlanKey = ''; renderQueue();
    toast('Repeat: ' + names[repeatMode]);
  });
  const wireSeek = (input) => {
    input.addEventListener('input', () => {
      seeking = true;
      const d = decks[activeDeck];
      if (d && isFinite(d.duration) && d.duration > 0) { cancelFade(); d.currentTime = input.value / 1000 * d.duration; }
    });
    input.addEventListener('change', () => { seeking = false; });
  };
  wireSeek($('poSeek'));
  $('poVolume').addEventListener('input', () => { readSettingsFromUI(); if (!fade) decks.forEach((d) => { try { d.volume = settings.volume; } catch (e) {} }); });

  /* full player */
  $('miniPlayer').addEventListener('click', (e) => { if (!e.target.closest('button')) openPlayer(); });
  $('npMetaTap').addEventListener('click', openPlayer);
  $('npMetaTap').addEventListener('keydown', (e) => { if (e.key === 'Enter') openPlayer(); });
  $('npTile').addEventListener('click', openPlayer);
  $('poClose').addEventListener('click', closePlayer);
  $('poCenter').addEventListener('click', togglePlay);
  $('poLike').addEventListener('click', () => { const t = tracks[currentIdx]; if (t) toggleLike(t.id); });
  $('poQueueBtn').addEventListener('click', () => { const p = $('queuePanel'); p.hidden = !p.hidden; if (!p.hidden) renderQueue(); });

  /* transition settings */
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
  $('clearBtn').addEventListener('click', () => {
    if (!tracks.length) return;
    stopPlayback();
    tracks.forEach((t) => { if (t._url) URL.revokeObjectURL(t._url); });
    tracks = []; DB.clear();
    try { localStorage.setItem('deepwave-web-cleared-v1', '1'); } catch (e) {}
    onTrackChanged();
    toast('Library cleared from this browser.');
  });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) { e.preventDefault(); togglePlay(); }
    if (e.key === 'Escape' && !$('playerOverlay').hidden) closePlayer();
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
/* install buttons are wired in wire() */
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
  /* Built-in Demo Library — ready to play on first visit (until the user clears the library). */
  let cleared = false;
  try { cleared = !!localStorage.getItem('deepwave-web-cleared-v1'); } catch (e) {}
  if (!cleared) {
    const demos = seedDemoTracks();
    const imported = seedImportedTracks();
    tracks = [...imported, ...demos, ...tracks.filter((t) => !t.imported)];
    setTimeout(() => {
      pregenerateDemos(demos).catch(() => {});
      demos.filter((t) => t.streamUrl).forEach(async (t) => { const d = await probeDuration(t.streamUrl); if (d && isFinite(d)) { t.duration = d; renderTracks(); } });
    }, 1200);
  }
  renderTracks(); onTrackChanged(); updatePlayBtn();
  requestAnimationFrame(tick);
  if (!cleared) loadAudiusTrending().catch(() => {});
  if (tracks.some((t) => !t.demoDef)) toast('Welcome back — your library is restored. 🎵');
})();
