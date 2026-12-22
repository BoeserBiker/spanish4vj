/**
 * App-Lernlogik: Übungen ↔ Fortschrittsspeicher je Profil (echter Speicher mit fake-indexeddb, echte
 * Sitzungslogik von Multiple Choice und Karteikarten, nur synthetische Inhalte).
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { openProgressStore } from '../src/storage/progress-store.js';
import { seededRng } from '../src/exercises/mc-logic.js';
import {
  EXERCISE_TYPES, LEARNED_MIN_BOX, formatAccuracy, loadProfileOverview, prepareExercise, rankDueItems,
} from '../src/app/learning.js';
import { loadContent, readLessons } from '../src/app/content.js';
import { ContentError, NotImplementedError } from '../src/core/errors.js';
import { DAY_MS } from '../src/storage/srs.js';

const lesson = (id, n) => ({
  lektion_id: id, titel: `Test ${id}`, niveau: 'A1', variante: 'es-ES kastilisch', vokabeln: [], beispielsaetze: [],
  multiple_choice: Array.from({ length: n }, (_, i) => ({
    frage: `F ${id}/${i}`, optionen: [`a${i}`, `b${i}`, `c${i}`, `d${i}`], richtig_index: i % 4, erklaerung: '',
  })),
  karteikarten: Array.from({ length: n }, (_, i) => ({ vorderseite: `V ${id}/${i}`, rueckseite: `R ${id}/${i}` })),
  status: 'geprueft', quellen: [],
});
const LESSONS = [lesson('T-L01', 4), lesson('T-L02', 2)]; // je 6 Fragen und 6 Karten

async function setup() {
  const clock = { t: 1_800_000_000_000 };
  let n = 0;
  const store = await openProgressStore({ indexedDB: new IDBFactory(), now: () => clock.t, newId: () => `id-${(n += 1)}` });
  const a = await store.createProfile({ displayName: 'Profil A', color: 'terracotta' });
  const b = await store.createProfile({ displayName: 'Profil B', color: 'azulejo' });
  return { store, clock, a, b, now: () => clock.t };
}

/** Spielt eine MC-Sitzung durch; `correctFor(itemId)` → richtig/falsch antworten. */
async function playMc(session, correctFor) {
  const answered = [];
  while (!session.isFinished) {
    const q = session.current;
    const ok = correctFor(q.itemId);
    session.answer(ok ? q.correctIndex : (q.correctIndex + 1) % q.options.length);
    answered.push([q.itemId, ok]);
    session.next();
  }
  await session.settled();
  return answered;
}

/** Spielt eine Karteikarten-Sitzung durch (ohne Wiederholungen: maxRepeats 0 wird über sessionOptions gesetzt). */
async function playFc(session, knownFor) {
  const rated = [];
  while (session.phase !== 'done') {
    const card = session.current;
    const known = knownFor(card.itemId);
    session.flip();
    session.rate(known);
    rated.push([card.itemId, known]);
  }
  await session.settled();
  return rated;
}

const ids = (records) => records.map((r) => r.itemId).sort();

test('Übungstypen: genau Multiple Choice und Karteikarten', () => {
  assert.deepEqual([...EXERCISE_TYPES], ['multiple-choice', 'flashcards']);
});

test('Ergebnisse beider Übungstypen landen im richtigen Profil (und nur dort)', async () => {
  const { store, a, b, now } = await setup();
  const profA = store.progress(a.profileId);
  const profB = store.progress(b.profileId);

  const mcA = await prepareExercise({ type: 'multiple-choice', profile: profA, lessons: LESSONS, count: 3, rng: seededRng(1), now });
  const answeredA = await playMc(mcA.createSession(), () => true);
  const fcB = await prepareExercise({ type: 'flashcards', profile: profB, lessons: LESSONS, count: 2, rng: seededRng(2), now, sessionOptions: { maxRepeats: 0 } });
  const ratedB = await playFc(fcB.createSession(), () => false);

  assert.equal(answeredA.length, 3);
  assert.equal(ratedB.length, 2);
  assert.deepEqual(ids(await profA.listProgress()), answeredA.map(([id]) => id).sort(), 'A hat genau die MC-Antworten von A');
  assert.deepEqual(ids(await profB.listProgress()), ratedB.map(([id]) => id).sort(), 'B hat genau die Karten-Bewertungen von B');
  assert.ok((await profA.listProgress()).every((r) => r.itemId.includes(':mc:')));
  assert.ok((await profB.listProgress()).every((r) => r.itemId.includes(':fc:')));

  const sessA = await profA.listSessions();
  const sessB = await profB.listSessions();
  assert.deepEqual(sessA.map((s) => [s.exerciseType, s.answered, s.correct]), [['multiple-choice', 3, 3]]);
  assert.deepEqual(sessB.map((s) => [s.exerciseType, s.answered, s.wrong]), [['flashcards', 2, 2]]);
});

