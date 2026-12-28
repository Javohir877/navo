/* Navo — remix export: renders a song through the player's effects, faster than real time and
   silently, then writes an .m4a (AAC). No library: the browser encodes AAC, the small MP4 file
   around it is written here. Where the browser has no AAC encoder (Linux) it falls back to WAV. */
(function () {
'use strict';
const RATE = 44100;

/* ---------- sound ---------- */
// k: the pieces shared with the player { EQ_FREQS, softClipCurve, driveCurve, makeImpulse, makeHallImpulse, makeAlgoReverb }
// o: { fx, eq (gains or null), normDb, lite, onProgress }
async function render(bytes, o, k) {
  const fx = o.fx, speed = fx.speed || 1, wet = fx.reverb || 0;
  const src = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(bytes);
  const tail = wet > 0 ? (fx.hall ? 4.5 : 2.5) : 0.1;
  const len = Math.ceil((src.duration / speed + tail) * RATE);
  const c = new OfflineAudioContext(2, len, RATE);
  const gain = v => { const g = c.createGain(); g.gain.value = v; return g; };

  const s = c.createBufferSource(); s.buffer = src; s.playbackRate.value = speed;     // pitch follows speed, as in the player
  const gains = o.eq || [], boost = Math.max(0, ...gains);
  let n = s.connect(gain(Math.pow(10, -boost * (o.lite ? 1 : 0.7) / 20)));
  if (gains.some(g => g !== 0)) k.EQ_FREQS.forEach((f, i) => {
    const b = c.createBiquadFilter();
    b.type = i === 0 ? 'lowshelf' : i === k.EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
    b.frequency.value = f; b.Q.value = 1.1; b.gain.value = gains[i]; n = n.connect(b);
  });
  const bass = fx.bass || 0, drive = fx.drive || 0;
  if (bass) { const b = c.createBiquadFilter(); b.type = 'lowshelf'; b.frequency.value = 95; b.gain.value = bass; n = n.connect(b); }
  if (drive) { const w = c.createWaveShaper(); w.oversample = '2x'; w.curve = k.driveCurve(drive); n = n.connect(w); }
  n = n.connect(gain(Math.pow(10, -(bass * 0.4) / 20) / (1 + drive * 0.35)));

  const mix = gain(fx.d8 ? 0.7 : 1);
  n.connect(gain(1 - wet * (fx.hall ? 0.45 : 0.35))).connect(mix);
  if (wet > 0) {
    const pre = c.createDelay(0.2); pre.delayTime.value = fx.hall ? 0.045 : 0.01;
    const tone = c.createBiquadFilter(); tone.type = 'lowpass'; tone.Q.value = 0.5; tone.frequency.value = fx.hall ? 5200 : 16000;
    let room;
    if (o.lite) { const r = k.makeAlgoReverb(c); r.set(!!fx.hall, 0); n.connect(pre).connect(r.input); room = r.output; }
    else { room = c.createConvolver(); room.buffer = fx.hall ? k.makeHallImpulse(c) : k.makeImpulse(c, 3.2, 2.6); n.connect(pre).connect(room); }
    room.connect(tone).connect(gain(wet * (fx.hall ? 0.75 : 0.85))).connect(mix);
  }
  let out = mix;
  if (fx.d8) {
    const p = c.createStereoPanner(), l = c.createOscillator(); l.frequency.value = 0.11;
    l.connect(gain(0.9)).connect(p.pan); l.start(); out = mix.connect(p);
  }
  // room before the limiter, so it only catches peaks and never bends the bass
  const lim = c.createDynamicsCompressor();
  lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.003; lim.release.value = 0.25;
  const clip = c.createWaveShaper(); clip.curve = k.softClipCurve();
  out.connect(gain(Math.pow(10, (o.normDb || 0) / 20) * 0.5)).connect(lim).connect(gain(1.25)).connect(clip).connect(c.destination);
  s.start();
  const tick = setInterval(() => o.onProgress && o.onProgress(Math.min(1, c.currentTime * RATE / len)), 200);
  try { return await c.startRendering(); } finally { clearInterval(tick); }
}

/* ---------- MP4 (.m4a) writer ---------- */
const enc = new TextEncoder();
const u32 = (...v) => { const b = new Uint8Array(v.length * 4), d = new DataView(b.buffer); v.forEach((x, i) => d.setUint32(i * 4, x)); return b; };
const u16 = (...v) => { const b = new Uint8Array(v.length * 2), d = new DataView(b.buffer); v.forEach((x, i) => d.setUint16(i * 2, x)); return b; };
const tag4 = s => Uint8Array.from(s, ch => ch.charCodeAt(0));
function join(parts) {
  let n = 0; for (const p of parts) n += p.length;
  const o = new Uint8Array(n); n = 0;
  for (const p of parts) { o.set(p, n); n += p.length; }
  return o;
}
const box = (type, ...parts) => { const b = join(parts); return join([u32(b.length + 8), tag4(type), b]); };
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
const PER_CHUNK = 43;                       // about a second of sound per chunk: quick seeking

function esds(asc, bitrate) {
  const d = (t, body) => join([Uint8Array.of(t, body.length), body]);
  const conf = d(4, join([Uint8Array.of(0x40, 0x15, 0, 0, 0), u32(bitrate, bitrate), d(5, asc)]));
  return box('esds', u32(0), d(3, join([Uint8Array.of(0, 1, 0), conf, d(6, Uint8Array.of(2))])));
}
function ilst(meta) {
  const item = (name, kind, data) => box(name, box('data', u32(kind, 0), data));
  const it = [];
  for (const [n, v] of [['\xa9nam', meta.title], ['\xa9ART', meta.artist], ['\xa9alb', meta.album], ['\xa9too', 'Navo']]) if (v) it.push(item(n, 1, enc.encode(v)));
  if (meta.cover) it.push(item('covr', 13, meta.cover));             // JPEG
  return box('udta', box('meta', u32(0), box('hdlr', u32(0, 0), tag4('mdirappl'), u32(0, 0), Uint8Array.of(0)), box('ilst', ...it)));
}
function m4a(frames, asc, bitrate, meta) {
  const n = frames.length, dur = n * 1024, chunks = Math.ceil(n / PER_CHUNK);
  const build = base => {
    const offs = []; let pos = base;
    for (let i = 0; i < n; i++) { if (i % PER_CHUNK === 0) offs.push(pos); pos += frames[i].length; }
    const last = n - (chunks - 1) * PER_CHUNK;
    const stsc = chunks > 1 && last !== PER_CHUNK ? u32(0, 2, 1, PER_CHUNK, 1, chunks, last, 1) : u32(0, 1, 1, Math.min(n, PER_CHUNK), 1);
    const stbl = box('stbl',
      box('stsd', u32(0, 1), box('mp4a', u16(0, 0, 0, 1), u32(0, 0), u16(2, 16, 0, 0), u32(RATE * 65536), esds(asc, bitrate))),
      box('stts', u32(0, 1, n, 1024)), box('stsc', stsc), box('stsz', u32(0, 0, n), u32(...frames.map(f => f.length))), box('stco', u32(0, chunks), u32(...offs)));
    return box('moov',
      box('mvhd', u32(0, 0, 0, RATE, dur, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, u32(0, 0, 0, 0, 0, 0, 2)),
      box('trak',
        box('tkhd', u32(7, 0, 0, 1, 0, dur, 0, 0), u16(0, 0, 0x100, 0), MATRIX, u32(0, 0)),
        box('mdia', box('mdhd', u32(0, 0, 0, RATE, dur), u16(0x55c4, 0)),
          box('hdlr', u32(0, 0), tag4('soun'), u32(0, 0, 0), Uint8Array.of(0)),
          box('minf', box('smhd', u32(0, 0)), box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))), stbl))),
      ilst(meta));
  };
  const ftyp = box('ftyp', tag4('M4A '), u32(0x200), tag4('M4A mp42isom'));
  const size = frames.reduce((s, f) => s + f.length, 0);
  const moov = build(ftyp.length + build(0).length + 8);              // same length whatever the offsets are
  return new Blob([ftyp, moov, u32(size + 8), tag4('mdat'), ...frames], { type: 'audio/mp4' });
}

