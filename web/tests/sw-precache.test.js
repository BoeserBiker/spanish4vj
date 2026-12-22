import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrecacheable, buildSwConfig } from '../build/sw-precache.js';

test('isPrecacheable: App-Shell-Dateien ja, Daten/Sourcemaps/SW selbst nein', () => {
  for (const p of ['index.html', 'assets/index-AbC123.js', 'assets/index-x.css', 'manifest.webmanifest',
    'icons/icon-192.png', 'icons/favicon.svg', 'assets/argon2-xyz.wasm']) {
    assert.equal(isPrecacheable(p), true, p);
  }
  for (const p of ['data/manifest.json', 'data/c01.s4vj', 'data/.gitkeep', 'assets/index.js.map',
    'sw.js', '.DS_Store', 'icons/.DS_Store']) {
    assert.equal(isPrecacheable(p), false, p);
  }
});

test('buildSwConfig: sortierte relative Liste, Version aus Build-ID + Inhalts-Hash', () => {
  const files = [
    { path: 'index.html', content: Buffer.from('<html>') },
    { path: 'assets/a.js', content: Buffer.from('a') },
    { path: 'data/c01.s4vj', content: Buffer.from('x') },
  ];
  const cfg = buildSwConfig(files, 'abc1234');
  assert.deepEqual(cfg.precache, ['assets/a.js', 'index.html']);
  assert.equal(cfg.buildId, 'abc1234');
  assert.match(cfg.version, /^abc1234-[0-9a-f]{12}$/);
});

test('buildSwConfig: Version ändert sich mit jedem Inhalt, ist sonst deterministisch', () => {
  const a = [{ path: 'index.html', content: Buffer.from('1') }, { path: 'x.js', content: Buffer.from('2') }];
  const b = [{ path: 'x.js', content: Buffer.from('2') }, { path: 'index.html', content: Buffer.from('1') }];
  const c = [{ path: 'index.html', content: Buffer.from('1') }, { path: 'x.js', content: Buffer.from('3') }];
  assert.equal(buildSwConfig(a, 'dev').version, buildSwConfig(b, 'dev').version);
  assert.notEqual(buildSwConfig(a, 'dev').version, buildSwConfig(c, 'dev').version);
  // Daten-Dateien beeinflussen die App-Shell-Version nicht.
  const d = [...a, { path: 'data/manifest.json', content: Buffer.from('{}') }];
  assert.equal(buildSwConfig(a, 'dev').version, buildSwConfig(d, 'dev').version);
});

test('buildSwConfig: Build-ID wird für Cache-Namen bereinigt', () => {
  const cfg = buildSwConfig([{ path: 'index.html', content: Buffer.from('') }], 'feat/x y');
  assert.match(cfg.version, /^feat-x-y-[0-9a-f]{12}$/);
});

test('buildSwConfig: ohne index.html ist der Build ungültig', () => {
  assert.throws(() => buildSwConfig([{ path: 'a.js', content: Buffer.from('') }], 'dev'), /index\.html/);
});
