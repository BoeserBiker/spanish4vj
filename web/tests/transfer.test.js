import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { openProgressStore } from '../src/storage/progress-store.js';
import { SCHEMA_VERSION } from '../src/storage/schema.js';
import { TransferError } from '../src/core/errors.js';
import {
  EXPORT_FORMAT, LIMITS, applyImport, createExport, importFromText, parseBundleText, planImport, readImportFile, uniqueImportName,
} from '../src/transfer/transfer.js';
import { canonicalJson, computeChecksum, withChecksum } from '../src/transfer/format.js';

const T0 = Date.UTC(2026, 11, 22, 8, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

/** Eine „Gerät“-Umgebung: eigene In-Memory-IndexedDB, steuerbare Uhr, deterministische (gültige) UUIDs. */
function device(prefix = 'a') {
  const factory = new IDBFactory();
  const clock = { t: T0 };
  let n = 0;
  const hex = prefix.charCodeAt(0).toString(16).padStart(2, '0');
  const opts = () => ({
    indexedDB: factory,
    now: () => clock.t,
    newId: () => `${hex}000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  });
  return { factory, clock, open: () => openProgressStore(opts()) };
}

/** Legt „Anna“ (mit Fortschritt + 2 Sitzungen) und „Ben“ (leer) an. */
async function seed(dev) {
  const store = await dev.open();
  const anna = await store.createProfile({ displayName: 'Anna', color: 'azulejo', monogram: 'A' });
  const ben = await store.createProfile({ displayName: 'Ben' });
  const h = store.progress(anna.profileId);
  const s1 = h.startSession('multiple-choice');
  await s1.recordResult('A1-L01:mc:0', true); dev.clock.t += 1000;
  await s1.recordResult('A1-L01:mc:1', false); dev.clock.t += 1000;
  await s1.recordResult('A1-L01:mc:0', true); dev.clock.t += 1000;
  await s1.finish();
  dev.clock.t += DAY;
  const s2 = h.startSession('flashcards');
  await s2.recordResult('A1-L01:fc:0', true); dev.clock.t += 500;
  await s2.finish();
  return { store, anna, ben };
}

/** Kompletter Lernstand + Registry-Daten, unabhängig vom Export-Code gelesen. */
async function dump(store) {
  const out = [];
  for (const p of await store.listProfiles()) {
    const h = store.progress(p.profileId);
    out.push({
      profile: { profileId: p.profileId, displayName: p.displayName, color: p.color ?? null, monogram: p.monogram ?? null, createdAt: p.createdAt },
      progress: await h.listProgress(),
      sessions: (await h.listSessions()).sort((a, b) => a.endedAt - b.endedAt || (a.eid < b.eid ? -1 : 1)),
    });
  }
  return { profiles: out, active: await store.getActiveProfileId() };
}

/** Datei als Objekt ändern und die Prüfsumme neu berechnen (= geschickte Fälschung). */
async function forge(text, mutate) {
  const obj = JSON.parse(text);
  mutate(obj);
  delete obj.checksum;
  return JSON.stringify(await withChecksum(obj));
}
const edit = (text, mutate) => { const o = JSON.parse(text); mutate(o); return JSON.stringify(o); }; // Prüfsumme bleibt alt

const rejects = (promise, code, messagePattern) => assert.rejects(promise, (e) => {
  assert.ok(e instanceof TransferError, `TransferError erwartet, war ${e?.name}: ${e?.message}`);
  assert.equal(e.code, code, e.message);
  if (messagePattern) assert.match(e.message, messagePattern);
  assert.match(e.message, /[äöüß]|[Dd]atei|Es wurde/, 'Meldung ist deutsch');
  return true;
});

// ---------- Export ----------

test('Export: Datei enthält Format, schemaVersion, Zeitstempel, Profildaten und Prüfsumme', async () => {
  const dev = device(); const { store, anna } = await seed(dev);
  const { bundle, text, fileName, bytes } = await createExport(store, { profileId: anna.profileId }, { now: () => T0 + 5 * DAY });
  const file = JSON.parse(text);
  assert.equal(file.format, EXPORT_FORMAT);
  assert.equal(file.schemaVersion, SCHEMA_VERSION);
  assert.equal(file.exportedAt, new Date(T0 + 5 * DAY).toISOString());
  assert.equal(file.scope, 'profile');
  assert.equal(file.profiles.length, 1);
  assert.equal(file.profiles[0].displayName, 'Anna');
  assert.equal(file.profiles[0].progress.length, 3);
  assert.equal(file.profiles[0].sessions.length, 2);
  assert.equal(file.checksum.algorithm, 'SHA-256');
  assert.equal(file.checksum.value, await computeChecksum(file));
  assert.deepEqual(bundle, file);
  assert.equal(bytes, new TextEncoder().encode(text).length);
  assert.match(fileName, /^spanish4vj-lernstand-anna-2026-12-27\.json$/);
  await store.close();
});

test('Export: nur das gewählte Profil – Daten anderer Profile sind nicht enthalten', async () => {
  const dev = device(); const { store, anna, ben } = await seed(dev);
  await store.progress(ben.profileId).recordAnswer('B-ITEM:geheim', true);
  const { text } = await createExport(store, { profileId: anna.profileId });
  assert.ok(!text.includes('B-ITEM:geheim'));
  assert.ok(!text.includes(ben.profileId));
  await store.close();
});

test('Export: alle Profile; Dateiname und unbekanntes/leeres Profil', async () => {
  const dev = device(); const { store } = await seed(dev);
  const all = await createExport(store, { all: true });
  assert.equal(JSON.parse(all.text).scope, 'all');
  assert.deepEqual(JSON.parse(all.text).profiles.map((p) => p.displayName), ['Anna', 'Ben']);
  assert.match(all.fileName, /^spanish4vj-lernstand-alle-profile-\d{4}-\d{2}-\d{2}\.json$/);
  await rejects(createExport(store, { profileId: 'gibt-es-nicht' }), 'fehlgeschlagen');
  const empty = await device('z').open();
  await rejects(createExport(empty, { all: true }), 'fehlgeschlagen', /kein Profil/);
  await store.close(); await empty.close();
});

test('Export: Dateiname bleibt auch bei Umlauten/Sonderzeichen im Profilnamen unkritisch', async () => {
  const dev = device(); const store = await dev.open();
  const p = await store.createProfile({ displayName: '../Jörg "Ñandú" <b>' });
  const { fileName } = await createExport(store, { profileId: p.profileId });
  assert.match(fileName, /^spanish4vj-lernstand-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.json$/);
  await store.close();
});

// ---------- Roundtrip ----------

test('ROUNDTRIP: Export → Import auf einem leeren zweiten Gerät ergibt identische Daten', async () => {
  const a = device('a'); const { store: storeA } = await seed(a);
  const { text, bundle } = await createExport(storeA, { all: true });

  const b = device('b'); const storeB = await b.open();
  const result = await importFromText(storeB, text, { onConflict: 'abort' }); // ohne Konflikt wird immer importiert
  assert.equal(result.status, 'imported');
  assert.equal(result.imported.length, 2);
  assert.ok(result.imported.every((r) => r.mode === 'created'));

  assert.deepEqual(await dump(storeB), { ...(await dump(storeA)), active: (await storeB.listProfiles())[0].profileId }, 'Profile, Fortschritt und Sitzungen identisch (inkl. profileId)');
  // Zweiter Export aus Gerät B: gleiche Daten, gleiche Prüfsumme (exportedAt ist nicht Teil der Daten-Gleichheit, aber der Prüfsumme → feste Uhr)
  const again = await createExport(storeB, { all: true }, { now: () => Date.parse(bundle.exportedAt) });
  assert.equal(again.text, text, 'Export → Import → Export ist byte-identisch');
  await storeA.close(); await storeB.close();
});

test('ROUNDTRIP: ein einzelnes Profil, anschließend Überschreiben bringt exakt den exportierten Stand zurück', async () => {
  const dev = device(); const { store, anna } = await seed(dev);
  const before = await dump(store);
  const { text } = await createExport(store, { profileId: anna.profileId });

  // Danach ändert sich der Lernstand (weitere Antworten, zusätzliche Sitzung) …
  dev.clock.t += 3 * DAY;
  const h = store.progress(anna.profileId);
  const s = h.startSession('multiple-choice');
  await s.recordResult('A1-L01:mc:7', false); await s.finish();
  await h.resetProgress('A1-L01:fc:0');
  assert.notDeepEqual(await dump(store), before);

  // … und wird über „überschreiben“ wieder auf den Stand der Sicherung gesetzt.
  const result = await importFromText(store, text, { onConflict: 'overwrite' });
  assert.deepEqual(result.imported.map((r) => [r.mode, r.profileId]), [['overwritten', anna.profileId]]);
  assert.deepEqual(await dump(store), before);
  await store.close();
});

test('ROUNDTRIP: leeres Profil (ohne Fortschritt) übersteht den Roundtrip', async () => {
  const a = device('a'); const sa = await a.open();
  await sa.createProfile({ displayName: 'Leer' });
  const { text } = await createExport(sa, { all: true });
  const b = device('b'); const sb = await b.open();
  await importFromText(sb, text);
  assert.deepEqual((await dump(sb)).profiles, (await dump(sa)).profiles);
  await sa.close(); await sb.close();
});

test('ROUNDTRIP: Schlüsselreihenfolge/Einrückung der Datei ändern nichts (kanonische Prüfsumme)', async () => {
  const dev = device(); const { store } = await seed(dev);
  const { text } = await createExport(store, { all: true });
  const reordered = JSON.stringify(JSON.parse(text), (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
  const parsed = await parseBundleText(reordered);
  assert.equal(parsed.profiles.length, 2);
  assert.equal(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] }), '{"a":[{"c":2,"d":1}],"b":1}');
  await store.close();
});

// ---------- Konflikte ----------

test('Konflikt „abort“: bei vorhandenem Profil wird nichts geändert', async () => {
  const dev = device(); const { store, anna } = await seed(dev);
  const { text } = await createExport(store, { profileId: anna.profileId });
  await store.progress(anna.profileId).recordAnswer('A1-L01:mc:9', true);
  const before = await dump(store);
  const result = await importFromText(store, text, { onConflict: 'abort' });
  assert.equal(result.status, 'aborted');
  assert.equal(result.conflicts, 1);
  assert.deepEqual(await dump(store), before);
  // Standard ohne Angabe = abort
  assert.equal((await importFromText(store, text)).status, 'aborted');
  await store.close();
});

test('Konflikt „new“: zusätzliches Profil mit neuer ID und freiem Namen, Original unverändert', async () => {
  const dev = device(); const { store, anna } = await seed(dev);
  const { text } = await createExport(store, { profileId: anna.profileId });
  const before = await dump(store);
  const r1 = await importFromText(store, text, { onConflict: 'new' });
  assert.equal(r1.imported[0].displayName, 'Anna (importiert)');
  assert.notEqual(r1.imported[0].profileId, anna.profileId);
  const r2 = await importFromText(store, text, { onConflict: 'new' });
  assert.equal(r2.imported[0].displayName, 'Anna (importiert 2)');

  const after = await dump(store);
  assert.deepEqual(after.profiles.slice(0, 2), before.profiles, 'vorhandene Profile unverändert');
  const copy = after.profiles.find((p) => p.profile.displayName === 'Anna (importiert)');
  const orig = after.profiles.find((p) => p.profile.displayName === 'Anna');
  assert.deepEqual(copy.progress, orig.progress);
  assert.deepEqual(copy.sessions, orig.sessions);
  assert.equal(after.active, before.active, 'aktives Profil bleibt');
  await store.close();
});

test('Konflikt „overwrite“: ersetzt Fortschritt UND Sitzungen, behält ID/Name/Farbe des vorhandenen Profils', async () => {
  const src = device('a'); const { store: sa, anna } = await seed(src);
  const { text } = await createExport(sa, { profileId: anna.profileId });

  // Zielgerät: gleicher Name, andere ID, anderer Lernstand
  const dst = device('b'); const sb = await dst.open();
  const local = await sb.createProfile({ displayName: 'anna', color: 'olive' });
  const lh = sb.progress(local.profileId);
  const ls = lh.startSession('flashcards'); await ls.recordResult('LOKAL:1', true); await ls.finish();
  await lh.recordAnswer('A1-L01:mc:0', false);
  const other = await sb.createProfile({ displayName: 'Ben' });
  await sb.progress(other.profileId).recordAnswer('X', true);
  const otherBefore = await dump(sb).then((d) => d.profiles.find((p) => p.profile.displayName === 'Ben'));

  const plan = await planImport(sb, await parseBundleText(text));
  assert.equal(plan[0].conflict.kind, 'name');
  assert.equal(plan[0].conflict.existing.profileId, local.profileId);

  const result = await importFromText(sb, text, { onConflict: 'overwrite' });
  assert.equal(result.imported[0].mode, 'overwritten');
  const d = await dump(sb);
  const mine = d.profiles.find((p) => p.profile.profileId === local.profileId);
  assert.equal(mine.profile.displayName, 'anna');
  assert.equal(mine.profile.color, 'olive');
  const srcData = (await dump(sa)).profiles.find((p) => p.profile.displayName === 'Anna');
  assert.deepEqual(mine.progress, srcData.progress);
  assert.deepEqual(mine.sessions, srcData.sessions);
  assert.ok(!mine.progress.some((r) => r.itemId === 'LOKAL:1'));
  assert.deepEqual(d.profiles.find((p) => p.profile.displayName === 'Ben'), otherBefore, 'anderes Profil unberührt');
  assert.equal(d.profiles.length, 2);
  await sa.close(); await sb.close();
});

test('Konflikt über Profil-ID: auch bei umbenanntem lokalem Profil wird das richtige Profil gefunden', async () => {
  const dev = device(); const { store, anna } = await seed(dev);
  const { text } = await createExport(store, { profileId: anna.profileId });
  await store.renameProfile(anna.profileId, 'Annika');
  const plan = await planImport(store, await parseBundleText(text));
  assert.equal(plan[0].conflict.kind, 'profileId');
  assert.equal(plan[0].conflict.existing.displayName, 'Annika');
  // „new“: Name „Anna“ ist jetzt frei, ID aber belegt → neue ID, Name bleibt „Anna“
  const r = await importFromText(store, text, { onConflict: 'new' });
  assert.equal(r.imported[0].displayName, 'Anna');
  assert.notEqual(r.imported[0].profileId, anna.profileId);
  await store.close();
});

test('Mehrere Profile: nur kollidierende werden nach Strategie behandelt, andere neu angelegt', async () => {
  const src = device('a'); const { store: sa } = await seed(src);
  const { text } = await createExport(sa, { all: true });
  const dst = device('b'); const sb = await dst.open();
  await sb.createProfile({ displayName: 'Ben' }); // nur Ben existiert schon
  const r = await importFromText(sb, text, { onConflict: 'new' });
  assert.deepEqual(r.imported.map((x) => [x.displayName, x.mode]), [['Anna', 'created'], ['Ben (importiert)', 'created']]);
  assert.equal((await sb.listProfiles()).length, 3);
  await sa.close(); await sb.close();
});

test('uniqueImportName kürzt lange Namen, damit die Höchstlänge (40) eingehalten wird', () => {
  const name = 'x'.repeat(40);
  const out = uniqueImportName(name, new Set([name]));
  assert.ok(out.length <= 40, out);
  assert.match(out, /\(importiert\)$/);
  assert.match(uniqueImportName(name, new Set([out])), /\(importiert 2\)$/);
});

test('Unbekannte Strategie wird abgelehnt und ändert nichts', async () => {
  const dev = device(); const { store, anna } = await seed(dev);
  const bundle = await parseBundleText((await createExport(store, { profileId: anna.profileId })).text);
  const before = await dump(store);
  await rejects(applyImport(store, bundle, { onConflict: 'löschen' }), 'konflikt');
  assert.deepEqual(await dump(store), before);
  await store.close();
});

// ---------- Ungültige / manipulierte Dateien ----------

async function goodFile() {
  const dev = device('c'); const { store } = await seed(dev);
  const { text } = await createExport(store, { all: true });
  await store.close();
  return text;
}

/** Zielgerät mit eigenem Lernstand, dessen Zustand nach jedem abgelehnten Import identisch bleiben muss. */
async function target() {
  const dev = device('d'); const { store, anna } = await seed(dev); // gleicher Name „Anna“ → Konflikt wäre möglich
  return { store, anna, before: await dump(store) };
}

const BAD = [
  ['leere Datei', '', 'leer', /leer/],
  ['nur Leerraum', '  \n ', 'leer', /leer/],
  ['kein JSON', 'das ist kein json {', 'kein-json', /kein lesbares JSON/],
  ['abgeschnittene Datei', (t) => t.slice(0, Math.floor(t.length / 2)), 'kein-json'],
  ['JSON-Array statt Objekt', '[1,2,3]', 'falsches-format', /keine Lernstand-Sicherung/],
  ['JSON null', 'null', 'falsches-format'],
  ['fremdes JSON', '{"name":"package","version":"1.0.0"}', 'falsches-format'],
  ['falsches format-Feld', (t) => edit(t, (o) => { o.format = 'etwas-anderes'; }), 'falsches-format'],
  ['schemaVersion fehlt', (t) => edit(t, (o) => { delete o.schemaVersion; }), 'version-ungueltig', /Versionsangabe/],
  ['schemaVersion als Text', (t) => edit(t, (o) => { o.schemaVersion = '1'; }), 'version-ungueltig'],
  ['schemaVersion 0', (t) => edit(t, (o) => { o.schemaVersion = 0; }), 'version-ungueltig'],
  ['schemaVersion 1.5', (t) => edit(t, (o) => { o.schemaVersion = 1.5; }), 'version-ungueltig'],
  ['schemaVersion negativ', (t) => edit(t, (o) => { o.schemaVersion = -1; }), 'version-ungueltig'],
  ['schemaVersion von neuerer App', (t) => edit(t, (o) => { o.schemaVersion = SCHEMA_VERSION + 1; }), 'version-neuer', /neueren Version.*aktualisieren/],
  ['Prüfsumme fehlt', (t) => edit(t, (o) => { delete o.checksum; }), 'schema', /Prüfsumme/],
  ['Prüfsumme kein Hex', (t) => edit(t, (o) => { o.checksum.value = 'xyz'; }), 'schema'],
  ['Wert von Hand geändert (Prüfsumme veraltet)', (t) => edit(t, (o) => { o.profiles[0].progress[0].correctCount += 100; }), 'pruefsumme', /Prüfsumme stimmt nicht/],
  ['Profilname von Hand geändert', (t) => edit(t, (o) => { o.profiles[0].displayName = 'Mallory'; }), 'pruefsumme'],
  ['Profil gelöscht (Prüfsumme veraltet)', (t) => edit(t, (o) => { o.profiles.pop(); o.scope = 'all'; }), 'pruefsumme'],
  ['Zeitstempel geändert (Prüfsumme veraltet)', (t) => edit(t, (o) => { o.exportedAt = '2030-01-01T00:00:00.000Z'; }), 'pruefsumme'],
  // Ab hier: Prüfsumme wird neu berechnet (geschickte Fälschung) → die Strukturprüfung muss greifen.
  ['unbekanntes Feld im Wurzelobjekt', (t) => forge(t, (o) => { o.script = 'alert(1)'; }), 'schema', /unbekanntes Feld/],
  ['unbekanntes Feld im Fortschritt', (t) => forge(t, (o) => { o.profiles[0].progress[0].html = '<img src=x onerror=alert(1)>'; }), 'schema', /unbekanntes Feld/],
  ['Feld __proto__ im Profil', (t) => forge(t, (o) => { Object.defineProperty(o.profiles[0], '__proto__', { value: { admin: true }, enumerable: true, configurable: true }); }), 'schema'],
  ['Box außerhalb 1–5', (t) => forge(t, (o) => { o.profiles[0].progress[0].box = 9; }), 'schema', /box/],
  ['Box 0', (t) => forge(t, (o) => { o.profiles[0].progress[0].box = 0; }), 'schema'],
  ['negativer Zähler', (t) => forge(t, (o) => { o.profiles[0].progress[0].correctCount = -1; }), 'schema', /correctCount/],
  ['Zähler als Text', (t) => forge(t, (o) => { o.profiles[0].progress[0].wrongCount = '3'; }), 'schema'],
  ['Zähler Bruchzahl', (t) => forge(t, (o) => { o.profiles[0].progress[0].streak = 1.5; }), 'schema'],
  ['Zeitstempel negativ', (t) => forge(t, (o) => { o.profiles[0].progress[0].dueAt = -5; }), 'schema'],
  ['Zeitstempel unendlich groß', (t) => forge(t, (o) => { o.profiles[0].progress[0].dueAt = 1e308; }), 'schema'],
  ['history zu lang', (t) => forge(t, (o) => { o.profiles[0].progress[0].history = Array.from({ length: 11 }, () => ({ at: 1, correct: true })); }), 'schema'],
  ['history-Eintrag mit Zusatzfeld', (t) => forge(t, (o) => { o.profiles[0].progress[0].history = [{ at: 1, correct: true, x: 1 }]; }), 'schema'],
  ['itemId leer', (t) => forge(t, (o) => { o.profiles[0].progress[0].itemId = ''; }), 'schema', /itemId/],
  ['itemId mit Steuerzeichen', (t) => forge(t, (o) => { o.profiles[0].progress[0].itemId = 'a\u0000b'; }), 'schema', /itemId/],
  ['itemId zu lang', (t) => forge(t, (o) => { o.profiles[0].progress[0].itemId = 'x'.repeat(201); }), 'schema'],
  ['itemId doppelt', (t) => forge(t, (o) => { o.profiles[0].progress[1].itemId = o.profiles[0].progress[0].itemId; }), 'schema', /doppelt/],
  ['Fortschritt ist kein Objekt', (t) => forge(t, (o) => { o.profiles[0].progress[0] = 'x'; }), 'schema'],
  ['Fortschritt-Version weicht ab', (t) => forge(t, (o) => { o.profiles[0].progress[0].schemaVersion = 2; }), 'schema'],
  ['Sitzung: richtig + falsch ≠ beantwortet', (t) => forge(t, (o) => { o.profiles[0].sessions[0].answered += 1; }), 'schema'],
  ['Sitzung: Ende vor Beginn', (t) => forge(t, (o) => { o.profiles[0].sessions[0].endedAt = 0; }), 'schema'],
  ['Sitzung: ungültiger Übungstyp', (t) => forge(t, (o) => { o.profiles[0].sessions[0].exerciseType = '<script>'; }), 'schema'],
  ['Sitzung: eid doppelt', (t) => forge(t, (o) => { o.profiles[0].sessions[1].eid = o.profiles[0].sessions[0].eid; }), 'schema', /doppelt/],
  ['Sitzung: type falsch', (t) => forge(t, (o) => { o.profiles[0].sessions[0].type = 'x'; }), 'schema'],
  ['Sitzung: itemIds keine Liste', (t) => forge(t, (o) => { o.profiles[0].sessions[0].itemIds = 'a'; }), 'schema'],
  ['Sitzung: zu viele itemIds', (t) => forge(t, (o) => { o.profiles[0].sessions[0].itemIds = Array.from({ length: LIMITS.itemsPerSession + 1 }, (_, i) => `i${i}`); }), 'schema'],
  ['Profil-ID ungültig (Pfad/Datenbankname)', (t) => forge(t, (o) => { o.profiles[0].profileId = '../../etc'; }), 'schema', /Profil-ID/],
  ['Profil-ID doppelt', (t) => forge(t, (o) => { o.profiles[1].profileId = o.profiles[0].profileId; }), 'schema', /doppelt/],
  ['Profilname doppelt (Groß/Klein)', (t) => forge(t, (o) => { o.profiles[1].displayName = o.profiles[0].displayName.toUpperCase(); }), 'schema', /doppelt/],
  ['Profilname leer', (t) => forge(t, (o) => { o.profiles[0].displayName = '   '; }), 'schema'],
  ['Profilname zu lang', (t) => forge(t, (o) => { o.profiles[0].displayName = 'x'.repeat(41); }), 'schema', /zu lang/],
  ['Profilname mit Steuerzeichen', (t) => forge(t, (o) => { o.profiles[0].displayName = 'A\u0007nna'; }), 'schema'],
  ['Profilname nicht normalisiert', (t) => forge(t, (o) => { o.profiles[0].displayName = ' Anna '; }), 'schema'],
  ['Farbe ungültig', (t) => forge(t, (o) => { o.profiles[0].color = 'url(http://evil.example/x)'; }), 'schema', /Farbe/],
  ['Monogramm zu lang', (t) => forge(t, (o) => { o.profiles[0].monogram = 'ABC'; }), 'schema'],
  ['keine Profile', (t) => forge(t, (o) => { o.profiles = []; }), 'schema', /kein Profil/],
  ['profiles ist kein Array', (t) => forge(t, (o) => { o.profiles = {}; }), 'schema'],
  ['zu viele Profile', (t) => forge(t, (o) => { o.profiles = Array.from({ length: LIMITS.profiles + 1 }, (_, i) => ({ ...o.profiles[0], profileId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, displayName: `P${i}` })); o.scope = 'all'; }), 'schema', /zu viele Profile/],
  ['scope „profile“ mit zwei Profilen', (t) => forge(t, (o) => { o.scope = 'profile'; }), 'schema'],
  ['scope unbekannt', (t) => forge(t, (o) => { o.scope = 'alles'; }), 'schema'],
  ['exportedAt kein Datum', (t) => forge(t, (o) => { o.exportedAt = 'gestern'; }), 'schema'],
  ['Profil ohne Pflichtfeld', (t) => forge(t, (o) => { delete o.profiles[0].sessions; }), 'schema', /fehlt/],
];

for (const [name, input, code, pattern] of BAD) {
  test(`Ablehnung: ${name} → ${code}, bestehende Daten bleiben unverändert`, async () => {
    const good = await goodFile();
    const text = typeof input === 'function' ? await input(good) : input;
    const { store, before } = await target();
    await rejects(importFromText(store, text, { onConflict: 'overwrite' }), code, pattern);
    await rejects(importFromText(store, text, { onConflict: 'new' }), code, pattern);
    assert.deepEqual(await dump(store), before, 'Speicher unverändert');
    await store.close();
  });
}

test('Ablehnung: Datei über dem Größenlimit (vor dem Parsen), Speicher unverändert', async () => {
  const { store, before } = await target();
  const huge = ` ${'x'.repeat(LIMITS.fileBytes)}`;
  await rejects(importFromText(store, huge), 'zu-gross', /zu groß/);
  // auch mit Mehrbyte-Zeichen: Zeichenzahl unter dem Limit, Bytezahl darüber
  const wide = `"${'ä'.repeat(Math.floor(LIMITS.fileBytes / 2) + 10)}"`;
  assert.ok(wide.length < LIMITS.fileBytes);
  await rejects(parseBundleText(wide), 'zu-gross');
  await rejects(parseBundleText(await goodFile(), { maxBytes: 100 }), 'zu-gross');
  assert.deepEqual(await dump(store), before);
  await store.close();
});

test('readImportFile: Größe wird VOR dem Lesen geprüft; leere Datei; Lesefehler', async () => {
  let read = false;
  const big = { size: LIMITS.fileBytes + 1, text: async () => { read = true; return ''; } };
  await rejects(readImportFile(big), 'zu-gross');
  assert.equal(read, false, 'Inhalt wurde gar nicht erst gelesen');
  await rejects(readImportFile({ size: 0, text: async () => '' }), 'leer');
  await rejects(readImportFile({ size: 5, text: async () => { throw new Error('io'); } }), 'kein-json');
  await rejects(readImportFile(null), 'kein-json');
  assert.equal(await readImportFile({ size: 2, text: async () => '{}' }), '{}');
});

test('Fälschung ohne Prüfsummen-Anpassung mit Prototype-Pollution-Versuch ändert keine Objekt-Prototypen', async () => {
  const good = await goodFile();
  const evil = good.replace('"format":', '"__proto__": {"polluted": true}, "format":').replace('"format": ', '"__proto__": {"polluted": true}, "format": ');
  await assert.rejects(parseBundleText(evil), TransferError);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('Import rührt den Dateiinhalt nie als Code/HTML an: Namen mit HTML bleiben reiner Text in den Daten', async () => {
  const dev = device(); const store = await dev.open();
  const p = await store.createProfile({ displayName: '<img src=x onerror=alert(1)>' });
  const { text } = await createExport(store, { profileId: p.profileId });
  const b = device('b'); const sb = await b.open();
  await importFromText(sb, text);
  assert.equal((await sb.listProfiles())[0].displayName, '<img src=x onerror=alert(1)>');
  await store.close(); await sb.close();
});

// ---------- Fehler mitten im Import ----------

/** Store, bei dem `replaceAll` des n-ten Aufrufs scheitert. */
function failingStore(store, failOnCall) {
  let calls = 0;
  return {
    ...store,
    progress(id) {
      const h = store.progress(id);
      return { ...h, replaceAll: async (data) => { calls += 1; if (calls === failOnCall) throw new Error('Simulierter Schreibfehler'); return h.replaceAll(data); } };
    },
  };
}

test('Fehler beim Schreiben des 2. Profils: bereits angelegte Profile werden zurückgenommen', async () => {
  const src = device('a'); const { store: sa } = await seed(src);
  const { text } = await createExport(sa, { all: true });
  const dst = device('b'); const sb = await dst.open();
  const existing = await sb.createProfile({ displayName: 'Carla' });
  await sb.progress(existing.profileId).recordAnswer('C', true);
  const before = await dump(sb);
  const quiet = console.error; console.error = () => {};
  try {
    await rejects(importFromText(failingStore(sb, 2), text, { onConflict: 'new' }), 'fehlgeschlagen', /nichts geändert/);
  } finally { console.error = quiet; }
  assert.deepEqual(await dump(sb), before, 'kein halbes Profil übrig');
  await sa.close(); await sb.close();
});

test('Fehler beim Überschreiben des 2. Profils: das 1. (schon überschriebene) wird wiederhergestellt', async () => {
  const src = device('a'); const { store: sa } = await seed(src);
  const { text } = await createExport(sa, { all: true });
  const dst = device('b'); const sb = await dst.open();
  for (const name of ['Anna', 'Ben']) {
    const p = await sb.createProfile({ displayName: name });
    const s = sb.progress(p.profileId).startSession('flashcards');
    await s.recordResult(`LOKAL:${name}`, true); await s.finish();
  }
  const before = await dump(sb);
  const quiet = console.error; console.error = () => {};
  try {
    await rejects(importFromText(failingStore(sb, 2), text, { onConflict: 'overwrite' }), 'fehlgeschlagen');
  } finally { console.error = quiet; }
  assert.deepEqual(await dump(sb), before);
  await sa.close(); await sb.close();
});

test('replaceAll ist alles-oder-nichts: ein ungültiger Datensatz lässt den bisherigen Stand unberührt', async () => {
  const dev = device(); const { store, anna } = await seed(dev);
  const h = store.progress(anna.profileId);
  const before = await dump(store);
  const good = (await h.listProgress())[0];
  await assert.rejects(h.replaceAll({ progress: [good, { ...good, itemId: 'neu', box: 99 }], sessions: [] }), /Ungültiger Fortschritt/);
  await assert.rejects(h.replaceAll({ progress: [good, good], sessions: [] }), /doppelt/);
  await assert.rejects(h.replaceAll({ progress: [], sessions: [{ type: 'session' }] }), /Ungültige Sitzung/);
  assert.deepEqual(await dump(store), before);
  await h.replaceAll({ progress: [], sessions: [] });
  assert.deepEqual([await h.listProgress(), await h.listSessions()], [[], []]);
  await store.close();
});

test('createProfile mit Import-Parametern: ungültige profileId/createdAt werden abgelehnt', async () => {
  const store = await device().open();
  await assert.rejects(store.createProfile({ displayName: 'X', profileId: '../x' }), /Ungültige Profil-ID/);
  await assert.rejects(store.createProfile({ displayName: 'X', createdAt: -1 }), /createdAt/);
  assert.deepEqual(await store.listProfiles(), []);
  const ok = await store.createProfile({ displayName: 'X', profileId: '12345678-1234-4234-8234-123456789abc', createdAt: 42 });
  assert.equal(ok.profileId, '12345678-1234-4234-8234-123456789abc');
  assert.equal(ok.createdAt, 42);
  await store.close();
});