async function encodeAac(buf, meta, onProgress) {
  if (typeof AudioEncoder === 'undefined') return null;
  let cfg = null;
  for (const bitrate of [192000, 128000]) {
    const c = { codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 2, bitrate };
    try { if ((await AudioEncoder.isConfigSupported(c)).supported) { cfg = c; break; } } catch { /* */ }
  }
  if (!cfg) return null;
  const frames = []; let asc = Uint8Array.of(0x12, 0x10), fail = null;   // 0x1210 = AAC-LC, 44.1 kHz, stereo
  const e = new AudioEncoder({
    output: (chunk, md) => {
      const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); frames.push(b);
      const d = md && md.decoderConfig && md.decoderConfig.description;
      if (d) asc = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
    },
    error: x => { fail = x; },
  });
  e.configure(cfg);
  const L = buf.getChannelData(0), R = buf.getChannelData(1), step = 1024 * 32;
  for (let i = 0; i < L.length && !fail; i += step) {
    const n = Math.min(step, L.length - i), d = new Float32Array(n * 2);
    d.set(L.subarray(i, i + n), 0); d.set(R.subarray(i, i + n), n);
    const a = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(i / RATE * 1e6), data: d });
    e.encode(a); a.close();
    while (e.encodeQueueSize > 8 && !fail) await new Promise(r => setTimeout(r, 4));
    if (onProgress) onProgress(i / L.length);
  }
  if (!fail) await e.flush().catch(x => { fail = x; });
  try { e.close(); } catch { /* closed by the error */ }
  if (fail || !frames.length) throw fail || new Error('AAC: empty');
  return m4a(frames, asc, cfg.bitrate, meta);
}

function wav(buf) {
  const L = buf.getChannelData(0), R = buf.getChannelData(1), n = L.length, b = new ArrayBuffer(44 + n * 4), d = new DataView(b);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); d.setUint32(4, 36 + n * 4, true); str(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 2, true);
  d.setUint32(24, RATE, true); d.setUint32(28, RATE * 4, true); d.setUint16(32, 4, true); d.setUint16(34, 16, true); str(36, 'data'); d.setUint32(40, n * 4, true);
  const o = new Int16Array(b, 44);
  for (let i = 0; i < n; i++) { o[i * 2] = Math.max(-1, Math.min(1, L[i])) * 32767; o[i * 2 + 1] = Math.max(-1, Math.min(1, R[i])) * 32767; }
  return new Blob([b], { type: 'audio/wav' });
}

/** Returns { blob, ext, seconds }. onProgress(0…1). */
async function make(bytes, opts, kit, meta, onProgress = () => {}) {
  const buf = await render(bytes, { ...opts, onProgress: p => onProgress(p * 0.7) }, kit);
  let blob = null;
  try { blob = await encodeAac(buf, meta, p => onProgress(0.7 + p * 0.3)); } catch (e) { console.warn('AAC', e); }
  const ext = blob ? 'm4a' : 'wav';
  if (!blob) blob = wav(buf);
  onProgress(1);
  return { blob, ext, seconds: buf.duration };
}
window.NavoRemix = { make };
})();
