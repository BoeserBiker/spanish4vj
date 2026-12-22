/**
 * Dateiformat der Lernstand-Sicherung (Export/Import) + strenge Prüfung beim Einlesen.
 *
 * Datei (JSON, UTF-8):
 *   {
 *     "format": "spanish4vj-lernstand",
 *     "schemaVersion": 1,                    Version des Datenmodells (= storage/schema.js)
 *     "exportedAt": "2026-12-22T08:00:00.000Z",
 *     "scope": "profile" | "all",
 *     "profiles": [ { profileId, displayName, color?, monogram?, createdAt, progress: [...], sessions: [...] } ],
 *     "checksum": { "algorithm": "SHA-256", "value": "<64 Hex>" }
 *   }
 *
 * Sicherheitsgrundsätze beim Import (Datei = nicht vertrauenswürdige Eingabe):
 *  - Nur `JSON.parse` – nie eval/Function, kein HTML, keine URLs/Ressourcen werden geladen oder aufgelöst.
 *  - Größenlimit vor dem Parsen, Mengenlimits danach.
 *  - Strikte Whitelist aller Felder: unbekannte Felder → Ablehnung (nichts wird „durchgereicht“).
 *    Gespeichert wird nur, was hier neu zusammengesetzt wurde (nie das geparste Objekt selbst).
 *  - Jeder Datensatz durchläuft dieselbe Validierung wie beim normalen Schreiben (`validateProgressRecord`,
 *    `validateSession`); Doppelte (itemId, eid, profileId, Name) werden abgelehnt.
 *  - Die Prüfsumme (SHA-256 über die kanonische Form) erkennt zufällige Beschädigung und plumpe Änderungen
 *    von Hand. Sie ist KEIN Echtheitsnachweis: Wer die Datei neu berechnet, kann sie fälschen. Der Schutz vor
 *    inhaltlich unsinnigen Daten ist deshalb die strenge Validierung, nicht die Prüfsumme.
 *  - Alles wird geprüft, BEVOR irgendetwas geschrieben wird (siehe transfer.js).
 */
import { TransferError, StorageValidationError } from '../core/errors.js';
import { PROFILE_ID_RE, validateSession } from '../storage/progress-store.js';
import {
  HISTORY_LIMIT, MAX_ITEM_ID_LENGTH, MIGRATIONS, SCHEMA_VERSION, migrateRecord, normalizeDisplayName, validateProgressRecord,
} from '../storage/schema.js';
import { MAX_BOX } from '../storage/srs.js';

export const EXPORT_FORMAT = 'spanish4vj-lernstand';
export const CHECKSUM_ALGORITHM = 'SHA-256';

/** Obergrenzen (Schutz vor versehentlich falschen oder bösartig aufgeblähten Dateien). */
export const LIMITS = Object.freeze({
  fileBytes: 10 * 1024 * 1024,
  profiles: 10,
  progressPerProfile: 50_000,
  sessionsPerProfile: 20_000,
  itemsPerSession: 500,
});

const MAX_TIME = 8.64e15; // größter gültiger JS-Zeitwert
const MAX_COUNT = 1_000_000_000;
const COLOR_RE = /^[a-z][a-z0-9-]{0,29}$/;

const ROOT_KEYS = ['format', 'schemaVersion', 'exportedAt', 'scope', 'profiles', 'checksum'];
const PROFILE_KEYS = ['profileId', 'displayName', 'color', 'monogram', 'createdAt', 'progress', 'sessions'];
const PROGRESS_KEYS = ['schemaVersion', 'itemId', 'correctCount', 'wrongCount', 'streak', 'box', 'lastPracticedAt', 'dueAt', 'history', 'createdAt', 'updatedAt'];
const SESSION_KEYS = ['schemaVersion', 'type', 'eid', 'exerciseType', 'startedAt', 'endedAt', 'answered', 'correct', 'wrong', 'itemIds'];
const HISTORY_KEYS = ['at', 'correct'];

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ---------- Kanonische Form + Prüfsumme ----------

