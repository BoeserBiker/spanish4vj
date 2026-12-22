/**
 * Export/Import des Lernstands (Sicherung als JSON-Datei) – ohne DOM, nur gegen den Fortschrittsspeicher.
 *
 *   const { text, fileName } = await createExport(store, { profileId });        // ein Profil
 *   const { text, fileName } = await createExport(store, { all: true });        // alle Profile
 *
 *   const bundle = await parseBundleText(text);                                   // prüft ALLES, schreibt nichts
 *   const plan   = await planImport(store, bundle);                               // wer kollidiert mit wem?
 *   const result = await applyImport(store, bundle, { onConflict: 'new' });       // 'overwrite' | 'new' | 'abort'
 *   // oder in einem Schritt: await importFromText(store, text, { onConflict })
 *
 * Konfliktstrategie (nur für Profile, die es auf diesem Gerät schon gibt – gleiche Profil-ID ODER gleicher
 * Name ohne Groß-/Kleinschreibung; Profile ohne Konflikt werden immer als neue Profile angelegt):
 *   - 'overwrite'  Der Lernstand (Fortschritt + Sitzungen) des vorhandenen Profils wird durch den der Datei ersetzt.
 *                  Name, Farbe und ID des vorhandenen Profils bleiben.
 *   - 'new'        Das Profil wird zusätzlich angelegt. Ist der Name belegt, wird „Name (importiert)“,
 *                  „Name (importiert 2)“ … verwendet; bei belegter Profil-ID bekommt es eine neue ID.
 *   - 'abort'      Gibt es mindestens einen Konflikt, wird NICHTS geändert.
 *
 * Sicherheit der Daten: Geprüft wird vollständig vor dem ersten Schreiben (format.js). Geschrieben wird je Profil in
 * EINER IndexedDB-Transaktion (`replaceAll`). Bei einem Fehler mitten im Import werden bereits angelegte Profile
 * wieder gelöscht und bereits überschriebene Profile aus einer vorher gelesenen Sicherung wiederhergestellt.
 * Nicht exportiert werden gerätebezogene Werte (aktives Profil, lastUsedAt, sortOrder) und – bis die
 * Krypto-Schicht existiert – nichts Verschlüsseltes: die Datei enthält den Lernstand im KLARTEXT.
 */
import { TransferError } from '../core/errors.js';
import { MAX_DISPLAY_NAME_LENGTH, SCHEMA_VERSION } from '../storage/schema.js';
import { LIMITS, parseBundleText, tooLargeError, withChecksum, EXPORT_FORMAT } from './format.js';

export { parseBundleText, EXPORT_FORMAT, LIMITS };

const byteLength = (text) => new TextEncoder().encode(text).length;
const lower = (s) => s.toLocaleLowerCase('de');

/** Dateiname ohne Pfad-/Sonderzeichen, z. B. `spanish4vj-lernstand-anna-2026-12-22.json`. */
export function exportFileName({ scope, profiles, exportedAt }) {
  const day = exportedAt.slice(0, 10);
  const slug = scope === 'all' ? 'alle-profile' : (profiles[0].displayName
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'profil');
  return `spanish4vj-lernstand-${slug}-${day}.json`;
}

/**
 * Baut die Sicherung. Liest je Profil Fortschritt und Sitzungen aus dem Speicher.
 * @param {Awaited<ReturnType<typeof import('../storage/progress-store.js').openProgressStore>>} store
 * @param {{profileId?: string, all?: boolean}} selection
 * @param {{now?: () => number}} [options]
 */
