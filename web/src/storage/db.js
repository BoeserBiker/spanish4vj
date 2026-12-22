/**
 * IndexedDB-Struktur (Ebene M1 im Konzept §3.5) – Datenbanken und Stores laut Konzept §3.2.
 * Regel E7: nur strukturierte Werte/ArrayBuffer speichern, nie Blob/File.
 *
 * - `s4vj-core`            gerätebezogen; Registry `profiles` (ohne Lernstand) + `meta`
 * - `s4vj-p-<profileId>`   EINE Datenbank je Profil → Lernstände sind physisch getrennt (E5)
 *
 * `onupgradeneeded` legt nur Stores an (additiv) und liest/entschlüsselt nichts.
 * Inhaltliche Migrationen der Datensätze (schemaVersion) laufen in progress-store.js.
 */
import { openDatabase } from './idb.js';

export const CORE_DB_NAME = 's4vj-core';
export const CORE_DB_VERSION = 1;
export const CORE_STORES = Object.freeze(['meta', 'deviceKeys', 'packages', 'containers', 'grants', 'profiles']);

export const PROFILE_DB_PREFIX = 's4vj-p-';
export const PROFILE_DB_VERSION = 1;
export const PROFILE_STORES = Object.freeze(['keyring', 'progress', 'settings', 'journal', 'snapshots', 'meta']);

/** @type {Record<string, IDBObjectStoreParameters>} */
const CORE_STORE_PARAMS = {
  meta: { keyPath: 'key' },
  deviceKeys: { keyPath: 'id' },
  packages: { keyPath: 'packageId' },
  containers: { keyPath: ['packageId', 'containerId'] },
  grants: { keyPath: 'packageId' },
  profiles: { keyPath: 'profileId' },
};

/**
 * `progress` und `settings` mit Out-of-line-Schlüsseln: Der Schlüssel kommt vom Codec
 * (heute = itemId, später HMAC-verschleierter recKey laut Konzept E6), ohne dass sich
 * die Store-Struktur ändern muss. `journal` zählt lokal hoch (seq).
 * @type {Record<string, IDBObjectStoreParameters>}
 */
const PROFILE_STORE_PARAMS = {
  keyring: { keyPath: 'id' },
  progress: {},
  settings: {},
  journal: { autoIncrement: true },
  snapshots: { keyPath: 'id' },
  meta: { keyPath: 'key' },
};

function createMissingStores(db, params) {
  for (const [name, options] of Object.entries(params)) {
    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, options);
  }
}

/** Liefert die IndexedDB des Browsers bzw. wirft verständlich, wenn keine da ist. */
export function defaultIdbFactory() {
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB ist in dieser Umgebung nicht verfügbar (z. B. gesperrter Speicher).');
  }
  return indexedDB;
}

/**
 * Name der Profil-Datenbank (Konzept §3.2).
 * @param {string} profileId
 */
export function profileDbName(profileId) {
  if (typeof profileId !== 'string' || !profileId) throw new TypeError('profileId fehlt');
  return `${PROFILE_DB_PREFIX}${profileId}`;
}

/**
 * @param {IDBFactory} [factory]
 * @returns {Promise<IDBDatabase>}
 */
export function openCoreDb(factory = defaultIdbFactory()) {
  return openDatabase(factory, CORE_DB_NAME, CORE_DB_VERSION, (db) => createMissingStores(db, CORE_STORE_PARAMS));
}

/**
 * @param {string} profileId
 * @param {IDBFactory} [factory]
 * @returns {Promise<IDBDatabase>}
 */
export function openProfileDb(profileId, factory = defaultIdbFactory()) {
  return openDatabase(factory, profileDbName(profileId), PROFILE_DB_VERSION, (db) => createMissingStores(db, PROFILE_STORE_PARAMS));
}
