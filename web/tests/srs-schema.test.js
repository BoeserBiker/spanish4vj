import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAnswer, isDue, BOX_INTERVALS_DAYS, DAY_MS, MAX_BOX } from '../src/storage/srs.js';
import {
  SCHEMA_VERSION, HISTORY_LIMIT, newProgressRecord, validateProgressRecord, migrateRecord, provisionalItemId, normalizeDisplayName, assertItemId,
} from '../src/storage/schema.js';
import { StorageValidationError } from '../src/core/errors.js';

const T = Date.UTC(2026, 11, 22);

test('Leitner: richtig steigt bis MAX_BOX, Fälligkeit nach Box-Intervall', () => {
  let r = newProgressRecord('x', T);
  assert.equal(r.box, 1);
  assert.ok(isDue(r, T), 'neue Karte sofort fällig');
  for (let i = 2; i <= MAX_BOX + 2; i += 1) {
    r = applyAnswer(r, true, T);
    const box = Math.min(i, MAX_BOX);
    assert.equal(r.box, box);
    assert.equal(r.dueAt, T + BOX_INTERVALS_DAYS[box] * DAY_MS);
  }
  assert.equal(r.streak, MAX_BOX + 1);
  assert.ok(!isDue(r, T));
});

test('Leitner: falsch → Box 1, sofort fällig, Serie zurückgesetzt; Eingabe bleibt unverändert', () => {
  const before = applyAnswer(applyAnswer(newProgressRecord('x', T), true, T), true, T);
  const frozen = structuredClone(before);
  const after = applyAnswer(before, false, T + 10);
  assert.deepEqual(before, frozen, 'reine Funktion');
  assert.equal(after.box, 1);
  assert.equal(after.dueAt, T + 10);
  assert.equal(after.streak, 0);
  assert.equal(after.wrongCount, 1);
  assert.equal(after.correctCount, 2);
  assert.throws(() => applyAnswer(before, 1, T), TypeError);
});

test('Verlauf auf HISTORY_LIMIT begrenzt, Datensatz bleibt gültig', () => {
  let r = newProgressRecord('x', T);
  for (let i = 0; i < HISTORY_LIMIT + 5; i += 1) r = applyAnswer(r, i % 3 === 0, T + i);
  assert.equal(r.history.length, HISTORY_LIMIT);
  assert.equal(r.history.at(-1).at, T + HISTORY_LIMIT + 4);
  assert.equal(validateProgressRecord(r, MAX_BOX), r);
});

test('Datenmodell: neuer Datensatz enthält alle Pflichtfelder inkl. schemaVersion', () => {
  const r = newProgressRecord('A1-L01:mc:0', T);
  assert.deepEqual(Object.keys(r).sort(), [
    'box', 'correctCount', 'createdAt', 'dueAt', 'history', 'itemId', 'lastPracticedAt', 'schemaVersion', 'streak', 'updatedAt', 'wrongCount',
  ]);
  assert.equal(r.schemaVersion, SCHEMA_VERSION);
  assert.equal(r.lastPracticedAt, null);
});

test('validateProgressRecord lehnt kaputte Felder ab', () => {
  const ok = newProgressRecord('x', T);
  for (const bad of [
    null, { ...ok, itemId: '' }, { ...ok, box: 0 }, { ...ok, box: 1.5 }, { ...ok, wrongCount: NaN },
    { ...ok, dueAt: -1 }, { ...ok, lastPracticedAt: 'gestern' }, { ...ok, history: [{ at: T, correct: 'ja' }] },
    { ...ok, history: Array(HISTORY_LIMIT + 1).fill({ at: T, correct: true }) }, { ...ok, schemaVersion: 0 },
  ]) {
    assert.throws(() => validateProgressRecord(bad, MAX_BOX), StorageValidationError, JSON.stringify(bad)?.slice(0, 60));
  }
});

test('migrateRecord: Kette n→n+1, Version wird gesetzt, fehlende Stufe wirft', () => {
  const m = { 2: (r) => ({ ...r, a: 1 }), 3: (r) => ({ ...r, b: r.a + 1 }) };
  assert.deepEqual(migrateRecord({ schemaVersion: 1, x: 0 }, 3, m), { schemaVersion: 3, x: 0, a: 1, b: 2 });
  assert.deepEqual(migrateRecord({ schemaVersion: 3 }, 3, m), { schemaVersion: 3 });
  assert.throws(() => migrateRecord({ schemaVersion: 1 }, 4, m), /von schemaVersion 3 auf 4/);
});

test('provisionalItemId, normalizeDisplayName, assertItemId', () => {
  assert.equal(provisionalItemId('A1-L01', 'mc', 3), 'A1-L01:mc:3');
  assert.equal(provisionalItemId('A1-L05', 'card', 0), 'A1-L05:card:0');
  assert.throws(() => provisionalItemId('A1 L01', 'mc', 0), StorageValidationError);
  assert.throws(() => provisionalItemId('A1-L01', 'quiz', 0), StorageValidationError);
  assert.throws(() => provisionalItemId('A1-L01', 'mc', -1), StorageValidationError);
  assert.equal(normalizeDisplayName('  Jo  Ve '), 'Jo Ve');
  assert.throws(() => normalizeDisplayName(42), StorageValidationError);
  assert.equal(assertItemId('ok'), 'ok');
  assert.throws(() => assertItemId(5), StorageValidationError);
});
