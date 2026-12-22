/**
 * Karteikarten – Logik ohne DOM: Karten aus Lektionen, Auswahl, Sitzung mit Wiederholungsschleife,
 * Auswertung, Meldung über recordResult(itemId, correct). Nur synthetische Testdaten.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFcCards, selectCards, relearnPosition, createFcSession, seededRng,
  DEFAULT_RELEARN_GAP, DEFAULT_MAX_REPEATS,
} from '../src/exercises/fc-logic.js';

/** Synthetische Lektion im Schema von inhalte_roh/README_schema.md. */
function lesson(id, n, overrides = {}) {
  return {
    lektion_id: id, titel: `Test ${id}`, niveau: 'A1', variante: 'es-ES kastilisch',
    vokabeln: [], beispielsaetze: [], multiple_choice: [],
    karteikarten: Array.from({ length: n }, (_, i) => ({ vorderseite: `V ${id}/${i}`, rueckseite: `R ${id}/${i}` })),
    status: 'geprueft', quellen: [], ...overrides,
  };
}
const cards = (n) => extractFcCards([lesson('A1-L01', n)]).cards;

function recorderSpy() {
  const calls = [];
  return { calls, finished: 0, recordResult(itemId, correct) { calls.push([itemId, correct]); return Promise.resolve(); }, finish() { this.finished += 1; return Promise.resolve(); } };
}
function newSession(n = 3, extra = {}) {
  const recorder = recorderSpy();
  const session = createFcSession({ cards: cards(n), recorder, rng: seededRng(7), ...extra });
  return { session, recorder };
}
/** Karte umdrehen und bewerten. */
function rate(session, known) { session.flip(); return session.rate(known); }

// ---------------------------------------------------------------------------
// Inhalte → Karten
// ---------------------------------------------------------------------------
test('extractFcCards: normalisiert Karten mit positionsbasierter itemId', () => {
  const { cards: c, problems } = extractFcCards([lesson('A1-L01', 2), lesson('A1-L02', 1)]);
  assert.deepEqual(problems, []);
  assert.equal(c.length, 3);
  assert.deepEqual(c[1], { itemId: 'A1-L01:fc:1', lessonId: 'A1-L01', front: 'V A1-L01/1', back: 'R A1-L01/1' });
  assert.equal(c[2].itemId, 'A1-L02:fc:0');
});

test('extractFcCards: trimmt Texte; ungültige Einträge werden übersprungen und gemeldet, Index bleibt stabil', () => {
  const l = lesson('A1-L03', 6);
  l.karteikarten[0].vorderseite = '   ';
  l.karteikarten[1].rueckseite = '';
  l.karteikarten[2] = null;
  l.karteikarten[3] = { vorderseite: 7, rueckseite: 'x' };
  l.karteikarten[4] = { vorderseite: '  hola  ', rueckseite: ' hallo ' };
  const { cards: c, problems } = extractFcCards([l, { lektion_id: 'kaputt!' }, null, { lektion_id: 'A1-L04' }]);
  assert.deepEqual(c.map((x) => x.itemId), ['A1-L03:fc:4', 'A1-L03:fc:5']);
  assert.deepEqual([c[0].front, c[0].back], ['hola', 'hallo']);
  assert.equal(problems.length, 4 + 3, '4 ungültige Karten + ungültige ID + null + fehlendes Array');
  assert.ok(problems.every((p) => typeof p === 'string' && p.length > 0));
  assert.ok(problems.every((p) => !/hola|hallo|V A1-L03/.test(p)), 'Meldungen enthalten keine Inhalte');
});

test('extractFcCards: kein Array → leer, kein Absturz', () => {
  assert.deepEqual(extractFcCards(undefined), { cards: [], problems: [] });
  assert.deepEqual(extractFcCards('x').cards, []);
});

