/**
 * Profile (getrennte Lernstände) – SCHNITTSTELLE, noch ohne Implementierung.
 *
 * Fachlicher Rahmen: docs/krypto-datenmodell-speicherkonzept.md §3
 * (eine IndexedDB je Profil `s4vj-p-<profileId>`, Registry in `s4vj-core.profiles`,
 * Profil-Passphrase PP, Lebenszyklus Anlegen/Entsperren/Sperren/Löschen).
 * Krypto (KDF, Wrap des PDK) folgt in src/crypto/ und wird hier nur aufgerufen.
 *
 * Profile sind nicht hart verdrahtet: Namen werden zur Laufzeit angelegt und stehen
 * nie im Repo. Vorgesehen sind zwei Profile.
 */
import { NotImplementedError } from '../core/errors.js';

/**
 * Registry-Eintrag, lesbar VOR dem Entsperren – enthält kein Schlüsselmaterial.
 * @typedef {object} ProfileSummary
 * @property {string} profileId     UUIDv4 (nicht der Name)
 * @property {string} displayName
 * @property {string} [color]       Design-Token-Name, z. B. 'terracotta' | 'azulejo'
 * @property {string} [monogram]    Optionales Ein-Buchstaben-Monogramm; ohne Feld der erste
 *                                 Buchstabe von displayName (Entscheidung: Monogramm, kein
 *                                 Symbol – README „Offene Fragen“ 5)
 * @property {number} createdAt
 * @property {number|null} lastUnlockAt
 * @property {number} sortOrder
 */

/**
 * Entsperrte Sitzung. Schlüssel liegen nur im RAM und werden bei lock() verworfen.
 * @typedef {object} ProfileSession
 * @property {ProfileSummary} profile
 * @property {() => Promise<void>} lock
 */

/** Name der Profil-Datenbank (Konzept §3.2) – eine Quelle: storage/db.js. */
export { profileDbName } from '../storage/db.js';

// Hinweis: Die unverschlüsselte Persistenz (Profile anlegen/wechseln/löschen,
// Fortschritt lesen/schreiben) liegt in ../storage/progress-store.js.
// Die Funktionen unten sind die spätere KRYPTO-Schicht (Profil-Passphrase, PDK-Wrap)
// und bleiben Platzhalter, bis D-02/D-03/D-04 entschieden sind.

/** @returns {Promise<ProfileSummary[]>} */
export async function listProfiles() {
  // Platzhalter: noch keine Persistenz → leere Liste.
  return [];
}

/**
 * @param {{displayName: string, passphrase: string, color?: string, withRecoveryCode?: boolean}} input
 * @returns {Promise<{profile: ProfileSummary, recoveryCode?: string}>}
 */
// eslint-disable-next-line no-unused-vars
export async function createProfile(input) {
  throw new NotImplementedError('profiles.createProfile');
}

/**
 * @param {string} profileId
 * @param {string} passphrase
 * @returns {Promise<ProfileSession>}
 */
// eslint-disable-next-line no-unused-vars
export async function unlockProfile(profileId, passphrase) {
  throw new NotImplementedError('profiles.unlockProfile');
}

/** @param {string} profileId */
// eslint-disable-next-line no-unused-vars
export async function lockProfile(profileId) {
  throw new NotImplementedError('profiles.lockProfile');
}

/**
 * Neu-Wrap des PDK; der Lernstand selbst bleibt unverändert.
 * @param {string} profileId
 * @param {string} oldPassphrase
 * @param {string} newPassphrase
 */
// eslint-disable-next-line no-unused-vars
export async function changePassphrase(profileId, oldPassphrase, newPassphrase) {
  throw new NotImplementedError('profiles.changePassphrase');
}

/**
 * Löscht Profil-DB und Registry-Eintrag (Bestätigung mit PP).
 * @param {string} profileId
 * @param {string} passphrase
 */
// eslint-disable-next-line no-unused-vars
export async function deleteProfile(profileId, passphrase) {
  throw new NotImplementedError('profiles.deleteProfile');
}
