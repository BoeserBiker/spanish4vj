// Testhilfe: erzeugt S4VJ-Container mit SYNTHETISCHEN Dummy-Daten.
// Header-Layout gemäß Krypto-Konzept §4.1 (Big Endian). Verschlüsselt wird echt
// (AES-256-GCM, AAD = Header bis einschließlich IV) mit einem Zufallsschlüssel,
// der nach dem Aufruf verworfen wird. Keine echten Inhalte, keine echten Schlüssel.
import { createCipheriv, randomBytes } from 'node:crypto';

export const TYPE = { CONTENT: 0x01, EXPORT: 0x02, KEYBLOCK: 0x03 };
export const KDF = { NONE: 0x00, ARGON2ID: 0x01, PBKDF2: 0x02 };

export function dummyPlaintext(bytes = 2048) {
  const item = { id: 'dummy-0001', de: 'Platzhalter', es: 'marcador', note: 'synthetisch' };
  let s = JSON.stringify({ synthetic: true, items: [item] });
  while (s.length < bytes) s += ' ';
  return Buffer.from(s, 'utf8');
}

function kdfParams(kdf, { m = 19456, t = 2, p = 1, iterations = 600000 } = {}) {
  if (kdf === KDF.ARGON2ID) {
    const b = Buffer.alloc(9);
    b.writeUInt32BE(m, 0);
    b.writeUInt32BE(t, 4);
    b.writeUInt8(p, 8);
    return b;
  }
  if (kdf === KDF.PBKDF2) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(iterations, 0);
    return b;
  }
  return Buffer.alloc(0);
}

/**
 * Baut einen Header. Optionen erlauben gezielt kaputte Header für Negativtests.
 */
export function buildHeader({
  type = TYPE.CONTENT,
  kdf,
  version = 0x01,
  packageVersion = 1,
  tsf,
  params = {},
  magic = 'S4VJ',
} = {}) {
  if (kdf === undefined) kdf = type === TYPE.CONTENT ? KDF.NONE : KDF.ARGON2ID;
  if (tsf === undefined) {
    tsf = type === TYPE.CONTENT ? Buffer.from('c01') : type === TYPE.KEYBLOCK ? Buffer.from('k') : randomBytes(16);
  }
  const kp = kdfParams(kdf, params);
  const fixed = Buffer.alloc(13);
  fixed.write(magic, 0, 'latin1');
  fixed.writeUInt8(version, 4);
  fixed.writeUInt8(type, 5);
  fixed.writeUInt8(kdf, 6);
  fixed.writeUInt32BE(packageVersion, 7);
  fixed.writeUInt16BE(kp.length, 11);
  const salt = kdf === KDF.NONE ? Buffer.alloc(0) : randomBytes(16);
  const tsfBuf = Buffer.concat([Buffer.from([tsf.length]), tsf]);
  const iv = randomBytes(12);
  return Buffer.concat([fixed, kp, salt, tsfBuf, iv]);
}

/** Echt verschlüsselter Dummy-Container. */
export function encryptedContainer(opts = {}, plaintext = dummyPlaintext()) {
  const header = buildHeader(opts);
  const key = randomBytes(32);
  const iv = header.subarray(header.length - 12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([header, ct]);
}

/** Gültiger Header, dahinter aber Klartext (typischer Encrypt-Bug). */
export function headerWithPlaintext(opts = {}, plaintext = dummyPlaintext()) {
  return Buffer.concat([buildHeader(opts), plaintext]);
}
