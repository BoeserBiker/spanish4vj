/**
 * Datenmodell des Lernstands (Version 1) + Migrationskette.
 *
 * Jeder gespeicherte Datensatz und jede Datenbank-Meta trägt `schemaVersion`.
 * Ändert sich ein Feld, wird SCHEMA_VERSION erhöht und in MIGRATIONS eine reine
 * Funktion `n → n+1` ergänzt (nie destruktiv, Konzept §3.5 Regel 1).
 *
 * Zeitstempel sind Millisekunden seit Epoch (Number), damit sie ohne Umwandlung
 * vergleichbar, sortierbar und exportierbar sind.
 */
import { StorageValidationError } from '../core/errors.js';

export const SCHEMA_VERSION = 1;

/**
 * @typedef {object} Profile                Registry-Eintrag in `s4vj-core.profiles`
 * @property {number} schemaVersion
 * @property {string} profileId             UUIDv4, nie der Name
 * @property {string} displayName
 * @property {string} [color]
 * @property {string} [monogram]
 * @property {number} createdAt
 * @property {number|null} lastUsedAt       zuletzt aktiv gewählt
 * @property {number} sortOrder
 */

/**
 * @typedef {object} ProgressRecord        Fortschritt je Karte/Frage (`progress`-Store des Profils)
 * @property {number} schemaVersion
 * @property {string} itemId                stabile Inhalts-ID (siehe itemId-Regeln unten)
 * @property {number} correctCount
 * @property {number} wrongCount
 * @property {number} streak                richtige Antworten in Folge (0 nach Fehler)
 * @property {number} box                   Leitner-Box 1…MAX_BOX (srs.js)
 * @property {number|null} lastPracticedAt
 * @property {number} dueAt                 nächste Fälligkeit
 * @property {Array<{at: number, correct: boolean}>} history   letzte ≤ HISTORY_LIMIT Antworten
 * @property {number} createdAt
 * @property {number} updatedAt
 */

/**
 * @typedef {object} SessionRecord         Sitzungsstatistik (`journal`-Store des Profils)
 * @property {number} schemaVersion
 * @property {'session'} type
 * @property {string} eid                   stabile Ereignis-ID (UUID, für Export/Merge)
 * @property {string} exerciseType          z. B. 'multiple-choice' | 'flashcards'
 * @property {number} startedAt
 * @property {number} endedAt
 * @property {number} answered
 * @property {number} correct
 * @property {number} wrong
 * @property {string[]} itemIds             geübte Items (eindeutig, Reihenfolge der 1. Antwort)
 */

export const HISTORY_LIMIT = 10;
export const MAX_ITEM_ID_LENGTH = 200;
export const MAX_DISPLAY_NAME_LENGTH = 40;

/**
 * itemId: nicht leerer String ohne Steuerzeichen, ≤ 200 Zeichen.
 * Die Lektionsdateien haben (Stand 2026-12-22) noch KEINE stabilen IDs je Karte/Frage;
 * bis dahin liefert `provisionalItemId()` eine positionsbasierte ID (siehe README).
 * @param {unknown} itemId
 */
export function assertItemId(itemId) {
  // eslint-disable-next-line no-control-regex
  if (typeof itemId !== 'string' || !itemId || itemId.length > MAX_ITEM_ID_LENGTH || /[\u0000-\u001f\u007f]/.test(itemId)) {
    throw new StorageValidationError('Ungültige itemId (leer, zu lang oder mit Steuerzeichen).');
  }
  return itemId;
}

/**
 * VORLÄUFIGE Item-ID aus Lektions-ID, Übungsart und Position, z. B. `A1-L01:mc:3`.
 * Achtung: ändert sich, wenn Einträge in der Lektionsdatei umsortiert/eingefügt werden –
 * dann „verliert“ das Item seinen Fortschritt. Stabile IDs im Inhalt sind als Folgearbeit vermerkt.
 * @param {string} lektionId  z. B. 'A1-L01'
 * @param {'mc'|'card'|'vocab'} kind
 * @param {number} index      0-basiert
 */
export function provisionalItemId(lektionId, kind, index) {
  if (typeof lektionId !== 'string' || !/^[A-Za-z0-9-]+$/.test(lektionId)) throw new StorageValidationError('Ungültige lektion_id.');
  if (!['mc', 'card', 'vocab'].includes(kind)) throw new StorageValidationError('Ungültige Übungsart.');
  if (!Number.isInteger(index) || index < 0) throw new StorageValidationError('Ungültiger Index.');
  return `${lektionId}:${kind}:${index}`;
}