// ---------------------------------------------------------------------------
// Auswahl und Wiederholungsposition
// ---------------------------------------------------------------------------
test('selectCards: fällige/nie geübte Karten zuerst, count begrenzt, lessonIds filtert', () => {
  const pool = extractFcCards([lesson('A1-L01', 10), lesson('A1-L02', 3)]).cards;
  const due = ['A1-L01:fc:7', 'A1-L01:fc:2', 'A1-L01:fc:9', 'nicht-im-pool'];
  const sel = selectCards(pool, { count: 5, dueItemIds: due, rng: seededRng(3) }).map((c) => c.itemId);
  assert.equal(sel.length, 5);
  for (const d of due.slice(0, 3)) assert.ok(sel.includes(d), `${d} fällig → dabei`);
  const onlyDue = selectCards(pool, { count: 2, dueItemIds: due, rng: seededRng(3) }).map((c) => c.itemId);
  assert.ok(onlyDue.every((id) => due.includes(id)));
  assert.ok(selectCards(pool, { lessonIds: ['A1-L02'] }).every((c) => c.lessonId === 'A1-L02'));
  assert.throws(() => selectCards(pool, { count: 0 }), /count/);
});

test('relearnPosition: nach gap Karten, höchstens ans Ende, nie negativ', () => {
  assert.equal(relearnPosition(10, 3), 3);
  assert.equal(relearnPosition(2, 3), 2);
  assert.equal(relearnPosition(0, 3), 0);
  assert.equal(relearnPosition(5, 0), 0);
  assert.equal(relearnPosition(5), DEFAULT_RELEARN_GAP);
});

// ---------------------------------------------------------------------------
// Sitzung: Ablauf
// ---------------------------------------------------------------------------
test('Sitzung: Startzustand – Vorderseite sichtbar, nichts bewertet', () => {
  const { session } = newSession(3);
  assert.equal(session.total, 3);
  assert.equal(session.remaining, 3);
  assert.equal(session.done, 0);
  assert.equal(session.phase, 'front');
  assert.equal(session.isFinished, false);
  assert.equal(session.current.isRepeat, false);
  assert.equal(session.lastRating, null);
});

test('Sitzung: Umdrehen schaltet Vorder-/Rückseite um, auch zurück', () => {
  const { session } = newSession(2);
  assert.equal(session.flip(), 'back');
  assert.equal(session.phase, 'back');
  assert.equal(session.flip(), 'front');
  assert.equal(session.phase, 'front');
});

test('Sitzung: Bewerten ist nur bei sichtbarer Rückseite erlaubt und nur mit true/false', async () => {
  const { session, recorder } = newSession(2);
  assert.throws(() => session.rate(true), /umdrehen/);
  session.flip();
  for (const bad of [undefined, null, 1, 'true', 0]) assert.throws(() => session.rate(bad), /known/, String(bad));
  assert.equal(session.phase, 'back', 'ungültige Bewertung verbraucht die Karte nicht');
  await session.settled();
  assert.equal(recorder.calls.length, 0);
});

test('Sitzung: „gewusst“ → recordResult(itemId, true) genau einmal, nächste Karte mit Vorderseite', async () => {
  const { session, recorder } = newSession(2);
  const first = session.current;
  const r = rate(session, true);
  assert.deepEqual(r, { itemId: first.itemId, known: true, willRepeat: false, isRepeat: false });
  assert.equal(session.phase, 'front', 'nach dem Bewerten wieder Vorderseite');
  assert.notEqual(session.current.itemId, first.itemId);
  assert.equal(session.done, 1);
  await session.settled();
  assert.deepEqual(recorder.calls, [[first.itemId, true]]);
});

test('Sitzung: „nicht gewusst“ → recordResult(itemId, false), Karte kommt wieder', async () => {
  const { session, recorder } = newSession(3);
  const first = session.current;
  const r = rate(session, false);
  assert.equal(r.willRepeat, true);
  assert.equal(session.done, 0);
  assert.equal(session.remaining, 3, 'Karte bleibt in der Warteschlange');
  await session.settled();
  assert.deepEqual(recorder.calls, [[first.itemId, false]]);
});

test('Sitzung: Reihenfolge der Karten ist gemischt, jede Karte kommt genau einmal (alles gewusst)', () => {
  const { session } = newSession(8);
  const ids = [];
  while (!session.isFinished) { ids.push(session.current.itemId); rate(session, true); }
  assert.equal(new Set(ids).size, 8);
  assert.equal(ids.length, 8);
  assert.notDeepEqual(ids, cards(8).map((c) => c.itemId), 'nicht in Inhaltsreihenfolge (bei diesem Seed)');
});

