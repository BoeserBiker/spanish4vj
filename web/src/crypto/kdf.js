/**
 * Schlüsselableitung (Konzept §2.1/§2.2): Argon2id (WASM, hash-wasm) primär, PBKDF2-HMAC-SHA256 nur,
 * wenn die Datei selbst `kdfId = 0x02` trägt – nie ein stiller Wechsel (DM F9, EI E-X02).
 *
 * Passphrasen werden vor der Ableitung Unicode-NFC-normalisiert und als UTF-8 kodiert, damit dieselbe
 * Eingabe auf allen Geräten (iOS-Tastatur, Desktop) dieselben Bytes ergibt. Das Encrypt-Skript nutzt
 * genau diese Funktion (Round-Trip mit der App-Implementierung, Konzept R-06).
 *
 * Ausführungskontext: Window oder Dedicated Worker (E8). Für die App siehe `kdf-client.js`.
 */
import { argon2id } from 'hash-wasm';
import { ContentError } from '../core/errors.js';
import { checkKdfLimits } from './header.js';
import { KDF, KEY_LENGTH, SALT_LENGTH } from './limits.js';

/** @param {string} passphrase */
export function passphraseBytes(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new ContentError('passphrase-falsch', 'Bitte die Freischalt-Passphrase eingeben.');
  }
  return new TextEncoder().encode(passphrase.normalize('NFC'));
}

/**
 * @param {{kdfId: number, kdfParams: object, salt: Uint8Array, passphrase: string, subtle?: SubtleCrypto}} input
 * @returns {Promise<Uint8Array>} 32 Byte (KEK bzw. IKM)
 */
export async function deriveKeyBytes({ kdfId, kdfParams, salt, passphrase, subtle = globalThis.crypto.subtle }) {
  checkKdfLimits(kdfId, kdfParams); // zweite Verteidigungslinie, falls jemand am Parser vorbei ruft
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_LENGTH) throw new ContentError('format', 'Die Inhaltsdatei hat kein gültiges Format (Salt).');
  const password = passphraseBytes(passphrase);
  try {
    if (kdfId === KDF.ARGON2ID) {
      return await argon2id({
        password, salt, parallelism: kdfParams.p, iterations: kdfParams.t, memorySize: kdfParams.m,
        hashLength: KEY_LENGTH, outputType: 'binary',
      });
    }
    if (kdfId === KDF.PBKDF2) {
      const base = await subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
      const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: kdfParams.iterations }, base, KEY_LENGTH * 8);
      return new Uint8Array(bits);
    }
  } finally {
    password.fill(0); // Best-Effort (Konzept §2.6)
  }
  throw new ContentError('format', 'Die Inhaltsdatei hat kein gültiges Format (Schlüsselableitung).');
}
