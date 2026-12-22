// unlock: Download, Freischaltung, Grant und readContainer gegen echte (In-Memory-)IndexedDB.
// Negativfälle laut Auftrag: fehlender Container, falscher Schlüssel, alter Container – plus Offline,
// Rollback, KDF-Grenzen, App-Update (D-06) und „kein Klartext auf der Platte“.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { ContentError } from '../src/core/errors.js';
import { createUnlockService } from '../src/unlock/unlock.js';
import { readLessons, loadContent } from '../src/app/content.js';
import { openCoreDb } from '../src/storage/db.js';
import { readTx, requestToPromise, writeTx } from '../src/storage/idb.js';
import { encryptedContainer, buildHeader as dummyHeader } from './helpers/s4vj-dummy.js';
import { CANARY, TEST_PASSPHRASE, fakeServer, syntheticLesson, testPackage } from './helpers/content-package.js';

const code = (c) => (error) => error instanceof ContentError && error.code === c;
const DATA = 'https://example.test/spanish4vj/data/';

function setup(server, extra = {}) {
  const factory = extra.factory ?? new IDBFactory();
  let derives = 0;
  const service = createUnlockService({
    idbFactory: () => factory,
    fetch: server.fetch,
    dataUrl: DATA,
    appBuildId: extra.appBuildId ?? 'build-1',
    requireUnlockOnAppUpdate: extra.requireUnlockOnAppUpdate ?? false,
    now: () => 1_800_000_000_000,
    ...extra.deps,
  });
  return { factory, service, derives: () => derives };
}

async function dumpCore(factory) {
  const db = await openCoreDb(factory);
  const out = {};
  for (const store of ['meta', 'packages', 'containers', 'grants', 'deviceKeys']) {
    out[store] = await readTx(db, store, (tx) => requestToPromise(tx.objectStore(store).getAll()));
  }
  db.close();
  return out;
}

async function patchContainer(factory, mutate) {
  const db = await openCoreDb(factory);
  const all = await readTx(db, 'containers', (tx) => requestToPromise(tx.objectStore('containers').getAll()));
  const changes = all.map(mutate).filter(Boolean);
  await writeTx(db, 'containers', (tx) => {
    for (const c of changes) {
      if (c.delete) tx.objectStore('containers').delete(c.delete);
      else tx.objectStore('containers').put(c);
    }
  });
  db.close();
}

test('Erststart: Status „first-run“, ohne Paket nichts lesbar', async () => {
  const { service } = setup(fakeServer());
  const status = await service.getUnlockStatus();
  assert.equal(status.unlocked, false);
  assert.equal(status.reason, 'first-run');
  assert.equal(status.state, 'none');
  await assert.rejects(service.readContainer('c01'), code('nicht-freigeschaltet'));
  await assert.rejects(service.unlockPackage(TEST_PASSPHRASE), code('fehlt'));
  await assert.rejects(service.downloadPackage(), code('fehlt'), 'Server hat kein Paket');
});

