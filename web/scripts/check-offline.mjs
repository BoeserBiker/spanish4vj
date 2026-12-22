#!/usr/bin/env node
/**
 * End-to-End-Prüfung des Offline-Betriebs in echtem (headless) Chrome per CDP.
 *
 * Ablauf:
 *  1. Eingebauter Static-Server liefert <dist> unter <base> aus (wie GitHub Pages).
 *  2. Erster Besuch → Service Worker installiert, steuert die Seite, Precache gefüllt.
 *  3. Server STOPPEN + DevTools-Offline-Emulation → Reload, Deep-Link und start_url laden
 *     trotzdem die App-Shell (h1 sichtbar, JS/CSS aus dem Cache).
 *  4. Cache Storage prüfen: nur 's4vj-shell-<version>', keine data/-Einträge.
 *  5. Optional (--dist2): Server mit neuem Build wieder starten → Update gefunden →
 *     Banner „Neue Version …“ → Klick → neue Version steuert, alter Cache gelöscht.
 *
 * Aufruf (in web/):
 *   S4VJ_BASE=/spanish4vj/ S4VJ_BUILD_ID=v1 npx vite build --outDir dist-e2e-v1
 *   S4VJ_BASE=/spanish4vj/ S4VJ_BUILD_ID=v2 npx vite build --outDir dist-e2e-v2
 *   node scripts/check-offline.mjs --dist dist-e2e-v1 --dist2 dist-e2e-v2 --base /spanish4vj/
 * Ohne --dist2 entfällt der Update-Test. CHROME_PATH überschreibt den Chrome-Pfad.
 * Exit-Code 0 = alle Prüfungen bestanden.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
  return acc;
}, []));
const dist1 = path.resolve(args.dist || 'dist');
const dist2 = args.dist2 ? path.resolve(args.dist2) : null;
const base = args.base || '/spanish4vj/';
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const httpPort = 8400 + Math.floor(Math.random() * 400);
const cdpPort = 9300 + Math.floor(Math.random() * 500);
const origin = `http://127.0.0.1:${httpPort}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml',
};

/** Minimaler Pages-ähnlicher Server: <base>pfad → <dir>/pfad, Ordner → index.html, sonst 404. */
function startServer(dir) {
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, origin);
    if (!pathname.startsWith(base)) { res.writeHead(404).end('not found'); return; }
    let file = path.join(dir, decodeURIComponent(pathname.slice(base.length)));
    if (!file.startsWith(dir)) { res.writeHead(403).end(); return; }
    try {
      if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/html' }).end('<h1>404</h1>');
    }
  });
  return new Promise((r) => server.listen(httpPort, '127.0.0.1', () => r(server)));
}
const stopServer = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()); });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}${detail ? `  – ${detail}` : ''}`);
}

const profileDir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-offline-'));
const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

let server = await startServer(dist1);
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
  const navigate = async (url) => {
    await send('Page.navigate', { url });
    await sleep(800);
  };
  const shellLoaded = () => waitFor('!!document.querySelector("h1") && getComputedStyle(document.body).fontFamily !== ""', 8000);
  const cacheInfo = () => evaluate(`(async () => {
    const names = await caches.keys();
    const out = {};
    for (const n of names) out[n] = (await (await caches.open(n)).keys()).map((r) => new URL(r.url).pathname);
    return out;
  })()`);
  const swVersion = () => evaluate(`new Promise((resolve) => {
    const c = navigator.serviceWorker.controller; if (!c) return resolve(null);
    navigator.serviceWorker.addEventListener('message', (e) => resolve(e.data.version), { once: true });
    c.postMessage({ type: 'GET_VERSION' });
    setTimeout(() => resolve('timeout'), 3000);
  })`);

  await send('Page.enable');
  await send('Network.enable');
  await send('Runtime.enable');

  // 1) Erster Besuch (online)
  await navigate(`${origin}${base}`);
  check('Erster Besuch: App-Shell geladen', await shellLoaded());
  const controlled = await waitFor('navigator.serviceWorker.controller !== null', 15000);
  check('Service Worker steuert die Seite (clients.claim)', controlled);
  const scope = await evaluate('navigator.serviceWorker.getRegistration().then((r) => r && r.scope)');
  check('SW-Scope = GitHub-Pages-Unterpfad', scope === `${origin}${base}`, scope);
  const v1 = await swVersion();
  const caches1 = await cacheInfo();
  const names1 = Object.keys(caches1);
  check('Genau ein versionierter Shell-Cache', names1.length === 1 && names1[0] === `s4vj-shell-${v1}`, names1.join(', '));
  const entries1 = caches1[names1[0]] || [];
  check('Precache enthält index.html, JS, CSS, Manifest, Icons',
    ['index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'].every((p) => entries1.includes(`${base}${p}`))
      && entries1.some((p) => p.endsWith('.js')) && entries1.some((p) => p.endsWith('.css')),
    `${entries1.length} Einträge`);
  check('Kein data/-Eintrag im Cache (keine Inhalte/Klartext)', !entries1.some((p) => p.startsWith(`${base}data/`)));
  const install = (await send('Page.getInstallabilityErrors')).result?.installabilityErrors || [];
  check('Chrome: keine Installierbarkeitsfehler', install.length === 0, JSON.stringify(install));

  // 2) Offline: Server weg + DevTools-Offline-Emulation
  await stopServer(server);
  server = null;
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await send('Page.reload', { ignoreCache: true });
  await sleep(800);
  check('Offline: Reload lädt die App', await shellLoaded());
  await navigate(`${origin}${base}lektion/3?source=test`);
  check('Offline: Deep-Link fällt auf App-Shell zurück', await shellLoaded());
  await navigate(`${origin}${base}index.html`);
  check('Offline: index.html direkt', await shellLoaded());
  const cssOk = await evaluate('[...document.styleSheets].some((s) => { try { return s.cssRules.length > 0; } catch { return false; } })');
  check('Offline: CSS aus dem Cache angewendet', cssOk);
  const dataBlocked = await evaluate(`fetch('${base}data/manifest.json').then(() => 'online?!', () => 'network-error')`);
  check('Offline: data/ wird nicht aus dem Cache bedient (network-only)', dataBlocked === 'network-error', dataBlocked);
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  // 3) Update-Flow
  if (dist2) {
    server = await startServer(dist2);
    await navigate(`${origin}${base}`);
    await shellLoaded();
    await evaluate('navigator.serviceWorker.getRegistration().then((r) => r.update())');
    const banner = await waitFor('!!document.getElementById("s4vj-update")', 15000);
    check('Update: Hinweis „Neue Version“ erscheint', banner);
    const stillOld = await swVersion();
    check('Update: alte Version bleibt bis zur Bestätigung aktiv', stillOld === v1, stillOld);
    await evaluate('document.querySelector("#s4vj-update button").click()');
    await sleep(1500);
    await shellLoaded();
    await waitFor('navigator.serviceWorker.controller !== null', 10000);
    const v2 = await swVersion();
    check('Update: neue Version steuert nach Klick (Reload)', v2 && v2 !== v1 && v2 !== 'timeout', `${v1} → ${v2}`);
    check('Update: Banner nach Reload weg', !(await evaluate('!!document.getElementById("s4vj-update")')));
    const names2 = Object.keys(await cacheInfo());
    check('Update: alter Cache aufgeräumt', names2.length === 1 && names2[0] === `s4vj-shell-${v2}`, names2.join(', '));
  }
} catch (error) {
  check('Unerwarteter Fehler', false, error.stack);
} finally {
  ws?.close();
  if (server) await stopServer(server);
  proc.kill();
  await sleep(300);
  await rm(profileDir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} Prüfungen bestanden`);
process.exit(failed ? 1 : 0);
