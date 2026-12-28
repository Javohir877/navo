// Navo — Electron main process (Windows desktop build)
const { app, BrowserWindow, ipcMain, dialog, protocol, net, nativeImage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Readable } = require('stream');
const { pathToFileURL } = require('url');

const WWW = path.join(__dirname, '..', 'www');
const ICON = path.join(__dirname, '..', 'build', 'icon.png');

// Formats Chromium decodes natively; everything else goes through ffmpeg.
const NATIVE = new Set(['mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'm4a', 'mp4', 'aac', 'webm', 'weba', 'mpga']);
const AUDIO_EXT = ['mp3', 'flac', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'mp4', 'aac', 'webm', 'weba', 'wma', 'ape', 'wv',
  'aiff', 'aif', 'aifc', 'amr', 'awb', '3gp', 'mka', 'ac3', 'eac3', 'dts', 'm4b', 'caf', 'tta', 'mpc', 'au', 'snd',
  'spx', 'mp2', 'mpga', 'dsf', 'dff', 'alac'];
const AUDIO_SET = new Set(AUDIO_EXT);
const MIME = { mp3: 'audio/mpeg', mpga: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  flac: 'audio/flac', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', webm: 'audio/webm', weba: 'audio/webm' };

app.setAppUserModelId('uz.navo.player');
// Dev screenshot runs use their own profile so they never touch the real library / running app.
if (process.env.NAVO_SHOT) app.setPath('userData', path.join(app.getPath('temp'), 'navo-devshot'));
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Use the GPU even on drivers Chromium is unsure about — blur is very slow in software.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('force_high_performance_gpu');
// Frames follow the monitor's refresh rate (vsync): 60, 120, 144, 240 Hz — whatever the screen does.

protocol.registerSchemesAsPrivileged([{
  scheme: 'navo',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

let win = null;
const extOf = p => path.extname(p).slice(1).toLowerCase();
const audioPathsFromArgv = argv => argv.slice(1).filter(a => !a.startsWith('-') && AUDIO_SET.has(extOf(a)) && fs.existsSync(a));
let launchPaths = audioPathsFromArgv(process.argv);

/* ---------- single instance / open-with ---------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const paths = audioPathsFromArgv(argv);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (paths.length) win.webContents.send('open-paths', paths);
    }
  });
}

/* ---------- ffmpeg transcoding for exotic formats ---------- */
/* ffmpeg is NOT shipped inside the installer (it would add ~83 MB). It is only needed for
   rare formats (WMA, APE, DSD, ...), so it is fetched once, on first use, into the app's
   data folder. In development the copy from the ffmpeg-static package is used. */
const FFMPEG_TAG = 'b6.1.1';
const ffExe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
const ffLocal = () => path.join(app.getPath('userData'), 'codec', ffExe);
let ffReady = null;
function ffmpegBin() {
  if (ffReady) return ffReady;
  ffReady = (async () => {
    if (fs.existsSync(ffLocal())) return ffLocal();
    try {                                   // dev / unpacked builds
      const p = require('ffmpeg-static');
      if (p && fs.existsSync(p)) return p;
    } catch { /* not bundled */ }
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const url = `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_TAG}/ffmpeg-${process.platform}-${arch}.gz`;
    if (win) win.webContents.send('scan-progress', { phase: 'codec' });
    const r = await net.fetch(url);
    if (!r.ok) throw new Error('codec download failed: ' + r.status);
    const gz = Buffer.from(await r.arrayBuffer());
    const bin = require('zlib').gunzipSync(gz);
    fs.mkdirSync(path.dirname(ffLocal()), { recursive: true });
    const tmp = ffLocal() + '.part';
    fs.writeFileSync(tmp, bin, { mode: 0o755 });
    fs.renameSync(tmp, ffLocal());
    if (win) win.webContents.send('scan-progress', { phase: 'codec-done' });
    return ffLocal();
  })().catch(e => { ffReady = null; throw e; });
  return ffReady;
}
const cacheDir = path.join(app.getPath('temp'), 'navo-cache');
const pending = new Map();

async function transcode(src) {
  const st = await fsp.stat(src);
  const key = crypto.createHash('sha1').update(`${src}|${st.size}|${st.mtimeMs}`).digest('hex');
  const out = path.join(cacheDir, key + '.flac');
  if (fs.existsSync(out)) return out;
  if (pending.has(key)) return pending.get(key);
  const bin = await ffmpegBin();
  if (pending.has(key)) return pending.get(key);
  const job = new Promise((resolve, reject) => {
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmp = out + '.part';
    const p = spawn(bin, ['-v', 'error', '-y', '-i', src, '-vn', '-map', '0:a:0', '-c:a', 'flac',
      '-compression_level', '0', '-f', 'flac', tmp], { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => {
      if (code === 0) { fs.renameSync(tmp, out); resolve(out); }
      else { fs.rm(tmp, { force: true }, () => {}); reject(new Error(err || 'ffmpeg failed')); }
    });
  }).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

function cleanCache() {
  fs.readdir(cacheDir, (e, files) => {
    if (e) return;
    const limit = Date.now() - 3 * 24 * 3600 * 1000;
    for (const f of files) {
      const p = path.join(cacheDir, f);
      fs.stat(p, (er, s) => { if (!er && s.mtimeMs < limit) fs.rm(p, { force: true }, () => {}); });
    }
  });
}

/* ---------- serve a local file with HTTP range support (needed for seeking) ---------- */
async function serveFile(file, req, type) {
  const { size } = await fsp.stat(file);
  const range = req.headers.get('range');
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start, end;
    if (m && m[1] === '' && m[2] !== '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    else { start = m && m[1] ? Number(m[1]) : 0; end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    const body = Readable.toWeb(fs.createReadStream(file, { start, end }));
    return new Response(body, { status: 206, headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...headers, 'Content-Length': String(size) } });
}

async function handleMedia(req, url) {
  const src = url.searchParams.get('p');
  const force = url.searchParams.get('t') === '1';
  if (!src || !AUDIO_SET.has(extOf(src))) return new Response('bad request', { status: 400 });
  if (!fs.existsSync(src)) return new Response('not found', { status: 404 });
  const ext = extOf(src);
  try {
    if (!force && NATIVE.has(ext)) return await serveFile(src, req, MIME[ext] || 'application/octet-stream');
    const out = await transcode(src);
    return await serveFile(out, req, 'audio/flac');
  } catch (e) {
    console.error('media error', e);
    return new Response('decode error', { status: 500 });
  }
}

/* ---------- metadata ---------- */
let mm = null;

// Album art stored as a separate image next to the music (cover.jpg, folder.png, ...)
const dirCovers = new Map();
function imageToDataUrl(buf) {
  let img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return null;
  if (img.getSize().width > 640) img = img.resize({ width: 640, quality: 'good' });
  return 'data:image/jpeg;base64,' + img.toJPEG(88).toString('base64');
}
async function folderCover(dir) {
  if (dirCovers.has(dir)) return dirCovers.get(dir);
  const job = (async () => {
    try {
      const names = await fsp.readdir(dir);
      const pick = names.find(n => /^(cover|folder|front|album|albumart[^.]*)\.(jpe?g|png)$/i.test(n))
        || names.find(n => /\.(jpe?g|png)$/i.test(n) && /(cover|front|folder|album)/i.test(n));
      return pick ? imageToDataUrl(await fsp.readFile(path.join(dir, pick))) : null;
    } catch { return null; }
  })();
  dirCovers.set(dir, job);
  return job;
}
async function parseTrack(file) {
  if (!mm) mm = await import('music-metadata');
  const id = 'p_' + crypto.createHash('sha1').update(file.toLowerCase()).digest('hex').slice(0, 20);
  let size = 0;
  try { size = (await fsp.stat(file)).size; } catch { /* */ }
  const base = { id, path: file, size, file: path.basename(file), ext: extOf(file), title: path.basename(file, path.extname(file)), artist: '', album: '' };
  try {
    const meta = await mm.parseFile(file, { skipPostHeaders: true });
    const c = meta.common, f = meta.format;
    let art = null;
    const pic = mm.selectCover ? mm.selectCover(c.picture) : (c.picture && c.picture[0]);
    if (pic && pic.data) art = imageToDataUrl(Buffer.from(pic.data));
    if (!art) art = await folderCover(path.dirname(file));
    return {
      ...base,
      title: c.title || base.title,
      artist: c.artist || (c.artists && [...new Set(c.artists.map(x => String(x).trim()))].join(', ')) || c.albumartist || '',
      album: c.album || '',
      albumArtist: c.albumartist || '',
      year: c.year || null,
      trackNo: c.track && c.track.no ? c.track.no : null,
      duration: f.duration || 0,
      sampleRate: f.sampleRate || null,
      bitrate: f.bitrate || null,
      bitsPerSample: f.bitsPerSample || null,
      art,
    };
  } catch {
    return { ...base, art: await folderCover(path.dirname(file)) };
  }
}

async function parseMany(files, sender) {
  const out = new Array(files.length);
  let done = 0, i = 0;
  const worker = async () => {
    while (i < files.length) {
      const k = i++;
      out[k] = await parseTrack(files[k]);
      done++;
      if (sender && (done % 5 === 0 || done === files.length)) sender.send('scan-progress', { phase: 'tags', done, total: files.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, files.length) }, worker));
  return out;
}

async function walk(dir, acc, sender) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!e.name.startsWith('.') && !e.name.startsWith('$')) await walk(p, acc, sender); }
    else if (AUDIO_SET.has(extOf(e.name))) {
      acc.push(p);
      if (sender && acc.length % 25 === 0) sender.send('scan-progress', { phase: 'scan', found: acc.length });
    }
  }
  return acc;
}

async function expandPaths(paths, sender) {
  const files = [];
  for (const p of paths) {
    try {
      const st = await fsp.stat(p);
      if (st.isDirectory()) await walk(p, files, sender);
      else if (AUDIO_SET.has(extOf(p))) files.push(p);
    } catch { /* skip */ }
  }
  return [...new Set(files)];
}

/* ---------- IPC ---------- */
ipcMain.handle('pick-files', async e => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Musiqa fayllarini tanlang',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: AUDIO_EXT }, { name: 'Barcha fayllar', extensions: ['*'] }],
  });
  if (r.canceled) return null;
  return parseMany(r.filePaths.filter(p => AUDIO_SET.has(extOf(p))), e.sender);
});
ipcMain.handle('pick-folder', async e => {
  const r = await dialog.showOpenDialog(win, { title: 'Musiqa papkasini tanlang', properties: ['openDirectory', 'multiSelections'] });
  if (r.canceled) return null;
  const files = await expandPaths(r.filePaths, e.sender);
  return parseMany(files, e.sender);
});
ipcMain.handle('parse-paths', async (e, paths) => {
  if (!Array.isArray(paths)) return [];
  const files = await expandPaths(paths.filter(p => typeof p === 'string'), e.sender);
  return parseMany(files, e.sender);
});
/* ---------- watched folders: new music dropped there is added automatically ---------- */
const watchers = new Map();          // dir -> fs.FSWatcher
const settling = new Map();          // file -> timer (waits until a copy has finished)
let batch = [], batchTimer = 0;
function flushBatch() {
  const files = [...new Set(batch)]; batch = [];
  if (files.length && win && !win.isDestroyed()) win.webContents.send('watch-files', files);
}
function settle(file, lastSize = -1, tries = 0) {
  clearTimeout(settling.get(file));
  settling.set(file, setTimeout(async () => {
    let size = -1;
    try { const st = await fsp.stat(file); if (!st.isFile()) { settling.delete(file); return; } size = st.size; }
    catch { settling.delete(file); return; }                    // deleted or renamed away
    if ((size !== lastSize || size === 0) && tries < 120) return settle(file, size, tries + 1);   // still copying
    settling.delete(file);
    batch.push(file);
    clearTimeout(batchTimer); batchTimer = setTimeout(flushBatch, 700);
  }, 1500));
}
// any change (a file or a whole folder deleted, renamed or moved away): let the UI re-check its songs
let changedTimer = 0;
function watchChanged() {
  clearTimeout(changedTimer);
  changedTimer = setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.send('watch-changed'); }, 2500);
}
function setWatched(dirs) {
  const want = new Set((Array.isArray(dirs) ? dirs : []).filter(d => typeof d === 'string'));
  for (const [d, w] of watchers) if (!want.has(d)) { try { w.close(); } catch { /* */ } watchers.delete(d); }
  for (const d of want) {
    if (watchers.has(d)) continue;
    try {
      const w = fs.watch(d, { recursive: true }, (_ev, name) => {
        watchChanged();
        if (!name || !AUDIO_SET.has(extOf(String(name)))) return;
        settle(path.join(d, String(name)));
      });
      w.on('error', () => { try { w.close(); } catch { /* */ } watchers.delete(d); });
      watchers.set(d, w);
    } catch { /* folder missing or not readable */ }
  }
  return [...watchers.keys()];
}
ipcMain.handle('watch-set', (_e, dirs) => setWatched(dirs));
ipcMain.handle('watch-scan', (_e, dirs) => expandPaths((Array.isArray(dirs) ? dirs : []).filter(d => typeof d === 'string')));
/* Which library files are still there? s: 1 = present (with size), 0 = gone (its drive is there),
   2 = unknown (drive/network share missing or busy) -> never treated as deleted. */