test('Ablauf: laden → freischalten → readContainer liefert die Lektionen (nur RAM), Manifest no-store', async () => {
  const pkg = await testPackage();
  const server = fakeServer(pkg);
  const { service, factory } = setup(server);
  const progress = [];
  const dl = await service.downloadPackage({ onProgress: (d, t) => progress.push(`${d}/${t}`) });
  assert.equal(dl.state, 'downloaded');
  assert.equal(dl.packageId, pkg.packageId);
  assert.deepEqual(progress, ['0/4', '1/4', '2/4', '3/4', '4/4']);
  assert.ok(server.calls.every((c) => c.cache === 'no-store'), 'Manifest und Container ohne HTTP-Cache');
  let status = await service.getUnlockStatus();
  assert.equal(status.unlocked, false);
  assert.equal(status.state, 'downloaded');

  status = await service.unlockPackage(TEST_PASSPHRASE);
  assert.equal(status.unlocked, true);
  assert.equal(status.state, 'active');
  assert.equal(status.packageVersion, 1);
  assert.deepEqual(await service.listContainers(), ['c01', 'c02', 'c03']);
  const c2 = await service.readContainer('c02');
  assert.equal(c2.lesson.lektion_id, 'T-L02');
  assert.equal(c2.lesson.multiple_choice.length, 4);

  // Neuer Dienst = App-Neustart: ohne Passphrase lesbar (Grant + Geräteschlüssel), auch OFFLINE.
  server.offline = true;
  const restarted = createUnlockService({ idbFactory: () => factory, fetch: server.fetch, dataUrl: DATA, appBuildId: 'build-1', requireUnlockOnAppUpdate: false });
  assert.equal((await restarted.getUnlockStatus()).unlocked, true);
  assert.equal((await restarted.readContainer('c03')).lesson.lektion_id, 'T-L03');
  await assert.rejects(restarted.checkForUpdate(), code('offline'));
  await assert.rejects(restarted.downloadPackage(), code('offline'));
});

test('Kein Klartext und kein Schlüsselmaterial in der Core-DB; Profil-DBs werden nicht angefasst', async () => {
  const pkg = await testPackage();
  const { service, factory } = setup(fakeServer(pkg));
  await service.downloadPackage();
  await service.unlockPackage(TEST_PASSPHRASE);
  await service.readContainer('c01');
  const core = await dumpCore(factory);
  const blob = [];
  for (const rows of Object.values(core)) {
    for (const row of rows) {
      for (const v of Object.values(row)) {
        if (v instanceof ArrayBuffer) blob.push(Buffer.from(v).toString('latin1'));
        else if (typeof v === 'string') blob.push(v);
        else if (v && typeof v === 'object' && !(v instanceof CryptoKey)) blob.push(JSON.stringify(v));
      }
    }
  }
  const text = blob.join('\n');
  assert.ok(!text.includes(CANARY), 'Klartext-Canary steht nirgends in der Core-DB');
  assert.ok(!text.includes(TEST_PASSPHRASE), 'Passphrase nicht gespeichert');
  assert.ok(!text.includes('s4vj-keyblock') && !text.includes('s4vj-content'), 'keine entschlüsselten Payloads');
  assert.equal(core.deviceKeys.length, 1);
  assert.equal(core.deviceKeys[0].key.extractable, false, 'Geräteschlüssel nicht exportierbar');
  assert.equal(core.grants.length, 1);
  assert.equal(core.grants[0].wrappedCdk.byteLength, 32 + 16, 'CDK nur verpackt (32 B + Tag)');
  const dbs = (await factory.databases()).map((d) => d.name);
  assert.deepEqual(dbs, ['s4vj-core'], 'Freischaltung legt keine Profil-DB an');
});

test('Falscher Schlüssel: falsche Passphrase schreibt nichts, Paket bleibt „downloaded“, erneut versuchbar', async () => {
  const pkg = await testPackage();
  const { service, factory } = setup(fakeServer(pkg));
  await service.downloadPackage();
  const before = await dumpCore(factory);
  await assert.rejects(service.unlockPackage('falsch-falsch-falsch'), code('passphrase-falsch'));
  await assert.rejects(service.unlockPackage(''), code('passphrase-falsch'));
  const after = await dumpCore(factory);
  assert.deepEqual(after.grants, []);
  assert.deepEqual(after.deviceKeys, []);
  assert.deepEqual(after.meta, before.meta);
  assert.equal(after.packages[0].state, 'downloaded');
  assert.equal((await service.unlockPackage(TEST_PASSPHRASE)).unlocked, true);
});

