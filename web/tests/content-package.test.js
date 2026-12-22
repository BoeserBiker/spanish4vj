// Container-Layout, Header, KDF-Grenzen und Lese-Logik ohne IndexedDB (Konzept §4.1/§4.2/§5.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { argon2Sync, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ContentError } from '../src/core/errors.js';
import { buildHeader, checkKdfLimits, parseHeader } from '../src/crypto/header.js';
import { deriveKeyBytes } from '../src/crypto/kdf.js';
import {
  KDF, KDF_IDS_BY_TYPE, KDF_LIMITS, KDF_PARAMS_LENGTH, SALT_LENGTH, IV_LENGTH, TAG_LENGTH, TYPE,
} from '../src/crypto/limits.js';
import {
  assertManifestMatchesKeyblock, decryptContainer, importAesKey, openKeyblock, sha256Hex, validateManifest,
} from '../src/crypto/content-package.js';
import { buildContentPackage } from '../scripts/lib/package-writer.mjs';
import { encryptedContainer, buildHeader as dummyHeader } from './helpers/s4vj-dummy.js';
import { TEST_PASSPHRASE, syntheticLesson, testPackage } from './helpers/content-package.js';

const derive = (input) => deriveKeyBytes(input);
const code = (c) => (error) => error instanceof ContentError && error.code === c;

test('Grenzwerte der App = Regeldatei des Klartext-Guards (eine Regeldatei, Konzept §6.1)', async () => {
  const rules = JSON.parse(await readFile(new URL('../../scripts/plaintext-guard.rules.json', import.meta.url), 'utf8'));
  assert.deepEqual(rules.header.versions, [1]);
  assert.equal(rules.header.magic, 'S4VJ');
  assert.equal(rules.header.saltLength, SALT_LENGTH);
  assert.equal(rules.header.ivLength, IV_LENGTH);
  assert.equal(rules.header.tagLength, TAG_LENGTH);
  for (const [type, spec] of Object.entries(rules.header.types)) assert.deepEqual([...KDF_IDS_BY_TYPE[type]], spec.kdfIds, `Typ ${type}`);
  for (const [id, spec] of Object.entries(rules.header.kdf)) assert.equal(KDF_PARAMS_LENGTH[id], spec.paramsLength, `KDF ${id}`);
  assert.deepEqual(KDF_LIMITS.argon2id.min, rules.header.kdf['1'].min);
  assert.deepEqual(KDF_LIMITS.argon2id.max, rules.header.kdf['1'].max);
  assert.deepEqual(KDF_LIMITS.pbkdf2.min, rules.header.kdf['2'].min);
  assert.deepEqual(KDF_LIMITS.pbkdf2.max, rules.header.kdf['2'].max);
});

test('Header: Round-Trip und Kompatibilität mit dem Dummy-Generator des Guards', () => {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const h = buildHeader({ type: TYPE.KEYBLOCK, kdfId: KDF.ARGON2ID, packageVersion: 7, kdfParams: { m: 19456, t: 2, p: 1 }, salt, tsf: 'k', iv });
  assert.equal(h.length, 13 + 9 + 16 + 2 + 12);
  const withBody = new Uint8Array([...h, ...randomBytes(40)]);
  const p = parseHeader(withBody);
  assert.equal(p.type, TYPE.KEYBLOCK);
  assert.equal(p.packageVersion, 7);
  assert.deepEqual(p.kdfParams, { m: 19456, t: 2, p: 1 });
  assert.deepEqual([...p.salt], [...salt]);
  assert.deepEqual([...p.iv], [...iv]);
  assert.equal(p.tsf, 'k');
  assert.equal(p.body.length, 40);
  // Container aus dem unabhängigen Test-Generator (tests/helpers/s4vj-dummy.js) werden genauso gelesen.
  const dummy = parseHeader(encryptedContainer({ type: 1 }));
  assert.equal(dummy.tsf, 'c01');
  assert.equal(dummy.kdfId, KDF.NONE);
});

test('Header-Negativfälle: Magic, Version, Typ, KDF je Typ, Länge, Container-ID', () => {
  const body = randomBytes(64);
  const bad = (opts) => Buffer.concat([dummyHeader(opts), body]);
  assert.throws(() => parseHeader(bad({ magic: 'S4VX' })), code('format'));
  assert.throws(() => parseHeader(bad({ version: 2 })), code('format'));
  assert.throws(() => parseHeader(bad({ type: 0x07 })), code('format'));
  assert.throws(() => parseHeader(bad({ type: 1, kdf: KDF.ARGON2ID })), code('format'), 'Inhaltscontainer mit KDF');
  assert.throws(() => parseHeader(bad({ type: 3, kdf: KDF.NONE })), code('format'), 'Keyblock ohne KDF');
  assert.throws(() => parseHeader(bad({ type: 1, tsf: Buffer.from('x1') })), code('format'));
  assert.throws(() => parseHeader(bad({ type: 3, tsf: Buffer.from('kk') })), code('format'));
  assert.throws(() => parseHeader(bad({ type: 1, packageVersion: 0 })), code('format'));
  assert.throws(() => parseHeader(dummyHeader({ type: 1 })), code('format'), 'ohne Chiffrat');
  assert.throws(() => parseHeader(new Uint8Array(5)), code('format'));
  assert.throws(() => parseHeader(bad({ type: 1 }), { expectType: TYPE.KEYBLOCK }), code('format'), 'falscher Typ');
});