/** JSON mit rekursiv sortierten Schlüsseln (unabhängig von Reihenfolge/Einrückung der Datei). */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/** @param {string} text */
async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new TransferError('nicht-verfuegbar', 'Die Prüfsumme kann in diesem Browser nicht berechnet werden (sicherer Kontext/HTTPS nötig).');
  }
  const digest = await subtle.digest(CHECKSUM_ALGORITHM, new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Prüfsumme über alles außer `checksum` selbst. @param {Record<string, unknown>} bundle */
export function computeChecksum(bundle) {
  const { checksum: _ignored, ...rest } = bundle;
  return sha256Hex(canonicalJson(rest));
}

/** Setzt `checksum` auf ein Bundle (ohne es zu verändern) und gibt das fertige Objekt zurück. */
export async function withChecksum(bundleWithoutChecksum) {
  return { ...bundleWithoutChecksum, checksum: { algorithm: CHECKSUM_ALGORITHM, value: await computeChecksum(bundleWithoutChecksum) } };
}

// ---------- Hilfen für Fehlermeldungen ----------

const schemaError = (where, what) => new TransferError('schema', `Die Datei ist beschädigt oder wurde verändert (${where}: ${what}). Es wurde nichts importiert.`);

function exactKeys(obj, allowed, required, where) {
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) throw schemaError(where, `unbekanntes Feld „${shorten(key)}“`);
  for (const key of required) if (!hasOwn(obj, key)) throw schemaError(where, `Feld „${key}“ fehlt`);
}

