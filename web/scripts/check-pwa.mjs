#!/usr/bin/env node
/**
 * Prüft per Chrome DevTools Protocol, ob Chrome das Web-App-Manifest erkennt
 * (Page.getAppManifest) und welche Installierbarkeitsfehler gemeldet werden
 * (Page.getInstallabilityErrors) – dieselben Daten wie DevTools › Application › Manifest.
 *
 * Aufruf:  node scripts/check-pwa.mjs [URL]   (Standard: http://127.0.0.1:5173/)
 * Voraussetzung: Google Chrome installiert, Dev- oder Preview-Server läuft.
 * Umgebungsvariable CHROME_PATH überschreibt den Chrome-Pfad.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const url = process.argv[2] || 'http://127.0.0.1:5173/';
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9300 + Math.floor(Math.random() * 500);
const profileDir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-chrome-'));

const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let exitCode = 1;
try {
  let targets;
  for (let i = 0; i < 50 && !targets; i += 1) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await sleep(200); }
  }
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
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

  await send('Page.enable');
  await send('Page.navigate', { url });
  await sleep(3000);

  const manifest = (await send('Page.getAppManifest')).result;
  const install = (await send('Page.getInstallabilityErrors')).result;
  const title = (await send('Runtime.evaluate', { expression: 'document.querySelector("h1")?.textContent' })).result;
  console.log('Seite h1:          ', title?.result?.value);
  console.log('Manifest-URL:      ', manifest.url || '(keins gefunden)');
  console.log('Manifest-Fehler:   ', JSON.stringify(manifest.errors || []));
  console.log('Scope (Chrome):    ', manifest.parsed?.scope);
  if (manifest.data) {
    const raw = JSON.parse(manifest.data);
    console.log('Manifest-Inhalt:   ', JSON.stringify({
      name: raw.name, short_name: raw.short_name, display: raw.display, start_url: raw.start_url,
      icons: raw.icons.map((i) => `${i.sizes}/${i.purpose}`),
    }));
  }
  console.log('Installierbarkeit: ', JSON.stringify(install.installabilityErrors || []));
  ws.close();

  const ok = manifest.url && (manifest.errors || []).filter((e) => e.critical).length === 0;
  exitCode = ok ? 0 : 1;
} finally {
  proc.kill();
  await sleep(300);
  await rm(profileDir, { recursive: true, force: true });
}
process.exit(exitCode);
