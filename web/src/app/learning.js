/**
 * Lernlogik der App (ohne DOM): verbindet Inhalte, Übungen und den Fortschrittsspeicher
 * des AKTIVEN Profils.
 *
 *  - `prepareExercise()`  bereitet eine Übung vor: Fragen/Karten aus den Lektionen holen, fällige und
 *    neue Items bevorzugt auswählen, Ergebnisse (`recordResult`) in genau das übergebene Profil schreiben.
 *  - `loadProfileOverview()`  Kennzahlen für die Fortschrittsanzeige (Quote, geübt, gelernt, fällig).
 *
 * Wichtig für die Trennung der Profile: `profile` ist ein Handle `store.progress(profileId)`. Es ist an
 * EIN Profil gebunden – auch wenn das aktive Profil später gewechselt wird, landen die Antworten einer
 * schon gestarteten Sitzung weiter im Profil, mit dem sie gestartet wurde.
 */
import { createMcSession, extractMcItems } from '../exercises/mc-logic.js';
import { createFcSession, extractFcCards } from '../exercises/fc-logic.js';

/** Fragen/Karten je Sitzung (fällige und neue zuerst). */
export const SESSION_SIZE = 10;

/** Ab dieser Leitner-Box gilt ein Item als „gelernt“ (Box 3 = nach zwei richtigen Antworten in Folge). */
export const LEARNED_MIN_BOX = 3;

/**
 * Beschreibung der Übungstypen. `type` ist zugleich der `exerciseType` der Sitzungsstatistik.
 * @type {Readonly<Record<string, {type: string, label: string, noun: string, extract: (lessons: unknown[]) => {pool: any[], problems: string[]}, create: (cfg: any) => any}>>}
 */
export const EXERCISES = Object.freeze({
  'multiple-choice': Object.freeze({
    type: 'multiple-choice',
    label: 'Multiple Choice',
    noun: 'Fragen',
    extract: (lessons) => { const { items, problems } = extractMcItems(lessons); return { pool: items, problems }; },
    create: ({ pool, ...rest }) => createMcSession({ items: pool, ...rest }),
  }),
  flashcards: Object.freeze({
    type: 'flashcards',
    label: 'Karteikarten',
    noun: 'Karten',
    extract: (lessons) => { const { cards, problems } = extractFcCards(lessons); return { pool: cards, problems }; },
    create: ({ pool, ...rest }) => createFcSession({ cards: pool, ...rest }),
  }),
});

export const EXERCISE_TYPES = Object.freeze(Object.keys(EXERCISES));

function exerciseOf(type) {
  const ex = Object.hasOwn(EXERCISES, type) ? EXERCISES[type] : undefined;
  if (!ex) throw new TypeError(`Unbekannter Übungstyp: ${String(type)}`);
  return ex;
}

/**
 * Fällige und neue Items in Prioritätsreihenfolge: erst bereits geübte, die fällig sind (am längsten
 * überfällig zuerst), dann nie geübte. Grundlage für die Auswahl UND für die Anzeige.
 * @param {{listProgress: Function, listDueItemIds: Function}} profile
 * @param {string[]} itemIds
 * @param {number} [at]
 * @returns {Promise<{ranked: string[], dueCount: number, newCount: number}>}
 */
export async function rankDueItems(profile, itemIds, at) {
  if (itemIds.length === 0) return { ranked: [], dueCount: 0, newCount: 0 };
  const [dueIds, records] = await Promise.all([profile.listDueItemIds({ itemIds, at }), profile.listProgress()]);
  const byId = new Map(records.map((r) => [r.itemId, r]));
  const entries = dueIds.map((id) => ({ id, record: byId.get(id) ?? null }));
  entries.sort((a, b) => {
    if (!a.record !== !b.record) return a.record ? -1 : 1; // geübte vor neuen
    if (!a.record) return 0;                               // neue: Reihenfolge egal (wird gemischt)
    return a.record.dueAt - b.record.dueAt;                // am längsten überfällig zuerst
  });
  const newCount = entries.filter((e) => !e.record).length;
  return { ranked: entries.map((e) => e.id), dueCount: entries.length - newCount, newCount };
}

