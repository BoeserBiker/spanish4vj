import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { loadServiceWorker } from './helpers/sw-harness.js';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function buildInto(base, buildId, publicDir = path.join(web, 'public')) {
  const outDir = await mkdtemp(path.join(process.env.TMPDIR || '/tmp', 's4vj-swbuild-'));
  const prev = process.env.S4VJ_BUILD_ID;
  process.env.S4VJ_BUILD_ID = buildId;
  try {
    await build({ root: web, base, publicDir, logLevel: 'silent', build: { outDir, emptyOutDir: true } });
  } finally {
    if (prev === undefined) delete process.env.S4VJ_BUILD_ID; else process.env.S4VJ_BUILD_ID = prev;
  }
  return outDir;
}

function parseConfig(sw) {
  const m = sw.match(/^self\.__S4VJ_SW_CONFIG__ = (\{.*\});$/m);
  assert.ok(m, 'Konfigurationszeile fehlt');
  return JSON.parse(m[1]);
}

test('vite build erzeugt dist/sw.js mit vollständigem App-Shell-Precache (Sub-Path)', async () => {
  const outDir = await buildInto('/spanish4vj/', 'testbuild1');
  try {
    const sw = await readFile(path.join(outDir, 'sw.js'), 'utf8');
    const cfg = parseConfig(sw);
    assert.equal(cfg.buildId, 'testbuild1');
    assert.match(cfg.version, /^testbuild1-[0-9a-f]{12}$/);

    const assets = await readdir(path.join(outDir, 'assets'));
    const expected = ['index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
      'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
      'icons/favicon.svg', ...assets.map((a) => `assets/${a}`)];
    assert.deepEqual([...cfg.precache].sort(), expected.sort());
    assert.ok(cfg.precache.some((p) => p.endsWith('.js')) && cfg.precache.some((p) => p.endsWith('.css')));
    assert.ok(cfg.precache.every((p) => !p.startsWith('/') && !p.startsWith('data/')), 'nur relative Pfade, kein data/');

    // index.html registriert keinen absoluten Root-Pfad, sondern nutzt die Basis
    const html = await readFile(path.join(outDir, 'index.html'), 'utf8');
    assert.match(html, /\/spanish4vj\/assets\//);

    // Die erzeugte Datei ist im SW-Kontext lauffähig.
    const loaded = loadServiceWorker({ scope: 'https://u.github.io/spanish4vj/', config: cfg });
    await loaded.install();
    assert.equal((await (await loaded.caches.open(`s4vj-shell-${cfg.version}`)).keys()).length, cfg.precache.length);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('Datendateien in public/data landen nicht im Precache', async () => {
  // Kopie von public/ in ein Temp-Verzeichnis, damit parallel laufende Tests (Guard) nichts sehen.
  const pub = await mkdtemp(path.join(process.env.TMPDIR || '/tmp', 's4vj-swpub-'));
  let outDir;
  try {
    await cp(path.join(web, 'public'), pub, { recursive: true });
    await writeFile(path.join(pub, 'data/zz-sw-test-probe.s4vj'), 'S4VJ-dummy');
    outDir = await buildInto('/', 'dev', pub);
    const cfg = parseConfig(await readFile(path.join(outDir, 'sw.js'), 'utf8'));
    assert.ok(cfg.precache.includes('manifest.webmanifest'));
    assert.ok(!cfg.precache.some((p) => p.startsWith('data/')));
    await readFile(path.join(outDir, 'data/zz-sw-test-probe.s4vj')); // wird trotzdem ausgeliefert
  } finally {
    await rm(pub, { recursive: true, force: true });
    if (outDir) await rm(outDir, { recursive: true, force: true });
  }
});

test('neue Build-ID → neue SW-Version (Update wird vom Browser erkannt)', async () => {
  const a = await buildInto('/', 'aaa');
  const b = await buildInto('/', 'bbb');
  try {
    const va = parseConfig(await readFile(path.join(a, 'sw.js'), 'utf8')).version;
    const vb = parseConfig(await readFile(path.join(b, 'sw.js'), 'utf8')).version;
    assert.notEqual(va, vb);
  } finally {
    await rm(a, { recursive: true, force: true });
    await rm(b, { recursive: true, force: true });
  }
});