ipcMain.handle('paths-exist', async (_e, paths) => {
  if (!Array.isArray(paths)) return [];
  const roots = new Map();
  const rootOk = r => { if (!roots.has(r)) roots.set(r, fsp.stat(r).then(() => true, () => false)); return roots.get(r); };
  return Promise.all(paths.map(async p => {
    if (typeof p !== 'string' || !p) return { s: 2 };
    try { const st = await fsp.stat(p); return st.isFile() ? { s: 1, size: st.size } : { s: 0 }; }
    catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) return { s: 2 };
      const root = path.parse(p).root;
      return { s: root && await rootOk(root) ? 0 : 2 };
    }
  }));
});
ipcMain.handle('pick-watch-folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Kuzatiladigan papkani tanlang', properties: ['openDirectory'] });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
ipcMain.handle('save-image', async (_e, dataUrl, name) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) return null;
  const safe = String(name || 'Navo').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Navo';
  const r = await dialog.showSaveDialog(win, { title: 'Kartani saqlash', defaultPath: path.join(app.getPath('pictures'), safe + '.png'), filters: [{ name: 'PNG', extensions: ['png'] }] });
  if (r.canceled || !r.filePath) return null;
  await fsp.writeFile(r.filePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
  shell.showItemInFolder(r.filePath);
  return r.filePath;
});
// backup file (JSON text only; the user picks where it goes)
ipcMain.handle('save-file', async (_e, name, text) => {
  if (typeof text !== 'string' || text.length > 50e6) return null;
  const safe = String(name || 'Navo.json').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Navo.json';
  const r = await dialog.showSaveDialog(win, { title: 'Zaxira nusxani saqlash', defaultPath: path.join(app.getPath('documents'), safe), filters: [{ name: 'Navo zaxira', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return null;
  await fsp.writeFile(r.filePath, text, 'utf8');
  shell.showItemInFolder(r.filePath);
  return r.filePath;
});
// a finished remix (m4a / wav); the user picks where it goes
ipcMain.handle('save-audio', async (_e, name, bytes) => {
  if (!(bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes)) || bytes.byteLength > 1e9) return null;
  const ext = /\.wav$/i.test(name) ? 'wav' : 'm4a';
  const safe = String(name || 'Remix').replace(/\.(m4a|wav)$/i, '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 120) || 'Remix';
  let to = process.env.NAVO_SHOT && process.env.NAVO_SAVE;          // tests: no dialog
  if (to) to = path.join(to, `${safe}.${ext}`);
  else {
    const r = await dialog.showSaveDialog(win, { title: 'Remixni saqlash', defaultPath: path.join(app.getPath('music'), `${safe}.${ext}`), filters: [{ name: 'Audio', extensions: [ext] }] });
    if (r.canceled || !r.filePath) return null;
    to = r.filePath;
  }
  await fsp.writeFile(to, Buffer.from(bytes));
  return to;
});
ipcMain.handle('gpu-info', () => {
  const st = app.getGPUFeatureStatus();
  return { accelerated: String(st.gpu_compositing || '').startsWith('enabled'), status: st };
});
/* ---------- online cover lookup (iTunes Search API, Deezer fallback) ---------- */
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\b(feat|ft)\.?\b.*$/, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function cleanTitle(t) {
  return String(t || '').replace(/\((?:[^)]*?)(slowed|sped up|speed up|reverb|remix|edit|bass boosted|lyrics?|official|audio|video|текст[^)]*)[^)]*\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ').replace(/\b(super\s+)?slowed( \+ reverb)?\b/gi, ' ').replace(/\s+-\s+$/, '').replace(/\s{2,}/g, ' ').trim();
}
function similar(a, b) {
  const A = new Set(norm(a).split(' ').filter(Boolean)), B = new Set(norm(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let hit = 0; for (const w of A) if (B.has(w)) hit++;
  return hit / Math.min(A.size, B.size);
}
async function fetchImage(url) {
  const r = await net.fetch(url);
  if (!r.ok) return null;
  return imageToDataUrl(Buffer.from(await r.arrayBuffer()));
}
// Cover images for the renderer: only from the music catalogs the cover search uses.
const IMG_HOSTS = ['mzstatic.com', 'dzcdn.net', 'coverartarchive.org', 'archive.org'];
const hostOk = (h, list) => list.some(d => h === d || h.endsWith('.' + d));
ipcMain.handle('fetch-image', async (_e, url) => {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !hostOk(u.hostname, IMG_HOSTS)) throw new Error('blocked host');
  try { return await fetchImage(u.toString()); } catch { return null; }
});
// Opens a Google Images search in the user's browser (nothing else may be opened this way).
ipcMain.handle('open-search', (_e, q, images) => {
  shell.openExternal('https://www.google.com/search?' + (images ? 'tbm=isch&' : '') + 'q=' + encodeURIComponent(String(q || '').slice(0, 200)));
});

ipcMain.handle('app-version', () => app.getVersion());
// Opens Navo's own download / release pages in the browser (nothing else).
ipcMain.handle('open-release', (_e, url) => {
  if (typeof url !== 'string') return;
  if (url.startsWith('https://github.com/Javohir877/navo/') || /^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=[A-Z0-9]{8}$/.test(url)) shell.openExternal(url);
});
/* Window buttons (minimise / maximise / close) follow the app theme: dark icons on Oq */
let winSymbols = '#f6f5fb';
ipcMain.on('window-theme', (_e, light) => {
  winSymbols = light ? '#14121e' : '#f6f5fb';
  if (!win || win.isDestroyed()) return;
  try { win.setBackgroundColor(light ? '#e9eaef' : '#07070d'); } catch { /* */ }
  try { win.setTitleBarOverlay({ color: 'rgba(0,0,0,0)', symbolColor: winSymbols, height: 44 }); } catch { /* not on this OS */ }
});
/* Mini player: a small always-on-top window with just the player */
let normalBounds = null;
ipcMain.handle('mini-mode', (_e, on) => {
  if (!win || win.isDestroyed()) return false;
  const overlay = h => { try { win.setTitleBarOverlay({ color: 'rgba(0,0,0,0)', symbolColor: winSymbols, height: h }); } catch { /* not on this OS */ } };
  if (on) {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    normalBounds = win.getBounds();
    win.setMinimumSize(320, 180);
    const wa = require('electron').screen.getDisplayMatching(normalBounds).workArea;
    win.setBounds({ x: wa.x + wa.width - 420 - 24, y: wa.y + wa.height - 232 - 24, width: 420, height: 232 }, true);
    win.setAlwaysOnTop(true, 'floating');
    overlay(34);
  } else {
    win.setAlwaysOnTop(false);
    win.setMinimumSize(380, 620);
    if (normalBounds) win.setBounds(normalBounds, true);
    overlay(44);
  }
  return true;
});

// Small JSON fetch for the renderer, limited to the public music APIs the app uses.
const API_HOSTS = new Set(['lrclib.net', 'itunes.apple.com', 'api.deezer.com', 'musicbrainz.org', 'api.lyrics.ovh', 'api.github.com']);
ipcMain.handle('http-json', async (_e, url) => {
  const u = new URL(url);
  const own = /^navo-pro\.[a-z0-9-]+\.workers\.dev$/.test(u.hostname);          // Navo Pro: "is this device paid for?"
  if (u.protocol !== 'https:' || !(own || API_HOSTS.has(u.hostname))) throw new Error('blocked host');
  const r = await net.fetch(u.toString(), { headers: { 'User-Agent': 'Navo/1.0 ( https://github.com/Javohir877/navo )', Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  return r.ok ? r.json() : null;
});

/* ---------- Windows taskbar thumbnail buttons (prev / play-pause / next) ---------- */
const thumbIcons = {};
const thumbIcon = n => thumbIcons[n] || (thumbIcons[n] = nativeImage.createFromPath(path.join(__dirname, 'icons', `${n}.png`)));
function setThumbar(playing) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  const send = a => win && win.webContents.send('media', a);
  try {
    win.setThumbarButtons([
      { tooltip: 'Oldingi', icon: thumbIcon('prev'), click: () => send('prev') },
      { tooltip: playing ? 'Pauza' : 'Ijro', icon: thumbIcon(playing ? 'pause' : 'play'), click: () => send('toggle') },
      { tooltip: 'Keyingi', icon: thumbIcon('next'), click: () => send('next') },
    ]);
  } catch { /* icons missing */ }
}
ipcMain.on('play-state', (_e, playing) => setThumbar(!!playing));

ipcMain.handle('launch-paths', () => { const p = launchPaths; launchPaths = []; return p; });
ipcMain.handle('show-in-folder', (_e, p) => { if (typeof p === 'string' && fs.existsSync(p)) shell.showItemInFolder(p); });

/* ---------- Windows "Open with" registration (per-user, no admin needed) ---------- */
const ASSOC_EXT = AUDIO_EXT.filter(e => e !== 'mp4' && e !== '3gp' && e !== 'webm');
function registerOpenWith() {
  if (process.platform !== 'win32' || !app.isPackaged || process.env.NAVO_SHOT) return;
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  const marker = path.join(app.getPath('userData'), 'assoc.json');
  const sig = JSON.stringify({ exe, n: ASSOC_EXT.length, v: 3 });
  try { if (fs.readFileSync(marker, 'utf8') === sig) return; } catch { /* first run */ }
  const BS = String.fromCharCode(92); // backslash
  const winPath = k => k.split('/').join(BS);
  const q = v => v.split(BS).join(BS + BS).split('"').join(BS + '"');
  const cmd = `"${exe}" "%1"`;
  const icon = `${exe},0`;
  const exeName = path.basename(exe);
  const L = ['Windows Registry Editor Version 5.00', ''];
  const key = (k, vals) => {
    L.push(`[${winPath('HKEY_CURRENT_USER/Software/' + k)}]`);
    for (const [n, v] of vals) L.push(`${n === '@' ? '@' : `"${q(n)}"`}="${q(v)}"`);
    L.push('');
  };
  key('Classes/Navo.Audio', [['@', 'Navo audio fayli'], ['FriendlyTypeName', 'Navo audio fayli']]);
  key('Classes/Navo.Audio/DefaultIcon', [['@', icon]]);
  key('Classes/Navo.Audio/shell/open', [['FriendlyAppName', 'Navo']]);
  key('Classes/Navo.Audio/shell/open/command', [['@', cmd]]);
  key(`Classes/Applications/${exeName}`, [['FriendlyAppName', 'Navo']]);
  key(`Classes/Applications/${exeName}/DefaultIcon`, [['@', icon]]);
  key(`Classes/Applications/${exeName}/shell/open/command`, [['@', cmd]]);
  key(`Classes/Applications/${exeName}/SupportedTypes`, ASSOC_EXT.map(e => [`.${e}`, '']));
  for (const e of ASSOC_EXT) key(`Classes/.${e}/OpenWithProgids`, [['Navo.Audio', '']]);
  key('Navo/Capabilities', [['ApplicationName', 'Navo'], ['ApplicationDescription', 'Chiroyli musiqa pleyeri'], ['ApplicationIcon', icon]]);
  key('Navo/Capabilities/FileAssociations', ASSOC_EXT.map(e => [`.${e}`, 'Navo.Audio']));
  key('RegisteredApplications', [['Navo', winPath('Software/Navo/Capabilities')]]);
  // Windows "Graphics settings": run Navo on the high-performance GPU (e.g. NVIDIA on laptops)
  key('Microsoft/DirectX/UserGpuPreferences', [[process.execPath, 'GpuPreference=2;']]);
  const regFile = path.join(app.getPath('temp'), 'navo-assoc.reg');
  // .reg files must be UTF-16LE with BOM
  fs.writeFileSync(regFile, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(L.join('\r\n'), 'utf16le')]));
  const p = spawn('reg.exe', ['import', regFile], { windowsHide: true });
  p.on('close', code => {
    fs.rm(regFile, { force: true }, () => {});
    if (code === 0) try { fs.writeFileSync(marker, sig); } catch { /* */ }
  });
}

/* ---------- window ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 380,
    minHeight: 620,
    backgroundColor: '#07070d',
    title: 'Navo',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: 'rgba(0,0,0,0)', symbolColor: '#f6f5fb', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.setMenu(null);
  win.once('ready-to-show', () => { if (!process.env.NAVO_SHOT) { win.show(); setThumbar(false); } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadURL('navo://app/index.html');
  win.on('closed', () => { win = null; });
  if (process.env.NAVO_SHOT) devScreenshots();
}

// Dev aid: NAVO_SHOT=<file prefix> renders a few screenshots, then quits.
async function devScreenshots() {
  const pfx = process.env.NAVO_SHOT;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async name => {
    // hidden windows can return a stale frame; nudge the size to force a fresh paint
    const [w, h] = win.getSize();
    win.setSize(w + 1, h); await wait(60); win.setSize(w, h); await wait(160);
    fs.writeFileSync(`${pfx}-${name}.png`, (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
  };
  win.webContents.setBackgroundThrottling(false);
  win.webContents.setAudioMuted(true); // test runs must never make a sound
  const js = code => win.webContents.executeJavaScript(code, true).catch(e => console.error(e));
  win.webContents.on('console-message', e => { if (e.level === 'error' || e.level === 'warning') console.log('CONSOLE', e.level, e.message); });
  await wait(6000);
  if (process.env.NAVO_CODEC) {
    // packaged-build check: a WMA file must trigger the one-time codec download and then play
    for (let i = 0; i < 40; i++) {
      await wait(1500);
      const st = await js(`document.title + ' | t=' + document.querySelector('.t-cur').textContent + ' | toast=' + document.querySelector('#toast').textContent`);
      console.log('CODEC', i, st, '| codec file:', fs.existsSync(ffLocal()));
      if (/t=0:0[3-9]/.test(st)) break;
    }
    app.quit(); return;
  }
  if (process.env.NAVO_ONLINE) {
    // online cover / lyrics sources check
    win.setSize(1320, 860);
    const r = await js(`(async () => { const { coverCandidates, fetchLyrics, findCoverOnline } = window.__navo;
      const c = await coverCandidates('Metamorphosis', 'Interworld');
      const c2 = await coverCandidates('Sog\\'inib', 'Shahzoda');
      const l1 = await fetchLyrics({ title: 'Yellow', artist: 'Coldplay', duration: 266 });
      const l2 = await fetchLyrics({ title: 'Sog\\'inib', artist: '', duration: 0 });
      const l3 = await fetchLyrics({ title: 'zzqx nonexistent song', artist: 'nobody here', duration: 100 });
      const auto = await findCoverOnline({ title: 'Metamorphosis', artist: 'Interworld' });
      const messy = {};
      for (const [tt, aa] of [['MONTAGEM ALQUIMIA (SLOWED) ｜ h6itam n7san7os', ''], ['Kordhell - Murder In My Mind (Official Audio) 🔥', ''], ['VAI TRAIR (SUPER SLOWED) X BLUE LOCK', 'Levan Smirin'], ['MTG DIABOLICA (Super Slowed)', 'Phonk Channel'], ['180db_ [130] (Super Slowed)', 'Akuran']]) {
        const r = await coverCandidates(tt, aa, { deep: false });
        messy[tt] = r.filter(x => x.ok).slice(0, 2).map(x => x.src + ': ' + x.title + ' / ' + x.artist);
      }
      document.querySelector('[data-fx="Concert Hall"]')?.click();
      await new Promise(r => setTimeout(r, 600));
      const fx = document.querySelector('#fxState').textContent + ' ' + JSON.stringify(window.__navo.S.fx);
      return JSON.stringify({ messy, fx, covers: c.map(x => x.src + (x.ok ? '+' : '-')), uz: c2.slice(0, 6).map(x => x.src + (x.ok ? '+' : '-') + ' ' + x.artist), l1: l1.src + ' ' + !!l1.synced, l2: (l2.src || 'none') + ' ' + !!l2.synced, l3, auto: !!auto && auto.slice(0, 30) });
    })()`);
    console.log('ONLINE', r);
    await js(`__navo.openEdit(__navo.S.order[0]); document.querySelector('#editTitle').value = 'Metamorphosis'; document.querySelector('#editArtist').value = 'Interworld'; document.querySelector('#editFindArt').click()`);
    await wait(9000);
    await js(`document.querySelector('#coverGrid .cp-item:not(.sk)')?.click()`);
    await wait(2500);
    await shot('cover-pick');
    await js(`(async () => { const n = window.__navo; n.closeEdit(); await n.loadIndex(0, false); n.openFull(); n.toggleLyrics(true); })()`);
    await wait(9000);
    await shot('ly-none');
    await js(`__navo.openLyEdit()`);
    await wait(800);
    await shot('ly-edit');
    app.quit(); return;
  }
  if (process.env.NAVO_RAILFX) {
    // rail mode: bass waves must start at the small cover at the bottom of the rail
    win.setSize(1600, 960);
    await js(`(() => { if (!document.documentElement.classList.contains('compact')) document.querySelector('#collapseBtn').click();
      window.__beatLog = []; const r = [...document.querySelectorAll('.row')].find(x => /MTG DIAB/i.test(x.textContent)) || document.querySelector('.row'); r.click(); })()`);
    await wait(6000);
    for (let k = 0; k < 2; k++) {
      const n0 = await js(`document.documentElement.dataset.booms || '0'`);
      for (let i = 0; i < 200; i++) { await wait(25); if (await js(`document.documentElement.dataset.booms || '0'`) !== n0) break; }
      await wait(260);
      await shot('railfx' + k);
    }
    console.log('ORIGIN', await js(`'beats=' + window.__beatLog.length + ' playing=' + __navo.S.playing + ' bass=' + __navo.S.bass + ' t=' + document.querySelector('.t-cur').textContent + ' booms=' + document.documentElement.dataset.booms + ' ' + JSON.stringify([...document.querySelectorAll('#fxLayer .fx-wave')].filter(w => w.style.left).map(w => w.style.left + ',' + w.style.top)) + ' side=' + JSON.stringify(document.querySelector('.side-now img').getBoundingClientRect())`));
    await js(`document.querySelector('#collapseBtn').click()`);
    app.quit(); return;
  }
  if (process.env.NAVO_NEW) {
    // 1.0.4 features: update card, shortcuts sheet, rail toggle, mini player
    win.setSize(1440, 900);
    await js(`document.querySelector('.row') && document.querySelector('.row').click(); __navo.showUpdateCard('1.0.5')`);
    await wait(2500);
    await shot('update');
    await js(`document.querySelector('#updateCard').classList.add('hidden'); document.querySelector('#showKeys').click()`);
    await wait(600);
    await shot('keys');
    await js(`document.querySelector('#keysOk').click(); document.querySelector('[data-view=eq]').click(); document.querySelector('.eq-card').scrollTop = 99999`);
    await wait(700);
    await shot('about');
    await js(`document.querySelector('[data-view=library]').click(); document.querySelector('[data-act=mini]').click()`);
    await wait(1500);
    await shot('mini');
    console.log('MINI', JSON.stringify(win.getBounds()), win.isAlwaysOnTop());
    await js(`document.querySelector('[data-act=mini]').click()`);
    await wait(1200);
    console.log('BACK', JSON.stringify(win.getBounds()), win.isAlwaysOnTop());
    await shot('back');
    app.quit(); return;
  }
  if (process.env.NAVO_MEM) {
    // memory check: play a song for a while, then report each process's private memory
    win.setSize(1440, 900);
    await js(`document.querySelector('.row') && document.querySelector('.row').click()`);
    const report = label => {
      const m = app.getAppMetrics();
      const mb = x => Math.round(x / 1024);
      console.log('MEM', label, m.map(p => `${p.type}${p.name ? '(' + p.name + ')' : ''}:${mb(p.memory.privateBytes || p.memory.workingSetSize)}`).join(' '),
        '| private total', mb(m.reduce((a, p) => a + (p.memory.privateBytes || 0), 0)) + 'MB');
    };
    await wait(15000); report('playing');
    await js(`document.querySelector('[data-act=open-full]').click()`);
    await wait(8000); report('full');
    await js(`document.querySelector('[data-act=close-full]').click()`);
    await wait(15000); report('later');
    console.log('HEAP', await js('(() => { const m = performance.memory; return Math.round(m.usedJSHeapSize/1048576) + "MB used / " + Math.round(m.totalJSHeapSize/1048576) + "MB total; imgs=" + document.images.length + " layers fx=" + document.querySelectorAll("#fxLayer *, #fpFxLayer *").length; })()'));
    app.quit(); return;
  }
  if (process.env.NAVO_STEPS) {
    // generic scripted check: a JSON list of { js, wait, shot, log } steps
    win.setSize(+process.env.NAVO_W || 1440, +process.env.NAVO_H || 900);
    if (process.env.NAVO_DIR) {
      const dir = process.env.NAVO_DIR;
      win.webContents.send('open-paths', fs.readdirSync(dir).filter(f => /[.](m4a|mp3|flac)$/i.test(f)).map(f => path.join(dir, f)));
      await wait(9000);
    }
    if (process.env.NAVO_LITE) { await win.loadURL('about:blank'); await win.loadURL('navo://app/index.html#lite'); await wait(5000); }   // phone audio path (full reload, not a hash change)
    await js(`document.querySelector('#newsOk') && document.querySelector('#newsOk').click()`);
    for (const st of JSON.parse(fs.readFileSync(process.env.NAVO_STEPS, 'utf8'))) {
      if (st.js) { const r = await js(st.js); if (st.log) console.log('STEP', st.log, typeof r === 'string' ? r : JSON.stringify(r)); }
      if (st.wait) await wait(st.wait);
      if (st.shot) await shot(st.shot);
    }
    app.quit(); return;
  }
  if (process.env.NAVO_POLISH) {
    // cover tilt under the mouse, toast with an icon, smaller plus buttons
    win.setSize(1440, 900);
    await js(`document.querySelector('#newsOk') && document.querySelector('#newsOk').click(); document.querySelector('[data-view=home]').click()`); await wait(900);
    const pos = await js(`(() => { const r = document.querySelector('.mix-art, .card-art').getBoundingClientRect(); return [Math.round(r.left + r.width * .8), Math.round(r.top + r.height * .25)]; })()`);
    await js(`(() => { const el = document.querySelector('.mix-art, .card-art'); for (let k = 0; k < 4; k++) el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: ${pos[0]} - 20 + k * 6, clientY: ${pos[1]}, pointerType: 'mouse' })); })()`);
    await wait(300);
    console.log('POLISH tilt:', await js(`(document.querySelector('.tilting') || {}).style ? document.querySelector('.tilting').style.transform : 'none'`));
    await js(`window.__navo.toast('Sevimlilarga qo\\'shildi ♥')`); await wait(500);
    await shot('polish');
    app.quit(); return;
  }
  if (process.env.NAVO_HOME) {
    // home page, library sidebar, mixes, about-the-artist
    win.setSize(+process.env.NAVO_W || 1440, +process.env.NAVO_H || 900);
    if (process.env.NAVO_DIR) {
      const dir = process.env.NAVO_DIR;
      win.webContents.send('open-paths', fs.readdirSync(dir).filter(f => /[.](m4a|mp3|flac)$/i.test(f)).map(f => path.join(dir, f)));
      await wait(9000);
      await js(`window.__navo && window.__navo.S && 0`);
    }
    await js(`document.querySelector('#newsOk') && document.querySelector('#newsOk').click()`); await wait(400);
    await shot('home-idle');
    await js(`document.querySelector('.qt [data-act=play-group]') && document.querySelector('.qt:nth-child(2) [data-act=play-group]').click()`); await wait(2500);
    await js(`document.querySelector('[data-view=home]').click()`); await wait(900);
    await shot('home-playing');
    await js(`document.querySelector('#trackList').scrollTop = 520`); await wait(500); await shot('home-scrolled');
    await js(`document.querySelector('[data-act=side-filter][data-f=ar]').click()`); await wait(400);
    await js(`document.querySelector('.mix-card') && document.querySelector('.mix-card').click()`); await wait(900); await shot('mix-page');
    console.log('HOME errors check', await js(`document.querySelectorAll('.qt').length + ' tiles, ' + document.querySelectorAll('.mix-card').length + ' mixes'`));
    app.quit(); return;
  }
  if (process.env.NAVO_FEAT2) {
    // artists / albums, queue drag, share card
    win.setSize(1440, 900);
    await js(`document.querySelector('#newsOk') && document.querySelector('#newsOk').click(); document.querySelector('[data-view=library]').click()`); await wait(500);
    await js(`[...document.querySelectorAll('#trackList .row')].find(r => /MONTAGEM ALQ/.test(r.textContent)).click()`); await wait(2000);
    await js(`document.querySelector('[data-act=lib-mode][data-mode=artists]').click()`); await wait(900); await shot('artists');
    await js(`document.querySelector('[data-act=lib-mode][data-mode=albums]').click()`); await wait(900); await shot('albums');
    await js(`document.querySelector('[data-act=lib-mode][data-mode=artists]').click()`); await wait(500);
    await js(`document.querySelector('.grp-card').click()`); await wait(900); await shot('artist-page');
    await js(`document.querySelector('[data-act=grp-back]').click(); document.querySelector('[data-act=lib-mode][data-mode=songs]').click()`); await wait(400);
    // queue: drag the first row's grip down two rows
    await js(`document.querySelector('[data-view=queue]').click()`); await wait(700);
    const before = await js(`window.__navo.S.queue.slice(0, 4).map(id => window.__navo.S.tracks.get(id).title.slice(0, 12)).join(' | ')`);
    await js(`(() => { const g = document.querySelector('#trackList .row .num'), r = g.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, h = g.closest('.row').getBoundingClientRect().height + 2;
      const ev = (t, yy) => g.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: x, clientY: yy, pointerId: 1, button: 0, isPrimary: true }));
      ev('pointerdown', y); ev('pointermove', y + h); ev('pointermove', y + 2 * h); })()`);
    await wait(300); await shot('queue-drag');
    await js(`(() => { const g = document.querySelector('#trackList .row.dragging .num'); g && g.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })); })()`);
    await wait(500);
    console.log('FEAT2 queue before:', before);
    console.log('FEAT2 queue after: ', await js(`window.__navo.S.queue.slice(0, 4).map(id => window.__navo.S.tracks.get(id).title.slice(0, 12)).join(' | ')`), '| playing index', await js('window.__navo.S.qIndex'));
    await shot('queue-after');
    // share card
    await js(`document.querySelector('[data-view=library]').click()`); await wait(400);
    await js(`document.querySelector('.hero-now [data-act=open-full]').click()`); await wait(1200);
    await js(`document.querySelector('#fullPlayer [data-act=share-card]').click()`); await wait(2500);
    await shot('share-modal');
    const card = await js(`document.querySelector('#shareImg').src`);
    if (typeof card === 'string' && card.startsWith('data:image/png')) fs.writeFileSync(`${process.env.NAVO_SHOT}-card.png`, Buffer.from(card.split(',')[1], 'base64'));
    app.quit(); return;
  }
  if (process.env.NAVO_MOTION) {
    // cover flight, card deal, sparks: frames captured mid-animation
    win.setSize(1440, 900);
    const fast = async name => { console.log('MOTION', name, await js(`(() => ({ fly: document.querySelectorAll('.fly-cover').length, sparks: document.querySelectorAll('#sparkLayer > *').length, anims: document.getAnimations().filter(a => a.playState === 'running' && !(a.animationName)).length, motionOK: !matchMedia('(prefers-reduced-motion: reduce)').matches, lite: document.documentElement.classList.contains('lite'), fpOpacity: getComputedStyle(document.querySelector('#fullPlayer')).opacity }))()`).then(o => JSON.stringify(o))); fs.writeFileSync(`${process.env.NAVO_SHOT}-${name}.png`, (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG()); };
    await js(`document.querySelector('#newsOk') && document.querySelector('#newsOk').click(); document.querySelector('[data-view=library]').click()`); await wait(500);
    await js(`[...document.querySelectorAll('#trackList .row')].find(r => /MONTAGEM ALQ/.test(r.textContent)).click()`); await wait(2500);
    await js(`document.querySelector('#player [data-act=open-full], #player .p-art').click()`);
    await wait(170); await fast('open-mid');
    await wait(1100); await fast('open-done');
    await js(`document.querySelector('#fullPlayer [data-act=next]').click()`);
    await wait(230); await fast('deal-mid');
    await wait(1100); await fast('deal-done');
    await js(`document.querySelector('#fullPlayer [data-act=fav-current]').click()`);
    await wait(140); await fast('heart');
    await js(`document.querySelector('#fullPlayer [data-act=fav-current]').click()`);
    await wait(900);
    await js(`document.querySelector('[data-act=close-full]').click()`);
    await wait(200); await fast('close-mid');
    app.quit(); return;
  }
  if (process.env.NAVO_FEAT) {
    // playlists, smooth transitions, statistics
    win.setSize(1440, 900);
    if (process.env.NAVO_DIR) {
      const dir = process.env.NAVO_DIR;
      win.webContents.send('open-paths', fs.readdirSync(dir).filter(f => /\.(m4a|mp3|flac)$/i.test(f)).slice(0, 6).map(f => path.join(dir, f)));
      await wait(7000);
      await js(`window.__navo && document.querySelector('audio') ; document.querySelector('.play-btn') && 0`);
    }
    await js(`localStorage.removeItem('navo.playlists'); document.querySelector('#newsOk') && document.querySelector('#newsOk').click(); document.querySelector('[data-view=library]').click()`);
    await wait(600);
    await js(`document.querySelector('[data-act=pl-new]').click()`); await wait(400);
    await js(`document.querySelector('#plName').value = 'Kechki chill'; document.querySelector('#plOk').click()`); await wait(800);
    await shot('pl-empty');
    await js(`document.querySelector('[data-view=library]').click()`); await wait(600);
    for (const k of [0, 1, 2]) {
      await js(`(() => { const rows = document.querySelectorAll('#trackList .row'); rows[${k}].querySelector('[data-a=more]').click(); })()`); await wait(300);
      await js(`[...document.querySelectorAll('#menu [data-m]')].find(b => b.dataset.m === 'pl').click()`); await wait(300);
      if (k === 0) await shot('pl-pick');
      await js(`[...document.querySelectorAll('#menu [data-m]')].find(b => b.dataset.m !== '__new').click()`); await wait(400);
    }
    console.log('FEAT playlists:', await js(`localStorage.getItem('navo.playlists')`));
    await js(`document.querySelector('.pl-item').click()`); await wait(800);
    await shot('pl-full');
    // fade: turn on 3 s, play the first playlist song, jump near its end
    await js(`(() => { const r = document.querySelector('#fadeSecs'); r.value = 3; r.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await js(`document.querySelector('[data-act=pl-play]').click()`); await wait(250);
    console.log('FEAT fade at start (should be low):', await js('window.__navo.audioDbg().fade'));
    await wait(2500);
    console.log('FEAT fade after 2.7 s (should be ~1):', await js('window.__navo.audioDbg().fade'));
    await js(`(() => { const a = [...document.querySelectorAll('audio')][0] || null; return 0; })()`);
    await js(`(async () => { const d = document.querySelector('.t-dur').textContent; })()`);
    const near = await js(`(() => { const n = window.__navo; const t = n.S.tracks.get(n.S.currentId); return t.duration; })()`);
    await js(`document.querySelector('.seek, #seek, .progress input') && 0`);
    await js(`window.__navo.seekTest && 0`);
    await js(`(() => { for (const el of document.querySelectorAll('input[type=range].seek, #seekBar, .p-center input[type=range]')) { el.value = el.max * (1 - 2.4 / ${near}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); break; } })()`);
    await wait(1300);
    console.log('FEAT fade 1.1 s before end (should be falling):', await js('window.__navo.audioDbg().fade'), 'time', await js(`document.querySelector('.t-cur').textContent`), '/', near);
    await wait(3000);
    console.log('FEAT next song fade:', await js('window.__navo.audioDbg().fade'), 'now', await js(`document.querySelector('.cur-title').textContent`));
    await js(`document.querySelector('[data-view=stats]').click()`); await wait(900);
    await shot('stats');
    await js(`document.querySelector('[data-view=eq]').click()`); await wait(600);
    await js(`document.querySelector('.fade-card').scrollIntoView({ block: 'center' })`); await wait(300);
    await shot('fade-setting');
    await js(`(() => { const r = document.querySelector('#fadeSecs'); r.value = 0; r.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    app.quit(); return;
  }
  if (process.env.NAVO_WATCH) {
    // watched folder: existing files import on connect, new drops import live, deleted songs stay deleted
    const src = process.env.NAVO_DIR, tmp = path.join(app.getPath('temp'), 'navo-watch-test');
    fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(path.join(tmp, 'sub'), { recursive: true });
    const music = fs.readdirSync(src).filter(f => /\.(m4a|mp3|flac)$/i.test(f));
    fs.copyFileSync(path.join(src, music[0]), path.join(tmp, music[0]));
    const count = () => js('window.__navo.S.tracks.size');
    await js(`localStorage.removeItem('navo.watchSeen'); window.__navo.W.seen.clear(); window.__navo.W.list.length = 0`);
    const before = await count();
    await js(`(async () => { const n = window.__navo; n.W.list.push({ path: ${JSON.stringify(tmp)}, name: 'navo-watch-test' }); n.saveWatch(); n.renderWatch(); await n.syncWatch(true); })()`);
    await wait(1500);
    console.log('WATCH connect: before', before, 'after', await count());
    fs.copyFileSync(path.join(src, music[1]), path.join(tmp, 'sub', music[1]));
    await wait(7000);
    console.log('WATCH live drop into sub-folder: now', await count(), '| toast:', await js(`document.querySelector('#toast').textContent`));
    const last = await js(`(() => { const n = window.__navo; const t = [...n.S.tracks.values()].find(t => t.path && t.path.includes('navo-watch-test') && t.path.includes('sub')); return t && t.id; })()`);
    console.log('WATCH new track id', last);
    await js(`document.querySelector('[data-view=eq]').click()`);
    await wait(600);
    await js(`document.querySelector('.watch-card').scrollIntoView({ block: 'center' })`);
    await wait(300); await shot('watch');
    await js(`(() => { const n = window.__navo; n.W.list.length = 0; n.saveWatch(); n.renderWatch(); })()`);
    fs.rmSync(tmp, { recursive: true, force: true });
    app.quit(); return;
  }
  if (process.env.NAVO_AUDIO) {
    if (process.env.NAVO_LITE) { await win.loadURL('navo://app/index.html#lite'); await wait(5000); }
    // effects chain: output peaks must stay below full scale; idle reverb gets unplugged
    if (process.env.NAVO_DIR) {
      const dir = process.env.NAVO_DIR;
      win.webContents.send('open-paths', fs.readdirSync(dir).filter(f => /\.(m4a|mp3|flac)$/i.test(f)).slice(0, 4).map(f => path.join(dir, f)));
      await wait(6000);
    }
    console.log('DBG', await js(`(async () => { document.querySelector('[data-view=library]').click(); await new Promise(r => setTimeout(r, 800));
      const out = 'tracks=' + window.__navo.S.tracks.size; document.querySelector('.row').click(); return out; })()`));
    await wait(2500);
    // measure the real output (after the soft clipper), with and without a big bass boost
    await js(`(() => { const d = window.__navo.audioDbg(); const ctx = d.outClip.context; window.__outAn = ctx.createAnalyser(); window.__outAn.fftSize = 2048; d.outClip.connect(window.__outAn); })()`);
    const eq = on => js(`(() => { const cb = document.querySelector('#eqOn'); if (cb.checked !== ${on}) cb.click();
      const r = [...document.querySelectorAll('#eqBands input')]; r.forEach((x, i) => { x.value = ${on} && i < 3 ? x.max : 0; x.dispatchEvent(new Event('input', { bubbles: true })); }); })()`);
    for (const boost of [false, true]) {
      await eq(boost);
      for (const p of ['Oddiy', 'Super Slowed', 'Ultra Slowed', 'Hardstyle']) {
        const r = await js(`(async () => { const n = window.__navo; n.setFxPreset(${JSON.stringify(p)});
          await new Promise(r => setTimeout(r, 2000));
          const an = window.__outAn, buf = new Float32Array(an.fftSize); let peak = 0, hot = 0, tot = 0;
          for (let k = 0; k < 50; k++) { an.getFloatTimeDomainData(buf); for (const v of buf) { const a = Math.abs(v); peak = Math.max(peak, a); tot++; if (a > 0.72) hot++; } await new Promise(r => setTimeout(r, 40)); }
          return (n.audioDbg().lite ? 'phone ' : 'pc ') + ${JSON.stringify((boost ? 'bass+12 ' : '') + p)} + ': peak=' + peak.toFixed(3) + ' inSoftZone=' + (100 * hot / tot).toFixed(2) + '% wetOn=' + n.audioDbg().wetOn; })()`);
        console.log('AUDIO', r);
      }
    }
    await eq(false);
    app.quit(); return;
  }
  if (process.env.NAVO_FX) {
    // sound-effects menu and settings section
    win.setSize(1440, 900);
    await js(`document.querySelector('.p-right [data-act=fx-menu], [data-act=fx-menu]').click()`);
    await wait(500); await shot('fxmenu');
    await js(`document.querySelector('.menu-scrim') && document.querySelector('.menu-scrim').click(); document.querySelectorAll('.modal:not(.hidden) .btn, #newsModal button').forEach(b => /Zo/.test(b.textContent) && b.click()); document.querySelector('[data-view=eq]').click()`);
    await wait(700);
    await js(`document.querySelector('.fx-card').scrollIntoView({ block: 'start' })`);
    await wait(400); await shot('fxsettings');
    app.quit(); return;
  }
  if (process.env.NAVO_LAYOUT) {
    // layout review: normal and collapsed library at a few window sizes
    win.setSize(+process.env.NAVO_W || 1440, +process.env.NAVO_H || 900);
    if (process.env.NAVO_DIR) {   // fill the throwaway test library from a folder
      const dir = process.env.NAVO_DIR;
      win.webContents.send('open-paths', fs.readdirSync(dir).filter(f => /\.(m4a|mp3|flac)$/i.test(f)).map(f => path.join(dir, f)));
      await wait(9000);
    }
    await js(`document.querySelector('.row') && document.querySelector('.row').click()`);
    await wait(2500);
    await shot('wide');
    await js(`document.querySelector('#collapseBtn').click()`);
    await wait(900);
    await shot('collapsed');
    await js(`document.querySelector('[data-view=top]').click()`);
    await wait(700);
    await shot('collapsed-top');
    await js(`document.querySelector('#collapseBtn').click(); document.querySelector('[data-view=library]').click()`);
    const mem = app.getAppMetrics().map(m => `${m.type}:${Math.round(m.memory.workingSetSize / 1024)}MB`).join(' ');
    console.log('MEM', mem, 'total', Math.round(app.getAppMetrics().reduce((a, m) => a + m.memory.workingSetSize, 0) / 1024) + 'MB');
    win.setSize(1100, 760);
    await wait(900);
    await shot('mid');
    app.quit(); return;
  }
  if (process.env.NAVO_SITE) {
    // Clean marketing screenshots for the download site
    win.setSize(1440, 900);
    await wait(1500);
    await js(`[...document.querySelectorAll('.row')].find(r => /Neon Drift/.test(r.textContent)).click()`);
    await wait(7000);
    await js(`document.querySelector('.track-list').scrollTop = 0`);
    await shot('library');
    await js(`document.querySelector('[data-act=open-full]').click()`);
    await wait(1800);
    for (let i = 0; i < 40; i++) {   // catch the frame right after a hit
      const b0 = await js(`document.documentElement.dataset.booms || '0'`);
      await wait(30);
      if ((await js(`document.documentElement.dataset.booms || '0'`)) !== b0) break;
    }
    await wait(170);
    await shot('player');
    await js(`document.querySelector('[data-act=close-full]').click(); document.querySelector('[data-view=eq]').click()`);
    await wait(900);
    await shot('settings');
    await js(`document.querySelector('[data-view=library]').click()`);
    win.setSize(420, 900);
    await wait(1200);
    await shot('mobile');
    await js(`document.querySelector('.p-left').click()`);
    await wait(1500);
    await shot('mobile-player');
    app.quit(); return;
  }
  if (process.env.NAVO_STYLES) {
    const n = await js(`document.querySelectorAll('.row').length`);
    for (let i = 0; i < n; i++) {
      await js(`document.querySelectorAll('.row')[${i}].click()`);
      await wait(3000);
      console.log('DIST', await js(`(document.documentElement.dataset.bstat || '?') + ' dur=' + document.querySelector('.t-dur').textContent`));
      console.log('STYLE', await js(`document.title.replace(' — Navo','') + ' => ' + (document.documentElement.dataset.style || '?') + ' | ' + document.querySelector('#fpSource').textContent`));
      await js(`delete document.documentElement.dataset.style`);
    }
    app.quit(); return;
  }
  if (process.env.NAVO_PERF) {
    // Real, visible window: sweep the mouse over the track list while music + bass FX run, measure frames.
    win.setBounds({ x: 40, y: 40, width: +process.env.NAVO_W || 1320, height: +process.env.NAVO_H || 840 });
    win.showInactive();
    await js(`!document.querySelector('.row.playing') && document.querySelector('.row') && document.querySelector('.row').click()`);
    await wait(1500);
    const measure = `new Promise(r => { const t = []; let l = performance.now();
      function f(n) { t.push(n - l); l = n; if (t.length < 240) requestAnimationFrame(f); else {
        t.sort((a, b) => a - b); const avg = t.reduce((a, b) => a + b) / t.length;
        r(JSON.stringify({ fps: (1000 / avg).toFixed(1), p95: t[Math.floor(t.length * .95)].toFixed(1), max: t[t.length - 1].toFixed(1), janky: t.filter(x => x > 25).length })); } }
      requestAnimationFrame(f); })`;
    const run = async label => {
      const p = js(measure);
      for (let i = 0; i < 160; i++) {           // fast mouse sweeps across the rows
        const y = 260 + (i % 40) * 14, x = 500 + (i % 7) * 60;
        win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
        await wait(16);
      }
      console.log('PERF', label, await p);
    };
    const toggle = id => js(`document.querySelector('#${id}').click()`);
    await js(`window.__beatLog = []`);
    console.log('PLAYSTATE', await js(`document.querySelector('.play-btn use').getAttribute('href') + ' rowPlaying=' + !!document.querySelector('.row.playing')`));
    await wait(4000);
    console.log('BEATS', await js(`(() => { const log = window.__beatLog.slice(0, 14);
      const a = document.querySelector('audio') || window.__navoAudio;
      return document.title + ' t=' + document.querySelector('.t-cur').textContent + ' found=' + document.documentElement.dataset.beats + ' booms=' + document.documentElement.dataset.booms + ' fired@ ' + log.map(x => x.toFixed(3)).join(' '); })()`));
    if (process.env.NAVO_PERF === 'beats') {
      await js(`document.querySelector('[data-act=open-full]').click()`);
      await wait(1500);
      for (let i = 0; i < 6; i++) {
        await wait(110);
        console.log('ANIM', await js(`(() => { const w = [...document.querySelectorAll('#fpFxLayer .fx-wave')].map(e => { const a = e.getAnimations()[0]; return a ? (getComputedStyle(e).opacity.slice(0,4) + '@' + getComputedStyle(e).transform.slice(7, 14)) : '-'; }); return w.join(' | ') + ' total=' + document.getAnimations().length; })()`));
      }
      await shot('beatfull');
      app.quit(); return;
    }
    const kill = css => js(`(() => { let s = document.getElementById('perfkill'); if (!s) { s = document.createElement('style'); s.id = 'perfkill'; document.head.appendChild(s); } s.textContent = ${JSON.stringify(css)}; })()`);
    await run('all-on');
    await kill('#edgeGlow{display:none!important}'); await run('no-edge');
    await kill('.bass-glow{display:none!important}'); await run('no-glow');
    await kill('.bass-art{transform:none!important}'); await run('no-artscale');
    await kill('#npViz{display:none!important}'); await run('no-npviz');
    await kill('');
    await toggle('bassOn'); await wait(300); await run('bass-off');
    await toggle('vizOn'); await wait(300); await run('bass+viz-off');
    await js(`document.querySelector('audio') ; document.querySelector('[data-act=toggle]').click()`); await wait(300); await run('paused');
    await js(`document.querySelector('[data-act=toggle]').click()`);
    await toggle('bassOn'); await toggle('vizOn'); await toggle('blurOn'); await wait(300); await run('lite-mode');
    await toggle('blurOn');
    app.quit();
    return;
  }
  if (process.env.NAVO_SHOT_LY) {
    await js(`[...document.querySelectorAll('.row')].find(r => /Gangsta/.test(r.textContent)).click()`);
    await wait(1500);
    await js(`document.querySelector('[data-act=open-full]').click()`);
    await wait(800);
    await js(`document.querySelector('[data-act=lyrics]').click()`);
    await wait(6000);
    await js(`document.querySelector('audio') ; (function(){ const a = [...document.querySelectorAll('.ly-line[data-i]')][12]; a && a.click(); })()`);
    await wait(2500);
    console.log('LY', await js(`document.querySelectorAll('.ly-line').length + ' lines, on=' + (document.querySelector('.ly-line.on') || {}).textContent + ' msg=' + document.querySelector('#lyMsg').textContent`));
    await shot('lyrics');
    await js(`document.querySelector('#fullPlayer [data-act=sleep]').click()`);
    await wait(500);
    await shot('sleep');
    app.quit();
    return;
  }
  await js(`!document.querySelector('.row.playing') && document.querySelector('.row') && document.querySelector('.row').click()`);
  // capture right after a BAMM hit
  const afterBoom = async (name, delay) => {
    const n0 = await js(`document.documentElement.dataset.booms || '0'`);
    for (let i = 0; i < 40; i++) { await wait(25); if (await js(`document.documentElement.dataset.booms || '0'`) !== n0) break; }
    await wait(delay);
    await shot(name);
  };
  await wait(2500);
  await afterBoom('main', 160);
  await js(`document.querySelector('[data-act=open-full]').click()`);
  await wait(1500);
  await afterBoom('full', 140);
  await js(`document.querySelector('[data-act=close-full]').click(); document.querySelector('[data-view=eq]').click()`);
  await wait(500);
  await js(`document.querySelector('[data-fx="Slowed + Reverb"]').click(); document.querySelector('.eq-card').scrollTop = 420`);
  await wait(900);
  await shot('eq');
  console.log('FX', await js(`document.querySelector('audio') ? '' : (document.querySelector('#fxSpeedOut').textContent + ' ' + document.querySelector('#fxReverbOut').textContent)`));
  await wait(6000); // let the song count as "played"
  console.log('TOPCLICK', await js(`(() => { try { document.querySelector('[data-view=top]').click(); return document.querySelector('#viewTitle').textContent + ' rows=' + document.querySelectorAll('.row').length; } catch (e) { return 'ERR ' + e.message; } })()`));
  await wait(1200);
  await shot('top');
  await js(`document.querySelector('[data-view=library]').click()`);
  await wait(600);
  await shot('library');
  const st = await js(`JSON.stringify({booms: document.documentElement.dataset.booms, rows: document.querySelectorAll('.row').length, t: document.querySelector('.t-cur').textContent, title: document.title})`);
  console.log('STATE', st);
  win.setSize(400, 860);
  await js(`document.querySelector('[data-view=library]').click()`);
  await wait(1200);
  await shot('narrow');
  app.quit();
}

app.whenReady().then(() => {
  protocol.handle('navo', req => {
    const url = new URL(req.url);
    if (url.pathname === '/__media') return handleMedia(req, url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(WWW, rel));
    if (!file.startsWith(WWW)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
  setTimeout(cleanCache, 10000);
  setTimeout(registerOpenWith, 3000);
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
