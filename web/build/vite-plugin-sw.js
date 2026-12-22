/**
 * Vite-Plugin: erzeugt nach dem Build dist/sw.js.
 *
 * sw.js = Konfigurationszeile (Version + Precache-Liste aus der tatsächlichen Build-Ausgabe)
 *       + src/sw/service-worker.js unverändert.
 * Läuft in closeBundle, also nachdem Vite auch public/ (Icons, Manifest) kopiert hat.
 * Nur für `vite build`; im Dev-Server wird kein Service Worker registriert.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSwConfig } from './sw-precache.js';

const SW_SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/sw/service-worker.js');

async function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await listFiles(abs, rel));
    else if (entry.isFile()) out.push({ path: rel, content: await readFile(abs) });
  }
  return out;
}

/** @param {{ buildId?: () => string }} [opts] */
export function serviceWorkerPlugin(opts = {}) {
  let outDir;
  return {
    name: 's4vj-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const buildId = (opts.buildId ? opts.buildId() : process.env.S4VJ_BUILD_ID) || 'dev';
      const cfg = buildSwConfig(await listFiles(outDir), buildId);
      const source = await readFile(SW_SOURCE, 'utf8');
      await writeFile(
        path.join(outDir, 'sw.js'),
        `self.__S4VJ_SW_CONFIG__ = ${JSON.stringify(cfg)};\n${source}`,
      );
    },
  };
}