test('Beide Übungstypen im SELBEN Profil: Sitzungen mit passendem Typ, Quote über beide', async () => {
  const { store, a, now } = await setup();
  const prof = store.progress(a.profileId);
  const mc = await prepareExercise({ type: 'multiple-choice', profile: prof, lessons: LESSONS, count: 4, rng: seededRng(3), now });
  await playMc(mc.createSession(), () => true);
  const fc = await prepareExercise({ type: 'flashcards', profile: prof, lessons: LESSONS, count: 4, rng: seededRng(3), now, sessionOptions: { maxRepeats: 0 } });
  const rated = await playFc(fc.createSession(), (id) => id.endsWith(':0'));
  const known = rated.filter(([, k]) => k).length;

  const types = (await prof.listSessions()).map((s) => s.exerciseType).sort();
  assert.deepEqual(types, ['flashcards', 'multiple-choice']);
  const overview = await loadProfileOverview(prof, { at: now() });
  assert.equal(overview.answered, 4 + 4);
  assert.equal(overview.correctTotal, 4 + known);
  assert.equal(overview.sessionsCount, 2);
});

test('Profilwechsel mitten in der Sitzung: Antworten gehören weiter dem Profil, mit dem die Sitzung startete', async () => {
  const { store, a, b, now } = await setup();
  await store.switchProfile(a.profileId);
  const prepared = await prepareExercise({
    type: 'multiple-choice', profile: store.progress(await store.getActiveProfileId()), lessons: LESSONS, count: 2, rng: seededRng(4), now,
  });
  const session = prepared.createSession();
  const q = session.current;
  session.answer(q.correctIndex);
  await store.switchProfile(b.profileId); // Nutzer wechselt (z. B. in einem zweiten Tab) – Sitzung läuft weiter
  session.next();
  const q2 = session.current;
  session.answer(q2.correctIndex);
  session.next();
  await session.settled();
  assert.equal((await store.progress(a.profileId).listProgress()).length, 2);
  assert.equal((await store.progress(b.profileId).listProgress()).length, 0);
});

test('Profilwechsel zeigt jeweils den eigenen Lernstand (Quote, geübt, gelernt, fällig)', async () => {
  const { store, clock, a, b, now } = await setup();
  const profA = store.progress(a.profileId);
  const profB = store.progress(b.profileId);

  // A: alle 6 Fragen richtig, zweimal (→ Box 3 = gelernt); B: 4 Karten, 1 gewusst
  for (let round = 0; round < 2; round += 1) {
    const mc = await prepareExercise({ type: 'multiple-choice', profile: profA, lessons: LESSONS, count: 6, rng: seededRng(5), now });
    await playMc(mc.createSession(), () => true);
    clock.t += 3 * DAY_MS; // Box 2 ist nach 2 Tagen fällig
  }
  const fc = await prepareExercise({ type: 'flashcards', profile: profB, lessons: LESSONS, count: 4, rng: seededRng(5), now, sessionOptions: { maxRepeats: 0 } });
  let first = true;
  await playFc(fc.createSession(), () => { const known = first; first = false; return known; });

  const oa = await loadProfileOverview(profA, { lessons: LESSONS, at: now() });
  const ob = await loadProfileOverview(profB, { lessons: LESSONS, at: now() });

  assert.equal(oa.itemsPracticed, 6);
  assert.equal(oa.answered, 12);
  assert.equal(oa.accuracy, 1);
  assert.equal(oa.learned, 6, `Box ≥ ${LEARNED_MIN_BOX} nach zwei richtigen Antworten`);
  assert.equal(oa.sessionsCount, 2);

  assert.equal(ob.itemsPracticed, 4);
  assert.equal(ob.answered, 4);
  assert.equal(ob.accuracy, 0.25);
  assert.equal(ob.learned, 0);
  assert.equal(ob.dueCount, 3, 'drei nicht gewusste Karten sind sofort fällig');

  // Je Übungstyp: A hat Karten noch nie geübt (6 neu), B hat 2 Karten ungeübt
  assert.deepEqual(oa.exercises.flashcards, { poolSize: 6, dueCount: 0, newCount: 6 });
  assert.deepEqual(ob.exercises.flashcards, { poolSize: 6, dueCount: 3, newCount: 2 });
  assert.deepEqual(ob.exercises['multiple-choice'], { poolSize: 6, dueCount: 0, newCount: 6 });
  assert.notDeepEqual(oa, ob);
  assert.equal(formatAccuracy(ob.accuracy), '25 %');
  assert.equal(formatAccuracy(null), '–');
});