/** @param {unknown} name */
export function normalizeDisplayName(name) {
  if (typeof name !== 'string') throw new StorageValidationError('Profilname fehlt.');
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed) throw new StorageValidationError('Profilname darf nicht leer sein.');
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) throw new StorageValidationError(`Profilname ist zu lang (max. ${MAX_DISPLAY_NAME_LENGTH} Zeichen).`);
  return trimmed;
}

/**
 * Neuer, noch nie geübter Fortschritt (fällig sofort, Box 1).
 * @param {string} itemId
 * @param {number} now
 * @returns {ProgressRecord}
 */
export function newProgressRecord(itemId, now) {
  return {
    schemaVersion: SCHEMA_VERSION,
    itemId: assertItemId(itemId),
    correctCount: 0,
    wrongCount: 0,
    streak: 0,
    box: 1,
    lastPracticedAt: null,
    dueAt: now,
    history: [],
    createdAt: now,
    updatedAt: now,
  };
}

const isCount = (v) => Number.isInteger(v) && v >= 0;
const isTime = (v) => Number.isFinite(v) && v >= 0;

/**
 * Strukturprüfung vor dem Schreiben – verhindert, dass kaputte Werte den Lernstand verderben.
 * @param {any} record
 * @param {number} maxBox
 * @returns {ProgressRecord}
 */
export function validateProgressRecord(record, maxBox) {
  const fail = (field) => { throw new StorageValidationError(`Ungültiger Fortschritt: Feld ${field}.`); };
  if (!record || typeof record !== 'object') fail('(Datensatz)');
  if (record.schemaVersion !== SCHEMA_VERSION) fail('schemaVersion');
  assertItemId(record.itemId);
  for (const f of ['correctCount', 'wrongCount', 'streak']) if (!isCount(record[f])) fail(f);
  if (!Number.isInteger(record.box) || record.box < 1 || record.box > maxBox) fail('box');
  if (record.lastPracticedAt !== null && !isTime(record.lastPracticedAt)) fail('lastPracticedAt');
  for (const f of ['dueAt', 'createdAt', 'updatedAt']) if (!isTime(record[f])) fail(f);
  if (!Array.isArray(record.history) || record.history.length > HISTORY_LIMIT
    || !record.history.every((h) => h && isTime(h.at) && typeof h.correct === 'boolean')) fail('history');
  return record;
}

/**
 * @typedef {object} SettingsRecord       Einstellungen des Profils (`settings`-Store, ein Datensatz je Profil)
 * @property {number} schemaVersion
 * @property {'settings'} type
 * @property {boolean} speechEnabled      Sprachausgabe (Vorlesen-Buttons) eingeschaltet – Standard: aus
 * @property {number} updatedAt
 */

/** Standard-Einstellungen eines Profils (ohne gespeicherten Datensatz). Neue Felder hier mit Standardwert ergänzen. */
export const DEFAULT_SETTINGS = Object.freeze({ speechEnabled: false });
const SETTINGS_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS));

/**
 * Prüft eine Änderung an den Einstellungen streng (Whitelist, Typen) – unbekannte Felder werden abgelehnt,
 * damit sich keine beliebigen Daten im Profil ablegen lassen.
 * @param {any} patch
 * @returns {Partial<typeof DEFAULT_SETTINGS>}
 */
export function validateSettingsPatch(patch) {
  const fail = (field) => { throw new StorageValidationError(`Ungültige Einstellung: ${field}.`); };
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) fail('(Objekt erwartet)');
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!SETTINGS_KEYS.includes(key)) fail(key);
    if (typeof value !== typeof DEFAULT_SETTINGS[key]) fail(key);
    out[key] = value;
  }
  return out;
}

/**
 * Migrationskette für Datensätze: MIGRATIONS[n] hebt einen Datensatz von n-1 auf n.
 * Version 1 ist die erste Version → noch leer. Beispiel für später:
 *   MIGRATIONS[2] = (rec) => ({ ...rec, schemaVersion: 2, neuesFeld: … })
 * @type {Record<number, (record: any) => any>}
 */
export const MIGRATIONS = Object.freeze({});

/**
 * Hebt einen Datensatz schrittweise auf `target`.
 * @param {any} record
 * @param {number} target
 * @param {Record<number, (record: any) => any>} migrations
 */
export function migrateRecord(record, target, migrations) {
  let current = record;
  let version = Number.isInteger(current?.schemaVersion) ? current.schemaVersion : 0;
  while (version < target) {
    const step = migrations[version + 1];
    if (!step) throw new Error(`Keine Migration von schemaVersion ${version} auf ${version + 1} vorhanden.`);
    current = step(current);
    version += 1;
    current = { ...current, schemaVersion: version };
  }
  return current;
}