/** Schlüsselnamen aus fremden Dateien nie ungekürzt in Meldungen übernehmen. */
function shorten(text, max = 30) {
  // eslint-disable-next-line no-control-regex
  const clean = String(text).replace(/[\u0000-\u001f\u007f]/g, '?');
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

const isTime = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_TIME;
const isCount = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_COUNT;

// ---------- Einlesen ----------

/**
 * Liest und prüft Dateiinhalt. Wirft `TransferError` (deutsche Meldung) bei jedem Mangel.
 * Gibt ein NEU aufgebautes, bereinigtes Bundle zurück (auf die aktuelle schemaVersion migriert).
 *
 * @param {string} text   Dateiinhalt
 * @param {object} [options]
 * @param {number} [options.maxBytes]
 * @param {number} [options.supportedVersion]
 * @param {Record<number, (r: any) => any>} [options.migrations]
 * @returns {Promise<ParsedBundle>}
 *
 * @typedef {object} ParsedBundle
 * @property {number} sourceSchemaVersion   Version, in der die Datei geschrieben wurde
 * @property {string} exportedAt            ISO-Zeitstempel
 * @property {'profile'|'all'} scope
 * @property {ImportProfile[]} profiles
 * @property {string} checksum
 *
 * @typedef {object} ImportProfile
 * @property {string} profileId
 * @property {string} displayName
 * @property {string} [color]
 * @property {string} [monogram]
 * @property {number} createdAt
 * @property {import('../storage/schema.js').ProgressRecord[]} progress
 * @property {import('../storage/schema.js').SessionRecord[]} sessions
 */
export async function parseBundleText(text, options = {}) {
  const maxBytes = options.maxBytes ?? LIMITS.fileBytes;
  const supported = options.supportedVersion ?? SCHEMA_VERSION;
  const migrations = options.migrations ?? MIGRATIONS;

  if (typeof text !== 'string') throw new TransferError('kein-json', 'Die Datei konnte nicht als Text gelesen werden.');
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) throw tooLarge(maxBytes);
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!source.trim()) throw new TransferError('leer', 'Die Datei ist leer.');

  let root;
  try {
    root = JSON.parse(source);
  } catch {
    throw new TransferError('kein-json', 'Die Datei ist keine gültige Sicherungsdatei (kein lesbares JSON). Bitte eine Datei wählen, die von Spanish 4 VJ exportiert wurde.');
  }
  if (!isPlainObject(root) || root.format !== EXPORT_FORMAT) {
    throw new TransferError('falsches-format', 'Das ist keine Lernstand-Sicherung von Spanish 4 VJ. Bitte eine Datei wählen, die in der App unter „Sichern & Wiederherstellen“ erstellt wurde.');
  }

  const version = root.schemaVersion;
  if (!Number.isInteger(version) || version < 1) {
    throw new TransferError('version-ungueltig', 'Die Datei hat keine gültige Versionsangabe (schemaVersion). Sie ist beschädigt oder wurde verändert.');
  }
  if (version > supported) {
    throw new TransferError('version-neuer', `Die Datei stammt aus einer neueren Version der App (Dateiversion ${version}, diese App versteht bis Version ${supported}). Bitte die App aktualisieren und es erneut versuchen.`);
  }

  if (!hasOwn(root, 'checksum')) throw schemaError('Datei', 'Prüfsumme fehlt');
  exactKeys(root, ROOT_KEYS, ROOT_KEYS, 'Datei');
  if (typeof root.exportedAt !== 'string' || root.exportedAt.length > 40 || !Number.isFinite(Date.parse(root.exportedAt))) throw schemaError('Datei', 'Zeitstempel exportedAt ungültig');
  if (root.scope !== 'profile' && root.scope !== 'all') throw schemaError('Datei', 'Feld scope ungültig');
  if (!Array.isArray(root.profiles)) throw schemaError('Datei', 'Feld profiles ist keine Liste');
  if (root.profiles.length === 0) throw schemaError('Datei', 'enthält kein Profil');
  if (root.profiles.length > LIMITS.profiles) throw new TransferError('schema', `Die Datei enthält zu viele Profile (mehr als ${LIMITS.profiles}). Es wurde nichts importiert.`);
  if (root.scope === 'profile' && root.profiles.length !== 1) throw schemaError('Datei', 'scope „profile“ erlaubt genau ein Profil');

  // Prüfsumme VOR der Detailprüfung: eine von Hand geänderte Datei wird als verändert gemeldet.
  const cs = root.checksum;
  if (!isPlainObject(cs) || cs.algorithm !== CHECKSUM_ALGORITHM || typeof cs.value !== 'string' || !/^[0-9a-f]{64}$/.test(cs.value)) {
    throw schemaError('Datei', 'Prüfsumme fehlt oder ist ungültig');
  }
  if ((await computeChecksum(root)) !== cs.value) {
    throw new TransferError('pruefsumme', 'Die Prüfsumme stimmt nicht: Die Datei wurde nach dem Export verändert oder ist beschädigt (z. B. unvollständig heruntergeladen). Es wurde nichts importiert.');
  }

  const ids = new Set();
  const names = new Set();
  const profiles = root.profiles.map((raw, index) => {
    const profile = sanitizeProfile(raw, index, version, migrations);
    if (ids.has(profile.profileId)) throw schemaError(`Profil ${index + 1}`, 'Profil-ID kommt doppelt vor');
    ids.add(profile.profileId);
    const nameKey = profile.displayName.toLocaleLowerCase('de');
    if (names.has(nameKey)) throw schemaError(`Profil ${index + 1}`, 'Profilname kommt doppelt vor');
    names.add(nameKey);
    return profile;
  });

  return { sourceSchemaVersion: version, exportedAt: root.exportedAt, scope: root.scope, profiles, checksum: cs.value };
}

function tooLarge(maxBytes) {
  return new TransferError('zu-gross', `Die Datei ist zu groß (mehr als ${Math.round(maxBytes / (1024 * 1024))} MB). Eine Sicherung von Spanish 4 VJ ist deutlich kleiner – das ist vermutlich die falsche Datei.`);
}