test('KDF-Grenzen: außerhalb → kdf-grenzen, geprüft VOR jeder Ableitung', async () => {
  const body = randomBytes(64);
  for (const params of [{ m: 19455 }, { m: 262145 }, { t: 1 }, { t: 11 }, { p: 0 }, { p: 5 }, { m: 4 * 1024 * 1024 }]) {
    assert.throws(() => parseHeader(Buffer.concat([dummyHeader({ type: 3, params }), body])), code('kdf-grenzen'), JSON.stringify(params));
  }
  for (const iterations of [599999, 10000001, 1000]) {
    assert.throws(() => parseHeader(Buffer.concat([dummyHeader({ type: 3, kdf: KDF.PBKDF2, params: { iterations } }), body])), code('kdf-grenzen'), String(iterations));
  }
  // Grenzwerte selbst sind erlaubt.
  checkKdfLimits(KDF.ARGON2ID, { m: 19456, t: 2, p: 1 });
  checkKdfLimits(KDF.ARGON2ID, { m: 262144, t: 10, p: 4 });
  checkKdfLimits(KDF.PBKDF2, { iterations: 600000 });
  checkKdfLimits(KDF.PBKDF2, { iterations: 10000000 });
  // Präparierter Keyblock mit m = 4 GiB: die Ableitung wird nie aufgerufen.
  let called = 0;
  const evil = Buffer.concat([dummyHeader({ type: 3, params: { m: 0xffffffff } }), body]);
  await assert.rejects(openKeyblock(evil, 'x', { derive: async () => { called += 1; return new Uint8Array(32); } }), code('kdf-grenzen'));
  assert.equal(called, 0);
  // Auch direkter Aufruf der KDF ist abgesichert.
  await assert.rejects(deriveKeyBytes({ kdfId: KDF.PBKDF2, kdfParams: { iterations: 1 }, salt: new Uint8Array(16), passphrase: 'x' }), code('kdf-grenzen'));
});

test('Argon2id (hash-wasm, App) = Argon2id (node:crypto, unabhängige Implementierung)', async () => {
  const salt = new Uint8Array(randomBytes(16));
  const passphrase = 'Paßwort-Ünïcödé-Test';
  const app = await deriveKeyBytes({ kdfId: KDF.ARGON2ID, kdfParams: { m: 19456, t: 2, p: 1 }, salt, passphrase });
  const ref = argon2Sync('argon2id', { message: Buffer.from(passphrase.normalize('NFC'), 'utf8'), nonce: Buffer.from(salt), parallelism: 1, tagLength: 32, memory: 19456, passes: 2 });
  assert.deepEqual(Buffer.from(app), ref);
  // NFC: zusammengesetzte und vorkomponierte Schreibweise ergeben denselben Schlüssel (iOS vs. Desktop).
  const nfd = await deriveKeyBytes({ kdfId: KDF.ARGON2ID, kdfParams: { m: 19456, t: 2, p: 1 }, salt, passphrase: passphrase.normalize('NFD') });
  assert.deepEqual(Buffer.from(nfd), ref);
});

test('Paket: Writer → App-Leser Round-Trip (Argon2id), Manifest neutral, Liste authentifiziert', async () => {
  const lessons = [syntheticLesson(1), syntheticLesson(2)];
  const pkg = await buildContentPackage({ lessons, passphrase: TEST_PASSPHRASE, packageVersion: 3 });
  assert.deepEqual(pkg.files.map((f) => f.name), ['keyblock.s4vj', 'c01.s4vj', 'c02.s4vj']);
  assert.deepEqual(Object.keys(pkg.manifest), ['formatVersion', 'packageVersion', 'containers']);
  assert.ok(!pkg.manifestText.includes('Testlektion'), 'Manifest ohne Titel/Inhalte');
  const info = validateManifest(pkg.manifest);
  assert.equal(info.packageId, await sha256Hex(pkg.files[0].bytes));
  const opened = await openKeyblock(pkg.files[0].bytes, TEST_PASSPHRASE, { derive });
  assert.equal(opened.header.kdfId, KDF.ARGON2ID);
  assert.equal(opened.payload.cdk, undefined, 'Rohschlüssel nicht im Payload-Objekt');
  assertManifestMatchesKeyblock(info, opened.payload);
  const cdk = await importAesKey(opened.cdkRaw);
  for (const [i, f] of pkg.files.slice(1).entries()) {
    const back = await decryptContainer(f.bytes, cdk, { containerId: `c0${i + 1}`, packageVersion: 3 });
    assert.deepEqual(back.lesson, lessons[i]);
  }
});

