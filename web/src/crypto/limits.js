/**
 * Feste Formatgrenzen für S4VJ-Dateien (Konzept §4.1 Header-Layout, §5.1 KDF-Grenzen).
 *
 * Die Werte MÜSSEN mit `scripts/plaintext-guard.rules.json` übereinstimmen (eine Regeldatei für Hook,
 * CI, Encrypt-Skript und App). `tests/content-package.test.js` vergleicht beide, damit sie nicht
 * auseinanderlaufen. Die App liest die JSON-Datei nicht direkt, weil sie außerhalb von `web/` liegt.
 */

export const MAGIC = Object.freeze([0x53, 0x34, 0x56, 0x4a]); // "S4VJ"
export const FORMAT_VERSIONS = Object.freeze([1]);

export const TYPE = Object.freeze({ CONTENT: 0x01, EXPORT: 0x02, KEYBLOCK: 0x03 });
export const KDF = Object.freeze({ NONE: 0x00, ARGON2ID: 0x01, PBKDF2: 0x02 });

/** Erlaubte KDF-IDs je Typ (Konzept §4.1). */
export const KDF_IDS_BY_TYPE = Object.freeze({
  [TYPE.CONTENT]: Object.freeze([KDF.NONE]),
  [TYPE.EXPORT]: Object.freeze([KDF.ARGON2ID, KDF.PBKDF2]),
  [TYPE.KEYBLOCK]: Object.freeze([KDF.ARGON2ID, KDF.PBKDF2]),
});

/** Länge des KDF-Parameterblocks je KDF-ID. */
export const KDF_PARAMS_LENGTH = Object.freeze({ [KDF.NONE]: 0, [KDF.ARGON2ID]: 9, [KDF.PBKDF2]: 4 });

/**
 * KDF-Grenzen (Konzept §5.1). Untergrenze = nie schwächer als je geschrieben;
 * Obergrenze = Schutz vor präparierten Dateien (Speicher-/Rechenzeit-Angriff), wird VOR der Ableitung geprüft.
 */
export const KDF_LIMITS = Object.freeze({
  argon2id: Object.freeze({ min: Object.freeze({ m: 19456, t: 2, p: 1 }), max: Object.freeze({ m: 262144, t: 10, p: 4 }) }),
  pbkdf2: Object.freeze({ min: Object.freeze({ iterations: 600000 }), max: Object.freeze({ iterations: 10000000 }) }),
});

/** Schreibwerte V1 (Konzept §5.1; D-03 „final nach Messung“ ist offen). */
export const KDF_WRITE_DEFAULTS = Object.freeze({
  argon2id: Object.freeze({ m: 19456, t: 2, p: 1 }),
  pbkdf2: Object.freeze({ iterations: 600000 }),
});

export const SALT_LENGTH = 16;
export const IV_LENGTH = 12;
export const TAG_LENGTH = 16;
export const KEY_LENGTH = 32;

/** Typspezifisches Feld (TSF): Muster bzw. feste Länge. */
export const CONTAINER_ID_PATTERN = /^c[0-9]{2,4}$/;
export const KEYBLOCK_TSF = 'k';
export const EXPORT_TSF_LENGTH = 16;

/** Größenlimits beim Lesen (Schutz vor Unsinn/Speicherangriffen; Paket-Planwert ≤ 10 MB, Konzept §7.3). */
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_KEYBLOCK_BYTES = 64 * 1024;
export const MAX_CONTAINER_BYTES = 8 * 1024 * 1024;
export const MAX_CONTAINERS = 200;