test('Ein neues Profil startet leer (Quote „–“), unabhängig vom Lernstand des anderen', async () => {
  const { store, a, b, now } = await setup();
  const mc = await prepareExercise({ type: 'multiple-choice', profile: store.progress(a.profileId), lessons: LESSONS, count: 3, rng: seededRng(6), now });
  await playMc(mc.createSession(), () => true);
  const empty = await loadProfileOverview(store.progress(b.profileId), { lessons: LESSONS, at: now() });
  assert.equal(empty.answered, 0);
  assert.equal(empty.accuracy, null);
  assert.equal(empty.itemsPracticed, 0);
  assert.equal(empty.sessionsCount, 0);
  assert.equal(empty.exercises['multiple-choice'].newCount, 6);
});

test('Kartenauswahl: fällige (falsch beantwortete) Items kommen vor neuen und vor noch nicht fälligen', async () => {
  const { store, clock, a, now } = await setup();
  const prof = store.progress(a.profileId);
  const all = (await prepareExercise({ type: 'multiple-choice', profile: prof, lessons: LESSONS, count: 6, rng: seededRng(7), now })).createSession();
  const wrong = new Set(['T-L01:mc:1', 'T-L02:mc:0']);
  const played = await playMc(all, (id) => !wrong.has(id));
  assert.equal(played.length, 6);

  // Direkt danach: nur die falschen sind fällig (richtige liegen in Box 2 → +2 Tage)
  const next = await prepareExercise({ type: 'multiple-choice', profile: prof, lessons: LESSONS, count: 2, rng: seededRng(8), now });
  assert.equal(next.dueCount, 2);
  assert.equal(next.newCount, 0);
  for (const seed of [1, 2, 3, 4, 5]) {
    const fresh = await prepareExercise({ type: 'multiple-choice', profile: prof, lessons: LESSONS, count: 2, rng: seededRng(seed), now });
    const picked = (await playMc(fresh.createSession(), () => false)).map(([id]) => id).sort();
    assert.deepEqual(picked, [...wrong].sort(), `seed ${seed}: genau die fälligen Fragen`);
    // wieder falsch beantwortet → bleiben fällig; Zeit unverändert
  }
  clock.t += 3 * DAY_MS; // jetzt sind alle wieder fällig
  const later = await prepareExercise({ type: 'multiple-choice', profile: prof, lessons: LESSONS, count: 6, rng: seededRng(9), now });
  assert.equal(later.dueCount, 6);
});

test('Auswahl-Priorität: am längsten überfällig zuerst, dann nie geübte', async () => {
  const { store, clock, a, now } = await setup();
  const prof = store.progress(a.profileId);
  // Drei Items zu verschiedenen Zeiten falsch beantworten → unterschiedliche dueAt
  await prof.recordAnswer('T-L01:mc:2', false); clock.t += 1000;
  await prof.recordAnswer('T-L01:mc:0', false); clock.t += 1000;
  await prof.recordAnswer('T-L02:mc:1', false); clock.t += 1000;
  const itemIds = ['T-L01:mc:0', 'T-L01:mc:1', 'T-L01:mc:2', 'T-L01:mc:3', 'T-L02:mc:0', 'T-L02:mc:1'];
  const { ranked, dueCount, newCount } = await rankDueItems(prof, itemIds, now());
  assert.deepEqual(ranked.slice(0, 3), ['T-L01:mc:2', 'T-L01:mc:0', 'T-L02:mc:1']);
  assert.equal(dueCount, 3);
  assert.equal(newCount, 3);
  assert.deepEqual(new Set(ranked.slice(3)), new Set(['T-L01:mc:1', 'T-L01:mc:3', 'T-L02:mc:0']));

  // Mit count 1 wird die am längsten überfällige Frage gewählt, egal welcher Zufall
  for (const seed of [1, 2, 3]) {
    const p = await prepareExercise({ type: 'multiple-choice', profile: prof, lessons: LESSONS, count: 1, rng: seededRng(seed), now });
    assert.equal(p.createSession().current.itemId, 'T-L01:mc:2');
  }
});