test('Falscher Schlüssel: Geräteschlüssel ersetzt (Grant nicht mehr öffnbar) → erneut freischalten', async () => {
  const pkg = await testPackage();
  const server = fakeServer(pkg);
  const { service, factory } = setup(server);
  await service.downloadPackage();
  await service.unlockPackage(TEST_PASSPHRASE);
  const db = await openCoreDb(factory);
  const otherKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await writeTx(db, 'deviceKeys', (tx) => tx.objectStore('deviceKeys').put({ id: 'dk-v1', key: otherKey, createdAt: 0 }));
  db.close();
  const restarted = createUnlockService({ idbFactory: () => factory, fetch: server.fetch, dataUrl: DATA });
  const status = await restarted.getUnlockStatus();
  assert.equal(status.unlocked, false);
  assert.equal(status.reason, 'device-key-missing');
  await assert.rejects(restarted.readContainer('c01'), code('nicht-freigeschaltet'));
  // Erneute Freischaltung funktioniert OFFLINE (Paket liegt lokal, Konzept §7.2).
  server.offline = true;
  assert.equal((await restarted.unlockPackage(TEST_PASSPHRASE)).unlocked, true);
  assert.equal((await restarted.readContainer('c01')).lesson.lektion_id, 'T-L01');
});

test('Falscher Schlüssel: Container passt nicht zum CDK des Pakets → schluessel-falsch (bzw. Freischaltung scheitert)', async () => {
  // Paket A, aber c02 stammt aus Paket B (gleiche Version, anderer CDK) – Manifest UND Keyblock-Liste nennen
  // den Hash von B. Das kann nur ein Betreiberfehler im Build sein; GCM erkennt es.
  const a = await testPackage();
  const b = await testPackage();
  const { service, factory } = setup(fakeServer(a));
  await service.downloadPackage();
  await service.unlockPackage(TEST_PASSPHRASE);
  // Lokal c02 durch c02 aus B ersetzen UND die authentifizierte Liste ist unverändert → Hash passt nicht → beschaedigt.
  await patchContainer(factory, (c) => (c.containerId === 'c02' ? { ...c, bytes: b.files[2].bytes.buffer.slice(0) } : null));
  await assert.rejects(service.readContainer('c02'), code('beschaedigt'));
  // Ohne Hash-Vorprüfung (direkter Aufruf) meldet GCM den falschen Schlüssel – siehe content-package.test.js.
  assert.equal((await service.readContainer('c01')).lesson.lektion_id, 'T-L01', 'andere Container bleiben lesbar');
});

test('Fehlender Container: lokal gelöscht → fehlt; unbekannte ID → fehlt; Nachladen repariert', async () => {
  const pkg = await testPackage();
  const server = fakeServer(pkg);
  const { service, factory } = setup(server);
  await service.downloadPackage();
  await service.unlockPackage(TEST_PASSPHRASE);
  await patchContainer(factory, (c) => (c.containerId === 'c03' ? { delete: [c.packageId, c.containerId] } : null));
  await assert.rejects(service.readContainer('c03'), code('fehlt'));
  await assert.rejects(service.readContainer('c99'), code('fehlt'));
  const lessons = await readLessons({ listContainers: service.listContainers, readContainer: service.readContainer });
  assert.deepEqual(lessons.containers.map((c) => [c.id, c.state, c.code]), [['c01', 'geladen', null], ['c02', 'geladen', null], ['c03', 'fehlt', 'fehlt']]);
  assert.equal(lessons.lessons.length, 2, 'die übrigen Lektionen bleiben nutzbar');
  // „Inhalte erneut laden“: aktives Paket, fehlende Datei wird nachgeladen, Status bleibt aktiv.
  const calls = server.calls.length;
  assert.equal((await service.downloadPackage()).state, 'active');
  assert.equal(server.calls.length - calls, 2, 'nur Manifest + fehlender Container geladen');
  assert.equal((await service.readContainer('c03')).lesson.lektion_id, 'T-L03');
});

