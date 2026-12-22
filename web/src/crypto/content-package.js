/**
 * Container-Layout des Inhaltspakets (Konzept §4.1/§4.2) – reine Format- und Kryptologik, ohne IndexedDB/DOM.
 *
 * Paket unter `data/`:
 *   manifest.json   {formatVersion: 1, packageVersion, containers: [{id, file, size, sha256}]}  (öffentlich, neutral)
 *                   genau ein Eintrag `{id: "k", file: "keyblock.s4vj"}`, sonst `{id: "cNN", file: "cNN.s4vj"}`
 *   keyblock.s4vj   Typ 0x03, KDF Argon2id/PBKDF2, TSF "k"; Chiffrat = GCM(KEK_pkg, Payload), AAD = Header
 *   cNN.s4vj        Typ 0x01, KDF keiner, TSF = Container-ID; Chiffrat = GCM(CDK, Payload), AAD = Header
 *
 * Payload (Klartext, nur im RAM): 1 Byte Kodierung (0x00 = UTF-8-JSON) + JSON.
 *   Keyblock:  {format: "s4vj-keyblock", payloadVersion: 1, cdk: <Base64, 32 B>, packageVersion,
 *               contentSchemaVersion, minAppSchema, containers: [{id, sha256, size}], createdAt, idHistoryContainer: null}
 *   Container: {format: "s4vj-content", payloadVersion: 1, containerId, contentSchemaVersion, kind: "lesson", lesson: {…}}
 *              EIN Container = EINE Lektion (Schema inhalte_roh/README_schema.md); Reihenfolge = Liste im Keyblock.
 *
 * Fehler sind ContentError mit Code (siehe core/errors.js). Meldungen enthalten keine Inhalte.
 */
import { ContentError } from '../core/errors.js';
import { parseHeader, toBytes } from './header.js';
import { CONTAINER_ID_PATTERN, IV_LENGTH, KEY_LENGTH, MAX_CONTAINERS, TYPE } from './limits.js';

export const KEYBLOCK_FORMAT = 's4vj-keyblock';
export const CONTENT_FORMAT = 's4vj-content';
export const PAYLOAD_VERSION = 1;
export const ENCODING_JSON = 0x00;
export const MANIFEST_FORMAT_VERSION = 1;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPosInt = (v) => Number.isInteger(v) && v >= 1;
const formatError = (detail) => new ContentError('format', `Die Inhaltsdatei hat kein gültiges Format (${detail}).`);

/** @param {Uint8Array|ArrayBuffer} data */
export async function sha256Hex(data, subtle = globalThis.crypto.subtle) {
  const digest = new Uint8Array(await subtle.digest('SHA-256', toBytes(data)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function bytesToBase64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function base64ToBytes(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw formatError('Base64');
  const raw = atob(text);
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}

/** Importiert 32 Rohbytes als nicht exportierbaren AES-256-GCM-Schlüssel (Konzept §2.6). */
export function importAesKey(raw, usages = ['decrypt'], subtle = globalThis.crypto.subtle) {
  if (!(raw instanceof Uint8Array) || raw.length !== KEY_LENGTH) throw new TypeError('Schlüssellänge');
  return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);
}

/** AES-GCM-Entschlüsselung; GCM-Fehler (falscher Schlüssel ODER veränderte Daten) → `null`. */
export async function gcmDecrypt(key, iv, data, aad, subtle = globalThis.crypto.subtle) {
  try {
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, data));
  } catch (error) {
    if (error?.name === 'OperationError') return null;
    throw error;
  }
}

export async function gcmEncrypt(key, iv, data, aad, subtle = globalThis.crypto.subtle) {
  return new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, data));
}

/** Kodierungsbyte + JSON → Objekt. */
export function decodePayload(plain) {
  if (!plain?.length || plain[0] !== ENCODING_JSON) throw formatError('Kodierung');
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain.subarray(1)));
  } catch {
    throw formatError('Inhalt nicht lesbar');
  }
  if (!isObj(value)) throw formatError('Inhalt nicht lesbar');
  return value;
}

export function encodePayload(value) {
  const json = new TextEncoder().encode(JSON.stringify(value));
  const out = new Uint8Array(json.length + 1);
  out[0] = ENCODING_JSON;
  out.set(json, 1);
  return out;
}

// ---------------------------------------------------------------- Manifest

