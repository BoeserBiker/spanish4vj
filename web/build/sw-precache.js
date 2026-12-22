/**
 * Build-seitige Logik für den Service-Worker-Precache (läuft nur in Node, nicht im Browser).
 *
 * Precache = App-Shell: alles aus web/dist AUSSER
 *  - data/**    verschlüsselte Pakete + manifest.json; laut Konzept §4.3/§7.1 network-only
 *               (Container landen in IndexedDB, manifest.json darf nie gecacht werden)
 *  - *.map      Sourcemaps (Commit-Schutz P8, werden ohnehin nicht gebaut)
 *  - sw.js      der Service Worker selbst (Browser verwaltet ihn eigenständig)
 *  - Dotfiles   (.DS_Store, .gitkeep …)
 */
import { createHash } from 'node:crypto';

/** @param {string} relPath  Pfad relativ zu dist, mit '/' getrennt */
export function isPrecacheable(relPath) {
  const p = relPath.replace(/\\/g, '/');
  if (p.startsWith('data/')) return false;
  if (p.endsWith('.map')) return false;
  if (p === 'sw.js') return false;
  if (p.split('/').some((seg) => seg.startsWith('.'))) return false;
  return true;
}

/**
 * @param {{path: string, content: Uint8Array}[]} files  alle Dateien aus dist
 * @param {string} buildId  appBuildId (Commit-Hash im CI, sonst 'dev')
 * @returns {{version: string, buildId: string, precache: string[]}}
 */
export function buildSwConfig(files, buildId) {
  const shell = files
    .map((f) => ({ ...f, path: f.path.replace(/\\/g, '/') }))
    .filter((f) => isPrecacheable(f.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (!shell.some((f) => f.path === 'index.html')) {
    throw new Error('Service-Worker-Precache: index.html fehlt in der Build-Ausgabe');
  }
  const hash = createHash('sha256');
  for (const f of shell) {
    hash.update(f.path).update('\0').update(f.content).update('\0');
  }
  const safeId = String(buildId || 'dev').replace(/[^A-Za-z0-9._-]+/g, '-');
  return {
    version: `${safeId}-${hash.digest('hex').slice(0, 12)}`,
    buildId: String(buildId || 'dev'),
    precache: shell.map((f) => f.path),
  };
}