/**
 * @typedef {object} PreparedExercise
 * @property {string} type
 * @property {string} label
 * @property {number} poolSize      Anzahl verfügbarer Fragen/Karten
 * @property {number} dueCount      bereits geübt und jetzt fällig
 * @property {number} newCount      noch nie geübt
 * @property {string[]} problems    Hinweise auf ungültige Einträge (nur Ort + Grund, nie Inhalt)
 * @property {() => any} createSession  frische Sitzung (auch für „Nochmal üben“); synchron, wie die Views es erwarten
 */

/**
 * @param {object} o
 * @param {string} o.type                'multiple-choice' | 'flashcards'
 * @param {object} o.profile             Handle `store.progress(profileId)`
 * @param {unknown[]} o.lessons
 * @param {number} [o.count]             Items je Sitzung
 * @param {() => number} [o.rng]
 * @param {() => number} [o.now]
 * @param {object} [o.sessionOptions]    zusätzlich an die Sitzung (z. B. gap/maxRepeats bei Karteikarten)
 * @returns {Promise<PreparedExercise>}
 */
export async function prepareExercise({ type, profile, lessons, count = SESSION_SIZE, rng = Math.random, now = () => Date.now(), sessionOptions = {} }) {
  const exercise = exerciseOf(type);
  if (!profile || typeof profile.startSession !== 'function') throw new TypeError('prepareExercise braucht ein Profil-Handle.');
  const { pool, problems } = exercise.extract(lessons);
  const itemIds = pool.map((p) => p.itemId);

  let due = await rankDueItems(profile, itemIds, now());
  const info = { dueCount: due.dueCount, newCount: due.newCount };

  return {
    type,
    label: exercise.label,
    poolSize: pool.length,
    dueCount: info.dueCount,
    newCount: info.newCount,
    problems,
    createSession() {
      const session = profile.startSession(exercise.type);
      // Nach „Nochmal üben“ gilt der Stand NACH der vorigen Sitzung: finish() aktualisiert die Rangliste.
      const dueNow = due.ranked.slice(0, count);
      return exercise.create({
        pool,
        rng,
        count,
        dueItemIds: dueNow,
        recorder: {
          recordResult: (itemId, correct) => session.recordResult(itemId, correct),
          finish: async () => {
            await session.finish();
            due = await rankDueItems(profile, itemIds, now());
          },
        },
        ...sessionOptions,
      });
    },
  };
}

/**
 * Kennzahlen eines Profils für die Fortschrittsanzeige.
 * @param {object} profile  Handle `store.progress(profileId)`
 * @param {{lessons?: unknown[], at?: number}} [opts]  mit Lektionen zusätzlich fällige/neue Items je Übungstyp
 */
export async function loadProfileOverview(profile, opts = {}) {
  const at = opts.at ?? Date.now();
  const summary = await profile.getSummary({ at });
  const learned = Object.entries(summary.boxes).reduce((n, [box, count]) => (Number(box) >= LEARNED_MIN_BOX ? n + count : n), 0);
  const exercises = {};
  if (Array.isArray(opts.lessons) && opts.lessons.length) {
    for (const type of EXERCISE_TYPES) {
      const { pool } = EXERCISES[type].extract(opts.lessons);
      const { dueCount, newCount } = await rankDueItems(profile, pool.map((p) => p.itemId), at);
      exercises[type] = { poolSize: pool.length, dueCount, newCount };
    }
  }
  return {
    profileId: profile.profileId,
    accuracy: summary.accuracy,              // 0..1 oder null (noch nichts beantwortet)
    answered: summary.correctTotal + summary.wrongTotal,
    correctTotal: summary.correctTotal,
    wrongTotal: summary.wrongTotal,
    itemsPracticed: summary.itemsPracticed,
    learned,
    dueCount: summary.dueCount,              // geübt und jetzt fällig
    sessionsCount: summary.sessionsCount,
    lastPracticedAt: summary.lastPracticedAt,
    exercises,
  };
}

/** „73 %“ bzw. „–“ ohne Antworten. */
export function formatAccuracy(accuracy) {
  return accuracy === null || accuracy === undefined ? '–' : `${Math.round(accuracy * 100)} %`;
}