test('Fehlender Container beim Download (404) → Paket failed, nichts aktiv; beschädigte Übertragung → 3 Versuche', async () => {
  const pkg = await testPackage();
  const server = fakeServer(pkg);
  server.files.delete('c02.s4vj');
  const { service, factory } = setup(server);
  await assert.rejects(service.downloadPackage(), code('fehlt'));
  let core = await dumpCore(factory);
  assert.equal(core.packages[0].state, 'failed');
  assert.equal(core.packages[0].failReason, 'fehlt');
  await assert.rejects(service.unlockPackage(TEST_PASSPHRASE), code('fehlt'));

  const broken = pkg.files[3].bytes.slice(); broken[broken.length - 1] ^= 1;
  server.load(pkg);
  server.set('c03.s4vj', broken);
  const before = server.calls.length;
  await assert.rejects(service.downloadPackage(), code('beschaedigt'));
  const c03calls = server.calls.slice(before).filter((c) => c.url.includes('c03.s4vj'));
  assert.equal(c03calls.length, 3, 'drei Versuche');
  assert.ok(c03calls[1].url.includes('?v='), 'mit Cache-Buster');
  core = await dumpCore(factory);
  assert.ok(!core.containers.some((c) => c.containerId === 'c03'), 'beschädigte Datei wird nicht gespeichert');
  // Fortsetzbar: nach Reparatur auf dem Server werden nur noch fehlende Dateien geholt.
  server.load(pkg);
  const before2 = server.calls.length;
  assert.equal((await service.downloadPackage()).state, 'downloaded');
  assert.deepEqual(server.calls.slice(before2).map((c) => new URL(c.url).pathname.split('/').pop()), ['manifest.json', 'c03.s4vj']);
});

test('Alter Container: Container einer älteren Paketversion im neuen Paket → veraltet; Rollback des Servers → veraltet', async () => {
  const v1 = await testPackage({ packageVersion: 1 });
  const v2 = await testPackage({ packageVersion: 2, lessons: [1, 2, 3, 4].map((n) => syntheticLesson(n)) });
  const server = fakeServer(v1);
  const { service, factory } = setup(server);
  await service.downloadPackage();
  await service.unlockPackage(TEST_PASSPHRASE);
  assert.equal((await service.getUnlockStatus()).packageVersion, 1);

  // Update auf v2 erkennen, laden: bis zur Freischaltung bleibt v1 aktiv und lesbar.
  server.load(v2);
  assert.equal((await service.checkForUpdate()).available, true);
  await service.downloadPackage();
  let status = await service.getUnlockStatus();
  assert.equal(status.unlocked, true);
  assert.equal(status.packageVersion, 1);
  assert.equal(status.updateAvailable, true);
  assert.equal(status.pendingPackageVersion, 2);
  assert.equal((await service.readContainer('c01')).lesson.lektion_id, 'T-L01');
  status = await service.unlockPackage(TEST_PASSPHRASE);
  assert.equal(status.packageVersion, 2);
  assert.equal(status.updateAvailable, false);
  assert.deepEqual(await service.listContainers(), ['c01', 'c02', 'c03', 'c04']);

  // Alter Container: c01 aus v1 wird lokal unter v2 abgelegt; auch der Hash wird „passend“ gemacht,
  // damit genau die Versionsprüfung im Header greift (Mix aus zwei Releases).
  const core = await dumpCore(factory);
  const pkgV2 = core.packages.find((p) => p.packageVersion === 2);
  const oldC01 = v1.files[1].bytes;
  const { sha256Hex } = await import('../src/crypto/content-package.js');
  const realSha = await sha256Hex(oldC01);
  const db = await openCoreDb(factory);
  await writeTx(db, ['packages', 'containers'], (tx) => {
    tx.objectStore('containers').put({ packageId: pkgV2.packageId, containerId: 'c01', bytes: oldC01.buffer.slice(0), size: oldC01.length, sha256: realSha, hashOk: true });
    tx.objectStore('packages').put({ ...pkgV2, containers: pkgV2.containers.map((c) => (c.id === 'c01' ? { ...c, size: oldC01.length, sha256: realSha } : c)) });
  });
  db.close();
  await assert.rejects(service.readContainer('c01'), code('veraltet'));
  assert.equal((await service.readContainer('c02')).lesson.lektion_id, 'T-L02');

  // Server rollt auf v1 zurück → wird nicht übernommen.
  server.load(v1);
  assert.equal((await service.checkForUpdate()).available, false);
  await assert.rejects(service.downloadPackage(), code('veraltet'));
  assert.equal((await service.getUnlockStatus()).packageVersion, 2);
});

