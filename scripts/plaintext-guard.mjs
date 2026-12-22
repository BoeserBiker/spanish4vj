#!/usr/bin/env node
// Klartext-Guard für Spanish4VJ.
// Verhindert, dass unverschlüsselte Rohdaten ins Repo oder in den Deploy gelangen.
// Regeln: scripts/plaintext-guard.rules.json (Krypto-Konzept §4.1, §6.3: P1–P4, P9).
//
// Aufruf:
//   node scripts/plaintext-guard.mjs --staged          Index prüfen (pre-commit)
//   node scripts/plaintext-guard.mjs --tracked         alle getrackten Dateien (CI)
//   node scripts/plaintext-guard.mjs --commits <rev…>  jede Dateiversion in den Commits (pre-push, CI-Historie)
//   node scripts/plaintext-guard.mjs --dir <pfad>      Verzeichnis, z. B. web/dist vor dem Deploy
//
// Exit-Codes: 0 = sauber, 1 = Verstoß gefunden, 2 = Bedienfehler/Absturz (fail closed).
// Fehlermeldungen nennen Regel, Pfad, Grund und Abhilfe – nie den Dateiinhalt.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const RULES = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'plaintext-guard.rules.json'), 'utf8'),
);

const HINTS = {
  P1: 'Datei aus dem Index nehmen (git rm --cached <pfad>) und Klartext außerhalb des Repos ablegen.',
  P2: 'In Datenpfaden sind nur *.s4vj-Container und manifest.json erlaubt. Inhalte erst mit dem Encrypt-Skript verschlüsseln.',
  P3: 'Datei ist kein gültiger S4VJ-Container für diesen Ort. Mit dem Encrypt-Skript neu erzeugen.',
  P4: 'Container-Body sieht nicht verschlüsselt aus (Encrypt-Bug?). Datei nicht committen, Encrypt-Skript prüfen.',
  P9: 'manifest.json darf nur formatVersion, packageVersion und containers[{id,file,size,sha256}] enthalten.',
};

// ------------------------------------------------------------------ Regeln

const forbidden = RULES.forbiddenPaths.map((r) => ({ re: new RegExp(r.pattern, 'i'), reason: r.reason }));
const dataDirs = [...RULES.dataDirs].sort((a, b) => b.prefix.length - a.prefix.length);
const H = RULES.header;

function dataDirFor(path) {
  return dataDirs.find((d) => path.startsWith(d.prefix));
}

const hex = (n) => `0x${n.toString(16).padStart(2, '0')}`;

