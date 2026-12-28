/* Navo Pro — offline licence check. The Telegram bot (pro-bot/) signs a key for one device code
   and an end date with its private key; here only the public half exists, so the app can check a
   key without the internet but nobody can make one from this file. */
(function () {
'use strict';
const PUBLIC_KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE8EAVcN6AMdXIEdeO9dtWjwuMCOckoE/P5TOa9mADczyJ26tCHVfkWhjVJkIFhkiHU3lgZUxmdVjAVMp/FtR7Xg==';          // printed by: node pro-bot/keygen.js
const BOT = 'navo_pro_bot';                   // Telegram bot name without @ (empty = not on sale yet)
const API = 'https://navo-pro.opus-market-api.workers.dev';                               // the bot's cloud address, filled in by pro-bot/deploy.mjs (empty = keys by hand only)
const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';   // no 0/O, 1/I: easy to read out
const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* */ } };

function device() {
  let d = get('navo.device');
  if (!/^[2-9A-HJ-NP-Z]{8}$/.test(d || '')) {
    d = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => ABC[b % 32]).join('');
    set('navo.device', d);
  }
  return d;
}
// the latest time ever seen: setting the clock back does not bring an ended Pro back
function now() {
  const t = Math.max(Date.now(), +get('navo.seenAt') || 0);
  if (t - (+get('navo.seenAt') || 0) > 60000) set('navo.seenAt', String(t));
  return t;
}
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

/** Key = "NAVO-" + base64url( 1 | device (8) | end, unix seconds (4) | signature (64) ). Gives the end in ms, or an error word. */
async function check(key) {
  let b;
  try { b = unb64(String(key).replace(/\s+/g, '').replace(/^NAVO-/i, '')); } catch { return 'bad'; }
  if (b.length !== 77 || b[0] !== 1) return 'bad';
  const pub = await crypto.subtle.importKey('spki', unb64(PUBLIC_KEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, b.slice(13), b.slice(0, 13))) return 'bad';
  if (String.fromCharCode(...b.slice(1, 9)) !== device()) return 'device';
  const end = new DataView(b.buffer).getUint32(9) * 1000;
  return end > now() ? end : 'ended';
}
let until = 0;
async function load() {
  const key = get('navo.pro');
  if (!key) { until = 0; return; }
  try { const r = await check(key); until = typeof r === 'number' ? r : 0; } catch { until = 0; }
}
async function activate(key) {
  const r = await check(key);
  if (typeof r === 'number') { set('navo.pro', String(key).trim()); until = r; }
  return r;
}
// asks the bot's cloud for this device's key; true when Pro got turned on or longer
async function pull(getJson) {
  if (!API) return false;
  const r = await getJson(`${API}/key/${device()}`);
  if (!r || !r.key) return false;
  const end = await check(r.key);
  if (typeof end !== 'number' || end <= until) return false;
  await activate(r.key);
  return true;
}
// worth asking on its own: a purchase was started in the last 3 days, or a paid Pro is ending / ended
const expecting = () => !!API && (now() - (+get('navo.proBuy') || 0) < 3 * 864e5 || (!!get('navo.pro') && until - now() < 3 * 864e5));
window.NavoPro = {
  load, activate, pull, expecting, device, bot: BOT, auto: !!API,
  bought: () => set('navo.proBuy', String(Date.now())), done: () => set('navo.proBuy', '0'),
  active: () => until > now(),
  until: () => until,
  daysLeft: () => Math.max(0, Math.ceil((until - now()) / 864e5)),
};
})();
