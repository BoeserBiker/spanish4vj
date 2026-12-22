/**
 * S4VJ-Header lesen und schreiben (Konzept §4.1, normativ; Big Endian).
 *
 *   0  4  Magic "S4VJ"          7  4  packageVersion (u32)      13+k  16  Salt (nur mit KDF)
 *   4  1  Formatversion 0x01   11  2  Länge k KDF-Parameter     …   1+n  TSF (Länge + Bytes)
 *   5  1  Typ                  13  k  KDF-Parameter             …    12  IV
 *   6  1  KDF-ID                                                Rest       Chiffrat + 16 B GCM-Tag
 *
 * Der komplette Header bis einschließlich IV ist AAD. Alle Prüfungen laufen VOR jeder Ableitung oder
 * Entschlüsselung (Schicht S1, Konzept §5.4) – präparierte Dateien lösen keinen teuren KDF-Lauf aus.
 */
import { ContentError } from '../core/errors.js';
import {
  CONTAINER_ID_PATTERN, EXPORT_TSF_LENGTH, FORMAT_VERSIONS, IV_LENGTH, KDF, KDF_IDS_BY_TYPE, KDF_LIMITS,
  KDF_PARAMS_LENGTH, KEYBLOCK_TSF, MAGIC, SALT_LENGTH, TAG_LENGTH, TYPE,
} from './limits.js';

const FIXED_LENGTH = 13;
const latin1 = (bytes) => String.fromCharCode(...bytes);
const formatError = (detail) => new ContentError('format', `Die Inhaltsdatei hat kein gültiges Format (${detail}).`);

/** @param {ArrayBuffer|ArrayBufferView} input */
export function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw formatError('keine Binärdaten');
}

/**
 * Prüft KDF-Parameter gegen die Grenzen (Konzept §5.1). Wirft `kdf-grenzen`.
 * @param {number} kdfId
 * @param {{m?: number, t?: number, p?: number, iterations?: number}|null} params
 */
export function checkKdfLimits(kdfId, params) {
  const out = () => new ContentError('kdf-grenzen', 'Die Schlüsselableitung der Inhaltsdatei liegt außerhalb der erlaubten Grenzen.');
  const within = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (kdfId === KDF.ARGON2ID) {
    const { min, max } = KDF_LIMITS.argon2id;
    if (!params || !within(params.m, min.m, max.m) || !within(params.t, min.t, max.t) || !within(params.p, min.p, max.p)) throw out();
    // Argon2: m ≥ 8·p (RFC 9106 §3.1) – bei den Grenzen oben immer erfüllt, trotzdem explizit.
    if (params.m < 8 * params.p) throw out();
    return;
  }
  if (kdfId === KDF.PBKDF2) {
    const { min, max } = KDF_LIMITS.pbkdf2;
    if (!params || !within(params.iterations, min.iterations, max.iterations)) throw out();
    return;
  }
  if (kdfId === KDF.NONE) {
    if (params) throw out();
    return;
  }
  throw out();
}

/**
 * @typedef {object} S4vjHeader
 * @property {number} formatVersion
 * @property {number} type
 * @property {number} kdfId
 * @property {number} packageVersion
 * @property {{m: number, t: number, p: number}|{iterations: number}|null} kdfParams
 * @property {Uint8Array|null} salt
 * @property {string|Uint8Array} tsf          Container-ID ('c01'), 'k' oder KCV (Export, Bytes)
 * @property {Uint8Array} iv
 * @property {Uint8Array} header             Bytes 0 … IV (= AAD)
 * @property {Uint8Array} body               Chiffrat + Tag
 */

/**
 * Liest und prüft einen Header. Wirft ContentError `format` oder `kdf-grenzen`.
 * @param {ArrayBuffer|ArrayBufferView} input
 * @param {{expectType?: number}} [options]
 * @returns {S4vjHeader}
 */
