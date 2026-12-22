/**
 * Multiple Choice – Logik (ohne DOM): Fragen aus Lektionen, Mischen, Auswahl, Sitzung, Auswertung.
 * Nur synthetische Testdaten (keine echten Lerninhalte im Repo).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractMcItems } from '../src/exercises/mc-logic.js';

/** Synthetische Lektion im Schema von inhalte_roh/README_schema.md. */
function lesson(id, mcCount, overrides = {}) {
  return {
    lektion_id: id,
    titel: `Test ${id}`,
    niveau: 'A1',
    variante: 'es-ES kastilisch',
    vokabeln: [],
    beispielsaetze: [],
    multiple_choice: Array.from({ length: mcCount }, (_, i) => ({
      frage: `Frage ${id}/${i}`,
      optionen: [`a${i}`, `b${i}`, `c${i}`, `d${i}`],
      richtig_index: i % 4,
      erklaerung: i === 0 ? '' : `Erklärung ${i}`,
    })),
    karteikarten: [],
    status: 'geprueft',
    quellen: [],
    ...overrides,
  };
}

test('extractMcItems: normalisiert MC-Einträge mit positionsbasierter itemId', () => {
  const { items, problems } = extractMcItems([lesson('A1-L01', 2), lesson('A1-L02', 1)]);
  assert.deepEqual(problems, []);
  assert.equal(items.length, 3);
  assert.deepEqual(items[1], {
    itemId: 'A1-L01:mc:1',
    lessonId: 'A1-L01',
    question: 'Frage A1-L01/1',
    options: ['a1', 'b1', 'c1', 'd1'],
    correctIndex: 1,
    explanation: 'Erklärung 1',
  });
  assert.equal(items[2].itemId, 'A1-L02:mc:0');
  assert.equal(items[0].explanation, null, 'leere Erklärung → null');
});

test('extractMcItems: ungültige Einträge werden übersprungen und gemeldet, Index bleibt stabil', () => {
  const l = lesson('A1-L03', 6);
  l.multiple_choice[0].optionen = ['x', 'x', 'y', 'z'];          // Duplikat
  l.multiple_choice[1].richtig_index = 4;                          // außerhalb
  l.multiple_choice[2].optionen = ['nur', 'drei', 'optionen'];     // nicht 4 (Schema)
  l.multiple_choice[3].frage = '   ';                               // leer
  l.multiple_choice[4] = null;                                      // kein Objekt
  const { items, problems } = extractMcItems([l, { lektion_id: 'kaputt!' }, null]);
  assert.deepEqual(items.map((i) => i.itemId), ['A1-L03:mc:5'], 'Index 5 bleibt Index 5');
  assert.equal(problems.length, 7);
  assert.ok(problems.every((p) => typeof p === 'string' && p.length > 0));
  // Meldungen nennen Ort, aber keinen Inhalt (Fragetext/Optionen)
  assert.ok(problems.every((p) => !/Frage A1-L03|\bnur\b|\bdrei\b/.test(p)), problems.join('\n'));
});

test('extractMcItems: Lektion ohne multiple_choice-Array liefert keine Items, aber eine Meldung', () => {
  const { items, problems } = extractMcItems([{ ...lesson('A1-L04', 0), multiple_choice: undefined }]);
  assert.equal(items.length, 0);
  assert.equal(problems.length, 1);
});

// ---------------------------------------------------------------------------
// Mischen, Fragenauswahl
// ---------------------------------------------------------------------------
import { shuffle, prepareQuestion, selectItems, createMcSession, seededRng } from '../src/exercises/mc-logic.js';

const items = (n) => extractMcItems([lesson('A1-L01', n)]).items;

test('shuffle: Permutation, verändert das Eingabe-Array nicht, deterministisch mit festem rng', () => {
  const input = [1, 2, 3, 4, 5, 6, 7, 8];
  const copy = [...input];
  const out = shuffle(input, seededRng(42));
  assert.deepEqual(input, copy);
  assert.deepEqual([...out].sort((a, b) => a - b), copy);
  assert.deepEqual(shuffle(input, seededRng(42)), out);
  const orders = new Set(Array.from({ length: 20 }, (_, i) => shuffle(input, seededRng(i)).join()));
  assert.ok(orders.size > 10, 'verschiedene Seeds ergeben verschiedene Reihenfolgen');
});

test('shuffle: rng-Grenzwerte (0 und fast 1) bleiben im Bereich', () => {
  assert.deepEqual([...shuffle([1, 2, 3], () => 0)].sort(), [1, 2, 3]);
  assert.deepEqual([...shuffle([1, 2, 3], () => 0.999999999)].sort(), [1, 2, 3]);
});