/**
 * Prüft `manifest.json` (Konzept §4.1, Guard-Regel P9: nur diese Felder, keine freien Texte).
 * @param {unknown} manifest
 * @returns {{packageVersion: number, packageId: string, keyblock: {id, file, size, sha256}, containers: {id, file, size, sha256}[]}}
 */
export function validateManifest(manifest) {
  const bad = (detail) => new ContentError('format', `Das Paketverzeichnis (manifest.json) ist ungültig (${detail}).`);
  if (!isObj(manifest)) throw bad('kein Objekt');
  const keys = Object.keys(manifest).sort().join(',');
  if (keys !== 'containers,formatVersion,packageVersion') throw bad('Felder');
  if (manifest.formatVersion !== MANIFEST_FORMAT_VERSION) throw bad('Formatversion');
  if (!isPosInt(manifest.packageVersion)) throw bad('Paketversion');
  if (!Array.isArray(manifest.containers) || manifest.containers.length < 2 || manifest.containers.length > MAX_CONTAINERS + 1) throw bad('Containerliste');
  const seen = new Set();
  let keyblock = null;
  const containers = [];
  for (const entry of manifest.containers) {
    if (!isObj(entry) || Object.keys(entry).sort().join(',') !== 'file,id,sha256,size') throw bad('Eintrag');
    const { id, file, size, sha256 } = entry;
    if (seen.has(id)) throw bad('doppelte ID');
    seen.add(id);
    if (!isPosInt(size) || typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) throw bad('Größe/Prüfsumme');
    if (id === 'k') {
      if (file !== 'keyblock.s4vj') throw bad('Dateiname');
      keyblock = { id, file, size, sha256 };
    } else if (typeof id === 'string' && CONTAINER_ID_PATTERN.test(id)) {
      if (file !== `${id}.s4vj`) throw bad('Dateiname');
      containers.push({ id, file, size, sha256 });
    } else {
      throw bad('ID');
    }
  }
  if (!keyblock) throw bad('Keyblock fehlt');
  if (!containers.length) throw bad('keine Inhalte');
  return { packageVersion: manifest.packageVersion, packageId: keyblock.sha256, keyblock, containers };
}

// ---------------------------------------------------------------- Keyblock

function validateKeyblockPayload(payload, header) {
  const bad = (detail) => new ContentError('format', `Der Schlüsselblock des Pakets ist ungültig (${detail}).`);
  if (payload.format !== KEYBLOCK_FORMAT || payload.payloadVersion !== PAYLOAD_VERSION) throw bad('Format');
  if (payload.packageVersion !== header.packageVersion) throw new ContentError('inkonsistent', 'Das Inhaltspaket ist in sich nicht stimmig (Versionsangaben weichen ab).');
  if (!isPosInt(payload.contentSchemaVersion) || !isPosInt(payload.minAppSchema)) throw bad('Schemaversion');
  if (!Array.isArray(payload.containers) || !payload.containers.length || payload.containers.length > MAX_CONTAINERS) throw bad('Containerliste');
  const seen = new Set();
  for (const c of payload.containers) {
    if (!isObj(c) || typeof c.id !== 'string' || !CONTAINER_ID_PATTERN.test(c.id) || seen.has(c.id)) throw bad('Container-ID');
    if (!isPosInt(c.size) || typeof c.sha256 !== 'string' || !SHA256_HEX.test(c.sha256)) throw bad('Größe/Prüfsumme');
    seen.add(c.id);
  }
  const cdk = base64ToBytes(payload.cdk);
  if (cdk.length !== KEY_LENGTH) throw bad('Schlüssellänge');
  return cdk;
}

/**
 * Öffnet den Keyblock mit der Freischalt-Passphrase (Konzept §4.5 Schritt 5).
 * @param {ArrayBuffer|Uint8Array} bytes
 * @param {string} passphrase
 * @param {{derive: (input: object) => Promise<Uint8Array>, subtle?: SubtleCrypto}} deps
 * @returns {Promise<{cdkRaw: Uint8Array, payload: object, header: import('./header.js').S4vjHeader}>}
 */
