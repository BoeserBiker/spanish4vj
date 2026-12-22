import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { openProgressStore, plainCodec } from '../src/storage/progress-store.js';
import { openProfileDb, profileDbName, CORE_DB_NAME } from '../src/storage/db.js';
import { requestToPromise, readTx, writeTx } from '../src/storage/idb.js';
import { SCHEMA_VERSION } from '../src/storage/schema.js';
import { DAY_MS } from '../src/storage/srs.js';
import { ProfileNotFoundError, SchemaVersionError, StorageValidationError } from '../src/core/errors.js';

/** Testumgebung: eigene In-Memory-IndexedDB, steuerbare Uhr, deterministische IDs. */
function env(start = Date.UTC(2026, 11, 22, 8, 0, 0)) {
  const factory = new IDBFactory();
  const clock = { t: start };
  let n = 0;
  const options = (extra = {}) => ({
    indexedDB: factory,
    now: () => clock.t,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ...extra,
  });
  return { factory, clock, options, open: (extra) => openProgressStore(options(extra)) };
}

const MC = 'A1-L01:mc:0';
const CARD = 'A1-L01:card:0';

test('Profil anlegen: Registry-Eintrag mit schemaVersion, erstes Profil wird aktiv', async () => {
  const e = env();
  const store = await e.open();
  assert.deepEqual(await store.listProfiles(), []);
  assert.equal(await store.getActiveProfileId(), null);

  const a = await store.createProfile({ displayName: '  Profil   A ', color: 'terracotta', monogram: 'A' });
  assert.equal(a.displayName, 'Profil A');
  assert.equal(a.schemaVersion, SCHEMA_VERSION);
  assert.equal(a.color, 'terracotta');
  assert.equal(a.sortOrder, 0);
  assert.equal(await store.getActiveProfileId(), a.profileId, 'erstes Profil wird automatisch aktiv');

  const b = await store.createProfile({ displayName: 'Profil B' });
  assert.equal(b.sortOrder, 1);
  assert.equal(await store.getActiveProfileId(), a.profileId, 'weiteres Profil ändert das aktive nicht');
  assert.deepEqual((await store.listProfiles()).map((p) => p.displayName), ['Profil A', 'Profil B']);
  await store.close();
});

test('Profil anlegen: Validierung (leer, zu lang, Duplikat ohne Groß/Klein)', async () => {
  const store = await env().open();
  await assert.rejects(store.createProfile({ displayName: '   ' }), StorageValidationError);
  await assert.rejects(store.createProfile({ displayName: 'x'.repeat(41) }), StorageValidationError);
  await assert.rejects(store.createProfile({}), StorageValidationError);
  await store.createProfile({ displayName: 'Profil A' });
  await assert.rejects(store.createProfile({ displayName: 'profil a' }), /gibt es schon/);
  assert.equal((await store.listProfiles()).length, 1, 'kein halbes Profil nach Fehler');
  await store.close();
});

test('Jedes Profil hat eine eigene Datenbank mit schemaVersion + profileId in der Meta', async () => {
  const e = env();
  const store = await e.open();
  const a = await store.createProfile({ displayName: 'A' });
  const b = await store.createProfile({ displayName: 'B' });
  const names = (await e.factory.databases()).map((d) => d.name).sort();
  assert.deepEqual(names, [CORE_DB_NAME, profileDbName(a.profileId), profileDbName(b.profileId)].sort());
  await store.close();
  const db = await openProfileDb(a.profileId, e.factory);
  const meta = await readTx(db, 'meta', (tx) => requestToPromise(tx.objectStore('meta').get('schema')));
  db.close();
  assert.equal(meta.schemaVersion, SCHEMA_VERSION);
  assert.equal(meta.profileId, a.profileId);
});

test('Fortschritt schreiben/lesen: Zähler, Box, zuletzt geübt, Fälligkeit (Leitner)', async () => {
  const e = env();
  const store = await e.open();
  const a = await store.createProfile({ displayName: 'A' });
  const p = store.progress(a.profileId);
  assert.equal(await p.getProgress(MC), null);

  const t0 = e.clock.t;
  let r = await p.recordAnswer(MC, true);
  assert.equal(r.correctCount, 1);
  assert.equal(r.wrongCount, 0);
  assert.equal(r.box, 2);
  assert.equal(r.lastPracticedAt, t0);
  assert.equal(r.dueAt, t0 + 2 * DAY_MS);
  assert.equal(r.schemaVersion, SCHEMA_VERSION);

  e.clock.t += 3 * DAY_MS;
  r = await p.recordAnswer(MC, false);
  assert.equal(r.box, 1);
  assert.equal(r.wrongCount, 1);
  assert.equal(r.streak, 0);
  assert.equal(r.dueAt, e.clock.t, 'falsch → sofort wieder fällig');
  assert.deepEqual(r.history.map((h) => h.correct), [true, false]);

  assert.deepEqual(await p.getProgress(MC), r, 'gelesener Datensatz = geschriebener');
  await store.close();
});