// ---------------------------------------------------------------------------
// Sitzung: Wiederholungslogik
// ---------------------------------------------------------------------------
test('Wiederholung: unbekannte Karte kommt nach `gap` anderen Karten wieder', () => {
  const { session } = newSession(6, { gap: 2 });
  const hard = session.current.itemId;
  rate(session, false);
  const seen = [];
  for (let i = 0; i < 2; i += 1) { seen.push(session.current.itemId); rate(session, true); }
  assert.ok(!seen.includes(hard), 'in den nächsten 2 Karten nicht');
  assert.equal(session.current.itemId, hard, 'danach wieder dran');
  assert.equal(session.current.isRepeat, true);
  assert.equal(session.current.repeats, 1);
});

test('Wiederholung: weniger Karten übrig als gap → unbekannte Karte ans Ende', () => {
  const { session } = newSession(3, { gap: 10 });
  const hard = session.current.itemId;
  rate(session, false);
  rate(session, true);
  rate(session, true);
  assert.equal(session.current.itemId, hard);
  assert.equal(session.remaining, 1);
});

test('Wiederholung: einzelne unbekannte Karte kommt sofort wieder (gap egal)', () => {
  const { session } = newSession(1);
  const id = session.current.itemId;
  rate(session, false);
  assert.equal(session.isFinished, false);
  assert.equal(session.current.itemId, id);
});

test('Wiederholung: wird in der Wiederholung gewusst, ist die Karte erledigt und als „relearned“ markiert', async () => {
  const { session, recorder } = newSession(2, { gap: 1 });
  const hard = session.current.itemId;
  rate(session, false);
  rate(session, true);                       // andere Karte
  assert.equal(session.current.itemId, hard);
  const r = rate(session, true);             // Wiederholung gewusst
  assert.equal(r.isRepeat, true);
  assert.equal(r.willRepeat, false);
  assert.equal(session.isFinished, true);
  await session.settled();
  const res = session.result;
  assert.equal(res.total, 2);
  assert.equal(res.answered, 2, 'jede Karte zählt einmal');
  assert.equal(res.known, 1, 'Quote nach erster Bewertung: 1 von 2');
  assert.equal(res.unknown, 1);
  assert.equal(res.percent, 50);
  assert.equal(res.relearned, 1);
  assert.equal(res.dropped, 0);
  assert.equal(res.reviews, 3, 'inkl. Wiederholung');
  assert.equal(res.completed, true);
  assert.deepEqual(res.unknownEntries.map((e) => [e.itemId, e.relearned]), [[hard, true]]);
  assert.equal(recorder.calls.length, 2, 'Wiederholung wird NICHT gemeldet');
  assert.deepEqual(recorder.calls.find((c) => c[0] === hard), [hard, false], 'gemeldet bleibt die erste Bewertung');
});

test('Wiederholung: Bewertungen in der Wiederholung werden nie gemeldet (auch „nicht gewusst“ nicht)', async () => {
  const { session, recorder } = newSession(1, { maxRepeats: 5 });
  const id = session.current.itemId;
  for (let i = 0; i < 4; i += 1) rate(session, false);
  rate(session, true);
  await session.settled();
  assert.deepEqual(recorder.calls, [[id, false]]);
  assert.equal(session.result.reviews, 5);
});

test('Wiederholung: nach maxRepeats Wiederholungen scheidet die Karte aus (dropped), Sitzung endet', async () => {
  const { session, recorder } = newSession(1, { maxRepeats: 2 });
  assert.equal(rate(session, false).willRepeat, true);   // Erstversuch
  assert.equal(rate(session, false).willRepeat, true);   // Wiederholung 1
  const last = rate(session, false);                     // Wiederholung 2 → keine weitere
  assert.equal(last.willRepeat, false);
  assert.equal(session.isFinished, true);
  await session.settled();
  const r = session.result;
  assert.equal(r.dropped, 1);
  assert.equal(r.relearned, 0);
  assert.equal(r.known, 0);
  assert.equal(r.completed, true);
  assert.equal(r.reviews, 3);
  assert.equal(recorder.calls.length, 1);
  assert.equal(DEFAULT_MAX_REPEATS, 3);
});

test('Wiederholung: maxRepeats 0 → keine Wiederholung, unbekannte Karte scheidet sofort aus', () => {
  const { session } = newSession(2, { maxRepeats: 0 });
  assert.equal(rate(session, false).willRepeat, false);
  assert.equal(session.remaining, 1);
  rate(session, true);
  assert.equal(session.isFinished, true);
  assert.equal(session.result.dropped, 1);
});