export async function createExport(store, selection, options = {}) {
  const now = options.now ?? (() => Date.now());
  const all = selection?.all === true;
  const registry = await store.listProfiles();
  let chosen;
  if (all) {
    chosen = registry;
  } else {
    const found = registry.find((p) => p.profileId === selection?.profileId);
    if (!found) throw new TransferError('fehlgeschlagen', 'Das Profil wurde nicht gefunden. Es wurde nichts exportiert.');
    chosen = [found];
  }
  if (chosen.length === 0) throw new TransferError('fehlgeschlagen', 'Es gibt noch kein Profil, das gesichert werden könnte.');
  if (chosen.length > LIMITS.profiles) throw new TransferError('zu-gross', `Es sind mehr als ${LIMITS.profiles} Profile vorhanden. Bitte die Profile einzeln sichern.`);

  const profiles = [];
  for (const profile of chosen) {
    const handle = store.progress(profile.profileId);
    const [progress, sessions] = await Promise.all([handle.listProgress(), handle.listSessions()]);
    profiles.push({
      profileId: profile.profileId,
      displayName: profile.displayName,
      ...(profile.color ? { color: profile.color } : {}),
      ...(profile.monogram ? { monogram: profile.monogram } : {}),
      createdAt: profile.createdAt,
      progress: progress.map(pickProgress),
      sessions: sessions.map(pickSession).sort((a, b) => a.endedAt - b.endedAt || (a.eid < b.eid ? -1 : a.eid > b.eid ? 1 : 0)),
    });
  }
  const bundle = await withChecksum({
    format: EXPORT_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date(now()).toISOString(),
    scope: all ? 'all' : 'profile',
    profiles,
  });
  const text = `${JSON.stringify(bundle, null, 1)}\n`;
  const bytes = byteLength(text);
  if (bytes > LIMITS.fileBytes) throw tooLargeError(LIMITS.fileBytes);
  // Selbsttest: Was wir schreiben, muss sich selbst wieder fehlerfrei einlesen lassen.
  await parseBundleText(text);
  return { bundle, text, bytes, fileName: exportFileName(bundle) };
}

const pickProgress = (r) => ({
  schemaVersion: r.schemaVersion, itemId: r.itemId, correctCount: r.correctCount, wrongCount: r.wrongCount, streak: r.streak,
  box: r.box, lastPracticedAt: r.lastPracticedAt, dueAt: r.dueAt, history: r.history.map((h) => ({ at: h.at, correct: h.correct })),
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});
const pickSession = (s) => ({
  schemaVersion: s.schemaVersion, type: 'session', eid: s.eid, exerciseType: s.exerciseType, startedAt: s.startedAt, endedAt: s.endedAt,
  answered: s.answered, correct: s.correct, wrong: s.wrong, itemIds: [...s.itemIds],
});

/**
 * Wer kollidiert womit? Ändert nichts.
 * @returns {Promise<Array<{source: import('./format.js').ImportProfile, conflict: null | {kind: 'profileId'|'name', existing: any}}>>}
 */
export async function planImport(store, bundle) {
  const existing = await store.listProfiles();
  const claimed = new Set();
  const plan = bundle.profiles.map((source) => ({ source, conflict: null }));
  // 1. Durchgang: gleiche Profil-ID (dasselbe Profil von einem früheren Export). 2. Durchgang: gleicher Name.
  for (const entry of plan) {
    const hit = existing.find((p) => p.profileId === entry.source.profileId);
    if (hit) { entry.conflict = { kind: 'profileId', existing: hit }; claimed.add(hit.profileId); }
  }
  for (const entry of plan) {
    if (entry.conflict) continue;
    const hit = existing.find((p) => lower(p.displayName) === lower(entry.source.displayName));
    if (hit) { entry.conflict = { kind: 'name', existing: hit, alsoClaimed: claimed.has(hit.profileId) }; claimed.add(hit.profileId); }
  }
  return plan;
}

/** Freien Namen finden: „Anna“ → „Anna (importiert)“ → „Anna (importiert 2)“ … (max. Namenslänge bleibt gewahrt). */
export function uniqueImportName(name, takenLowercase) {
  for (let n = 1; n < 1000; n += 1) {
    const suffix = n === 1 ? ' (importiert)' : ` (importiert ${n})`;
    const base = [...name].slice(0, MAX_DISPLAY_NAME_LENGTH - suffix.length).join('').trimEnd();
    const candidate = `${base}${suffix}`;
    if (!takenLowercase.has(lower(candidate))) return candidate;
  }
  throw new TransferError('fehlgeschlagen', 'Es konnte kein freier Profilname gefunden werden.');
}

const STRATEGIES = Object.freeze(['overwrite', 'new', 'abort']);

/**
 * Schreibt ein bereits geprüftes Bundle in den Speicher.
 * @param {Awaited<ReturnType<typeof import('../storage/progress-store.js').openProgressStore>>} store
 * @param {import('./format.js').ParsedBundle} bundle
 * @param {{onConflict?: 'overwrite'|'new'|'abort'}} [options]  Standard: 'abort' (nichts überschreiben, nichts ändern)
 * @returns {Promise<{status: 'imported'|'aborted', conflicts: number, imported: Array<{sourceProfileId: string, profileId: string, displayName: string, mode: 'created'|'overwritten', progress: number, sessions: number}>}>}
 */