function sanitizeProfile(raw, index, version, migrations) {
  const where = `Profil ${index + 1}`;
  if (!isPlainObject(raw)) throw schemaError(where, 'kein Objekt');
  exactKeys(raw, PROFILE_KEYS, ['profileId', 'displayName', 'createdAt', 'progress', 'sessions'], where);

  if (typeof raw.profileId !== 'string' || !PROFILE_ID_RE.test(raw.profileId)) throw schemaError(where, 'Profil-ID ungültig');
  let displayName;
  try { displayName = normalizeDisplayName(raw.displayName); } catch (error) {
    throw schemaError(where, error instanceof StorageValidationError ? error.message.replace(/\.$/, '') : 'Profilname ungültig');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(displayName)) throw schemaError(where, 'Profilname enthält Steuerzeichen');
  if (displayName !== raw.displayName) throw schemaError(where, 'Profilname nicht in Normalform');
  const out = { profileId: raw.profileId, displayName };
  if (hasOwn(raw, 'color')) {
    if (typeof raw.color !== 'string' || !COLOR_RE.test(raw.color)) throw schemaError(where, 'Farbe ungültig');
    out.color = raw.color;
  }
  if (hasOwn(raw, 'monogram')) {
    // eslint-disable-next-line no-control-regex
    if (typeof raw.monogram !== 'string' || !raw.monogram || raw.monogram.length > 2 || /[\u0000-\u001f\u007f]/.test(raw.monogram)) throw schemaError(where, 'Monogramm ungültig');
    out.monogram = raw.monogram;
  }
  if (!isTime(raw.createdAt)) throw schemaError(where, 'createdAt ungültig');
  out.createdAt = raw.createdAt;

  if (!Array.isArray(raw.progress) || !Array.isArray(raw.sessions)) throw schemaError(where, 'progress/sessions sind keine Listen');
  if (raw.progress.length > LIMITS.progressPerProfile) throw schemaError(where, 'zu viele Fortschrittseinträge');
  if (raw.sessions.length > LIMITS.sessionsPerProfile) throw schemaError(where, 'zu viele Sitzungen');

  const itemIds = new Set();
  out.progress = raw.progress.map((r, i) => {
    const record = sanitizeProgress(r, `${where}, Fortschritt ${i + 1}`, version, migrations);
    if (itemIds.has(record.itemId)) throw schemaError(`${where}, Fortschritt ${i + 1}`, 'itemId kommt doppelt vor');
    itemIds.add(record.itemId);
    return record;
  });
  const eids = new Set();
  out.sessions = raw.sessions.map((s, i) => {
    const record = sanitizeSession(s, `${where}, Sitzung ${i + 1}`, version, migrations);
    if (eids.has(record.eid)) throw schemaError(`${where}, Sitzung ${i + 1}`, 'eid kommt doppelt vor');
    eids.add(record.eid);
    return record;
  });
  return out;
}

/** Hebt einen Datensatz einer älteren Dateiversion auf die aktuelle Version. */
function migrate(record, version, where, migrations) {
  if (version === SCHEMA_VERSION) return record;
  try {
    return migrateRecord(record, SCHEMA_VERSION, migrations);
  } catch {
    throw new TransferError('schema', `Die Datei stammt aus einer älteren App-Version und kann nicht umgewandelt werden (${where}). Es wurde nichts importiert.`);
  }
}