test('AKZEPTANZ: Fortschritte mehrerer Profile bleiben strikt getrennt', async () => {
  const e = env();
  const store = await e.open();
  const a = await store.createProfile({ displayName: 'A' });
  const b = await store.createProfile({ displayName: 'B' });
  const pa = store.progress(a.profileId);
  const pb = store.progress(b.profileId);

  await pa.recordAnswer(MC, true);
  await pa.recordAnswer(MC, true);
  await pb.recordAnswer(MC, false);
  await pb.recordAnswer(CARD, true);

  const ra = await pa.getProgress(MC);
  const rb = await pb.getProgress(MC);
  assert.equal(ra.correctCount, 2); assert.equal(ra.wrongCount, 0); assert.equal(ra.box, 3);
  assert.equal(rb.correctCount, 0); assert.equal(rb.wrongCount, 1); assert.equal(rb.box, 1);
  assert.equal(await pa.getProgress(CARD), null, 'Karte von B taucht bei A nicht auf');
  assert.deepEqual((await pa.listProgress()).map((x) => x.itemId), [MC]);
  assert.deepEqual((await pb.listProgress()).map((x) => x.itemId), [CARD, MC].sort());

  // Über das aktive Profil schreiben landet nur im aktiven Profil.
  await store.switchProfile(b.profileId);
  await (await store.active()).recordAnswer('A1-L02:mc:5', true);
  assert.equal(await pa.getProgress('A1-L02:mc:5'), null);
  assert.equal((await pb.getProgress('A1-L02:mc:5')).correctCount, 1);

  // Sitzungen ebenso getrennt.
  const s = pa.startSession('multiple-choice');
  await s.recordResult(MC, true);
  await s.finish();
  assert.equal((await pa.listSessions()).length, 1);
  assert.equal((await pb.listSessions()).length, 0);

  const sumA = await pa.getSummary();
  const sumB = await pb.getSummary();
  assert.equal(sumA.correctTotal, 3); assert.equal(sumA.wrongTotal, 0);
  assert.equal(sumB.correctTotal, 2); assert.equal(sumB.wrongTotal, 1);
  await store.close();
});

test('AKZEPTANZ: Daten überleben einen Reload (Store schließen + neu öffnen)', async () => {
  const e = env();
  let store = await e.open();
  const a = await store.createProfile({ displayName: 'A' });
  const b = await store.createProfile({ displayName: 'B' });
  await store.switchProfile(b.profileId);
  await store.progress(a.profileId).recordAnswer(MC, true);
  const s = store.progress(b.profileId).startSession('flashcards');
  await s.recordResult(CARD, false);
  await s.recordResult(CARD, true);
  await s.finish();
  const before = {
    profiles: await store.listProfiles(),
    a: await store.progress(a.profileId).listProgress(),
    b: await store.progress(b.profileId).listProgress(),
    sessions: await store.progress(b.profileId).listSessions(),
  };
  await store.close();

  // "Reload": neue Store-Instanz auf derselben (persistenten) IndexedDB.
  store = await e.open();
  assert.deepEqual(await store.listProfiles(), before.profiles);
  assert.equal(await store.getActiveProfileId(), b.profileId, 'aktives Profil bleibt erhalten');
  assert.deepEqual(await store.progress(a.profileId).listProgress(), before.a);
  assert.deepEqual(await store.progress(b.profileId).listProgress(), before.b);
  assert.deepEqual(await store.progress(b.profileId).listSessions(), before.sessions);
  assert.equal(before.sessions[0].answered, 2);
  await store.close();
});

test('Profil wechseln: aktives Profil + lastUsedAt; unbekanntes Profil abgelehnt', async () => {
  const e = env();
  const store = await e.open();
  const a = await store.createProfile({ displayName: 'A' });
  const b = await store.createProfile({ displayName: 'B' });
  e.clock.t += 1000;
  const switched = await store.switchProfile(b.profileId);
  assert.equal(switched.lastUsedAt, e.clock.t);
  assert.equal((await store.getActiveProfile()).profileId, b.profileId);
  assert.equal((await store.active()).profileId, b.profileId);
  await assert.rejects(store.switchProfile('gibt-es-nicht'), ProfileNotFoundError);
  assert.equal(await store.getActiveProfileId(), b.profileId, 'Fehlversuch ändert nichts');
  await store.switchProfile(a.profileId);
  assert.equal((await store.active()).profileId, a.profileId);
  await store.close();
});

