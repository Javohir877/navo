(() => {
  const REL = 'https://github.com/Javohir877/navo/releases/latest/download/';
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const root = document.documentElement;
  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- icons ---------- */
  const IC = {
    win: '<path d="M3 5.5 10.5 4.5v7H3zM11.5 4.3 21 3v8.5h-9.5zM3 12.5h7.5v7L3 18.5zM11.5 12.5H21V21l-9.5-1.3z"/>',
    and: '<path d="M17.6 9.5 19.3 6.6a.5.5 0 0 0-.9-.5l-1.7 3A9.7 9.7 0 0 0 12 8a9.7 9.7 0 0 0-4.7 1.1l-1.7-3a.5.5 0 0 0-.9.5l1.7 2.9A8.9 8.9 0 0 0 2 16.5h20a8.9 8.9 0 0 0-4.4-7zM7.5 14a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm9 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2z"/>',
    lin: '<path d="M12 2c-2.2 0-3.6 1.9-3.6 4.5 0 1.5.3 2.5-.7 4-1.3 1.9-3.2 4.3-3.2 6.8 0 .6.1 1.1.3 1.5-.8.3-1.5.9-1.5 1.7 0 1.2 1.6 1.5 3.2 1.5 1.1 0 2-.4 2.6-.9.9.4 1.9.6 2.9.6s2-.2 2.9-.6c.6.5 1.5.9 2.6.9 1.6 0 3.2-.3 3.2-1.5 0-.8-.7-1.4-1.5-1.7.2-.4.3-.9.3-1.5 0-2.5-1.9-4.9-3.2-6.8-1-1.5-.7-2.5-.7-4C15.6 3.9 14.2 2 12 2zm-1.5 4.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6zm3 0a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6zM12 9c.8 0 1.6.4 1.6.8S12.8 11 12 11s-1.6-.8-1.6-1.2S11.2 9 12 9z"/>',
    usb: '<path d="M9 2h6v5h2v9a5 5 0 0 1-10 0V7h2zm1 2v3h4V4zm0 7v2h4v-2z"/>',
  };
  const svg = k => `<svg viewBox="0 0 24 24">${IC[k]}</svg>`;
  $$('.dl-ic').forEach(el => { el.innerHTML = svg(el.dataset.ic); });

  /* ---------- the visitor's own platform first ---------- */
  const ua = navigator.userAgent || '';
  const plat = /Android/i.test(ua) ? 'Android' : /Linux/i.test(ua) ? 'Linux' : 'Windows';
  const MAIN = {
    Windows: ['win', 'Navo-Setup.exe', 'Windows uchun yuklab olish', 'Windows 10 / 11 · 83 MB'],
    Android: ['and', 'Navo.apk', 'Android uchun yuklab olish', 'APK · Android 6+ · 3 MB'],
    Linux: ['lin', 'Navo.AppImage', 'Linux uchun yuklab olish', 'AppImage · 78 MB'],
  }[plat];
  $('#mainIc').innerHTML = svg(MAIN[0]);
  $('#mainDl').href = REL + MAIN[1];
  $('#mainDlLabel').textContent = MAIN[2];
  $('#mainDlSub').textContent = /iPhone|iPad|Macintosh/i.test(ua) ? 'macOS va iOS versiyasi tez orada' : MAIN[3];
  const rec = $(`.dl[data-plat="${plat}"]`);
  if (rec) { rec.classList.add('rec'); rec.parentElement.prepend(rec); }

  /* ---------- formats marquee ---------- */
  const fm = ['MP3', 'FLAC', 'WAV', 'M4A', 'AAC', 'OGG', 'OPUS', 'WMA', 'APE', 'AIFF', 'ALAC', 'DSD', 'WavPack', 'AC3'];
  $('#fmtTrack').innerHTML = [...fm, ...fm].map(f => `<span>${f}</span>`).join('');

  /* ---------- latest version from GitHub (best effort) ---------- */
  fetch('https://api.github.com/repos/Javohir877/navo/releases/latest')
    .then(r => (r.ok ? r.json() : null))
    .then(j => { if (j && j.tag_name) { const v = j.tag_name.replace(/^v/, ''); $$('.verTxt, #newsVer').forEach(el => { el.textContent = v; }); } })
    .catch(() => {});
  $('#yr').textContent = new Date().getFullYear();

  /* ---------- menu ---------- */
  const menu = $('#menu'), mBtn = $('#menuBtn');
  const setMenu = on => {
    menu.classList.toggle('open', on);
    menu.setAttribute('aria-hidden', String(!on));
    mBtn.setAttribute('aria-expanded', String(on));
    if (on) {
      // the section you are in is the bright one
      const mid = innerHeight * 0.45;
      let cur = '#top';
      $$('main > section[id]').forEach(sec => { if (sec.getBoundingClientRect().top <= mid) cur = '#' + sec.id; });
      $$('.menu-links a').forEach(a => a.classList.toggle('cur', a.getAttribute('href') === cur));
      setTimeout(() => ($('.menu-links a.cur') || $('.menu-links a')).focus({ preventScroll: true }), 350);
    }
  };
  mBtn.addEventListener('click', () => setMenu(true));
  $('#menuClose').addEventListener('click', () => setMenu(false));
  menu.addEventListener('click', e => { if (e.target === menu || e.target.closest('.menu-links a, .menu-foot a')) setMenu(false); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && menu.classList.contains('open')) { setMenu(false); mBtn.focus(); } });

  /* ---------- colour field follows the section in view ---------- */
  const tones = $$('[data-tone]');
  const pickTone = () => {
    const mid = innerHeight * 0.55;
    let t = tones[0];
    for (const s of tones) if (s.getBoundingClientRect().top <= mid) t = s;
    const tone = t.dataset.tone;
    if (document.body.dataset.tone !== tone) {
      document.body.dataset.tone = tone;
      const meta = $('meta[name="theme-color"]');
      if (meta) meta.content = { pink: '#ff2e6e', violet: '#6d4dff', night: '#0c0a1a', orange: '#ff6a2b' }[tone];
    }
  };

  /* ---------- timecode: the page is a 3:33 track ---------- */
  const tc = $('#tc');
  const TRACK = 213;
  const fmt = s => { s = Math.max(0, Math.round(s)); return `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

  let ticking = false;
  const onScroll = () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      pickTone();
      document.body.classList.toggle('scrolled', scrollY > 40);
      const max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
      tc.textContent = fmt((scrollY / max) * TRACK);
    });
  };
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onScroll);
  onScroll();

  /* ---------- shapes lean towards the pointer ---------- */
  const shapes = $$('.stage .shape');
  if (!REDUCED && matchMedia('(pointer: fine)').matches) {
    let px = 0, py = 0, tx = 0, ty = 0, raf = 0;
    const loop = () => {
      px += (tx - px) * 0.06; py += (ty - py) * 0.06;
      shapes.forEach((el, i) => { const d = (i + 1) * 10; el.style.translate = `${(px * d).toFixed(1)}px ${(py * d).toFixed(1)}px`; });
      raf = Math.abs(tx - px) + Math.abs(ty - py) > 0.002 ? requestAnimationFrame(loop) : 0;
    };
    addEventListener('pointermove', e => {
      tx = e.clientX / innerWidth - 0.5; ty = e.clientY / innerHeight - 0.5;
      if (!raf) raf = requestAnimationFrame(loop);
    }, { passive: true });
  }

  /* ---------- reveal on scroll ---------- */
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(es => es.forEach(e => {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }), { threshold: 0.14 });
    $$('.block-head, .feats li, .shot, .dl, .step-col, .faq details').forEach(el => { el.classList.add('reveal'); io.observe(el); });
    io.observe($('.final'));
    // stagger list items a little
    $$('.feats li, .dl, .step-col').forEach((el, i) => { el.style.transitionDelay = `${(i % 4) * 60}ms`; });
  } else $('.final').classList.add('in');

  /* ---------- "Zarbani eshiting": a small generated 808 loop, the whole page moves with it ---------- */
  const bars = $$('#railBars i');
  const btn = $('#beatBtn');
  let ac = null, master = null, an = null, freq = null, playing = false, nextT = 0, step = 0, timer = 0;
  const kicks = [];
  const BPM = 140, S16 = 60 / BPM / 4;
  //            0  1  2  3  4  5  6  7  8  9  10 11 12 13 14 15
  const KICK = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0];
  const CLAP = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
  const HAT  = [1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 1];
  const BASS = [43.65, 0, 0, 0, 0, 0, 43.65, 0, 0, 0, 51.91, 0, 0, 0, 0, 0, 38.89, 0, 0, 0, 0, 0, 38.89, 0, 0, 0, 46.25, 0, 0, 0, 0, 0];
  const BELL = [0, 0, 523.25, 0, 0, 0, 0, 622.25, 0, 0, 0, 0, 698.46, 0, 622.25, 0, 0, 0, 466.16, 0, 0, 0, 0, 523.25, 0, 0, 0, 0, 466.16, 0, 392, 0];
  let noise = null;

  function kick(t) {
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.setValueAtTime(160, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    g.gain.setValueAtTime(1, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
    o.connect(g).connect(master); o.start(t); o.stop(t + 0.4);
    kicks.push(t);
  }
  function bass(t, f) {
    const o = ac.createOscillator(), g = ac.createGain(), sh = ac.createWaveShaper();
    const c = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 128 - 1; c[i] = Math.tanh(x * 2.2); } sh.curve = c;
    o.type = 'sine'; o.frequency.setValueAtTime(f * 1.5, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.06);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.55, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + S16 * 5.5);
    o.connect(sh).connect(g).connect(master); o.start(t); o.stop(t + S16 * 6);
  }
  function noiseHit(t, dur, hp, vol) {
    const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    s.buffer = noise; f.type = 'highpass'; f.frequency.value = hp;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f).connect(g).connect(master); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
  }
  function bell(t, f) {
    [1, 1.48].forEach((m, i) => {
      const o = ac.createOscillator(), g = ac.createGain(), bp = ac.createBiquadFilter();
      o.type = 'square'; o.frequency.value = f * m; bp.type = 'bandpass'; bp.frequency.value = f * 2; bp.Q.value = 3;
      g.gain.setValueAtTime(i ? 0.05 : 0.09, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      o.connect(bp).connect(g).connect(master); o.start(t); o.stop(t + 0.3);
    });
  }
  function schedule() {
    while (nextT < ac.currentTime + 0.12) {
      const s = step % 16, s32 = step % 32;
      if (KICK[s]) kick(nextT);
      if (CLAP[s]) { noiseHit(nextT, 0.16, 1200, 0.5); noiseHit(nextT + 0.012, 0.12, 1500, 0.3); }
      if (HAT[s]) noiseHit(nextT, s % 4 === 3 ? 0.09 : 0.035, 8000, 0.16);
      if (BASS[s32]) bass(nextT, BASS[s32]);
      if (BELL[s32]) bell(nextT, BELL[s32]);
      nextT += S16; step++;
    }
  }
  function startBeat() {
    if (!ac) {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      const comp = ac.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
      master = ac.createGain(); master.gain.value = 0;
      an = ac.createAnalyser(); an.fftSize = 256; an.smoothingTimeConstant = 0.7; freq = new Uint8Array(an.frequencyBinCount);
      master.connect(comp).connect(an).connect(ac.destination);
      noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    ac.resume();
    master.gain.cancelScheduledValues(ac.currentTime);
    master.gain.setTargetAtTime(0.3, ac.currentTime, 0.4);   // gentle: starts quiet and fades in
    nextT = ac.currentTime + 0.06; step = 0; kicks.length = 0;
    playing = true; btn.setAttribute('aria-pressed', 'true');
    btn.querySelector('b').textContent = "To'xtatish";
    timer = setInterval(schedule, 25); schedule();
  }
  function stopBeat() {
    playing = false; clearInterval(timer);
    btn.setAttribute('aria-pressed', 'false');
    btn.querySelector('b').textContent = 'Zarbani eshiting';
    if (ac) master.gain.setTargetAtTime(0, ac.currentTime, 0.06);
  }
  btn.addEventListener('click', () => (playing ? stopBeat() : startBeat()));
  document.addEventListener('visibilitychange', () => { if (document.hidden && playing) stopBeat(); });

  // one loop drives the kick pulse and the rail's level bars
  let lastK = -1;
  const frame = now => {
    let k = 0;
    if (playing && ac) {
      const t = ac.currentTime;
      while (kicks.length && t - kicks[0] > 1) kicks.shift();
      for (const kt of kicks) if (kt <= t) k = Math.max(k, Math.exp(-(t - kt) * 7));
      an.getByteFrequencyData(freq);
      bars.forEach((b, i) => { const v = freq[2 + i * 5] / 255; b.style.setProperty('--h', v.toFixed(2)); });
    } else if (!REDUCED) {
      bars.forEach((b, i) => b.style.setProperty('--h', (0.18 + 0.12 * Math.sin(now / 520 + i * 0.9)).toFixed(2)));
    }
    if (REDUCED) k = 0;
    if (Math.abs(k - lastK) > 0.004) { root.style.setProperty('--kick', k.toFixed(3)); lastK = k; }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})();