test('„Nochmal üben“: die zweite Sitzung kennt den Stand nach der ersten', async () => {
  const { store, a, now } = await setup();
  const prof = store.progress(a.profileId);
  const prepared = await prepareExercise({ type: 'multiple-choice', profile: prof, lessons: LESSONS, count: 3, rng: seededRng(11), now });
  const first = await playMc(prepared.createSession(), () => true);
  const second = await playMc(prepared.createSession(), () => true);
  const firstIds = new Set(first.map(([id]) => id));
  assert.equal(second.length, 3);
  assert.ok(second.every(([id]) => !firstIds.has(id)), 'bereits richtig beantwortete Fragen sind noch nicht fällig; neue kommen zuerst');
  assert.equal((await prof.listSessions()).length, 2);
});

test('Prüft Eingaben: unbekannter Übungstyp, fehlendes Profil-Handle', async () => {
  const { store, a } = await setup();
  await assert.rejects(prepareExercise({ type: 'quiz', profile: store.progress(a.profileId), lessons: LESSONS }), TypeError);
  await assert.rejects(prepareExercise({ type: 'flashcards', profile: null, lessons: LESSONS }), TypeError);
  await assert.rejects(prepareExercise({ type: 'toString', profile: store.progress(a.profileId), lessons: LESSONS }), TypeError);
});

test('Ungültige Einträge werden gemeldet (ohne Inhalt) und blockieren die Übung nicht', async () => {
  const { store, a, now } = await setup();
  const broken = lesson('T-L03', 2);
  broken.multiple_choice[1].optionen = ['nur', 'zwei'];
  const prepared = await prepareExercise({ type: 'multiple-choice', profile: store.progress(a.profileId), lessons: [broken], rng: seededRng(1), now });
  assert.equal(prepared.poolSize, 1);
  assert.equal(prepared.problems.length, 1);
  assert.ok(!prepared.problems[0].includes('nur'), 'Meldung enthält keinen Inhalt');
});

test('Inhalte: gesperrt, nicht lesbar, bereit, Container-Zustände', async () => {
  assert.deepEqual(await loadContent(), { state: 'locked', lessons: [], containers: [], reason: 'first-run' }, 'Standard: noch nicht freigeschaltet');
  const unlocked = { getStatus: async () => ({ unlocked: true }) };
  assert.deepEqual(await loadContent({ ...unlocked, readLessons: async () => LESSONS }), { state: 'ready', lessons: LESSONS, containers: [], reason: null });
  assert.deepEqual(await loadContent({ ...unlocked, readLessons: async () => ({ lessons: [], containers: [] }) }),
    { state: 'unavailable', lessons: [], containers: [], reason: 'keine-lesbaren-inhalte' });
  // Ein fehlender und ein beschädigter Container sperren die übrigen Lektionen nicht.
  const source = {
    listContainers: async () => ['c01', 'c02', 'c03', 'c04'],
    readContainer: async (id) => {
      if (id === 'c02') throw new ContentError('fehlt', 'x');
      if (id === 'c04') throw new ContentError('schluessel-falsch', 'x');
      return { lesson: LESSONS[0] };
    },
  };
  const read = await readLessons(source);
  assert.equal(read.lessons.length, 2);
  assert.deepEqual(read.containers.map((c) => [c.id, c.state, c.code]),
    [['c01', 'geladen', null], ['c02', 'fehlt', 'fehlt'], ['c03', 'geladen', null], ['c04', 'fehlerhaft', 'schluessel-falsch']]);
  const all = await loadContent({ ...unlocked, readLessons: () => readLessons(source) });
  assert.equal(all.state, 'ready');
  assert.equal(all.containers.length, 4);
  const warn = mock.method(console, 'warn', () => {}); // erwartete Warnung nicht ins Testprotokoll schreiben
  try {
    assert.deepEqual(await loadContent({ ...unlocked, readLessons: async () => { throw new Error('kaputt'); } }),
      { state: 'unavailable', lessons: [], containers: [], reason: 'unbekannt' });
    assert.equal(warn.mock.callCount(), 1, 'unerwartete Fehler werden protokolliert');
    assert.deepEqual(await loadContent({ ...unlocked, readLessons: async () => { throw new ContentError('nicht-freigeschaltet', 'x'); } }),
      { state: 'unavailable', lessons: [], containers: [], reason: 'nicht-freigeschaltet' });
    assert.equal(warn.mock.callCount(), 1, 'erwartete ContentError werden nicht protokolliert');
  } finally { warn.mock.restore(); }
  assert.ok(new NotImplementedError('x') instanceof Error);
});