test('Falsche Passphrase → passphrase-falsch; leere Passphrase abgelehnt', async () => {
  const pkg = await testPackage();
  await assert.rejects(openKeyblock(pkg.files[0].bytes, `${TEST_PASSPHRASE}x`, { derive }), code('passphrase-falsch'));
  await assert.rejects(openKeyblock(pkg.files[0].bytes, '', { derive }), code('passphrase-falsch'));
});

test('Container: falscher Schlüssel, alter Container, vertauschte ID, manipuliert', async () => {
  const v1 = await testPackage({ packageVersion: 1 });
  const v2 = await testPackage({ packageVersion: 2 });
  const key1 = await importAesKey((await openKeyblock(v1.files[0].bytes, TEST_PASSPHRASE, { derive })).cdkRaw);
  const key2 = await importAesKey((await openKeyblock(v2.files[0].bytes, TEST_PASSPHRASE, { derive })).cdkRaw);
  const c01v1 = v1.files[1].bytes;
  const c01v2 = v2.files[1].bytes;
  // Falscher Schlüssel: Container aus v2 mit dem Schlüssel aus v1 (gleiche Version erzwungen).
  const v2as1 = await testPackage({ packageVersion: 1 });
  await assert.rejects(decryptContainer(v2as1.files[1].bytes, key1, { containerId: 'c01', packageVersion: 1 }), code('schluessel-falsch'));
  // Alter Container: c01 aus v1 im aktiven Paket v2.
  await assert.rejects(decryptContainer(c01v1, key2, { containerId: 'c01', packageVersion: 2 }), code('veraltet'));
  // Vertauscht: c01 an Stelle c02.
  await assert.rejects(decryptContainer(c01v2, key2, { containerId: 'c02', packageVersion: 2 }), code('format'));
  // Manipuliertes Chiffrat bzw. manipulierter Header (AAD) → GCM schlägt an.
  const flipped = c01v2.slice(); flipped[flipped.length - 1] ^= 1;
  await assert.rejects(decryptContainer(flipped, key2, { containerId: 'c01', packageVersion: 2 }), code('schluessel-falsch'));
  const headerFlip = c01v2.slice(); headerFlip[20] ^= 1; // IV (Teil der AAD)
  await assert.rejects(decryptContainer(headerFlip, key2, { containerId: 'c01', packageVersion: 2 }), code('schluessel-falsch'));
  // Gültig:
  assert.equal((await decryptContainer(c01v2, key2, { containerId: 'c01', packageVersion: 2 })).lesson.lektion_id, 'T-L01');
});

test('Manifest-Prüfung (P9-konform) und Abgleich mit dem Keyblock', async () => {
  const pkg = await testPackage();
  const m = structuredClone(pkg.manifest);
  assert.throws(() => validateManifest({ ...m, title: 'x' }), code('format'));
  assert.throws(() => validateManifest({ ...m, formatVersion: 2 }), code('format'));
  assert.throws(() => validateManifest({ ...m, containers: m.containers.filter((c) => c.id !== 'k') }), code('format'));
  assert.throws(() => validateManifest({ ...m, containers: [...m.containers, m.containers[1]] }), code('format'));
  assert.throws(() => validateManifest({ ...m, containers: m.containers.map((c) => (c.id === 'c01' ? { ...c, file: 'x.s4vj' } : c)) }), code('format'));
  const opened = await openKeyblock(pkg.files[0].bytes, TEST_PASSPHRASE, { derive });
  const tampered = { ...m, containers: m.containers.map((c) => (c.id === 'c02' ? { ...c, sha256: 'a'.repeat(64) } : c)) };
  assert.throws(() => assertManifestMatchesKeyblock(validateManifest(tampered), opened.payload), code('inkonsistent'));
  assert.throws(() => assertManifestMatchesKeyblock(validateManifest({ ...m, packageVersion: 9 }), opened.payload), code('inkonsistent'));
});

test('Writer: Eingaben werden geprüft (keine Lektionen, doppelte IDs, ungültige Lektion, Version)', async () => {
  await assert.rejects(buildContentPackage({ lessons: [], passphrase: 'x', packageVersion: 1, kdf: 'pbkdf2' }));
  await assert.rejects(buildContentPackage({ lessons: [syntheticLesson(1), syntheticLesson(1)], passphrase: 'x', packageVersion: 1, kdf: 'pbkdf2' }));
  await assert.rejects(buildContentPackage({ lessons: [{ titel: 'ohne id' }], passphrase: 'x', packageVersion: 1, kdf: 'pbkdf2' }));
  await assert.rejects(buildContentPackage({ lessons: [syntheticLesson(1)], passphrase: 'x', packageVersion: 0, kdf: 'pbkdf2' }));
  await assert.rejects(buildContentPackage({ lessons: [syntheticLesson(1)], passphrase: 'x', packageVersion: 1, kdf: 'pbkdf2', kdfParams: { iterations: 1000 } }), code('kdf-grenzen'));
});
