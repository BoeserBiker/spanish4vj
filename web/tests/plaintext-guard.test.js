// Tests für den Klartext-Guard (scripts/plaintext-guard.mjs).
// Jeder Test baut ein frisches Wegwerf-Git-Repo im Temp-Verzeichnis, kopiert Guard,
// Regeldatei und Hooks hinein und arbeitet ausschließlich mit synthetischen Dummy-Daten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KDF,
  TYPE,
  buildHeader,
  dummyPlaintext,
  encryptedContainer,
  headerWithPlaintext,
} from './helpers/s4vj-dummy.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// Wert, der nie in einer Fehlermeldung auftauchen darf (Guard soll keinen Klartext ausgeben).
const LEAK_MARKER = 'DUMMY-LEAK-MARKER-7f3a';

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function makeRepo(t) {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'pg-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'Guard Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  cpSync(join(REPO, 'scripts', 'plaintext-guard.mjs'), join(dir, 'scripts', 'plaintext-guard.mjs'));
  cpSync(join(REPO, 'scripts', 'plaintext-guard.rules.json'), join(dir, 'scripts', 'plaintext-guard.rules.json'));
  cpSync(join(REPO, '.githooks'), join(dir, '.githooks'), { recursive: true });
  cpSync(join(REPO, '.gitignore'), join(dir, '.gitignore'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function put(dir, rel, data) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), data);
}

function stage(dir, rel, data) {
  put(dir, rel, data);
  git(dir, 'add', '-f', '--', rel);
}

function guard(dir, ...args) {
  const r = spawnSync(process.execPath, ['scripts/plaintext-guard.mjs', ...args], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

function assertRejected(res, rule) {
  assert.notEqual(res.code, 0, `Guard hätte ablehnen müssen:\n${res.out}`);
  assert.match(res.out, new RegExp(`\\[${rule}\\]`), `Regel ${rule} fehlt in:\n${res.out}`);
  assert.doesNotMatch(res.out, new RegExp(LEAK_MARKER), 'Fehlermeldung enthält Klartext');
}

const plaintextWithMarker = () => dummyPlaintext(2048).toString('utf8').replace('Platzhalter', LEAK_MARKER);

// ---------------------------------------------------------------- Kernfälle (Akzeptanzkriterien)

test('Positivfall: verschlüsselter Dummy-Container im Datenpfad besteht (--staged)', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.s4vj', encryptedContainer({ type: TYPE.CONTENT }));
  stage(dir, 'web/public/data/keyblock.s4vj', encryptedContainer({ type: TYPE.KEYBLOCK, kdf: KDF.ARGON2ID }, dummyPlaintext(200)));
  const res = guard(dir, '--staged');
  assert.equal(res.code, 0, res.out);
});

test('Negativfall: Klartext-JSON im Datenpfad wird abgelehnt (P2)', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.json', plaintextWithMarker());
  assertRejected(guard(dir, '--staged'), 'P2');
});

test('Negativfall: Klartext als .s4vj getarnt wird abgelehnt (P3 Magic)', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.s4vj', plaintextWithMarker());
  assertRejected(guard(dir, '--staged'), 'P3');
});

test('Negativfall: gültiger Header, dahinter Klartext wird abgelehnt (P4)', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.s4vj', headerWithPlaintext({ type: TYPE.CONTENT }, Buffer.from(plaintextWithMarker())));
  assertRejected(guard(dir, '--staged'), 'P4');
});

test('Negativfall: kleiner Container mit Klartext-Body wird abgelehnt (P4, druckbare Zeichen)', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.s4vj', headerWithPlaintext({ type: TYPE.CONTENT }, Buffer.from(`{"x":"${LEAK_MARKER} hola que tal"}`)));
  assertRejected(guard(dir, '--staged'), 'P4');
});

// ---------------------------------------------------------------- Header-Regeln (P3)

test('P3: Inhaltscontainer mit KDF-ID ≠ 0x00 wird abgelehnt', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.s4vj', encryptedContainer({ type: TYPE.CONTENT, kdf: KDF.ARGON2ID }));
  assertRejected(guard(dir, '--staged'), 'P3');
});

