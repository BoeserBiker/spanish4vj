#!/usr/bin/env node
/**
 * Ende-zu-Ende-Check „Sichern & Wiederherstellen“ in echtem (headless) Chrome per CDP:
 * echte IndexedDB, echter Datei-Download (Browser.setDownloadBehavior), echter Datei-Upload
 * (DOM.setFileInputFiles), echte Seiten-Reloads. Inhalte: synthetische Demo-Lektionen (`/?content=demo`).
 *
 * Ablauf: Profile mit Lernstand anlegen → Export (ein Profil, alle Profile) → Datei prüfen →
 * „neues Gerät“ (alle Profile + Datenbanken gelöscht, Reload) → Import über die Profilauswahl → Daten identisch →
 * erneuter Import: Konflikt → Abbrechen / als neues Profil / Überschreiben (mit Bestätigung) →
 * kaputte, manipulierte und zu große Dateien → deutsche Fehlermeldung, Daten unverändert.
 *
 * Aufruf (in web/):  node scripts/check-transfer.mjs [--shots <ordner>]   (CHROME_PATH überschreibt den Chrome-Pfad)
 * Exit-Code 0 = alle Prüfungen bestanden.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import assert from 'node:assert/strict';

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

const vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
await vite.listen();
const origin = vite.resolvedUrls.local[0].replace(/\/$/, '');

const tmp = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-transfer-'));
const profileDir = path.join(tmp, 'chrome');
const downloads = path.join(tmp, 'downloads');
const uploads = path.join(tmp, 'uploads');
await mkdir(downloads, { recursive: true });
await mkdir(uploads, { recursive: true });
const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

let ws;
let exitCode = 1;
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
  const waitFor = async (expression, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await evaluate(expression)) return true; } catch { /* Seite lädt */ }
      await sleep(60);
    }
    return false;
  };
  const shot = async (name) => {
    if (!shotsDir) return;
    await sleep(300);
    await mkdir(shotsDir, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(shotsDir, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const dl = await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  if (dl.error) await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

  // ---------- Helfer ----------
  const navigate = async (url) => { await send('Page.navigate', { url }); await sleep(200); };
  const reload = async () => { await send('Page.reload'); await sleep(250); };
  const waitScreen = (name, ms) => waitFor(`document.querySelector('[data-screen]')?.dataset.screen === ${JSON.stringify(name)}`, ms);
  const click = (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Element fehlt: ' + ${JSON.stringify(selector)}); el.click(); return true; })()`);
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const exists = (selector) => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
  async function typeInto(selector, value) {
    await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select?.(); })()`);
    await send('Input.insertText', { text: value });
    await sleep(40);
  }
  /** Datei in das file-input setzen (löst change aus). */
  async function chooseFile(filePath) {
    const { result: doc } = await send('DOM.getDocument', { depth: 0 });
    const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#import-file' });
    await send('DOM.setFileInputFiles', { files: [filePath], nodeId: q.result.nodeId });
  }
  const downloaded = async (before = []) => {
    for (let i = 0; i < 60; i += 1) {
      const files = (await readdir(downloads)).filter((f) => f.endsWith('.json') && !f.endsWith('.crdownload') && !before.includes(f));
      if (files.length) return files[0];
      await sleep(100);
    }
    return null;
  };
  /** Gesamter Lernstand aus IndexedDB (unabhängig von der UI). */
  const dump = () => evaluate(`(async () => {
    const { openProgressStore } = await import('/src/storage/progress-store.js');
    const store = await openProgressStore();
    const out = [];
    for (const p of await store.listProfiles()) {
      const h = store.progress(p.profileId);
      out.push({ profileId: p.profileId, displayName: p.displayName, color: p.color ?? null, createdAt: p.createdAt,
        progress: await h.listProgress(),
        sessions: (await h.listSessions()).sort((a, b) => a.endedAt - b.endedAt || (a.eid < b.eid ? -1 : 1)) });
    }
    const active = await store.getActiveProfileId();
    await store.close();
    return { profiles: out, active };
  })()`);
  const seed = () => evaluate(`(async () => {
    const { openProgressStore } = await import('/src/storage/progress-store.js');
    const store = await openProgressStore();
    const anna = (await store.listProfiles()).find((p) => p.displayName === 'Anna');
    const ben = await store.createProfile({ displayName: 'Ben', color: 'olive' });
    const h = store.progress(anna.profileId);
    const s = h.startSession('multiple-choice');
    await s.recordResult('A1-L01:mc:0', true); await s.recordResult('A1-L01:mc:1', false); await s.recordResult('A1-L01:mc:0', true);
    await s.finish();
    const f = h.startSession('flashcards'); await f.recordResult('A1-L01:fc:0', true); await f.finish();
    await store.progress(ben.profileId).recordAnswer('B-ITEM:1', false);
    await store.close();
  })()`);
  /** Alle Profile (und damit ihre Datenbanken) löschen = „neues Gerät“. */
  const wipe = () => evaluate(`(async () => {
    const { openProgressStore } = await import('/src/storage/progress-store.js');
    const store = await openProgressStore();
    for (const p of await store.listProfiles()) await store.deleteProfile(p.profileId);
    await store.close();
  })()`);
  const pageState = () => evaluate(`(() => {
    const main = document.querySelector('main');
    return {
      screen: main?.dataset.screen,
      message: document.querySelector('[data-role="message"]')?.textContent || null,
      role: document.querySelector('[data-role="message"]')?.getAttribute('role') || null,
      summary: [...document.querySelectorAll('[data-role="import-profile"]')].map((e) => e.textContent),
      result: [...document.querySelectorAll('[data-role="import-result"] li')].map((e) => e.textContent),
      actions: [...document.querySelectorAll('main button')].filter((b) => !b.disabled).map((b) => b.dataset.action || b.textContent),
      stray: ['null', 'undefined', 'NaN', '[object'].some((w) => (main?.textContent || '').includes(w)),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  const touchTargets = () => evaluate(`(() => [...document.querySelectorAll('main button, main input')].filter((el) => !el.disabled).map((el) => {
    el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
    return { what: el.dataset.action || el.id || el.tagName, w: Math.round(r.width), h: Math.round(r.height) };
  }))()`);
  async function importFile(fileName, content) {
    const file = path.join(uploads, fileName);
    await writeFile(file, content);
    await chooseFile(file);
  }
  const copyDownload = async (name) => readFile(path.join(downloads, name), 'utf8');

  // ---------- 1. Profile + Lernstand ----------
  await navigate(`${origin}/?content=demo`);
  check('Start: Willkommen (kein Profil)', await waitScreen('profiles'));
  await typeInto('#new-profile-name', 'Anna');
  await click('[data-action="create-profile"]');
  check('Profil „Anna“ angelegt → Startseite', await waitScreen('home'));
  await seed();
  await reload();
  await waitScreen('home');
  const original = await dump();
  check('Lernstand angelegt (2 Profile, Anna mit 3 Items + 2 Sitzungen)',
    original.profiles.length === 2 && original.profiles[0].progress.length === 3 && original.profiles[0].sessions.length === 2, JSON.stringify(original.profiles.map((p) => [p.displayName, p.progress.length, p.sessions.length])));

  // ---------- 2. Export ----------
  await click('[data-action="open-transfer"]');
  check('Startseite → Sichern & Wiederherstellen', await waitScreen('transfer'));
  check('Fokus auf Überschrift', await evaluate(`document.activeElement?.dataset?.focus === 'screen'`));
  check('Hinweis „unverschlüsselt“ sichtbar', /unverschlüsselt/.test(await text('[data-role="plaintext-hint"]')));
  const touch = await touchTargets();
  check('Touch-Ziele ≥ 44 px (Transfer-Seite)', touch.every((t) => t.h >= 44 && t.w >= 44), JSON.stringify(touch.filter((t) => t.h < 44 || t.w < 44)));
  await shot('transfer-start');

  await click('[data-action="export-profile"]');
  const fileOne = await downloaded();
  check('Export Profil: Datei wurde heruntergeladen', !!fileOne, fileOne);
  const textOne = await copyDownload(fileOne);
  const one = JSON.parse(textOne);
  check('Datei: format/schemaVersion/Zeitstempel/1 Profil/Prüfsumme',
    one.format === 'spanish4vj-lernstand' && one.schemaVersion === 1 && !Number.isNaN(Date.parse(one.exportedAt)) && one.scope === 'profile'
    && one.profiles.length === 1 && one.profiles[0].displayName === 'Anna' && /^[0-9a-f]{64}$/.test(one.checksum.value));
  check('Datei enthält keine Daten von Ben', !textOne.includes('B-ITEM:1'));
  await waitFor(`document.querySelector('[data-role="message"]')`);
  check('Meldung nach Export (mit Dateiname)', /Gesichert: spanish4vj-lernstand-anna-/.test(await text('[data-role="message"]')));

  await click('[data-action="export-all"]');
  const fileAll = await downloaded([fileOne]);
  check('Export alle Profile: zweite Datei', !!fileAll && fileAll !== fileOne, fileAll);
  const textAll = await copyDownload(fileAll);
  check('Datei „alle“: 2 Profile', JSON.parse(textAll).profiles.length === 2 && JSON.parse(textAll).scope === 'all');

  // ---------- 3. „Neues Gerät“: leer → Import über die Profilauswahl ----------
  await wipe();
  await reload();
  check('Neues Gerät: Willkommen ohne Profile', await waitScreen('profiles') && (await dump()).profiles.length === 0);
  await click('[data-action="open-transfer"]');
  await waitScreen('transfer');
  check('Ohne Profil: keine Export-Knöpfe', !(await exists('[data-action="export-profile"]')) && !(await exists('[data-action="export-all"]')));
  await importFile('alle.json', textAll);
  check('Datei geprüft: Zusammenfassung mit 2 Profilen',
    await waitFor(`document.querySelectorAll('[data-role="import-profile"]').length === 2`), JSON.stringify((await pageState()).summary));
  const summary = (await pageState()).summary;
  check('Zusammenfassung: Anzahl Karten/Sitzungen, „neu auf diesem Gerät“', /Anna – 3 Karten\/Fragen, 2 Sitzungen · neu auf diesem Gerät/.test(summary[0]), summary[0]);
  check('Ohne Konflikt: Importieren + Abbrechen', (await pageState()).actions.includes('import-go') && (await pageState()).actions.includes('import-cancel'));
  await shot('transfer-summary');
  await click('[data-action="import-go"]');
  await waitFor(`document.querySelector('[data-role="import-result"]')`);
  const done = await pageState();
  check('Ergebnis: 2 Profile neu angelegt', done.result.length === 2 && done.result.every((r) => /neu angelegt/.test(r)), JSON.stringify(done.result));
  const restored = await dump();
  check('ROUNDTRIP: wiederhergestellte Daten sind IDENTISCH (IDs, Fortschritt, Sitzungen)',
    (() => { try { assert.deepEqual(restored.profiles, original.profiles); return true; } catch (e) { console.log(e.message.slice(0, 600)); return false; } })());
  await shot('transfer-done');
  await reload();
  await sleep(300);
  const afterReload = await dump();
  check('Nach Reload unverändert (echte IndexedDB)', JSON.stringify(afterReload.profiles) === JSON.stringify(original.profiles));

  // ---------- 4. Konflikte ----------
  await navigate(`${origin}/?content=demo`);
  await waitScreen('home');
  await click('[data-action="open-transfer"]'); await waitScreen('transfer');
  await importFile('one.json', textOne);
  await waitFor(`document.querySelector('[data-role="conflict-hint"]')`);
  let st = await pageState();
  check('Konflikt erkannt: gleiches Profil gibt es schon', /gleiches Profil gibt es schon/.test(st.summary[0]), st.summary[0]);
  check('Drei Wege: neu / überschreiben / abbrechen', ['import-new', 'import-overwrite', 'import-cancel'].every((a) => st.actions.includes(a)));
  await shot('transfer-conflict');
  const beforeConflict = await dump();
  await click('[data-action="import-cancel"]');
  await sleep(150);
  st = await pageState();
  check('Abbrechen: Meldung, nichts geändert', /abgebrochen/.test(st.message || '') && JSON.stringify((await dump()).profiles) === JSON.stringify(beforeConflict.profiles));

  await importFile('one-b.json', textOne);
  await waitFor(`document.querySelector('[data-role="conflict-hint"]')`);
  await click('[data-action="import-new"]');
  await waitFor(`document.querySelector('[data-role="import-result"]')`);
  const afterNew = await dump();
  const copy = afterNew.profiles.find((p) => p.displayName === 'Anna (importiert)');
  check('Als neues Profil: „Anna (importiert)“ mit gleichem Lernstand, Original unverändert',
    afterNew.profiles.length === 3 && copy && copy.profileId !== original.profiles[0].profileId
    && JSON.stringify(copy.progress) === JSON.stringify(original.profiles[0].progress)
    && JSON.stringify(afterNew.profiles.filter((p) => !copy || p.profileId !== copy.profileId)) === JSON.stringify(original.profiles));

  // Überschreiben: Anna verändern, dann aus der Sicherung zurückholen (mit Bestätigung)
  await evaluate(`(async () => {
    const { openProgressStore } = await import('/src/storage/progress-store.js');
    const store = await openProgressStore();
    const anna = (await store.listProfiles()).find((p) => p.displayName === 'Anna');
    await store.progress(anna.profileId).recordAnswer('NACH-DEM-EXPORT:1', true);
    await store.close();
  })()`);
  await importFile('one-c.json', textOne);
  await waitFor(`document.querySelector('[data-role="conflict-hint"]')`);
  await click('[data-action="import-overwrite"]');
  await waitFor(`document.querySelector('[data-action="import-overwrite-confirm"]')`);
  check('Überschreiben verlangt eine zweite Bestätigung (Fokus auf Hinweis)', await evaluate(`document.activeElement?.dataset?.role === 'overwrite-confirm'`));
  await shot('transfer-overwrite-confirm');
  await click('[data-action="import-overwrite-cancel"]');
  check('„Zurück“ aus der Bestätigung ändert nichts', (await dump()).profiles.find((p) => p.displayName === 'Anna').progress.length === 4);
  await click('[data-action="import-overwrite"]');
  await click('[data-action="import-overwrite-confirm"]');
  await waitFor(`document.querySelector('[data-role="import-result"]')`);
  const afterOverwrite = await dump();
  const annaNow = afterOverwrite.profiles.find((p) => p.displayName === 'Anna');
  check('Überschreiben: Anna wieder exakt auf dem exportierten Stand',
    JSON.stringify(annaNow) === JSON.stringify(original.profiles[0]) && !annaNow.progress.some((r) => r.itemId.startsWith('NACH')));
  check('Überschreiben: Ben und die Kopie unberührt', JSON.stringify(afterOverwrite.profiles.find((p) => p.displayName === 'Ben')) === JSON.stringify(original.profiles[1])
    && afterOverwrite.profiles.length === 3);

  // ---------- 5. Ungültige Dateien ----------
  const state0 = JSON.stringify((await dump()).profiles);
  const tampered = JSON.parse(textOne); tampered.profiles[0].progress[0].correctCount += 50;
  const forgedBox = JSON.parse(textOne); forgedBox.profiles[0].progress[0].box = 99; // Prüfsumme veraltet
  const newer = JSON.parse(textOne); newer.schemaVersion = 99;
  const bad = [
    ['kaputt.json', 'das ist { kein json', /kein lesbares JSON/],
    ['leer.json', '', /leer/],
    ['fremd.json', JSON.stringify({ name: 'irgendein package.json' }), /keine Lernstand-Sicherung/],
    ['manipuliert.json', JSON.stringify(tampered), /Prüfsumme stimmt nicht/],
    ['box99.json', JSON.stringify(forgedBox), /Prüfsumme stimmt nicht/],
    ['neuer.json', JSON.stringify(newer), /neueren Version der App/],
    ['abgeschnitten.json', textOne.slice(0, 400), /kein lesbares JSON/],
    ['riesig.json', ` ${'x'.repeat(11 * 1024 * 1024)}`, /zu groß/],
  ];
  for (const [name, content, pattern] of bad) {
    await importFile(name, content);
    await waitFor(`document.querySelector('[data-role="message"][role="alert"]')`, 6000);
    st = await pageState();
    check(`Ablehnung ${name}: deutsche Fehlermeldung (role=alert), keine Importknöpfe`,
      st.role === 'alert' && pattern.test(st.message || '') && !st.actions.includes('import-go') && !st.actions.includes('import-new'), (st.message || '').slice(0, 110));
    check(`Ablehnung ${name}: Lernstand unverändert`, JSON.stringify((await dump()).profiles) === state0);
  }
  await shot('transfer-error');
  st = await pageState();
  check('Kein „null/undefined“-Text, kein horizontaler Überlauf', !st.stray && st.overflowX <= 0, `overflowX=${st.overflowX}`);

  // ---------- 6. Zurück ----------
  await click('[data-action="back"]');
  check('Zurück → Startseite', await waitScreen('home'));
  check('Keine JS-Fehler auf der Seite', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} Prüfungen bestanden`);
  exitCode = failed.length ? 1 : 0;
} catch (error) {
  console.error('Abbruch:', error);
} finally {
  try { ws?.close(); } catch { /* egal */ }
  proc.kill();
  await vite.close();
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
}
process.exit(exitCode);
