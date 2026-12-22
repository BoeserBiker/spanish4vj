import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServiceWorker, swSource } from './helpers/sw-harness.js';

const SCOPE = 'https://user.github.io/spanish4vj/';
const CONFIG = {
  version: 'abc1234-0123456789ab',
  buildId: 'abc1234',
  precache: ['assets/index-AbC.css', 'assets/index-AbC.js', 'icons/icon-192.png', 'index.html', 'manifest.webmanifest'],
};
const CACHE = 's4vj-shell-abc1234-0123456789ab';

async function installed(opts = {}) {
  const sw = loadServiceWorker({ scope: SCOPE, config: CONFIG, ...opts });
  await sw.install();
  await sw.activate();
  sw.state.fetchLog.length = 0;
  return sw;
}

test('install: legt die App-Shell unter dem Sub-Path im versionierten Cache ab', async () => {
  const sw = loadServiceWorker({ scope: SCOPE, config: CONFIG });
  await sw.install();
  assert.deepEqual(await sw.caches.keys(), [CACHE]);
  const cache = await sw.caches.open(CACHE);
  const urls = (await cache.keys()).map((r) => r.url).sort();
  assert.deepEqual(urls, CONFIG.precache.map((p) => SCOPE + p).sort());
  assert.equal(sw.state.skipWaiting, 0, 'kein automatisches skipWaiting (Update erst nach Nutzer-Bestätigung)');
});

test('install: schlägt fehl, wenn eine Shell-Datei nicht geladen werden kann', async () => {
  const sw = loadServiceWorker({
    scope: SCOPE, config: CONFIG,
    network: async (req) => new Response('x', { status: req.url.endsWith('.js') ? 404 : 200 }),
  });
  await assert.rejects(sw.install());
});

test('install: lädt am HTTP-Cache vorbei (cache: reload)', async () => {
  const seen = [];
  const sw = loadServiceWorker({
    scope: SCOPE, config: CONFIG,
    network: async (req) => { seen.push(req.cache); return new Response('ok'); },
  });
  await sw.install();
  assert.ok(seen.length === CONFIG.precache.length && seen.every((c) => c === 'reload'), String(seen));
});

test('activate: löscht alte eigene Caches, lässt fremde Caches stehen, übernimmt Clients', async () => {
  const sw = loadServiceWorker({ scope: SCOPE, config: CONFIG });
  await sw.caches.open('s4vj-shell-old-111111111111');
  await sw.caches.open('s4vj-shell-dev-222222222222');
  await sw.caches.open('fremder-cache');
  await sw.install();
  await sw.activate();
  assert.deepEqual((await sw.caches.keys()).sort(), [CACHE, 'fremder-cache'].sort());
  assert.equal(sw.state.claimed, 1);
});

test('offline: Navigation (auch Deep-Link und Start-URL) liefert die gecachte App-Shell', async () => {
  const sw = await installed();
  sw.state.online = false;
  for (const url of [SCOPE, `${SCOPE}index.html`, `${SCOPE}lektion/3?x=1`, `${SCOPE}?source=pwa`]) {
    const { responded, response } = await sw.fetch(url, { mode: 'navigate', destination: 'document' });
    assert.ok(responded, url);
    assert.equal(await response.text(), `net:${SCOPE}index.html`, url);
  }
  assert.deepEqual(sw.state.fetchLog, [], 'kein Netzzugriff');
});

test('cache-first: statische Assets kommen ohne Netz aus dem Precache', async () => {
  const sw = await installed();
  sw.state.online = false;
  const { responded, response } = await sw.fetch(`${SCOPE}assets/index-AbC.js`);
  assert.ok(responded);
  assert.equal(await response.text(), `net:${SCOPE}assets/index-AbC.js`);
  assert.deepEqual(sw.state.fetchLog, []);
});

test('cache-first: nicht vorgecachte Datei geht ans Netz und wird NICHT gecacht', async () => {
  const sw = await installed();
  const url = `${SCOPE}assets/unbekannt.js`;
  const { responded } = await sw.fetch(url);
  assert.equal(responded, false, 'Browser lädt selbst aus dem Netz');
  const cache = await sw.caches.open(CACHE);
  assert.equal(await cache.match(url), undefined);
  assert.deepEqual(await sw.caches.keys(), [CACHE], 'kein Laufzeit-Cache angelegt');
});

