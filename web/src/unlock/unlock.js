/**
 * Freischaltung (Inhaltspaket) – SCHNITTSTELLE, noch ohne Implementierung.
 *
 * Fachlicher Rahmen: docs/krypto-datenmodell-speicherkonzept.md §4 (Versions-/Hash-
 * Erkennung, Paket-Lebenszyklus, Re-Freischaltung). Krypto-Details (KDF, AES-GCM,
 * Header-Parsing) gehören NICHT in dieses Modul, sondern nach src/crypto/
 * (späterer Task). Dieses Modul orchestriert nur.
 *
 * Invariante: Freischaltung schreibt ausschließlich in die Core-DB, nie in Profil-DBs.
 */
import { NotImplementedError } from '../core/errors.js';

/**
 * Paket-Zustände (Konzept §4.4).
 * @typedef {'none'|'staging'|'downloaded'|'verified'|'active'|'superseded'|'failed'} PackageState
 */
export const PACKAGE_STATES = Object.freeze(['none', 'staging', 'downloaded', 'verified', 'active', 'superseded', 'failed']);

/**
 * @typedef {object} UnlockStatus
 * @property {boolean} unlocked            Gültiger Grant für (activePackageId, appBuildId) vorhanden
 * @property {string|null} activePackageId SHA-256 (hex) des aktiven Keyblocks
 * @property {number|null} packageVersion
 * @property {boolean} updateAvailable     Neueres Paket erkannt (ggf. schon geladen)
 * @property {PackageState} state
 * @property {null|'first-run'|'app-updated'|'package-updated'|'device-key-missing'} reason
 */

/** Startzustand: App wurde noch nie freigeschaltet. */
export const INITIAL_STATUS = Object.freeze({
  unlocked: false,
  activePackageId: null,
  packageVersion: null,
  updateAvailable: false,
  state: 'none',
  reason: 'first-run',
});

/**
 * Liest den Freischaltstatus aus der Core-DB (ohne Passphrase).
 * @returns {Promise<UnlockStatus>}
 */
export async function getUnlockStatus() {
  // Platzhalter: bis zur Implementierung immer „nicht freigeschaltet“.
  return { ...INITIAL_STATUS };
}

/**
 * Prüft online, ob ein neueres Paket vorliegt (manifest.json mit cache: 'no-store').
 * @returns {Promise<{available: boolean, packageVersion?: number, packageId?: string}>}
 */
export async function checkForUpdate() {
  throw new NotImplementedError('unlock.checkForUpdate');
}

/**
 * Lädt Keyblock + Container in den Staging-Bereich (fortsetzbar, size+sha256 geprüft).
 * @param {{onProgress?: (done: number, total: number) => void}} [options]
 * @returns {Promise<{packageId: string, state: PackageState}>}
 */
// eslint-disable-next-line no-unused-vars
export async function downloadPackage(options = {}) {
  throw new NotImplementedError('unlock.downloadPackage');
}

/**
 * Schaltet das geladene Paket mit der gemeinsamen Freischalt-Passphrase (FP) frei.
 * Die Passphrase wird nur an src/crypto weitergereicht, nie gespeichert oder geloggt.
 * @param {string} passphrase
 * @returns {Promise<UnlockStatus>}
 */
// eslint-disable-next-line no-unused-vars
export async function unlockPackage(passphrase) {
  throw new NotImplementedError('unlock.unlockPackage');
}

/**
 * Liefert den entschlüsselten Inhalt eines Containers – nur im RAM (Konzept E4).
 * @param {string} containerId z. B. 'c01'
 * @returns {Promise<unknown>}
 */
// eslint-disable-next-line no-unused-vars
export async function readContainer(containerId) {
  throw new NotImplementedError('unlock.readContainer');
}