test('P3: Keyblock mit zu schwachen KDF-Parametern wird abgelehnt', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/keyblock.s4vj', encryptedContainer({ type: TYPE.KEYBLOCK, kdf: KDF.PBKDF2, params: { iterations: 1000 } }, dummyPlaintext(200)));
  assertRejected(guard(dir, '--staged'), 'P3');
});

test('P3: unbekannte Formatversion wird abgelehnt', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.s4vj', encryptedContainer({ type: TYPE.CONTENT, version: 0x09 }));
  assertRejected(guard(dir, '--staged'), 'P3');
});

test('P3: Header abgeschnitten wird abgelehnt', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.s4vj', buildHeader({ type: TYPE.CONTENT }).subarray(0, 20));
  assertRejected(guard(dir, '--staged'), 'P3');
});

test('P3: Export-Container (Typ 0x02) im Datenpfad wird abgelehnt, unter fixtures/export erlaubt', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/lernstand.s4vj', encryptedContainer({ type: TYPE.EXPORT, kdf: KDF.ARGON2ID }));
  assertRejected(guard(dir, '--staged'), 'P3');
  git(dir, 'rm', '-q', '--cached', 'web/public/data/lernstand.s4vj');
  stage(dir, 'web/tests/fixtures/export/v1-argon2id.s4vj', encryptedContainer({ type: TYPE.EXPORT, kdf: KDF.PBKDF2 }));
  const ok = guard(dir, '--staged');
  assert.equal(ok.code, 0, ok.out);
});

test('P3: .s4vj außerhalb der erlaubten Pfade wird abgelehnt', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/src/c01.s4vj', encryptedContainer({ type: TYPE.CONTENT }));
  assertRejected(guard(dir, '--staged'), 'P3');
});

// ---------------------------------------------------------------- Pfad-Regeln (P1)

test('P1: per git add -f erzwungene Rohdaten-Pfade werden abgelehnt', (t) => {
  for (const rel of ['inhalte_roh/lektion01.json', 'content-src/l1.md', 'export/x.s4vj', '.env.local', 'web/src/vokabeln.csv']) {
    const dir = makeRepo(t);
    stage(dir, rel, plaintextWithMarker());
    assertRejected(guard(dir, '--staged'), 'P1');
  }
});

test('P1: Pfade nur wurzelverankert – web/tests/fixtures/export/ ist kein /export/', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/tests/fixtures/export/a.s4vj', encryptedContainer({ type: TYPE.EXPORT }));
  const res = guard(dir, '--staged');
  assert.equal(res.code, 0, res.out);
});

test('normale Quelltexte und gelöschte Dateien lösen nichts aus', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/src/main.js', 'console.log("hola");\n');
  git(dir, 'rm', '-q', '--cached', 'scripts/plaintext-guard.rules.json');
  const res = guard(dir, '--staged');
  assert.equal(res.code, 0, res.out);
});

// ---------------------------------------------------------------- Manifest (P9)

test('P9: Manifest nach Schema besteht, freie Textfelder werden abgelehnt', (t) => {
  const dir = makeRepo(t);
  const good = {
    formatVersion: 1,
    packageVersion: 3,
    containers: [
      { id: 'k', file: 'keyblock.s4vj', size: 120, sha256: 'a'.repeat(64) },
      { id: 'c01', file: 'c01.s4vj', size: 2100, sha256: 'b'.repeat(64) },
    ],
  };
  stage(dir, 'web/public/data/manifest.json', JSON.stringify(good));
  assert.equal(guard(dir, '--staged').code, 0);

  const bad = structuredClone(good);
  bad.containers[1].title = `Lektion 1 – ${LEAK_MARKER}`;
  stage(dir, 'web/public/data/manifest.json', JSON.stringify(bad));
  assertRejected(guard(dir, '--staged'), 'P9');

  stage(dir, 'web/public/data/manifest.json', `${LEAK_MARKER} kein json`);
  assertRejected(guard(dir, '--staged'), 'P9');
});