function baseName(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Prüft eine Datei (Pfad relativ zur Repo-Wurzel, POSIX-Trenner) und liefert Befunde. */
export function checkFile(path, readContent) {
  const findings = [];
  const add = (rule, reason) => findings.push({ rule, path, reason });

  for (const f of forbidden) {
    if (f.re.test(path)) add('P1', `verbotener Pfad/Dateityp: ${f.reason}`);
  }
  if (findings.length) return findings;

  const dir = dataDirFor(path);
  const name = baseName(path);
  const isContainer = name.toLowerCase().endsWith(RULES.containerExtension);

  if (dir && !isContainer && !RULES.allowedNamesInDataDirs.includes(name)) {
    add('P2', `nur *${RULES.containerExtension} und manifest.json erlaubt in ${dir.prefix}`);
    return findings;
  }

  if (dir && name === RULES.manifest.fileName) {
    for (const reason of checkManifest(readContent())) add('P9', reason);
    return findings;
  }

  if (isContainer) {
    const buf = readContent();
    const parsed = parseHeader(buf);
    if (parsed.error) {
      add('P3', parsed.error);
      return findings;
    }
    const typeName = H.types[parsed.type].name;
    if (!dir || !dir.allowedTypes.includes(parsed.type)) {
      add('P3', `${typeName} (Typ ${hex(parsed.type)}) ist an diesem Ort nicht erlaubt`);
      return findings;
    }
    const entropyError = checkBody(buf.subarray(parsed.headerLength, buf.length - H.tagLength));
    if (entropyError) add('P4', entropyError);
  }
  return findings;
}

/** Strukturelle Header-Prüfung gemäß Krypto-Konzept §4.1 (Big Endian). */
export function parseHeader(buf) {
  const fail = (error) => ({ error });
  if (buf.length < 13) return fail('Datei zu kurz für einen S4VJ-Header');
  if (buf.subarray(0, 4).toString('latin1') !== H.magic) return fail(`Magic-Marker "${H.magic}" fehlt`);
  const version = buf[4];
  if (!H.versions.includes(version)) return fail(`unbekannte Formatversion ${hex(version)}`);
  const type = buf[5];
  const typeRule = H.types[type];
  if (!typeRule) return fail(`unbekannter Container-Typ ${hex(type)}`);
  const kdfId = buf[6];
  if (!typeRule.kdfIds.includes(kdfId)) return fail(`KDF-ID ${hex(kdfId)} ist für ${typeRule.name} nicht erlaubt`);
  const kdf = H.kdf[kdfId];
  const k = buf.readUInt16BE(11);
  if (k !== kdf.paramsLength) return fail(`Länge KDF-Parameterblock ${k} ≠ ${kdf.paramsLength} (${kdf.name})`);
  let off = 13;
  if (buf.length < off + k) return fail('Header abgeschnitten (KDF-Parameter)');
  const kdfError = checkKdfParams(kdfId, buf.subarray(off, off + k));
  if (kdfError) return fail(kdfError);
  off += k;
  if (kdfId !== 0) off += H.saltLength;
  if (buf.length < off + 1) return fail('Header abgeschnitten (Salt)');
  const n = buf[off];
  off += 1;
  if (buf.length < off + n) return fail('Header abgeschnitten (typspezifisches Feld)');
  const tsf = buf.subarray(off, off + n);
  if (typeRule.tsfLength !== undefined && n !== typeRule.tsfLength) {
    return fail(`typspezifisches Feld hat Länge ${n}, erwartet ${typeRule.tsfLength}`);
  }
  if (typeRule.tsfPattern && !new RegExp(typeRule.tsfPattern).test(tsf.toString('latin1'))) {
    return fail(`typspezifisches Feld (Container-ID) entspricht nicht ${typeRule.tsfPattern}`);
  }
  off += n + H.ivLength;
  if (buf.length < off + H.tagLength + 1) return fail('Header abgeschnitten oder kein Chiffrat/GCM-Tag');
  return { type, kdfId, headerLength: off };
}

function checkKdfParams(kdfId, p) {
  const kdf = H.kdf[kdfId];
  let values;
  if (kdfId === 1) values = { m: p.readUInt32BE(0), t: p.readUInt32BE(4), p: p.readUInt8(8) };
  else if (kdfId === 2) values = { iterations: p.readUInt32BE(0) };
  else return null;
  for (const [key, v] of Object.entries(values)) {
    if (v < kdf.min[key]) return `${kdf.name}-Parameter ${key}=${v} unter Mindestwert ${kdf.min[key]}`;
    if (v > kdf.max[key]) return `${kdf.name}-Parameter ${key}=${v} über Höchstwert ${kdf.max[key]}`;
  }
  return null;
}

/** P4: Chiffrat muss wie Zufall aussehen. Gibt Grund zurück oder null. */
export function checkBody(body) {
  const E = RULES.entropy;
  if (body.length >= E.minBytesForEntropy) {
    const bits = shannon(body);
    if (bits < E.minBitsPerByte) {
      return `Entropie ${bits.toFixed(2)} Bit/Byte < ${E.minBitsPerByte} – Body sieht nach Klartext aus`;
    }
    return null;
  }
  let printable = 0;
  for (const b of body) if ((b >= 0x20 && b < 0x7f) || b === 0x09 || b === 0x0a || b === 0x0d) printable++;
  const ratio = body.length ? printable / body.length : 1;
  if (ratio >= E.maxPrintableRatioSmall) {
    return `${Math.round(ratio * 100)} % druckbare Zeichen im Body – sieht nach Klartext aus`;
  }
  return null;
}

function shannon(buf) {
  const counts = new Array(256).fill(0);
  for (const b of buf) counts[b]++;
  let h = 0;
  for (const c of counts) {
    if (!c) continue;
    const p = c / buf.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** P9: Manifest-Schema (keine freien Textfelder). */
export function checkManifest(buf) {
  const M = RULES.manifest;
  let doc;
  try {
    doc = JSON.parse(buf.toString('utf8'));
  } catch {
    return ['kein gültiges JSON'];
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['Wurzel muss ein Objekt sein'];
  const errors = [];
  const typeOk = (v, t) => (t === 'integer' ? Number.isInteger(v) && v >= 0 : t === 'array' ? Array.isArray(v) : false);
  for (const key of Object.keys(doc)) {
    if (!(key in M.topLevelKeys)) errors.push(`unerlaubtes Feld "${key}"`);
  }
  for (const [key, t] of Object.entries(M.topLevelKeys)) {
    if (!typeOk(doc[key], t)) errors.push(`Feld "${key}" fehlt oder ist kein ${t}`);
  }
  (Array.isArray(doc.containers) ? doc.containers : []).forEach((e, i) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      errors.push(`containers[${i}] ist kein Objekt`);
      return;
    }
    for (const key of Object.keys(e)) {
      if (!(key in M.entryKeys)) errors.push(`containers[${i}]: unerlaubtes Feld "${key}"`);
    }
    for (const [key, rule] of Object.entries(M.entryKeys)) {
      const v = e[key];
      const ok = rule === 'integer' ? Number.isInteger(v) && v >= 0 : typeof v === 'string' && new RegExp(rule).test(v);
      if (!ok) errors.push(`containers[${i}].${key} fehlt oder hat ungültiges Format`);
    }
  });
  return errors;
}

// ------------------------------------------------------------------ Dateiquellen

function git(args, opts = {}) {
  return execFileSync('git', args, { maxBuffer: 1 << 30, ...opts });
}

function splitZ(out) {
  return out.toString('utf8').split('\0').filter(Boolean);
}

function stagedFiles() {
  // Nur hinzugefügte/geänderte/kopierte/umbenannte/typgeänderte Einträge; Inhalt aus dem Index.
  const paths = splitZ(git(['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z']));
  return paths.map((p) => ({ path: p, label: p, read: () => git(['cat-file', 'blob', `:${p}`]) }));
}

function trackedFiles() {
  return splitZ(git(['ls-files', '-z', '--cached'])).map((p) => ({
    path: p,
    label: p,
    read: () => git(['cat-file', 'blob', `:${p}`]),
  }));
}

function commitFiles(revArgs) {
  const commits = git(['rev-list', ...revArgs]).toString('utf8').split('\n').filter(Boolean);
  const files = [];
  for (const c of commits) {
    // --root: auch der erste Commit; -m: Merges gegen jeden Elternteil (erfasst evil merges).
    const out = splitZ(git(['diff-tree', '-r', '--root', '-m', '--no-commit-id', '--name-only', '--diff-filter=ACMRT', '-z', c]));
    for (const p of new Set(out)) {
      files.push({ path: p, label: `${c.slice(0, 10)}:${p}`, read: () => git(['cat-file', 'blob', `${c}:${p}`]) });
    }
  }
  return files;
}

function dirFiles(root) {
  const files = [];
  const walk = (d) => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else {
        const rel = relative(root, full).split(sep).join('/');
        // Build-Ausgabe: dist/data/ entspricht web/public/data/.
        const mapped = rel.startsWith('data/') ? `web/public/${rel}` : `web/dist/${rel}`;
        files.push({ path: mapped, label: join(root, rel), read: () => readFileSync(full) });
      }
    }
  };
  walk(root);
  return files;
}

