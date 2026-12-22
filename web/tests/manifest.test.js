import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(path.join(web, 'public/manifest.webmanifest'), 'utf8'));

test('Manifest enthält Pflichtfelder für Installierbarkeit', () => {
  for (const key of ['name', 'short_name', 'start_url', 'display', 'theme_color', 'background_color', 'icons']) {
    assert.ok(manifest[key], `${key} fehlt`);
  }
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#FAF5EC');
  assert.equal(manifest.background_color, '#FAF5EC');
});

test('Icons 192/512 (any + maskable) existieren mit passender PNG-Größe', async () => {
  const needed = [['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable']];
  for (const [sizes, purpose] of needed) {
    const icon = manifest.icons.find((i) => i.sizes === sizes && i.purpose === purpose && i.type === 'image/png');
    assert.ok(icon, `Icon ${sizes} ${purpose} fehlt`);
    const buf = await readFile(path.join(web, 'public', icon.src));
    assert.equal(buf.subarray(1, 4).toString('latin1'), 'PNG');
    const [w, h] = sizes.split('x').map(Number);
    assert.equal(buf.readUInt32BE(16), w, `${icon.src} Breite`);
    assert.equal(buf.readUInt32BE(20), h, `${icon.src} Höhe`);
  }
  await stat(path.join(web, 'public/icons/apple-touch-icon.png'));
  await stat(path.join(web, 'public/icons/favicon.svg'));
});

test('index.html bindet Manifest, theme-color und viewport-fit ein', async () => {
  const html = await readFile(path.join(web, 'index.html'), 'utf8');
  assert.match(html, /<link rel="manifest" href="%BASE_URL%manifest\.webmanifest"/);
  assert.match(html, /<meta name="theme-color" content="#FAF5EC"/);
  assert.match(html, /viewport-fit=cover/);
});