test('Garbage Collection: aktives + genau ein Vorgängerpaket bleiben', async () => {
  const server = fakeServer();
  const { service, factory } = setup(server);
  for (const v of [1, 2, 3]) {
    server.load(await testPackage({ packageVersion: v }));
    await service.downloadPackage();
    await service.unlockPackage(TEST_PASSPHRASE);
  }
  const core = await dumpCore(factory);
  assert.deepEqual(core.packages.map((p) => [p.packageVersion, p.state]).sort(), [[2, 'superseded'], [3, 'active']]);
  assert.equal(new Set(core.containers.map((c) => c.packageId)).size, 2);
  assert.equal(core.meta.find((m) => m.key === 'highestPackageVersion').value, 3);
});

test('KDF-Grenzen: präparierter Keyblock (m = 4 GiB) wird vor der Ableitung abgelehnt, nichts geschrieben', async () => {
  const pkg = await testPackage();
  const evil = Buffer.concat([dummyHeader({ type: 3, params: { m: 0xffffffff } }), Buffer.alloc(64, 7)]);
  const { sha256Hex } = await import('../src/crypto/content-package.js');
  const manifest = structuredClone(pkg.manifest);
  manifest.containers[0] = { ...manifest.containers[0], size: evil.length, sha256: await sha256Hex(evil) };
  const server = fakeServer(pkg);
  server.set('keyblock.s4vj', evil);
  server.set('manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
  let derives = 0;
  const { service, factory } = setup(server, { deps: { derive: async () => { derives += 1; return new Uint8Array(32); } } });
  await service.downloadPackage();
  await assert.rejects(service.unlockPackage(TEST_PASSPHRASE), code('kdf-grenzen'));
  assert.equal(derives, 0);
  assert.deepEqual((await dumpCore(factory)).grants, []);
});

test('Inkonsistentes Paket (Manifest ≠ Keyblock-Liste) und Paket für neuere App werden nicht aktiviert', async () => {
  const a = await testPackage();
  const b = await testPackage();
  const { sha256Hex } = await import('../src/crypto/content-package.js');
  // Manifest von A, aber c02 aus B (Hash im Manifest passend gemacht) → Keyblock-Liste von A widerspricht.
  const manifest = structuredClone(a.manifest);
  manifest.containers[2] = { ...manifest.containers[2], size: b.files[2].bytes.length, sha256: await sha256Hex(b.files[2].bytes) };
  const server = fakeServer(a);
  server.set('c02.s4vj', b.files[2].bytes);
  server.set('manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
  const { service } = setup(server);
  await service.downloadPackage();
  await assert.rejects(service.unlockPackage(TEST_PASSPHRASE), code('inkonsistent'));
  assert.equal((await service.getUnlockStatus()).unlocked, false);

  const newer = await testPackage({ minAppSchema: 2 });
  const s2 = setup(fakeServer(newer));
  await s2.service.downloadPackage();
  await assert.rejects(s2.service.unlockPackage(TEST_PASSPHRASE), code('app-zu-alt'));
});

test('D-06: Standard (Entscheidung 8b) – Freischaltung überlebt App-Update; mit Schalter wird erneut gefragt', async () => {
  const pkg = await testPackage();
  const server = fakeServer(pkg);
  const factory = new IDBFactory();
  const s1 = setup(server, { factory, appBuildId: 'build-1' }).service;
  await s1.downloadPackage();
  await s1.unlockPackage(TEST_PASSPHRASE);
  const afterUpdate = setup(server, { factory, appBuildId: 'build-2' }).service;
  assert.equal((await afterUpdate.getUnlockStatus()).unlocked, true);
  assert.equal((await afterUpdate.readContainer('c01')).lesson.lektion_id, 'T-L01');

  const strictFactory = new IDBFactory();
  const strict1 = setup(server, { factory: strictFactory, appBuildId: 'build-1', requireUnlockOnAppUpdate: true }).service;
  await strict1.downloadPackage();
  await strict1.unlockPackage(TEST_PASSPHRASE);
  assert.equal((await strict1.getUnlockStatus()).unlocked, true);
  const strict2 = setup(server, { factory: strictFactory, appBuildId: 'build-2', requireUnlockOnAppUpdate: true }).service;
  const status = await strict2.getUnlockStatus();
  assert.equal(status.unlocked, false);
  assert.equal(status.reason, 'app-updated');
  await assert.rejects(strict2.readContainer('c01'), code('nicht-freigeschaltet'));
  assert.equal((await strict2.unlockPackage(TEST_PASSPHRASE)).unlocked, true);
});

test('Ungültige Dateien vom Server: kein JSON, falsches Manifest, als .s4vj getarnter Klartext', async () => {
  const pkg = await testPackage();
  const server = fakeServer(pkg);
  server.set('manifest.json', new TextEncoder().encode('<html>'));
  const { service } = setup(server);
  await assert.rejects(service.downloadPackage(), code('format'));
  server.set('manifest.json', new TextEncoder().encode(JSON.stringify({ ...pkg.manifest, titel: 'x' })));
  await assert.rejects(service.downloadPackage(), code('format'));
  // Ein im Manifest korrekt gehashter, aber falsch formatierter „Container“ fällt spätestens bei der Freischaltung auf.
  const fake = encryptedContainer({ type: 1, tsf: Buffer.from('c01'), packageVersion: 1 });
  const { sha256Hex } = await import('../src/crypto/content-package.js');
  const m = structuredClone(pkg.manifest);
  m.containers[1] = { ...m.containers[1], size: fake.length, sha256: await sha256Hex(fake) };
  server.load(pkg);
  server.set('manifest.json', new TextEncoder().encode(JSON.stringify(m)));
  server.set('c01.s4vj', fake);
  const s2 = setup(server).service;
  await s2.downloadPackage();
  await assert.rejects(s2.unlockPackage(TEST_PASSPHRASE), code('inkonsistent'));
});

test('content.loadContent: gesperrt / bereit mit Container-Zuständen / nichts lesbar', async () => {
  assert.deepEqual(await loadContent({ getStatus: async () => ({ unlocked: false, reason: 'first-run' }) }), { state: 'locked', lessons: [], containers: [], reason: 'first-run' });
  const ok = { lessons: [syntheticLesson(1)], containers: [{ id: 'c01', state: 'geladen', title: 'x', code: null }, { id: 'c02', state: 'fehlerhaft', title: null, code: 'beschaedigt' }] };
  const r = await loadContent({ getStatus: async () => ({ unlocked: true }), readLessons: async () => ok });
  assert.equal(r.state, 'ready');
  assert.equal(r.lessons.length, 1);
  assert.equal(r.containers[1].state, 'fehlerhaft');
  const none = await loadContent({ getStatus: async () => ({ unlocked: true }), readLessons: async () => ({ lessons: [], containers: [{ id: 'c01', state: 'fehlt', title: null, code: 'fehlt' }] }) });
  assert.equal(none.state, 'unavailable');
  assert.equal(none.containers.length, 1);
  const failing = await loadContent({ getStatus: async () => ({ unlocked: true }), readLessons: async () => { throw new ContentError('nicht-freigeschaltet', 'x'); } });
  assert.deepEqual(failing, { state: 'unavailable', lessons: [], containers: [], reason: 'nicht-freigeschaltet' });
});