export async function openKeyblock(bytes, passphrase, { derive, subtle = globalThis.crypto.subtle }) {
  const header = parseHeader(bytes, { expectType: TYPE.KEYBLOCK }); // S1 inkl. KDF-Grenzen, VOR der Ableitung
  const kekRaw = await derive({ kdfId: header.kdfId, kdfParams: header.kdfParams, salt: header.salt, passphrase });
  let kek;
  try {
    kek = await importAesKey(kekRaw, ['decrypt'], subtle);
  } finally {
    kekRaw.fill(0);
  }
  const plain = await gcmDecrypt(kek, header.iv, header.body, header.header, subtle);
  // Der Keyblock wurde vorher per SHA-256 gegen das Manifest geprüft → ein GCM-Fehler heißt hier: falsche Passphrase.
  if (!plain) throw new ContentError('passphrase-falsch', 'Passphrase nicht korrekt – bitte erneut versuchen.');
  const payload = decodePayload(plain);
  plain.fill(0);
  const cdkRaw = validateKeyblockPayload(payload, header);
  delete payload.cdk; // Rohschlüssel nicht im zurückgegebenen Objekt weitertragen
  return { cdkRaw, payload, header };
}

/**
 * Prüft, dass die (unauthentifizierte) Manifest-Liste exakt der authentifizierten Liste im Keyblock entspricht
 * (Konzept §4.3, zweistufige Integrität).
 */
export function assertManifestMatchesKeyblock(manifestInfo, payload) {
  const norm = (list) => list.map((c) => `${c.id}|${c.size}|${c.sha256}`).join(';');
  if (manifestInfo.packageVersion !== payload.packageVersion || norm(manifestInfo.containers) !== norm(payload.containers)) {
    throw new ContentError('inkonsistent', 'Das Inhaltspaket ist in sich nicht stimmig (Verzeichnis passt nicht zum Schlüsselblock).');
  }
}

// ---------------------------------------------------------------- Inhaltscontainer

/** Minimale Strukturprüfung einer Lektion (die Übungslogik überspringt ungültige Einzel-Einträge selbst). */
export function validateLesson(lesson) {
  const bad = () => new ContentError('format', 'Eine Lektion im Inhaltspaket hat kein gültiges Format.');
  if (!isObj(lesson) || typeof lesson.lektion_id !== 'string' || !lesson.lektion_id || typeof lesson.titel !== 'string') throw bad();
  for (const key of ['multiple_choice', 'karteikarten']) if (lesson[key] !== undefined && !Array.isArray(lesson[key])) throw bad();
  return lesson;
}

/**
 * Entschlüsselt einen Inhaltscontainer (nur im RAM, Konzept E4).
 * @param {ArrayBuffer|Uint8Array} bytes
 * @param {CryptoKey} cdk                       Inhaltsschlüssel des aktiven Pakets
 * @param {{containerId: string, packageVersion: number, subtle?: SubtleCrypto}} expected
 * @returns {Promise<{containerId: string, contentSchemaVersion: number, lesson: object}>}
 */
export async function decryptContainer(bytes, cdk, { containerId, packageVersion, subtle = globalThis.crypto.subtle }) {
  const header = parseHeader(bytes, { expectType: TYPE.CONTENT });
  if (header.tsf !== containerId) throw new ContentError('format', 'Der Inhaltscontainer gehört an eine andere Stelle (Container-ID vertauscht).');
  if (header.packageVersion !== packageVersion) {
    throw new ContentError('veraltet', header.packageVersion < packageVersion
      ? 'Der Inhaltscontainer stammt aus einer älteren Paketversion.'
      : 'Der Inhaltscontainer stammt aus einer anderen Paketversion.');
  }
  if (header.iv.length !== IV_LENGTH) throw new ContentError('format', 'Die Inhaltsdatei hat kein gültiges Format (IV).');
  const plain = await gcmDecrypt(cdk, header.iv, header.body, header.header, subtle);
  if (!plain) throw new ContentError('schluessel-falsch', 'Der Inhaltscontainer lässt sich mit dem Schlüssel des aktiven Pakets nicht öffnen.');
  const payload = decodePayload(plain);
  if (payload.format !== CONTENT_FORMAT || payload.payloadVersion !== PAYLOAD_VERSION || payload.containerId !== containerId || payload.kind !== 'lesson') {
    throw new ContentError('format', 'Der Inhaltscontainer hat kein gültiges Format.');
  }
  return { containerId, contentSchemaVersion: payload.contentSchemaVersion, lesson: validateLesson(payload.lesson) };
}