function sanitizeProgress(raw, where, version, migrations) {
  if (!isPlainObject(raw)) throw schemaError(where, 'kein Objekt');
  exactKeys(raw, PROGRESS_KEYS, PROGRESS_KEYS, where);
  if (raw.schemaVersion !== version) throw schemaError(where, 'schemaVersion weicht von der Datei ab');
  if (typeof raw.itemId !== 'string' || !raw.itemId || raw.itemId.length > MAX_ITEM_ID_LENGTH) throw schemaError(where, 'itemId ungültig');
  if (!Array.isArray(raw.history) || raw.history.length > HISTORY_LIMIT) throw schemaError(where, 'history ungültig');
  const history = raw.history.map((h) => {
    if (!isPlainObject(h)) throw schemaError(where, 'history-Eintrag ungültig');
    exactKeys(h, HISTORY_KEYS, HISTORY_KEYS, where);
    return { at: h.at, correct: h.correct };
  });
  for (const f of ['correctCount', 'wrongCount', 'streak']) if (!isCount(raw[f])) throw schemaError(where, `Feld ${f} ungültig`);
  for (const f of ['dueAt', 'createdAt', 'updatedAt']) if (!isTime(raw[f])) throw schemaError(where, `Feld ${f} ungültig`);
  if (raw.lastPracticedAt !== null && !isTime(raw.lastPracticedAt)) throw schemaError(where, 'Feld lastPracticedAt ungültig');
  if (!history.every((h) => isTime(h.at) && typeof h.correct === 'boolean')) throw schemaError(where, 'history-Eintrag ungültig');

  const built = {
    schemaVersion: raw.schemaVersion, itemId: raw.itemId, correctCount: raw.correctCount, wrongCount: raw.wrongCount,
    streak: raw.streak, box: raw.box, lastPracticedAt: raw.lastPracticedAt, dueAt: raw.dueAt, history,
    createdAt: raw.createdAt, updatedAt: raw.updatedAt,
  };
  const migrated = migrate(built, version, where, migrations);
  try {
    return normalizeProgress(validateProgressRecord(migrated, MAX_BOX));
  } catch (error) {
    if (error instanceof TransferError) throw error;
    throw schemaError(where, error instanceof StorageValidationError ? error.message.replace(/^Ungültiger Fortschritt: /, '').replace(/\.$/, '') : 'ungültig');
  }
}

/** Schlüsselreihenfolge festlegen (damit Export → Import → Export byte-gleich bleibt). */
function normalizeProgress(r) {
  return {
    schemaVersion: r.schemaVersion, itemId: r.itemId, correctCount: r.correctCount, wrongCount: r.wrongCount, streak: r.streak,
    box: r.box, lastPracticedAt: r.lastPracticedAt, dueAt: r.dueAt,
    history: r.history.map((h) => ({ at: h.at, correct: h.correct })),
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
}

function sanitizeSession(raw, where, version, migrations) {
  if (!isPlainObject(raw)) throw schemaError(where, 'kein Objekt');
  exactKeys(raw, SESSION_KEYS, SESSION_KEYS, where);
  if (raw.schemaVersion !== version) throw schemaError(where, 'schemaVersion weicht von der Datei ab');
  if (raw.type !== 'session') throw schemaError(where, 'type ungültig');
  if (!Array.isArray(raw.itemIds) || raw.itemIds.length > LIMITS.itemsPerSession) throw schemaError(where, 'itemIds ungültig');
  for (const f of ['startedAt', 'endedAt']) if (!isTime(raw[f])) throw schemaError(where, `Feld ${f} ungültig`);
  for (const f of ['answered', 'correct', 'wrong']) if (!isCount(raw[f])) throw schemaError(where, `Feld ${f} ungültig`);
  const built = {
    schemaVersion: raw.schemaVersion, type: 'session', eid: raw.eid, exerciseType: raw.exerciseType, startedAt: raw.startedAt,
    endedAt: raw.endedAt, answered: raw.answered, correct: raw.correct, wrong: raw.wrong, itemIds: [...raw.itemIds],
  };
  const migrated = migrate(built, version, where, migrations);
  try {
    if (typeof migrated.eid !== 'string' || migrated.eid.length > 100) throw new StorageValidationError('Ungültige Sitzung: Feld eid.');
    const v = validateSession({ ...migrated, schemaVersion: SCHEMA_VERSION });
    return {
      schemaVersion: v.schemaVersion, type: 'session', eid: v.eid, exerciseType: v.exerciseType, startedAt: v.startedAt, endedAt: v.endedAt,
      answered: v.answered, correct: v.correct, wrong: v.wrong, itemIds: v.itemIds,
    };
  } catch (error) {
    if (error instanceof TransferError) throw error;
    throw schemaError(where, error instanceof StorageValidationError ? error.message.replace(/^Ungültige Sitzung: /, '').replace(/\.$/, '') : 'ungültig');
  }
}

export { tooLarge as tooLargeError };