test('Profil löschen: DB + Registry weg, anderes Profil unberührt, aktives zurückgesetzt', async () => {
  const e = env();
  const store = await e.open();
  const a = await store.createProfile({ displayName: 'A' });
  const b = await store.createProfile({ displayName: 'B' });
  const pa = store.progress(a.profileId);
  await pa.recordAnswer(MC, true);
  await store.progress(b.profileId).recordAnswer(MC, false);

  await store.deleteProfile(a.profileId);
  assert.deepEqual((await store.listProfiles()).map((p) => p.profileId), [b.profileId]);
  assert.equal(await store.getActiveProfileId(), null, 'gelöschtes aktives Profil → kein Profil aktiv');
  await assert.rejects(store.active(), ProfileNotFoundError);
  await assert.rejects(pa.getProgress(MC), ProfileNotFoundError, 'alter Handle liest nichts mehr');
  await assert.rejects(pa.recordAnswer(MC, true), ProfileNotFoundError, 'alter Handle schreibt nichts mehr');
  const names = (await e.factory.databases()).map((d) => d.name);
  assert.ok(!names.includes(profileDbName(a.profileId)), 'Profil-DB gelöscht');
  assert.equal((await store.progress(b.profileId).getProgress(MC)).wrongCount, 1, 'B unverändert');
  await assert.rejects(store.deleteProfile(a.profileId), ProfileNotFoundError);
  await store.close();

  const again = await e.open();
  assert.deepEqual((await again.listProfiles()).map((p) => p.profileId), [b.profileId], 'Löschung überlebt Reload');
  await again.close();
});

test('Profil umbenennen', async () => {
  const store = await env().open();
  const a = await store.createProfile({ displayName: 'A' });
  await store.createProfile({ displayName: 'B' });
  assert.equal((await store.renameProfile(a.profileId, 'Neu')).displayName, 'Neu');
  await assert.rejects(store.renameProfile(a.profileId, 'b'), /gibt es schon/);
  assert.equal((await store.getProfile(a.profileId)).displayName, 'Neu');
  await store.close();
});

test('Fortschritt für unbekanntes Profil wird abgelehnt und legt keine DB an', async () => {
  const e = env();
  const store = await e.open();
  await assert.rejects(store.progress('unbekannt').recordAnswer(MC, true), ProfileNotFoundError);
  assert.ok(!(await e.factory.databases()).some((d) => d.name === profileDbName('unbekannt')));
  assert.throws(() => store.progress(''), ProfileNotFoundError);
  await store.close();
});

test('Eingabeprüfung: itemId, correct, putProgress-Datensatz', async () => {
  const store = await env().open();
  const p = store.progress((await store.createProfile({ displayName: 'A' })).profileId);
  assert.throws(() => p.recordAnswer('', true), StorageValidationError);
  assert.throws(() => p.recordAnswer('a\u0000b', true), StorageValidationError);
  assert.throws(() => p.recordAnswer('x'.repeat(201), true), StorageValidationError);
  assert.throws(() => p.recordAnswer(MC, 'ja'), StorageValidationError);
  const good = await p.recordAnswer(MC, true);
  await assert.rejects(p.putProgress({ ...good, box: 9 }), StorageValidationError);
  await assert.rejects(p.putProgress({ ...good, correctCount: -1 }), StorageValidationError);
  await assert.rejects(p.putProgress({ ...good, schemaVersion: 99 }), StorageValidationError);
  assert.deepEqual(await p.getProgress(MC), good, 'abgelehnte Schreibvorgänge ändern nichts');
  const imported = { ...good, itemId: CARD, correctCount: 7, box: 4 };
  await p.putProgress(imported);
  assert.deepEqual(await p.getProgress(CARD), imported);
  await store.close();
});

test('Parallele Antworten auf dasselbe Item gehen nicht verloren (Schreib-Warteschlange)', async () => {
  const store = await env().open();
  const p = store.progress((await store.createProfile({ displayName: 'A' })).profileId);
  await Promise.all(Array.from({ length: 20 }, (_, i) => p.recordAnswer(MC, i % 2 === 0)));
  const r = await p.getProgress(MC);
  assert.equal(r.correctCount, 10);
  assert.equal(r.wrongCount, 10);
  assert.equal(r.history.length, 10, 'Verlauf auf 10 begrenzt');
  await store.close();
});