test('Wiederholung: Fortschritt zählt gewusste/ausgeschiedene Karten, nicht Wiederholungen', () => {
  const { session } = newSession(3, { gap: 1 });
  rate(session, false);
  assert.equal(session.done, 0);
  rate(session, true);
  assert.equal(session.done, 1);
  assert.equal(session.remaining, 2);
  while (!session.isFinished) rate(session, true);
  assert.equal(session.done, 3);
  assert.equal(session.remaining, 0);
});

test('Sitzung: ungültige gap/maxRepeats werden abgelehnt', () => {
  for (const bad of [-1, 1.5, NaN, '2']) {
    assert.throws(() => createFcSession({ cards: cards(1), gap: bad }), /gap/, String(bad));
    assert.throws(() => createFcSession({ cards: cards(1), maxRepeats: bad }), /maxRepeats/, String(bad));
  }
});

// ---------------------------------------------------------------------------
// Sitzung: Ende, Abbruch, Fehler
// ---------------------------------------------------------------------------
test('Sitzung: läuft komplett durch → Ergebnisübersicht mit Zählern, Quote, Fehlerliste; finish() einmal', async () => {
  const { session, recorder } = newSession(4, { gap: 1 });
  const plan = new Map(); // itemId → erste Bewertung
  const order = [];
  let n = 0;
  while (!session.isFinished) {
    const c = session.current;
    if (!c.isRepeat) { const known = n % 2 === 0; plan.set(c.itemId, known); order.push(c.itemId); n += 1; rate(session, known); } else rate(session, true);
  }
  assert.equal(session.phase, 'done');
  assert.equal(session.current, null);
  await session.settled();
  const r = session.result;
  assert.equal(r.total, 4);
  assert.equal(r.answered, 4);
  assert.equal(r.known, 2);
  assert.equal(r.unknown, 2);
  assert.equal(r.percent, 50);
  assert.equal(r.relearned, 2);
  assert.deepEqual(r.unknownEntries.map((e) => e.itemId), [order[1], order[3]]);
  assert.deepEqual(recorder.calls.map((c) => c[0]), order, 'Meldungen in Reihenfolge der ersten Bewertung');
  assert.deepEqual(recorder.calls.map((c) => c[1]), [true, false, true, false]);
  assert.equal(recorder.finished, 1);
  assert.throws(() => session.flip(), /beendet/);
  assert.throws(() => session.rate(true), /beendet/);
});

test('Sitzung: count begrenzt die Länge, dueItemIds bevorzugt (für jeden Zufall)', () => {
  for (let seed = 0; seed < 25; seed += 1) {
    const { session } = newSession(10, { count: 3, dueItemIds: ['A1-L01:fc:5', 'A1-L01:fc:8'], rng: seededRng(seed) });
    assert.equal(session.total, 3);
    const ids = [];
    while (!session.isFinished) { ids.push(session.current.itemId); rate(session, true); }
    assert.ok(ids.includes('A1-L01:fc:5') && ids.includes('A1-L01:fc:8'), `seed ${seed}: ${ids}`);
  }
});

test('Sitzung: abort() beendet vorzeitig, Ergebnis nur mit bewerteten Karten, finish() genau einmal', async () => {
  const { session, recorder } = newSession(5);
  rate(session, true);
  await session.abort();
  assert.equal(session.isFinished, true);
  const r = session.result;
  assert.equal(r.completed, false);
  assert.equal(r.answered, 1);
  assert.equal(r.total, 5);
  assert.equal(r.percent, 100, 'Quote bezieht sich auf bewertete Karten');
  assert.equal(recorder.finished, 1);
  await session.abort();
  assert.equal(recorder.finished, 1, 'idempotent');
  assert.equal(recorder.calls.length, 1);
});

test('Sitzung: Quote ohne Bewertung ist null (keine Division durch 0)', async () => {
  const { session } = newSession(2);
  await session.abort();
  assert.equal(session.result.percent, null);
});

test('Sitzung: ohne Karten → sofort fertig, kein Absturz', () => {
  const session = createFcSession({ cards: [], recorder: recorderSpy() });
  assert.equal(session.isFinished, true);
  assert.equal(session.phase, 'done');
  assert.equal(session.result.total, 0);
  assert.equal(session.current, null);
});