test('data/: weder abgefangen noch gecacht (manifest.json network-only, Container -> IndexedDB)', async () => {
  const sw = await installed();
  for (const url of [`${SCOPE}data/manifest.json`, `${SCOPE}data/c01.s4vj`, `${SCOPE}data/c01.s4vj?cb=1`]) {
    const { responded } = await sw.fetch(url);
    assert.equal(responded, false, url);
  }
  const nav = await sw.fetch(`${SCOPE}data/manifest.json`, { mode: 'navigate' });
  assert.equal(nav.responded, false, 'auch als Navigation nicht');
});

test('ignoriert Nicht-GET, fremde Origins, Pfade außerhalb des Scopes und sw.js', async () => {
  const sw = await installed();
  const cases = [
    [`${SCOPE}index.html`, { method: 'POST' }],
    ['https://fonts.example.com/x.woff2', {}],
    ['https://user.github.io/anderes-repo/index.html', { mode: 'navigate' }],
    ['https://user.github.io/spanish4vjX/index.html', { mode: 'navigate' }],
    [`${SCOPE}sw.js`, {}],
  ];
  for (const [url, o] of cases) {
    assert.equal((await sw.fetch(url, o)).responded, false, url);
  }
});

test('Navigation ohne Shell im Cache: Netz, offline eine verständliche 503-Seite', async () => {
  const sw = loadServiceWorker({ scope: SCOPE, config: CONFIG }); // nie installiert
  const online = await sw.fetch(`${SCOPE}`, { mode: 'navigate' });
  assert.equal(await online.response.text(), `net:${SCOPE}`);
  sw.state.online = false;
  const offline = await sw.fetch(`${SCOPE}`, { mode: 'navigate' });
  assert.equal(offline.response.status, 503);
  assert.match(offline.response.headers.get('content-type'), /text\/html/);
  assert.match(await offline.response.text(), /offline/i);
});

test('Navigation auf eine vorgecachte Nicht-HTML-Datei liefert die Datei, nicht die Shell', async () => {
  const sw = await installed();
  sw.state.online = false;
  const { response } = await sw.fetch(`${SCOPE}manifest.webmanifest`, { mode: 'navigate' });
  assert.equal(await response.text(), `net:${SCOPE}manifest.webmanifest`);
});

test('Nachricht SKIP_WAITING aktiviert die wartende Version; GET_VERSION antwortet', async () => {
  const sw = await installed();
  await sw.message({ type: 'unbekannt' });
  assert.equal(sw.state.skipWaiting, 0);
  await sw.message({ type: 'SKIP_WAITING' });
  assert.equal(sw.state.skipWaiting, 1);
  const replies = [];
  await sw.message({ type: 'GET_VERSION' }, { postMessage: (m) => replies.push(m) });
  assert.deepEqual(JSON.parse(JSON.stringify(replies)), [{ type: 'VERSION', version: CONFIG.version, buildId: CONFIG.buildId }]);
});

test('Root-Deployment (Scope /) funktioniert ebenfalls', async () => {
  const sw = loadServiceWorker({ scope: 'http://127.0.0.1:4173/', config: CONFIG });
  await sw.install();
  await sw.activate();
  sw.state.online = false;
  const { response } = await sw.fetch('http://127.0.0.1:4173/irgendwo', { mode: 'navigate' });
  assert.equal(await response.text(), 'net:http://127.0.0.1:4173/index.html');
});

test('SW-Quelltext enthält keine Laufzeit-Cache-Schreibzugriffe außer im Precache-Install', () => {
  // Schutz vor späteren "Optimierungen", die beliebige Antworten (z. B. entschlüsselte Inhalte) cachen.
  assert.doesNotMatch(swSource, /\.put\(/, 'cache.put ist nicht erlaubt – nur addAll im install');
  assert.equal((swSource.match(/\.addAll\(/g) || []).length, 1);
});