// ------------------------------------------------------------------ CLI

function usage(msg) {
  if (msg) console.error(`plaintext-guard: ${msg}`);
  console.error('Aufruf: plaintext-guard.mjs --staged | --tracked | --commits <rev…> | --dir <pfad>');
  return 2;
}

export function main(argv) {
  const [mode, ...rest] = argv;
  let files;
  let scope;
  if (mode === '--staged' && !rest.length) {
    files = stagedFiles();
    scope = 'Index (gestagte Dateien)';
  } else if (mode === '--tracked' && !rest.length) {
    files = trackedFiles();
    scope = 'alle getrackten Dateien';
  } else if (mode === '--commits' && rest.length) {
    files = commitFiles(rest);
    scope = `Commits ${rest.join(' ')}`;
  } else if (mode === '--dir' && rest.length === 1) {
    files = dirFiles(rest[0]);
    scope = `Verzeichnis ${rest[0]}`;
  } else {
    return usage(mode ? `ungültige Argumente: ${argv.join(' ')}` : 'kein Modus angegeben');
  }

  const findings = [];
  const cache = new Map();
  for (const f of files) {
    const read = () => {
      if (!cache.has(f.label)) cache.set(f.label, f.read());
      return cache.get(f.label);
    };
    for (const finding of checkFile(f.path, read)) findings.push({ ...finding, label: f.label });
  }

  if (!findings.length) {
    console.log(`plaintext-guard: OK – ${files.length} Datei(en) geprüft (${scope}).`);
    return 0;
  }
  const gha = process.env.GITHUB_ACTIONS === 'true';
  console.error(`plaintext-guard: ${findings.length} Verstoß/Verstöße gefunden (${scope}) – abgelehnt.\n`);
  for (const f of findings) {
    console.error(`  ✗ [${f.rule}] ${f.label}\n      Grund:   ${f.reason}\n      Abhilfe: ${HINTS[f.rule]}`);
    if (gha) console.error(`::error title=plaintext-guard ${f.rule}::${f.label}: ${f.reason}`);
  }
  console.error('\nKeine Umgehung per --no-verify! Siehe README, Abschnitt "Schutz vor Klartext-Rohdaten".');
  return 1;
}

const isCli = Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
if (isCli) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    // Fail closed: jeder Absturz blockiert.
    console.error(`plaintext-guard: interner Fehler – blockiere vorsorglich.\n  ${err.message.split('\n')[0]}`);
    process.exitCode = 2;
  }
}