test('prepareQuestion: Optionen gemischt, correctIndex zeigt weiter auf die richtige Option', () => {
  const [item] = items(1);
  const seen = new Set();
  for (let seed = 0; seed < 40; seed += 1) {
    const q = prepareQuestion({ ...item, correctIndex: 2 }, seededRng(seed));
    assert.equal(q.options.length, 4);
    assert.deepEqual([...q.options].sort(), [...item.options].sort());
    assert.equal(q.options[q.correctIndex], item.options[2], `seed ${seed}`);
    assert.equal(q.itemId, item.itemId);
    seen.add(q.correctIndex);
  }
  assert.ok(seen.size > 1, 'die richtige Antwort steht nicht immer an derselben Stelle');
});

test('selectItems: begrenzt auf count, keine Duplikate, alle aus dem Pool', () => {
  const pool = items(10);
  const sel = selectItems(pool, { count: 4, rng: seededRng(1) });
  assert.equal(sel.length, 4);
  assert.equal(new Set(sel.map((i) => i.itemId)).size, 4);
  assert.ok(sel.every((i) => pool.some((p) => p.itemId === i.itemId)));
  assert.equal(selectItems(pool, { count: 99, rng: seededRng(1) }).length, 10, 'count > Pool → alle');
  assert.deepEqual(selectItems([], { count: 5 }), []);
});

test('selectItems: fällige/nie geübte Fragen kommen zuerst (dueItemIds), Rest füllt auf', () => {
  const pool = items(10);
  const due = ['A1-L01:mc:7', 'A1-L01:mc:2', 'A1-L01:mc:9', 'nicht-im-pool'];
  const sel = selectItems(pool, { count: 5, dueItemIds: due, rng: seededRng(3) });
  assert.equal(sel.length, 5);
  const ids = sel.map((i) => i.itemId);
  for (const d of due.slice(0, 3)) assert.ok(ids.includes(d), `${d} fällig → muss dabei sein`);
  const onlyDue = selectItems(pool, { count: 2, dueItemIds: due, rng: seededRng(3) }).map((i) => i.itemId);
  assert.ok(onlyDue.every((id) => due.includes(id)), 'bei knapper Zahl nur fällige');
});

test('selectItems: lessonIds filtert, ungültiges count wird abgelehnt', () => {
  const pool = extractMcItems([lesson('A1-L01', 3), lesson('A1-L02', 3)]).items;
  const sel = selectItems(pool, { count: 10, lessonIds: ['A1-L02'], rng: seededRng(1) });
  assert.equal(sel.length, 3);
  assert.ok(sel.every((i) => i.lessonId === 'A1-L02'));
  for (const bad of [0, -1, 1.5, NaN, '3']) assert.throws(() => selectItems(pool, { count: bad }), /count/, String(bad));
});

// ---------------------------------------------------------------------------
// Sitzung & Auswertung
// ---------------------------------------------------------------------------
function recorderSpy() {
  const calls = [];
  return { calls, finished: 0, recordResult(itemId, correct) { calls.push([itemId, correct]); return Promise.resolve(); }, finish() { this.finished += 1; return Promise.resolve(); } };
}

function newSession(n = 3, extra = {}) {
  const recorder = recorderSpy();
  const session = createMcSession({ items: items(n), recorder, rng: seededRng(7), ...extra });
  return { session, recorder };
}

test('Sitzung: Startzustand – erste Frage, Fortschritt 0/n, nicht beantwortet', () => {
  const { session } = newSession(3);
  assert.equal(session.total, 3);
  assert.equal(session.position, 1);
  assert.equal(session.phase, 'question');
  assert.equal(session.isFinished, false);
  const q = session.current;
  assert.equal(q.options.length, 4);
  assert.equal(session.feedback, null);
});

test('Sitzung: richtige Antwort → Feedback richtig, recordResult(itemId, true) genau einmal', async () => {
  const { session, recorder } = newSession(2);
  const q = session.current;
  const fb = session.answer(q.correctIndex);
  assert.equal(fb.correct, true);
  assert.equal(fb.correctIndex, q.correctIndex);
  assert.equal(fb.selectedIndex, q.correctIndex);
  assert.equal(session.phase, 'feedback');
  await session.settled();
  assert.deepEqual(recorder.calls, [[q.itemId, true]]);
});

