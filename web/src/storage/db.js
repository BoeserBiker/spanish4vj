/**
 * IndexedDB-Zugriff – Konstanten + SCHNITTSTELLE, noch ohne Implementierung.
 * Schema laut Konzept §3.2. Regel E7: nur ArrayBuffer speichern, nie Blob/File.
 */
import { NotImplementedError } from '../core/errors.js';

export const CORE_DB_NAME = 's4vj-core';
export const CORE_DB_VERSION = 1;
export const CORE_STORES = Object.freeze(['meta', 'deviceKeys', 'packages', 'containers', 'grants', 'profiles']);

export const PROFILE_DB_VERSION = 1;
export const PROFILE_STORES = Object.freeze(['keyring', 'progress', 'settings', 'journal', 'snapshots', 'meta']);

/** @returns {Promise<IDBDatabase>} */
export async function openCoreDb() {
  throw new NotImplementedError('storage.openCoreDb');
}

/**
 * @param {string} profileId
 * @returns {Promise<IDBDatabase>}
 */
// eslint-disable-next-line no-unused-vars
export async function openProfileDb(profileId) {
  throw new NotImplementedError('storage.openProfileDb');
}