export async function applyImport(store, bundle, options = {}) {
  const onConflict = options.onConflict ?? 'abort';
  if (!STRATEGIES.includes(onConflict)) throw new TransferError('konflikt', 'Unbekannte Konfliktstrategie. Erlaubt: überschreiben, als neues Profil importieren oder abbrechen.');
  const plan = await planImport(store, bundle);
  const conflicts = plan.filter((e) => e.conflict).length;
  if (conflicts > 0 && onConflict === 'abort') return { status: 'aborted', conflicts, imported: [] };
  if (onConflict === 'overwrite' && plan.some((e) => e.conflict?.alsoClaimed)) {
    throw new TransferError('mehrdeutig', 'Mehrere Profile der Datei würden dasselbe vorhandene Profil überschreiben. Bitte „Als neues Profil importieren“ wählen. Es wurde nichts geändert.');
  }

  // Namen für neue Profile vorab festlegen (nichts ist bisher geschrieben).
  const existing = await store.listProfiles();
  const taken = new Set(existing.map((p) => lower(p.displayName)));
  const registeredIds = new Set(existing.map((p) => p.profileId));
  const steps = plan.map(({ source, conflict }) => {
    if (conflict && onConflict === 'overwrite') return { source, mode: 'overwrite', target: conflict.existing };
    let displayName = source.displayName;
    if (taken.has(lower(displayName))) displayName = uniqueImportName(displayName, taken);
    taken.add(lower(displayName));
    // Gleiche Profil-ID schon vorhanden (nur bei 'new') → neue ID vom Speicher erzeugen lassen.
    return { source, mode: 'create', displayName, keepId: !registeredIds.has(source.profileId) };
  });

  const undo = [];
  const imported = [];
  try {
    for (const step of steps) {
      const data = { progress: step.source.progress, sessions: step.source.sessions };
      if (step.mode === 'overwrite') {
        const handle = store.progress(step.target.profileId);
        const backup = { progress: await handle.listProgress(), sessions: await handle.listSessions() };
        await handle.replaceAll(data);
        undo.push(() => handle.replaceAll(backup));
        imported.push({ sourceProfileId: step.source.profileId, profileId: step.target.profileId, displayName: step.target.displayName, mode: 'overwritten', progress: data.progress.length, sessions: data.sessions.length });
      } else {
        const created = await store.createProfile({
          displayName: step.displayName,
          ...(step.source.color ? { color: step.source.color } : {}),
          ...(step.source.monogram ? { monogram: step.source.monogram } : {}),
          createdAt: step.source.createdAt,
          ...(step.keepId ? { profileId: step.source.profileId } : {}),
        });
        undo.push(() => store.deleteProfile(created.profileId));
        await store.progress(created.profileId).replaceAll(data);
        imported.push({ sourceProfileId: step.source.profileId, profileId: created.profileId, displayName: created.displayName, mode: 'created', progress: data.progress.length, sessions: data.sessions.length });
      }
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const step of undo.reverse()) {
      try { await step(); } catch (e) { rollbackErrors.push(e); }
    }
    console.error('Import fehlgeschlagen:', error);
    throw new TransferError('fehlgeschlagen', rollbackErrors.length
      ? 'Der Import ist fehlgeschlagen und konnte nicht vollständig zurückgenommen werden. Bitte die Profile prüfen und die Sicherungsdatei erneut importieren.'
      : 'Der Import ist fehlgeschlagen. Es wurde nichts geändert; der bisherige Lernstand ist unverändert.');
  }
  return { status: 'imported', conflicts, imported };
}

/**
 * Komplett in einem Schritt: einlesen, prüfen, schreiben. Bei jedem Prüffehler bleibt der Speicher unberührt.
 * @param {*} store @param {string} text @param {{onConflict?: 'overwrite'|'new'|'abort'}} [options]
 */
export async function importFromText(store, text, options = {}) {
  const bundle = await parseBundleText(text);
  return applyImport(store, bundle, options);
}

/**
 * Datei aus `<input type="file">` lesen. Die Größe wird VOR dem Lesen geprüft.
 * @param {{size: number, text: () => Promise<string>}} file
 */
export async function readImportFile(file) {
  if (!file || typeof file.text !== 'function') throw new TransferError('kein-json', 'Es wurde keine Datei ausgewählt.');
  if (file.size > LIMITS.fileBytes) throw tooLargeError(LIMITS.fileBytes);
  if (file.size === 0) throw new TransferError('leer', 'Die Datei ist leer.');
  try {
    return await file.text();
  } catch {
    throw new TransferError('kein-json', 'Die Datei konnte nicht gelesen werden.');
  }
}
