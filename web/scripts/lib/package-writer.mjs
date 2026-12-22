/**
 * Erzeugt ein verschlüsseltes Inhaltspaket (Container-Layout siehe src/crypto/content-package.js).
 * Läuft in Node (Encrypt-Skript, Tests, E2E). Nutzt bewusst DIESELBEN Module wie die App
 * (Header, KDF, AES-GCM) und prüft das Ergebnis per Round-Trip mit dem App-Leser (Konzept R-06, §6.4).
 *
 * Es werden nur Chiffrate und ein neutrales Manifest zurückgegeben; Klartext und Schlüssel bleiben im RAM.
 */
import { webcrypto } from 'node:crypto';
import { buildHeader } from '../../src/crypto/header.js';
import { deriveKeyBytes } from '../../src/crypto/kdf.js';
import { KDF, KDF_WRITE_DEFAULTS, IV_LENGTH, KEY_LENGTH, SALT_LENGTH, TYPE } from '../../src/crypto/limits.js';
import {
  CONTENT_FORMAT, KEYBLOCK_FORMAT, MANIFEST_FORMAT_VERSION, PAYLOAD_VERSION, assertManifestMatchesKeyblock,
  bytesToBase64, decryptContainer, encodePayload, gcmEncrypt, importAesKey, openKeyblock, sha256Hex, validateLesson, validateManifest,
} from '../../src/crypto/content-package.js';

const subtle = webcrypto.subtle;
const random = (n) => webcrypto.getRandomValues(new Uint8Array(n));

export const CONTENT_SCHEMA_VERSION = 1;
export const MIN_APP_SCHEMA = 1;

/**
 * @param {object} o
 * @param {object[]} o.lessons           Lektionen (Schema inhalte_roh/README_schema.md)
 * @param {string} o.passphrase          Freischalt-Passphrase (FP)
 * @param {number} o.packageVersion      monoton steigend (Konzept §4.3)
 * @param {'argon2id'|'pbkdf2'} [o.kdf]  Standard argon2id (D-03); PBKDF2 nur explizit
 * @param {object} [o.kdfParams]         Standard: Schreibwerte V1
 * @param {string} [o.createdAt]
 * @param {number} [o.contentSchemaVersion]
 * @param {number} [o.minAppSchema]
 * @returns {Promise<{files: {name: string, bytes: Uint8Array}[], manifest: object, manifestText: string, packageId: string}>}
 */
export async function buildContentPackage(o) {
  const {
    lessons, passphrase, packageVersion, kdf = 'argon2id', createdAt = new Date().toISOString(),
    contentSchemaVersion = CONTENT_SCHEMA_VERSION, minAppSchema = MIN_APP_SCHEMA,
  } = o;
  if (!Array.isArray(lessons) || lessons.length === 0) throw new Error('Keine Lektionen übergeben.');
  if (lessons.length > 999) throw new Error('Zu viele Lektionen.');
  if (!Number.isInteger(packageVersion) || packageVersion < 1) throw new Error('packageVersion muss eine ganze Zahl ≥ 1 sein.');
  const kdfId = kdf === 'argon2id' ? KDF.ARGON2ID : kdf === 'pbkdf2' ? KDF.PBKDF2 : null;
  if (kdfId === null) throw new Error(`Unbekannte KDF: ${kdf}`);
  const kdfParams = o.kdfParams ?? KDF_WRITE_DEFAULTS[kdf];

  const ids = new Set();
  for (const lesson of lessons) {
    validateLesson(lesson);
    if (ids.has(lesson.lektion_id)) throw new Error('Doppelte lektion_id im Paket.');
    ids.add(lesson.lektion_id);
  }

  // 1) Inhaltscontainer: frischer CDK je Release (E3), frischer IV je Container.
  const cdkRaw = random(KEY_LENGTH);
  const cdk = await importAesKey(cdkRaw, ['encrypt', 'decrypt'], subtle);
  const files = [];
  const list = [];
  for (const [index, lesson] of lessons.entries()) {
    const containerId = `c${String(index + 1).padStart(2, '0')}`;
    const header = buildHeader({ type: TYPE.CONTENT, kdfId: KDF.NONE, packageVersion, tsf: containerId, iv: random(IV_LENGTH) });
    const plain = encodePayload({ format: CONTENT_FORMAT, payloadVersion: PAYLOAD_VERSION, containerId, contentSchemaVersion, kind: 'lesson', lesson });
    const ct = await gcmEncrypt(cdk, header.subarray(header.length - IV_LENGTH), plain, header, subtle);
    plain.fill(0);
    const bytes = concat(header, ct);
    const entry = { id: containerId, size: bytes.length, sha256: await sha256Hex(bytes, subtle) };
    list.push(entry);
    files.push({ name: `${containerId}.s4vj`, bytes });
  }

  // 2) Keyblock: KEK_pkg = KDF(FP, frischer Salt), wrappt CDK + authentifizierte Containerliste.
  const salt = random(SALT_LENGTH);
  const kbHeader = buildHeader({ type: TYPE.KEYBLOCK, kdfId, packageVersion, kdfParams, salt, tsf: 'k', iv: random(IV_LENGTH) });
  const kekRaw = await deriveKeyBytes({ kdfId, kdfParams, salt, passphrase, subtle });
  const kek = await importAesKey(kekRaw, ['encrypt'], subtle);
  kekRaw.fill(0);
  const kbPlain = encodePayload({
    format: KEYBLOCK_FORMAT, payloadVersion: PAYLOAD_VERSION, cdk: bytesToBase64(cdkRaw), packageVersion,
    contentSchemaVersion, minAppSchema, containers: list, createdAt, idHistoryContainer: null,
  });
  cdkRaw.fill(0);
  const keyblock = concat(kbHeader, await gcmEncrypt(kek, kbHeader.subarray(kbHeader.length - IV_LENGTH), kbPlain, kbHeader, subtle));
  kbPlain.fill(0);
  const packageId = await sha256Hex(keyblock, subtle);
  files.unshift({ name: 'keyblock.s4vj', bytes: keyblock });

  const manifest = {
    formatVersion: MANIFEST_FORMAT_VERSION,
    packageVersion,
    containers: [{ id: 'k', file: 'keyblock.s4vj', size: keyblock.length, sha256: packageId }, ...list.map((c) => ({ id: c.id, file: `${c.id}.s4vj`, size: c.size, sha256: c.sha256 }))],
  };

  // 3) Selbsttest mit dem App-Leser: Keyblock öffnen, Liste ≡ Manifest, jeden Container entschlüsseln und vergleichen.
  const info = validateManifest(manifest);
  const opened = await openKeyblock(keyblock, passphrase, { derive: (input) => deriveKeyBytes({ ...input, subtle }), subtle });
  assertManifestMatchesKeyblock(info, opened.payload);
  const readKey = await importAesKey(opened.cdkRaw, ['decrypt'], subtle);
  opened.cdkRaw.fill(0);
  for (const [index, c] of list.entries()) {
    const back = await decryptContainer(files[index + 1].bytes, readKey, { containerId: c.id, packageVersion, subtle });
    if (JSON.stringify(back.lesson) !== JSON.stringify(lessons[index])) throw new Error(`Selbsttest fehlgeschlagen (${c.id}).`);
  }

  return { files, manifest, manifestText: `${JSON.stringify(manifest, null, 2)}\n`, packageId };
}

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