test('Fällige Items und Zusammenfassung', async () => {
  const e = env();
  const store = await e.open();
  const p = store.progress((await store.createProfile({ displayName: 'A' })).profileId);
  await p.recordAnswer(MC, true);      // Box 2, fällig in 2 Tagen
  await p.recordAnswer(CARD, false);   // Box 1, sofort fällig
  assert.deepEqual(await p.listDueItemIds(), [CARD]);
  assert.deepEqual(await p.listDueItemIds({ itemIds: [MC, CARD, 'A1-L01:mc:1'] }), [CARD, 'A1-L01:mc:1'], 'nie geübt = fällig');
  assert.deepEqual(await p.listDueItemIds({ at: e.clock.t + 2 * DAY_MS }), [CARD, MC]);

  const sum = await p.getSummary();
  assert.equal(sum.itemsPracticed, 2);
  assert.equal(sum.correctTotal, 1);
  assert.equal(sum.wrongTotal, 1);
  assert.equal(sum.accuracy, 0.5);
  assert.equal(sum.dueCount, 1);
  assert.deepEqual(sum.boxes, { 1: 1, 2: 1, 3: 0, 4: 0, 5: 0 });
  assert.equal(sum.lastPracticedAt, e.clock.t);

  await p.resetProgress(CARD);
  assert.equal(await p.getProgress(CARD), null);
  const empty = await store.progress((await store.createProfile({ displayName: 'B' })).profileId).getSummary();
  assert.equal(empty.accuracy, null);
  await store.close();
});

test('Sitzungsstatistik: Zählung, eid, Zeiten; leere Sitzung wird nicht gespeichert', async () => {
  const e = env();
  const store = await e.open();
  const p = store.progress((await store.createProfile({ displayName: 'A' })).profileId);
  assert.throws(() => p.startSession('Ungültig Typ'), StorageValidationError);

  const empty = p.startSession('flashcards');
  assert.equal(await empty.finish(), null);

  const start = e.clock.t;
  const s = p.startSession('multiple-choice');
  await s.recordResult(MC, true);
  e.clock.t += 5000;
  await s.recordResult(MC, false);
  await s.recordResult(CARD, true);
  assert.equal(s.stats.answered, 3);
  const saved = await s.finish();
  await assert.rejects(s.finish(), /bereits beendet/);
  await assert.rejects(s.recordResult(MC, true), /bereits beendet/);

  assert.equal(saved.type, 'session');
  assert.equal(saved.schemaVersion, SCHEMA_VERSION);
  assert.equal(saved.exerciseType, 'multiple-choice');
  assert.equal(saved.answered, 3); assert.equal(saved.correct, 2); assert.equal(saved.wrong, 1);
  assert.deepEqual(saved.itemIds, [MC, CARD]);
  assert.equal(saved.startedAt, start);
  assert.equal(saved.endedAt, start + 5000);
  assert.match(saved.eid, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await p.listSessions(), [saved]);
  assert.equal((await p.getProgress(MC)).wrongCount, 1, 'Sitzung verbucht auch den Item-Fortschritt');
  await assert.rejects(p.saveSession({ ...saved, correct: 5 }), StorageValidationError);
  await store.close();
});

test('schemaVersion: neuere Daten werden nicht angefasst (SchemaVersionError)', async () => {
  const e = env();
  const store = await e.open();
  const a = await store.createProfile({ displayName: 'A' });
  await store.progress(a.profileId).recordAnswer(MC, true);
  await store.close();

  // Profil-DB so markieren, als hätte eine neuere App sie geschrieben.
  const db = await openProfileDb(a.profileId, e.factory);
  const meta = await readTx(db, 'meta', (tx) => requestToPromise(tx.objectStore('meta').get('schema')));
  await writeTx(db, 'meta', (tx) => tx.objectStore('meta').put({ ...meta, schemaVersion: SCHEMA_VERSION + 1 }));
  db.close();

  const again = await e.open();
  await assert.rejects(again.progress(a.profileId).getProgress(MC), SchemaVersionError);
  await again.close();
});

