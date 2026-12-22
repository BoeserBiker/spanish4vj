#!/usr/bin/env node
/**
 * Prüft den Fortschrittsspeicher in echtem (headless) Chrome per CDP – mit echter
 * IndexedDB und echtem Seiten-Reload (nicht nur fake-indexeddb wie in den Unit-Tests).
 *
 * Ablauf: Vite-Dev-Server starten → Seite laden → zwei Profile anlegen, Antworten +
 * Sitzung schreiben → Page.reload → neu importieren und alles wieder lesen → Profil
 * löschen → Reload → Löschung bestätigt.
 *
 * Aufruf (in web/):  node scripts/check-storage.mjs      (CHROME_PATH überschreibt den Chrome-Pfad)
 * Exit-Code 0 = alle Prüfungen bestanden.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const cdpPort = 9300 + Math.floor(Math.random() * 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}${detail ? `  – ${detail}` : ''}`);
}

const vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
await vite.listen();
const origin = vite.resolvedUrls.local[0].replace(/\/$/, '');

const profileDir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-storage-'));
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
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    id += 1; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'JS-Fehler');
    return r.result?.result?.value;
  };
  const waitFor = async (expression, ms = 10000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await evaluate(expression)) return true; } catch { /* Navigation läuft */ }
      await sleep(200);
    }
    return false;
  };
  const IMPORT = `const { openProgressStore } = await import('/src/storage/progress-store.js');`;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${origin}/` });
  check('Seite geladen', await waitFor('document.readyState === "complete" && !!document.querySelector("h1")'));

  // 1) Schreiben
  const written = await evaluate(`(async () => {
    ${IMPORT}
    const store = await openProgressStore();
    const a = await store.createProfile({ displayName: 'Profil A', color: 'terracotta' });
    const b = await store.createProfile({ displayName: 'Profil B', color: 'azulejo' });
    const pa = store.progress(a.profileId), pb = store.progress(b.profileId);
    await pa.recordAnswer('A1-L01:mc:0', true);
    await pa.recordAnswer('A1-L01:mc:0', true);
    await pb.recordAnswer('A1-L01:mc:0', false);
    const s = pb.startSession('flashcards');
    await s.recordResult('A1-L01:card:0', true);
    await s.recordResult('A1-L01:card:1', false);
    await s.finish();
    await store.switchProfile(b.profileId);
    await store.close();
    return { a: a.profileId, b: b.profileId, dbs: (await indexedDB.databases()).map((d) => d.name).sort() };
  })()`);
  check('Zwei Profile angelegt, je eigene IndexedDB', written.dbs.length === 3
    && written.dbs.includes(`s4vj-p-${written.a}`) && written.dbs.includes(`s4vj-p-${written.b}`), written.dbs.join(', '));

  // 2) Echter Reload
  await send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('document.readyState === "complete" && !!document.querySelector("h1")');
  const after = await evaluate(`(async () => {
    ${IMPORT}
    const store = await openProgressStore();
    const profiles = await store.listProfiles();
    const active = await store.getActiveProfileId();
    const out = { names: profiles.map((p) => p.displayName), active };
    for (const p of profiles) {
      const h = store.progress(p.profileId);
      out[p.displayName] = { progress: await h.listProgress(), sessions: await h.listSessions(), summary: await h.getSummary() };
    }
    await store.close();
    return out;
  })()`);
  const A = after['Profil A']; const B = after['Profil B'];
  check('Nach Reload: beide Profile vorhanden', JSON.stringify(after.names) === JSON.stringify(['Profil A', 'Profil B']), after.names.join(', '));
  check('Nach Reload: aktives Profil = B', after.active === written.b);
  check('Nach Reload: A hat genau 1 Item, 2× richtig, Box 3',
    A.progress.length === 1 && A.progress[0].correctCount === 2 && A.progress[0].wrongCount === 0 && A.progress[0].box === 3);
  check('Nach Reload: B hat eigenen Stand (mc 1× falsch + 2 Karten)',
    B.progress.length === 3 && B.progress.find((r) => r.itemId === 'A1-L01:mc:0').wrongCount === 1
      && B.progress.find((r) => r.itemId === 'A1-L01:mc:0').correctCount === 0);
  check('Nach Reload: Sitzung nur bei B (answered 2, richtig 1)',
    A.sessions.length === 0 && B.sessions.length === 1 && B.sessions[0].answered === 2 && B.sessions[0].correct === 1);
  check('Nach Reload: schemaVersion an Datensätzen', [...A.progress, ...B.progress, ...B.sessions].every((r) => r.schemaVersion === 1));
  check('Nach Reload: Zusammenfassung A/B getrennt', A.summary.correctTotal === 2 && B.summary.correctTotal === 1 && B.summary.wrongTotal === 2,
    `A ${A.summary.correctTotal}/${A.summary.wrongTotal}, B ${B.summary.correctTotal}/${B.summary.wrongTotal}`);

  // 3) Löschen + Reload
  await evaluate(`(async () => {
    ${IMPORT}
    const store = await openProgressStore();
    await store.deleteProfile('${written.a}');
    await store.close();
  })()`);
  await send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('document.readyState === "complete" && !!document.querySelector("h1")');
  const afterDelete = await evaluate(`(async () => {
    ${IMPORT}
    const store = await openProgressStore();
    const names = (await store.listProfiles()).map((p) => p.displayName);
    const b = await store.progress('${written.b}').listProgress();
    await store.close();
    return { names, bCount: b.length, dbs: (await indexedDB.databases()).map((d) => d.name).sort() };
  })()`);
  check('Löschen: nur B bleibt (auch nach Reload)', JSON.stringify(afterDelete.names) === '["Profil B"]', afterDelete.names.join(', '));
  check('Löschen: DB von A entfernt, DB von B intakt', !afterDelete.dbs.includes(`s4vj-p-${written.a}`) && afterDelete.bCount === 3, afterDelete.dbs.join(', '));
} catch (error) {
  check('Unerwarteter Fehler', false, error.stack);
} finally {
  ws?.close();
  proc.kill();
  await vite.close();
  await sleep(300);
  await rm(profileDir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} Prüfungen bestanden`);
process.exit(failed ? 1 : 0);
