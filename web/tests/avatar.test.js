/**
 * Profil-Monogramm (ui/dom.js) – reine Logik, kein DOM nötig.
 * Entscheidung: Monogramm (genau ein Zeichen), kein Symbol.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { colorClass, monogramOf, PROFILE_COLORS } from '../src/ui/dom.js';

test('Monogramm: erster Buchstabe des Namens, uppercase (locale de)', () => {
  assert.equal(monogramOf({ displayName: 'Anna' }), 'A');
  assert.equal(monogramOf({ displayName: '  anna  ' }), 'A');
  assert.equal(monogramOf({ displayName: 'jürgen' }), 'J');
  assert.equal(monogramOf({ displayName: 'Émile' }), 'É');
});

test('Monogramm: führende Sonderzeichen/Ziffern werden übersprungen', () => {
  assert.equal(monogramOf({ displayName: '😀 Anna' }), 'A');
  assert.equal(monogramOf({ displayName: '3D Printer' }), 'D');
});

test('Monogramm: Fallback bei leerem Namen und ohne Buchstaben', () => {
  assert.equal(monogramOf({ displayName: '' }), '?');
  assert.equal(monogramOf({ displayName: '   ' }), '?');
  assert.equal(monogramOf({ displayName: '123' }), '1');
  assert.equal(monogramOf(null), '?');
});

test('Monogramm: gespeichertes monogramm hat Vorrang und bleibt genau ein Zeichen', () => {
  assert.equal(monogramOf({ displayName: 'Anna', monogram: 'A' }), 'A');
  assert.equal(monogramOf({ displayName: 'Anna', monogram: 'ab' }), 'A', 'zwei Zeichen werden auf eins gekürzt');
  assert.equal(monogramOf({ displayName: 'Anna', monogram: '  B  ' }), 'B');
});

test('Unbekannte Profilfarbe fällt auf Terrakotta zurück', () => {
  assert.equal(colorClass('granatapfel'), 'terracotta');
  assert.equal(colorClass(undefined), 'terracotta');
  assert.equal(PROFILE_COLORS.length, 4);
});