// ---------------------------------------------------------------- Modi --tracked / --commits / --dir

test('--tracked prüft alle getrackten Dateien', (t) => {
  const dir = makeRepo(t);
  assert.equal(guard(dir, '--tracked').code, 0);
  stage(dir, 'web/public/data/c01.json', plaintextWithMarker());
  git(dir, 'commit', '-q', '--no-verify', '-m', 'leak');
  assertRejected(guard(dir, '--tracked'), 'P2');
});

test('--commits findet Klartext in der Historie, auch wenn er später gelöscht wurde', (t) => {
  const dir = makeRepo(t);
  stage(dir, 'web/public/data/c01.json', plaintextWithMarker());
  git(dir, 'commit', '-q', '--no-verify', '-m', 'leak');
  git(dir, 'rm', '-q', 'web/public/data/c01.json');
  git(dir, 'commit', '-q', '--no-verify', '-m', 'oops, gelöscht');
  assert.equal(guard(dir, '--tracked').code, 0);
  assertRejected(guard(dir, '--commits', 'HEAD'), 'P2');
});

test('--dir prüft ein Build-Verzeichnis (dist/data) vor dem Deploy', (t) => {
  const dir = makeRepo(t);
  put(dir, 'dist/index.html', '<!doctype html>');
  put(dir, 'dist/data/c01.s4vj', encryptedContainer({ type: TYPE.CONTENT }));
  assert.equal(guard(dir, '--dir', 'dist').code, 0);
  put(dir, 'dist/data/c02.json', plaintextWithMarker());
  assertRejected(guard(dir, '--dir', 'dist'), 'P2');
});

test('unbekannte Option → Exit-Code 2 (fail closed)', (t) => {
  const dir = makeRepo(t);
  const res = guard(dir, '--gibtsnicht');
  assert.equal(res.code, 2, res.out);
});

// ---------------------------------------------------------------- Hooks

test('pre-commit-Hook blockiert Klartext und lässt verschlüsselten Container durch', (t) => {
  const dir = makeRepo(t);
  git(dir, 'config', 'core.hooksPath', '.githooks');
  stage(dir, 'web/public/data/c01.json', plaintextWithMarker());
  const bad = spawnSync('git', ['commit', '-q', '-m', 'leak'], { cwd: dir, encoding: 'utf8' });
  assert.notEqual(bad.status, 0, 'Commit mit Klartext hätte scheitern müssen');
  assert.match(bad.stderr, /\[P2\]/);

  git(dir, 'rm', '-q', '--cached', 'web/public/data/c01.json');
  stage(dir, 'web/public/data/c01.s4vj', encryptedContainer({ type: TYPE.CONTENT }));
  const ok = spawnSync('git', ['commit', '-q', '-m', 'container'], { cwd: dir, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
});

test('pre-push-Hook blockiert Push, wenn ein zu pushender Commit Klartext enthält', (t) => {
  const dir = makeRepo(t);
  const remote = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'pg-remote-'));
  t.after(() => rmSync(remote, { recursive: true, force: true }));
  git(remote, 'init', '-q', '--bare');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'config', 'core.hooksPath', '.githooks');

  stage(dir, 'web/public/data/c01.json', plaintextWithMarker());
  git(dir, 'commit', '-q', '--no-verify', '-m', 'leak');
  git(dir, 'rm', '-q', 'web/public/data/c01.json');
  git(dir, 'commit', '-q', '--no-verify', '-m', 'gelöscht');
  const bad = spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: dir, encoding: 'utf8' });
  assert.notEqual(bad.status, 0, 'Push hätte scheitern müssen');
  assert.match(bad.stderr, /\[P2\]/);

  // neuer Branch ohne Klartext darf gepusht werden
  git(dir, 'checkout', '-q', '-b', 'sauber', 'HEAD~2');
  stage(dir, 'web/public/data/c01.s4vj', encryptedContainer({ type: TYPE.CONTENT }));
  git(dir, 'commit', '-q', '-m', 'container');
  const ok = spawnSync('git', ['push', '-q', 'origin', 'sauber'], { cwd: dir, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
});
