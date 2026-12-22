/**
 * Wiederholungslogik: einfaches Leitner-System (Standard bis zur Entscheidung D-12).
 *
 * - Richtig  → eine Box höher (max. MAX_BOX), fällig nach BOX_INTERVALS_DAYS[neue Box].
 * - Falsch   → zurück in Box 1, sofort wieder fällig (kommt in derselben/nächsten Sitzung).
 *
 * Reine Funktionen ohne Speicherzugriff; `now` wird immer übergeben (testbar, uhrunabhängig).
 * Ein späterer Wechsel auf SM-2/FSRS ersetzt nur dieses Modul + eine Migration (schema.js).
 */
import { HISTORY_LIMIT, SCHEMA_VERSION } from './schema.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_BOX = 5;
/** Abstand bis zur nächsten Fälligkeit, wenn eine Karte in Box n landet (Tage). */
export const BOX_INTERVALS_DAYS = Object.freeze({ 1: 1, 2: 2, 3: 4, 4: 8, 5: 16 });

/**
 * Wendet eine Antwort auf einen Fortschritt an und gibt einen NEUEN Datensatz zurück.
 * @param {import('./schema.js').ProgressRecord} record
 * @param {boolean} correct
 * @param {number} now
 * @returns {import('./schema.js').ProgressRecord}
 */
export function applyAnswer(record, correct, now) {
  if (typeof correct !== 'boolean') throw new TypeError('correct muss true/false sein');
  const box = correct ? Math.min(record.box + 1, MAX_BOX) : 1;
  const dueAt = correct ? now + BOX_INTERVALS_DAYS[box] * DAY_MS : now;
  return {
    ...record,
    schemaVersion: SCHEMA_VERSION,
    correctCount: record.correctCount + (correct ? 1 : 0),
    wrongCount: record.wrongCount + (correct ? 0 : 1),
    streak: correct ? record.streak + 1 : 0,
    box,
    lastPracticedAt: now,
    dueAt,
    history: [...record.history, { at: now, correct }].slice(-HISTORY_LIMIT),
    updatedAt: now,
  };
}

/** @param {import('./schema.js').ProgressRecord} record @param {number} now */
export function isDue(record, now) {
  return record.dueAt <= now;
}