test('schemaVersion: Migration hebt alle Datensätze eines Profils an (einmalig, ohne Verlust)', async () => {
  const e = env();
  const v1 = await e.open();
  const a = await v1.createProfile({ displayName: 'A' });
  const b = await v1.createProfile({ displayName: 'B' });
  await v1.progress(a.profileId).recordAnswer(MC, true);
  const s = v1.progress(a.profileId).startSession('flashcards');
  await s.recordResult(CARD, true);
  await s.finish();
  await v1.progress(b.profileId).recordAnswer(MC, false);
  await v1.close();

  let calls = 0;
  const migrations = { 2: (rec) => { calls += 1; return { ...rec, migratedMarker: true }; } };
  const v2 = await e.open({ schemaVersion: 2, migrations });
  const pa = v2.progress(a.profileId);
  const list = await pa.listProgress();
  assert.equal(list.length, 2);
  assert.ok(list.every((r) => r.schemaVersion === 2 && r.migratedMarker === true));
  assert.equal((await pa.getProgress(MC)).correctCount, 1, 'Werte bleiben erhalten');
  const sessions = await pa.listSessions();
  assert.equal(sessions[0].schemaVersion, 2);
  assert.equal(calls, 3, 'A: 2 Fortschritte + 1 Sitzung; B noch nicht geöffnet (lazy je Profil)');
  await v2.close();

  const db = await openProfileDb(a.profileId, e.factory);
  const meta = await readTx(db, 'meta', (tx) => requestToPromise(tx.objectStore('meta').get('schema')));
  db.close();
  assert.equal(meta.schemaVersion, 2);
  assert.equal(meta.migratedFrom, 1);

  const v2b = await e.open({ schemaVersion: 2, migrations });
  await v2b.progress(a.profileId).listProgress();
  assert.equal(calls, 3, 'zweites Öffnen migriert nicht erneut');
  assert.equal((await v2b.progress(b.profileId).getProgress(MC)).schemaVersion, 2);
  await v2b.close();
});

test('schemaVersion: fehlende Migrationsstufe bricht ab, ohne Daten zu ändern', async () => {
  const e = env();
  const v1 = await e.open();
  const a = await v1.createProfile({ displayName: 'A' });
  await v1.progress(a.profileId).recordAnswer(MC, true);
  await v1.close();
  const v3 = await e.open({ schemaVersion: 3, migrations: { 2: (r) => r } });
  await assert.rejects(v3.progress(a.profileId).listProgress(), /Keine Migration von schemaVersion 2 auf 3/);
  await v3.close();
  const db = await openProfileDb(a.profileId, e.factory);
  const [meta, rec] = await readTx(db, ['meta', 'progress'], (tx) => Promise.all([
    requestToPromise(tx.objectStore('meta').get('schema')),
    requestToPromise(tx.objectStore('progress').get(MC)),
  ]));
  db.close();
  assert.equal(meta.schemaVersion, 1, 'Profil-Meta unverändert');
  assert.equal(rec.schemaVersion, 1, 'Datensatz unverändert');
  assert.equal(rec.correctCount, 1);
});

test('Codec-Hook: encode/decode/key werden je Profil aufgerufen (Vorbereitung Verschlüsselung)', async () => {
  const e = env();
  const seen = [];
  const codec = {
    name: 'test-wrap',
    key: async (itemId, { profileId }) => `k:${itemId}`,
    encode: async (value, ctx) => { seen.push(['enc', ctx.profileId, ctx.store]); return { wrapped: JSON.stringify(value) }; },
    decode: async (stored, ctx) => { seen.push(['dec', ctx.profileId, ctx.store]); return JSON.parse(stored.wrapped); },
  };
  const store = await e.open({ codec });
  assert.equal(store.codecName, 'test-wrap');
  const a = await store.createProfile({ displayName: 'A' });
  const p = store.progress(a.profileId);
  const r = await p.recordAnswer(MC, true);
  assert.deepEqual(await p.getProgress(MC), r);
  await store.close();

  const db = await openProfileDb(a.profileId, e.factory);
  const keys = await readTx(db, 'progress', (tx) => requestToPromise(tx.objectStore('progress').getAllKeys()));
  const raw = await readTx(db, 'progress', (tx) => requestToPromise(tx.objectStore('progress').get(`k:${MC}`)));
  db.close();
  assert.deepEqual(keys, [`k:${MC}`]);
  assert.equal(typeof raw.wrapped, 'string', 'gespeichert wird nur die Codec-Ausgabe');
  assert.ok(seen.every(([, id]) => id === a.profileId));
  assert.equal(plainCodec.encode(1), 1);
});

test('Geschlossener Store lehnt weitere Aufrufe ab', async () => {
  const store = await env().open();
  await store.close();
  await assert.rejects(store.listProfiles(), /geschlossen/);
  await store.close(); // idempotent
});
