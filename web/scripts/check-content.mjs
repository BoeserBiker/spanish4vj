#!/usr/bin/env node
/**
 * Ende-zu-Ende-Check „Übungen mit echtem Inhaltspaket“ in echtem (headless) Chrome per CDP – mobil emuliert.
 * Das Paket wird zur Laufzeit aus SYNTHETISCHEN Lektionen mit Wegwerf-Passphrase erzeugt
 * (tests/helpers/content-package.js, Argon2id wie in Produktion) und nur aus dem RAM unter `/data/` ausgeliefert.
 * Es werden keine echten Inhalte oder Passphrasen verwendet und nichts nach public/data geschrieben.
 *
 * Abgedeckter Ablauf (Produktionsweg ohne ?content=demo):
 *   Profil anlegen → Container-Layout „noch nicht geladen“ → Server ohne Paket (Fehlermeldung „fehlt“) →
 *   Inhalte laden → falsche Passphrase (abgelehnt, nichts freigeschaltet) → richtige Passphrase →
 *   Container „geladen“ → Multiple Choice + Karteikarten spielen (Lernstand gespeichert) →
 *   Reload ohne Server (Freischaltung bleibt, Inhalte offline lesbar) → Container lokal gelöscht („fehlt“)
 *   und beschädigt („fehlerhaft“): übrige Lektionen bleiben übbar → „Inhalte erneut laden“ repariert →
 *   kein Klartext (Canary) in IndexedDB/Cache Storage/localStorage, keine JS-Fehler, Touch-Ziele ≥ 44 px.
 *
 * Aufruf (in web/):  node scripts/check-content.mjs [--shots <ordner>]   (CHROME_PATH überschreibt den Chrome-Pfad)
 * Exit-Code 0 = alle Prüfungen bestanden.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { CANARY, TEST_PASSPHRASE, syntheticLesson } from '../tests/helpers/content-package.js';
import { buildContentPackage } from './lib/package-writer.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const cdpPort = 10900 + Math.floor(Math.random() * 500);
const shotsDir = process.argv.includes('--shots') ? path.resolve(process.argv[process.argv.indexOf('--shots') + 1]) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}${detail !== '' ? `  – ${detail}` : ''}`);
}

// ---------- Synthetisches Paket (Argon2id, Produktions-Schreibwerte) ----------
const lessons = [1, 2, 3].map((n) => syntheticLesson(n, { mc: 2, cards: 2 }));
const pkg = await buildContentPackage({ lessons, passphrase: TEST_PASSPHRASE, packageVersion: 1, kdf: 'argon2id' });
const served = new Map();
const serve = (on) => {
  served.clear();
  if (!on) return;
  served.set('manifest.json', Buffer.from(pkg.manifestText));
  for (const f of pkg.files) served.set(f.name, Buffer.from(f.bytes));
};
const dataRequests = [];

const vite = await createServer({
  root, configFile: path.join(root, 'vite.config.js'), server: { port: 0, host: '127.0.0.1' }, logLevel: 'error',
  plugins: [{
    name: 's4vj-test-data',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://x');
        if (!url.pathname.startsWith('/data/')) { next(); return; }
        const name = url.pathname.slice('/data/'.length);
        dataRequests.push(name);
        const body = served.get(name);
        if (!body) { res.statusCode = 404; res.end('not found'); return; }
        res.setHeader('Content-Type', name.endsWith('.json') ? 'application/json' : 'application/octet-stream');
        res.end(body);
      });
    },
  }],
});
await vite.listen();
const origin = vite.resolvedUrls.local[0].replace(/\/$/, '');

const profileDir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-content-'));
const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

let ws;
try {
  let targets;
  for (let i = 0; i < 50 && !targets; i += 1) {
    try { targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json(); } catch { await sleep(200); }
  }
  const page = targets.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    id += 1; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'JS-Fehler');
    return r.result?.result?.value;
  };
  const waitFor = async (expression, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await evaluate(expression)) return true; } catch { /* Seite lädt */ }
      await sleep(80);
    }
    return false;
  };
  const shot = async (name) => {
    if (!shotsDir) return;
    await sleep(350);
    await mkdir(shotsDir, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(path.join(shotsDir, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };
  const rectOf = (selector) => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  async function tap(selector) {
    if (!(await rectOf(selector))) throw new Error(`Element fehlt: ${selector}`);
    await sleep(40);
    const r = await rectOf(selector);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(80);
  }
  async function typeInto(selector, text) {
    await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select?.(); })()`);
    await send('Input.insertText', { text });
    await sleep(40);
  }
  const navigate = async (url) => { await send('Page.navigate', { url }); await sleep(150); };
  const reload = async () => { await send('Page.reload'); await sleep(250); };
  const waitScreen = (name) => waitFor(`document.querySelector('[data-screen]')?.dataset.screen === ${JSON.stringify(name)}`);

  const home = () => evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const sec = q('[data-section="content"]');
    return {
      screen: q('[data-screen]')?.dataset.screen,
      unlocked: sec?.dataset.unlocked === 'true',
      status: q('[data-role="content-status"]')?.textContent || null,
      intro: q('[data-role="content-intro"]')?.textContent || null,
      containers: [...document.querySelectorAll('[data-container-id]')].map((li) => [li.dataset.containerId, li.dataset.state]),
      problem: q('[data-role="container-problem"]')?.textContent || null,
      form: !!q('[data-role="unlock-form"]'),
      passValue: q('[data-role="unlock-passphrase"]')?.value ?? null,
      passInvalid: q('[data-role="unlock-passphrase"]')?.getAttribute('aria-invalid') || null,
      feedback: q('[data-role="content-feedback"]:not([hidden])')?.textContent || null,
      feedbackRole: q('[data-role="content-feedback"]:not([hidden])')?.getAttribute('role') || null,
      download: q('[data-action="download-content"]')?.textContent || null,
      notice: q('.msg--info[role="status"]:not([data-role])')?.textContent || null,
      hints: Object.fromEntries([...document.querySelectorAll('[data-action="start"]')].map((b) => [b.dataset.type, { text: b.querySelector('[data-role="hint"]').textContent, disabled: b.disabled }])),
      practiced: q('[data-stat="practiced"] dd')?.textContent || null,
      stray: ['null', 'undefined', 'NaN', '[object'].some((w) => (q('main')?.textContent || '').includes(w)),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  const touchTargets = () => evaluate(`(() => [...document.querySelectorAll('[data-section="content"] button, [data-section="content"] input')].filter((el) => !el.disabled).map((el) => {
    el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
    return { what: el.dataset.action || el.id, w: Math.round(r.width), h: Math.round(r.height) };
  }))()`);

  /** Durchsucht ALLE IndexedDB-Datenbanken, Cache Storage und localStorage nach dem Klartext-Canary. */
  const plaintextScan = () => evaluate(`(async () => {
    const canary = ${JSON.stringify(CANARY)};
    const latin1 = (buf) => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 1) s += String.fromCharCode(b[i]); return s; };
    const flat = (v, depth = 0) => {
      if (v == null || depth > 8) return '';
      if (v instanceof ArrayBuffer) return latin1(v);
      if (ArrayBuffer.isView(v)) return latin1(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
      if (typeof CryptoKey !== 'undefined' && v instanceof CryptoKey) return '';
      if (typeof v === 'object') return Object.values(v).map((x) => flat(x, depth + 1)).join('|');
      return String(v);
    };
    const hits = []; let records = 0;
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      for (const store of db.objectStoreNames) {
        const all = await new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        records += all.length;
        const text = flat(all);
        if (text.includes(canary) || text.includes('Testlektion') || text.includes('Richtig 1.0')) hits.push(name + '/' + store);
      }
      db.close();
    }
    for (const key of await caches.keys()) {
      for (const req of await (await caches.open(key)).keys()) if (req.url.includes('/data/')) hits.push('cache:' + req.url);
    }
    for (let i = 0; i < localStorage.length; i += 1) if ((localStorage.getItem(localStorage.key(i)) || '').includes(canary)) hits.push('localStorage');
    return { hits, records };
  })()`);

  /** Ändert einen gespeicherten (verschlüsselten) Container direkt in der Core-DB. */
  const mutateContainer = (containerId, mode) => evaluate(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('s4vj-core'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = db.transaction('containers', 'readwrite');
    const store = tx.objectStore('containers');
    const all = await new Promise((res) => { const r = store.getAll(); r.onsuccess = () => res(r.result); });
    const rec = all.find((c) => c.containerId === ${JSON.stringify(containerId)});
    if (${JSON.stringify(mode)} === 'delete') store.delete([rec.packageId, rec.containerId]);
    else { const b = new Uint8Array(rec.bytes.slice(0)); b[b.length - 5] ^= 0xff; store.put({ ...rec, bytes: b.buffer }); }
    await new Promise((res) => { tx.oncomplete = res; });
    db.close();
    return true;
  })()`);

  async function playMc() {
    for (let guard = 0; guard < 20; guard += 1) {
      const s = await evaluate(`({ phase: document.querySelector('.mc')?.dataset.phase, options: [...document.querySelectorAll('.mc-opt__text')].map((e) => e.textContent) })`);
      if (s.phase === 'done') return true;
      const idx = s.options.findIndex((t) => t.startsWith('Richtig'));
      if (idx < 0) return false;
      await tap(`.mc-opt[data-index="${idx}"]`);
      await tap('[data-action="check"]');
      await tap('[data-action="next"]');
    }
    return false;
  }
  async function playFc() {
    for (let guard = 0; guard < 30; guard += 1) {
      const phase = await evaluate(`document.querySelector('.fc')?.dataset.phase`);
      if (phase === 'done') return true;
      await tap('.fc-card');
      await tap('[data-action="known"]');
    }
    return false;
  }

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  // ================= 1. Erster Start: Profil, Container-Layout „noch nicht geladen“ =================
  serve(false);
  await navigate(`${origin}/`);
  await waitScreen('profiles');
  await typeInto('#new-profile-name', 'Anna');
  await tap('[data-action="create-profile"]');
  await waitScreen('home');
  let hm = await home();
  check('Startseite: Bereich „Lerninhalte“ – noch nicht geladen, Übungen deaktiviert, Button „Inhalte laden“',
    /noch nicht geladen/.test(hm.status) && !hm.form && hm.download === 'Inhalte laden' && hm.hints['multiple-choice'].disabled && hm.hints.flashcards.disabled && !hm.stray, JSON.stringify(hm));
  await shot('c01-nicht-geladen');

  // ================= 2. Server ohne Paket → verständlicher Fehler, nichts kaputt =================
  await tap('[data-action="download-content"]');
  await waitFor(`document.querySelector('[data-role="content-feedback"]')?.getAttribute('role') === 'alert'`);
  hm = await home();
  check('Kein Paket auf dem Server (404) → Fehlermeldung (role=alert), Button wieder bedienbar', /kein Inhaltspaket/.test(hm.feedback || '') && hm.feedbackRole === 'alert'
    && !(await evaluate(`document.querySelector('[data-action="download-content"]').disabled`)), hm.feedback);

  // ================= 3. Inhalte laden =================
  serve(true);
  await tap('[data-action="download-content"]');
  await waitFor(`!!document.querySelector('[data-role="unlock-form"]')`);
  hm = await home();
  check('Inhalte geladen → Passphrase-Formular, Status „geladen, nicht freigeschaltet“, Übungen noch aus',
    hm.form && /nicht freigeschaltet/.test(hm.status) && /Bitte jetzt freischalten/.test(hm.notice || '') && hm.hints['multiple-choice'].disabled, JSON.stringify([hm.status, hm.notice]));
  check('Download: Manifest + Keyblock + 3 Container abgerufen', ['manifest.json', 'keyblock.s4vj', 'c01.s4vj', 'c02.s4vj', 'c03.s4vj'].every((n) => dataRequests.includes(n)), dataRequests.join(','));
  const targets1 = await touchTargets();
  check('Touch-Ziele im Bereich „Lerninhalte“ ≥ 44 px', targets1.length >= 3 && targets1.every((t) => t.w >= 44 && t.h >= 44), JSON.stringify(targets1));
  await shot('c02-freischalten');

  // ================= 4. Falsche Passphrase =================
  await typeInto('[data-role="unlock-passphrase"]', 'falsche-passphrase-123');
  await tap('[data-action="unlock"]');
  await waitFor(`/Passphrase nicht korrekt/.test(document.querySelector('[data-role="content-feedback"]')?.textContent || '')`, 30000);
  hm = await home();
  check('Falsche Passphrase → „Passphrase nicht korrekt“, Feld geleert + aria-invalid, nicht freigeschaltet',
    hm.feedbackRole === 'alert' && hm.passValue === '' && hm.passInvalid === 'true' && !hm.unlocked && hm.hints['multiple-choice'].disabled, JSON.stringify([hm.feedback, hm.passValue, hm.passInvalid]));

  // ================= 5. Richtige Passphrase → Übungen startbar =================
  await typeInto('[data-role="unlock-passphrase"]', TEST_PASSPHRASE);
  await tap('[data-action="unlock"]');
  await waitFor(`document.querySelector('[data-section="content"]')?.dataset.unlocked === 'true'`, 30000);
  hm = await home();
  check('Richtige Passphrase → freigeschaltet (Paketversion 1), 3 Container „geladen“, Formular weg',
    hm.unlocked && /freigeschaltet · Paketversion 1/.test(hm.status) && JSON.stringify(hm.containers) === JSON.stringify([['c01', 'geladen'], ['c02', 'geladen'], ['c03', 'geladen']]) && !hm.form && !hm.problem, JSON.stringify([hm.status, hm.containers]));
  check('Übungen jetzt aktiv: Multiple Choice und Karteikarten mit Inhalten', !hm.hints['multiple-choice'].disabled && !hm.hints.flashcards.disabled && /6 neu/.test(hm.hints['multiple-choice'].text), JSON.stringify(hm.hints));
  await shot('c03-freigeschaltet');

  await tap('[data-action="start"][data-type="multiple-choice"]');
  await waitFor('!!document.querySelector(".mc-opt")');
  check('Multiple Choice aus dem echten Paket gespielt', await playMc());
  await tap('[data-action="done"]'); await waitScreen('home'); await sleep(150);
  await tap('[data-action="start"][data-type="flashcards"]');
  await waitFor('!!document.querySelector(".fc-card")');
  check('Karteikarten aus dem echten Paket gespielt', await playFc());
  await tap('[data-action="done"]'); await waitScreen('home'); await sleep(150);
  hm = await home();
  check('Lernstand gespeichert (Geübt > 0)', Number(hm.practiced) > 0, hm.practiced);

  // ================= 6. Reload ohne Server: Freischaltung bleibt, Inhalte lokal lesbar =================
  serve(false);
  const before = dataRequests.length;
  await reload();
  await waitScreen('home');
  await waitFor(`document.querySelector('[data-section="content"]')?.dataset.unlocked === 'true'`);
  hm = await home();
  check('Reload ohne Server: weiter freigeschaltet, ohne Passphrase, Übungen aktiv, kein data/-Abruf',
    hm.unlocked && !hm.form && !hm.hints['multiple-choice'].disabled && dataRequests.length === before, JSON.stringify([hm.status, dataRequests.slice(before)]));

  // ================= 7. Container fehlt / fehlerhaft =================
  await mutateContainer('c02', 'delete');
  await mutateContainer('c03', 'corrupt');
  await reload();
  await waitScreen('home');
  await waitFor(`!!document.querySelector('[data-container-id="c03"]')`);
  hm = await home();
  check('Container lokal gelöscht → „fehlt“, beschädigt → „fehlerhaft“, c01 weiter „geladen“',
    JSON.stringify(hm.containers) === JSON.stringify([['c01', 'geladen'], ['c02', 'fehlt'], ['c03', 'fehlerhaft']]), JSON.stringify(hm.containers));
  check('Hinweis auf 2 nicht lesbare Lektionen, übrige Lektion bleibt übbar', /2 Lektionen/.test(hm.problem || '') && !hm.hints['multiple-choice'].disabled && !hm.hints.flashcards.disabled, JSON.stringify([hm.problem, hm.hints]));
  await shot('c04-fehlt-fehlerhaft');

  await tap('[data-action="download-content"]');
  await waitFor(`document.querySelector('[data-role="content-feedback"]')?.getAttribute('role') === 'alert'`);
  hm = await home();
  check('Reparatur ohne Server → Fehlermeldung, Zustand unverändert', !!hm.feedback && hm.containers.length === 3, hm.feedback);

  serve(true);
  await tap('[data-action="download-content"]');
  await waitFor(`!document.querySelector('[data-role="container-problem"]') && document.querySelectorAll('[data-state="geladen"]').length === 3`);
  hm = await home();
  check('„Inhalte erneut laden“ repariert: alle 3 Container wieder „geladen“, ohne neue Passphrase',
    JSON.stringify(hm.containers) === JSON.stringify([['c01', 'geladen'], ['c02', 'geladen'], ['c03', 'geladen']]) && hm.unlocked && !hm.form, JSON.stringify([hm.containers, hm.notice]));

  // ================= 8. Kein Klartext =================
  const scan = await plaintextScan();
  check('Kein Klartext (Canary/Lektionstext) in IndexedDB, Cache Storage oder localStorage', scan.hits.length === 0 && scan.records > 0, JSON.stringify(scan));

  // ================= 9. Desktop + Fehler =================
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  hm = await home();
  check('Kein horizontaler Überlauf, kein Stray-Text', hm.overflowX <= 0 && !hm.stray);
  check('Keine JavaScript-Fehler im Browser', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
} finally {
  try { ws?.close(); } catch { /* ignorieren */ }
  proc.kill();
  await vite.close();
  await sleep(300);
  await rm(profileDir, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} Prüfungen bestanden.`);
process.exit(failed.length ? 1 : 0);