export function parseHeader(input, { expectType } = {}) {
  const bytes = toBytes(input);
  if (bytes.length < FIXED_LENGTH) throw formatError('zu kurz');
  for (let i = 0; i < MAGIC.length; i += 1) if (bytes[i] !== MAGIC[i]) throw formatError('Kennung fehlt');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const formatVersion = bytes[4];
  if (!FORMAT_VERSIONS.includes(formatVersion)) throw formatError(`Formatversion ${formatVersion} unbekannt`);
  const type = bytes[5];
  if (!(type in KDF_IDS_BY_TYPE)) throw formatError('Dateityp unbekannt');
  if (expectType !== undefined && type !== expectType) throw formatError('falscher Dateityp');
  const kdfId = bytes[6];
  if (!KDF_IDS_BY_TYPE[type].includes(kdfId)) throw formatError('Schlüsselableitung passt nicht zum Dateityp');
  const packageVersion = view.getUint32(7);
  const k = view.getUint16(11);
  if (k !== KDF_PARAMS_LENGTH[kdfId]) throw formatError('Länge der KDF-Parameter');
  let offset = FIXED_LENGTH;
  if (bytes.length < offset + k) throw formatError('zu kurz');
  let kdfParams = null;
  if (kdfId === KDF.ARGON2ID) kdfParams = { m: view.getUint32(offset), t: view.getUint32(offset + 4), p: bytes[offset + 8] };
  else if (kdfId === KDF.PBKDF2) kdfParams = { iterations: view.getUint32(offset) };
  offset += k;
  checkKdfLimits(kdfId, kdfParams);
  let salt = null;
  if (kdfId !== KDF.NONE) {
    if (bytes.length < offset + SALT_LENGTH) throw formatError('zu kurz');
    salt = bytes.slice(offset, offset + SALT_LENGTH);
    offset += SALT_LENGTH;
  }
  if (bytes.length < offset + 1) throw formatError('zu kurz');
  const n = bytes[offset];
  offset += 1;
  if (bytes.length < offset + n) throw formatError('zu kurz');
  const tsfBytes = bytes.slice(offset, offset + n);
  offset += n;
  let tsf;
  if (type === TYPE.CONTENT) {
    tsf = latin1(tsfBytes);
    if (!CONTAINER_ID_PATTERN.test(tsf)) throw formatError('Container-ID ungültig');
    if (packageVersion < 1) throw formatError('Paketversion fehlt');
  } else if (type === TYPE.KEYBLOCK) {
    tsf = latin1(tsfBytes);
    if (tsf !== KEYBLOCK_TSF) throw formatError('Keyblock-Kennung ungültig');
    if (packageVersion < 1) throw formatError('Paketversion fehlt');
  } else {
    if (n !== EXPORT_TSF_LENGTH) throw formatError('Prüfwert-Länge');
    tsf = tsfBytes;
  }
  if (bytes.length < offset + IV_LENGTH) throw formatError('zu kurz');
  const iv = bytes.slice(offset, offset + IV_LENGTH);
  offset += IV_LENGTH;
  if (bytes.length < offset + TAG_LENGTH + 1) throw formatError('kein Chiffrat');
  return {
    formatVersion, type, kdfId, packageVersion, kdfParams, salt, tsf, iv,
    header: bytes.subarray(0, offset),
    body: bytes.subarray(offset),
  };
}

/**
 * Baut einen Header (Encrypt-Skript, Tests). Prüft dieselben Regeln wie `parseHeader` durch Rückparsen.
 * @param {{type: number, kdfId: number, packageVersion: number, kdfParams?: object|null, salt?: Uint8Array|null,
 *          tsf: string|Uint8Array, iv: Uint8Array, formatVersion?: number}} h
 * @returns {Uint8Array}
 */
export function buildHeader(h) {
  const { type, kdfId, packageVersion, kdfParams = null, salt = null, tsf, iv, formatVersion = FORMAT_VERSIONS[FORMAT_VERSIONS.length - 1] } = h;
  const k = KDF_PARAMS_LENGTH[kdfId];
  if (k === undefined) throw new TypeError('kdfId unbekannt');
  const tsfBytes = typeof tsf === 'string' ? Uint8Array.from(tsf, (ch) => ch.charCodeAt(0)) : tsf;
  const saltLen = kdfId === KDF.NONE ? 0 : SALT_LENGTH;
  if (saltLen && (!salt || salt.length !== SALT_LENGTH)) throw new TypeError('Salt fehlt/falsch');
  if (!iv || iv.length !== IV_LENGTH) throw new TypeError('IV fehlt/falsch');
  const out = new Uint8Array(FIXED_LENGTH + k + saltLen + 1 + tsfBytes.length + IV_LENGTH);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  out[4] = formatVersion;
  out[5] = type;
  out[6] = kdfId;
  view.setUint32(7, packageVersion);
  view.setUint16(11, k);
  let offset = FIXED_LENGTH;
  if (kdfId === KDF.ARGON2ID) {
    view.setUint32(offset, kdfParams.m);
    view.setUint32(offset + 4, kdfParams.t);
    out[offset + 8] = kdfParams.p;
  } else if (kdfId === KDF.PBKDF2) {
    view.setUint32(offset, kdfParams.iterations);
  }
  offset += k;
  if (saltLen) { out.set(salt, offset); offset += saltLen; }
  out[offset] = tsfBytes.length;
  out.set(tsfBytes, offset + 1);
  offset += 1 + tsfBytes.length;
  out.set(iv, offset);
  return out;
}