test('Sitzung: Fehler im Recorder blockieren die Übung nicht, werden aber gemeldet (auch synchron)', async () => {
  const recorder = { recordResult: () => Promise.reject(new Error('IDB kaputt')), finish: () => { throw new Error('finish kaputt'); } };
  const session = createFcSession({ cards: cards(2), recorder, rng: seededRng(1) });
  rate(session, true);
  rate(session, true);
  await session.settled();
  assert.equal(session.isFinished, true);
  assert.equal(session.result.saveErrors.length, 3, '2× recordResult + 1× finish');
});

test('Sitzung: ohne recorder läuft sie; recorder braucht recordResult', async () => {
  const session = createFcSession({ cards: cards(1) });
  rate(session, true);
  await session.settled();
  assert.equal(session.isFinished, true);
  assert.throws(() => createFcSession({ cards: cards(1), recorder: {} }), /recordResult/);
});

test('Sitzung: finish() erst nach den Schreibvorgängen der Antworten', async () => {
  const log = [];
  const recorder = {
    recordResult: async (id) => { await new Promise((r) => setTimeout(r, 15)); log.push(`rec ${id}`); },
    finish: async () => { log.push('finish'); },
  };
  const session = createFcSession({ cards: cards(2), recorder, rng: seededRng(2) });
  rate(session, true); rate(session, true);
  await session.settled();
  assert.equal(log.length, 3);
  assert.equal(log[2], 'finish');
});

test('Sitzung: Snapshots – Mutation von current/result ändert die Sitzung nicht', () => {
  const { session } = newSession(2);
  const c = session.current;
  c.front = 'manipuliert'; c.itemId = 'x';
  assert.notEqual(session.current.front, 'manipuliert');
  rate(session, false);
  const r = session.result;
  r.entries.length = 0; r.known = 99;
  assert.equal(session.result.entries.length, 1);
  assert.equal(session.result.known, 0);
});

// ---------------------------------------------------------------------------
// Integration: echter Fortschrittsspeicher (Leitner über Sitzungen)
// ---------------------------------------------------------------------------
test('Integration: Meldung landet im richtigen Profil; Leitner-Fälligkeit folgt der ersten Bewertung', async () => {
  const { IDBFactory } = await import('fake-indexeddb');
  const { openProgressStore } = await import('../src/storage/progress-store.js');
  const clock = { t: Date.UTC(2027, 0, 1) };
  const store = await openProgressStore({ indexedDB: new IDBFactory(), now: () => clock.t });
  const a = await store.createProfile({ displayName: 'A' });
  const b = await store.createProfile({ displayName: 'B' });
  const pb = store.progress(b.profileId);
  const pool = cards(3);

  const session = createFcSession({ cards: pool, recorder: pb.startSession('flashcards'), rng: seededRng(5), gap: 1 });
  const first = session.current.itemId;
  rate(session, false);                                  // erste Karte nicht gewusst → Wiederholung
  while (!session.isFinished) rate(session, true);
  await session.settled();

  const rows = await pb.listProgress();
  assert.equal(rows.length, 3);
  const hard = rows.find((r) => r.itemId === first);
  assert.equal(hard.wrongCount, 1);
  assert.equal(hard.correctCount, 0, 'Wiederholung in der Sitzung wurde nicht zusätzlich gezählt');
  assert.equal(hard.box, 1);
  assert.equal(hard.dueAt, clock.t, 'falsch → sofort wieder fällig');
  const easy = rows.filter((r) => r.itemId !== first);
  assert.ok(easy.every((r) => r.correctCount === 1 && r.box === 2 && r.dueAt > clock.t));
  assert.deepEqual(await store.progress(a.profileId).listProgress(), [], 'Profil A bleibt leer');

  const sessions = await pb.listSessions();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].exerciseType, 'flashcards');
  assert.equal(sessions[0].answered, 3);
  assert.equal(sessions[0].correct, 2);

  // Folgesitzung: nur die Karten, die fällig sind, kommen zuerst
  const dueNow = await pb.listDueItemIds({ itemIds: pool.map((c) => c.itemId) });
  assert.deepEqual(dueNow, [first]);
  const next = createFcSession({ cards: pool, dueItemIds: dueNow, count: 1, recorder: pb.startSession('flashcards'), rng: seededRng(9) });
  assert.equal(next.current.itemId, first, 'fällige Karte wird bevorzugt');
  await store.close();
});