test('Sitzung: falsche Antwort → Feedback falsch mit richtiger Lösung + Erklärung, recordResult(itemId, false)', async () => {
  const { session, recorder } = newSession(3);
  session.answer(session.current.correctIndex); session.next();
  const q = session.current;
  const wrong = (q.correctIndex + 1) % 4;
  const fb = session.answer(wrong);
  assert.equal(fb.correct, false);
  assert.equal(fb.selectedIndex, wrong);
  assert.equal(fb.correctIndex, q.correctIndex);
  assert.equal(fb.correctText, q.options[q.correctIndex]);
  await session.settled();
  assert.deepEqual(recorder.calls[1], [q.itemId, false]);
  assert.equal(fb.explanation, items(3).find((i) => i.itemId === q.itemId).explanation, 'Erklärung aus dem Inhalt');
});

test('Sitzung: Erklärung ist null, wenn der Inhalt keine hat', () => {
  const { session } = newSession(5, { items: items(5).filter((i) => i.explanation === null) });
  const fb = session.answer(0);
  assert.equal(fb.explanation, null);
});

test('Sitzung: Doppelantwort wird ignoriert (kein zweites recordResult, Ergebnis bleibt)', async () => {
  const { session, recorder } = newSession(2);
  const q = session.current;
  const first = session.answer((q.correctIndex + 1) % 4);
  assert.throws(() => session.answer(q.correctIndex), /bereits beantwortet/);
  await session.settled();
  assert.equal(recorder.calls.length, 1);
  assert.equal(session.feedback.correct, first.correct);
});

test('Sitzung: ungültiger Optionsindex wird abgelehnt und verbraucht die Frage nicht', () => {
  const { session, recorder } = newSession(2);
  for (const bad of [-1, 4, 1.5, NaN, '1', undefined, null]) assert.throws(() => session.answer(bad), /Option/, String(bad));
  assert.equal(session.phase, 'question');
  assert.equal(recorder.calls.length, 0);
});

test('Sitzung: next() ohne Antwort ist nicht erlaubt; skip() zählt als falsch', async () => {
  const { session, recorder } = newSession(2);
  assert.throws(() => session.next(), /Antwort/);
  const q = session.current;
  const fb = session.skip();
  assert.equal(fb.correct, false);
  assert.equal(fb.selectedIndex, null);
  assert.equal(fb.correctIndex, q.correctIndex);
  await session.settled();
  assert.deepEqual(recorder.calls, [[q.itemId, false]]);
});

test('Sitzung: läuft komplett durch → Ergebnisübersicht mit Zählern, Quote und Fehlerliste', async () => {
  const { session, recorder } = newSession(4);
  const plan = [true, false, true, false];
  const asked = [];
  for (const ok of plan) {
    const q = session.current;
    asked.push(q);
    session.answer(ok ? q.correctIndex : (q.correctIndex + 2) % 4);
    session.next();
  }
  assert.equal(session.isFinished, true);
  assert.equal(session.phase, 'done');
  assert.equal(session.current, null);
  await session.settled();
  const r = session.result;
  assert.equal(r.total, 4);
  assert.equal(r.answered, 4);
  assert.equal(r.correct, 2);
  assert.equal(r.wrong, 2);
  assert.equal(r.percent, 50);
  assert.equal(r.completed, true);
  assert.equal(r.entries.length, 4);
  assert.deepEqual(r.wrongEntries.map((e) => e.itemId), [asked[1].itemId, asked[3].itemId]);
  const w = r.wrongEntries[0];
  assert.equal(w.selectedText, asked[1].options[(asked[1].correctIndex + 2) % 4]);
  assert.equal(w.correctText, asked[1].options[asked[1].correctIndex]);
  assert.deepEqual(recorder.calls.map((c) => c[1]), plan);
  assert.equal(recorder.finished, 1, 'recorder.finish() genau einmal am Ende');
});

test('Sitzung: Reihenfolge der Fragen ist gemischt, aber jede Frage kommt genau einmal', () => {
  const { session } = newSession(8);
  const ids = [];
  while (!session.isFinished) { ids.push(session.current.itemId); session.skip(); session.next(); }
  assert.equal(new Set(ids).size, 8);
  assert.notDeepEqual(ids, items(8).map((i) => i.itemId), 'nicht in Inhaltsreihenfolge (bei diesem Seed)');
});

test('Sitzung: count begrenzt die Länge, dueItemIds bevorzugt', () => {
  const { session } = newSession(10, { count: 3, dueItemIds: ['A1-L01:mc:5'] });
  assert.equal(session.total, 3);
  const ids = [];
  while (!session.isFinished) { ids.push(session.current.itemId); session.skip(); session.next(); }
  assert.ok(ids.includes('A1-L01:mc:5'));
});

test('Sitzung: abort() beendet vorzeitig, Ergebnis nur mit beantworteten Fragen, finish() einmal', async () => {
  const { session, recorder } = newSession(5);
  const q = session.current;
  session.answer(q.correctIndex);
  session.next();
  await session.abort();
  assert.equal(session.isFinished, true);
  assert.equal(session.result.completed, false);
  assert.equal(session.result.answered, 1);
  assert.equal(session.result.total, 5);
  assert.equal(session.result.percent, 100, 'Quote bezieht sich auf beantwortete Fragen');
  assert.equal(recorder.finished, 1);
  await session.abort(); // idempotent
  assert.equal(recorder.finished, 1);
  assert.throws(() => session.answer(0), /beendet/);
});

test('Sitzung: Quote ohne Antworten ist null (keine Division durch 0)', async () => {
  const { session } = newSession(2);
  await session.abort();
  assert.equal(session.result.percent, null);
});

test('Sitzung: ohne Fragen → sofort fertig (leere Ergebnisübersicht), kein Absturz', () => {
  const session = createMcSession({ items: [], recorder: recorderSpy() });
  assert.equal(session.isFinished, true);
  assert.equal(session.result.total, 0);
  assert.equal(session.current, null);
});

test('Sitzung: Fehler im Recorder blockieren das Feedback nicht, werden aber gemeldet', async () => {
  const recorder = { recordResult: () => Promise.reject(new Error('IDB kaputt')), finish: () => Promise.reject(new Error('finish kaputt')) };
  const session = createMcSession({ items: items(2), recorder, rng: seededRng(1) });
  const fb = session.answer(session.current.correctIndex);
  assert.equal(fb.correct, true, 'Feedback kommt trotzdem');
  session.next();
  session.skip();
  session.next();
  await session.settled();
  assert.equal(session.isFinished, true);
  assert.equal(session.result.saveErrors.length, 3, '2× recordResult + 1× finish');
  assert.ok(session.result.saveErrors.every((m) => typeof m === 'string'));
});

test('Sitzung: synchron werfender Recorder wird ebenfalls abgefangen', async () => {
  const recorder = { recordResult() { throw new Error('sync kaputt'); } };
  const session = createMcSession({ items: items(1), recorder });
  assert.doesNotThrow(() => session.answer(0));
  await session.settled();
  assert.equal(session.result?.saveErrors?.length ?? session.saveErrors.length, 1);
});

test('Sitzung: ohne recorder läuft sie (Übungsmodus ohne Profil), recorder braucht nur recordResult', async () => {
  const session = createMcSession({ items: items(1) });
  session.answer(0); session.next();
  await session.settled();
  assert.equal(session.isFinished, true);
  assert.throws(() => createMcSession({ items: items(1), recorder: {} }), /recordResult/);
});

test('Sitzung: Ergebnis-Objekt ist ein Snapshot (Mutation ändert die Sitzung nicht)', async () => {
  const { session } = newSession(2);
  session.skip(); session.next(); session.skip(); session.next();
  const r = session.result;
  r.entries.length = 0; r.correct = 99;
  assert.equal(session.result.entries.length, 2);
  assert.equal(session.result.correct, 0);
});

test('Sitzung: Antwort-Optionen der Frage sind nicht mutierbar von außen', () => {
  const { session } = newSession(1);
  const q = session.current;
  q.options.reverse();
  q.correctIndex = 99;
  assert.notEqual(session.current.correctIndex, 99);
});

test('Integration: Sitzung gegen den echten Fortschrittsspeicher (fake-indexeddb), richtiges Profil', async () => {
  const { IDBFactory } = await import('fake-indexeddb');
  const { openProgressStore } = await import('../src/storage/progress-store.js');
  const store = await openProgressStore({ indexedDB: new IDBFactory() });
  const a = await store.createProfile({ displayName: 'A' });
  const b = await store.createProfile({ displayName: 'B' });
  const pb = store.progress(b.profileId);
  const session = createMcSession({ items: items(3), recorder: pb.startSession('multiple-choice'), rng: seededRng(5) });
  const order = [];
  while (!session.isFinished) { const q = session.current; order.push(q.itemId); session.answer(q.correctIndex); session.next(); }
  await session.settled();
  const rb = await pb.listProgress();
  assert.deepEqual(rb.map((r) => r.itemId).sort(), order.sort());
  assert.ok(rb.every((r) => r.correctCount === 1 && r.wrongCount === 0));
  assert.deepEqual(await store.progress(a.profileId).listProgress(), [], 'Profil A bleibt leer');
  const sessions = await pb.listSessions();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].exerciseType, 'multiple-choice');
  assert.equal(sessions[0].correct, 3);
  await store.close();
});
