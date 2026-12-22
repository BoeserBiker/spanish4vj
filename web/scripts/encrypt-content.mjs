#!/usr/bin/env node
/**
 * Encrypt-Skript: erzeugt das verschlüsselte Inhaltspaket für `web/public/data/` (Container-Layout siehe
 * src/crypto/content-package.js, Konzept §4.1/§6.4). Läuft NUR lokal bei Jörg; Klartext verlässt den RAM nie.
 *
 * Aufruf (in web/):
 *   npm run encrypt -- --src <ordner-mit-lektionen> [--out public/data] [--version N] [--alle-status] [--pbkdf2]
 *
 *   --src          Ordner mit Lektionsdateien (*.json; je Datei eine Lektion ODER ein Array von Lektionen,
 *                  Schema inhalte_roh/README_schema.md). Muss AUSSERHALB des Git-Repos liegen (z. B. Vault).
 *   --out          Zielordner (Standard: public/data). Alte *.s4vj und manifest.json dort werden ersetzt.
 *   --version      Paketversion; Standard: bisherige Version im Zielordner + 1 (muss monoton steigen, §4.3).
 *   --alle-status  auch Lektionen ohne `status: "freigegeben"` aufnehmen (Standard: nur freigegebene).
 *   --pbkdf2       PBKDF2 statt Argon2id (nur für Sonderfälle, D-03).
 *
 * Passphrase (Freischalt-Passphrase FP): NIE als Argument. Entweder Umgebungsvariable `S4VJ_FP` oder
 * verdeckte Eingabe im Terminal (zweimal zur Bestätigung). Sie wird weder gespeichert noch ausgegeben.
 *
 * Das Ergebnis wird vor dem Schreiben per Round-Trip mit dem App-Leser geprüft (package-writer.mjs).
 * Ausgabe: nur Dateinamen, Größen, Anzahl – keine Inhalte.
 */
import { readFile, readdir, rm, writeFile, mkdir, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildContentPackage } from './lib/package-writer.mjs';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoDir = path.resolve(webDir, '..');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}
const flag = (name) => process.argv.includes(name);
function fail(message) {
  console.error(`Fehler: ${message}`);
  process.exit(1);
}

function askHidden(prompt) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) { reject(new Error('Keine Passphrase: S4VJ_FP setzen oder im Terminal ausführen.')); return; }
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stdout.write('\n'); resolve(value); return;
        }
        if (ch === '\u0003') { stdin.setRawMode(false); stdout.write('\n'); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readLessons(srcDir, allStatus) {
  const names = (await readdir(srcDir)).filter((n) => n.toLowerCase().endsWith('.json')).sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
  const lessons = [];
  let skipped = 0;
  for (const name of names) {
    let value;
    try {
      value = JSON.parse(await readFile(path.join(srcDir, name), 'utf8'));
    } catch {
      fail(`${name} ist kein gültiges JSON.`);
    }
    for (const lesson of Array.isArray(value) ? value : [value]) {
      if (!allStatus && lesson?.status !== 'freigegeben') { skipped += 1; continue; }
      lessons.push(lesson);
    }
  }
  return { lessons, skipped, files: names.length };
}

const src = arg('--src');
if (!src) fail('--src <ordner> fehlt.');
if (!existsSync(src)) fail('Der Quellordner existiert nicht.');
const srcReal = await realpath(src);
const repoReal = await realpath(repoDir);
if (srcReal === repoReal || srcReal.startsWith(repoReal + path.sep)) {
  fail('Der Quellordner liegt im Git-Repo. Klartext-Inhalte gehören außerhalb des Repos (z. B. in den Vault).');
}
const outDir = path.resolve(webDir, arg('--out') ?? 'public/data');

let previousVersion = 0;
try {
  previousVersion = JSON.parse(await readFile(path.join(outDir, 'manifest.json'), 'utf8')).packageVersion ?? 0;
} catch { /* noch kein Paket */ }
const packageVersion = arg('--version') !== undefined ? Number(arg('--version')) : previousVersion + 1;
if (!Number.isInteger(packageVersion) || packageVersion <= previousVersion) {
  fail(`Paketversion muss eine ganze Zahl > ${previousVersion} sein (Rollback-Schutz).`);
}

const { lessons, skipped, files } = await readLessons(srcReal, flag('--alle-status'));
if (!lessons.length) fail(`Keine Lektionen gefunden (${files} Dateien, ${skipped} nicht freigegeben).`);

let passphrase = process.env.S4VJ_FP;
if (passphrase) {
  delete process.env.S4VJ_FP;
} else {
  passphrase = await askHidden('Freischalt-Passphrase: ').catch((e) => fail(e.message));
  const again = await askHidden('Passphrase wiederholen: ').catch((e) => fail(e.message));
  if (again !== passphrase) fail('Die Eingaben stimmen nicht überein.');
}
if (!passphrase || passphrase.length < 12) fail('Die Passphrase ist zu kurz (mindestens 12 Zeichen).');

let pkg;
try {
  pkg = await buildContentPackage({ lessons, passphrase, packageVersion, kdf: flag('--pbkdf2') ? 'pbkdf2' : 'argon2id' });
} catch (error) {
  fail(`Paket nicht erzeugt: ${error?.message ?? error}`);
}
passphrase = null;

await mkdir(outDir, { recursive: true });
for (const name of await readdir(outDir)) {
  if (name.endsWith('.s4vj') || name === 'manifest.json') await rm(path.join(outDir, name));
}
for (const f of pkg.files) await writeFile(path.join(outDir, f.name), f.bytes);
await writeFile(path.join(outDir, 'manifest.json'), pkg.manifestText);

console.log(`Paket v${packageVersion} geschrieben nach ${path.relative(webDir, outDir) || '.'}:`);
console.log(`  ${lessons.length} Lektionen (${skipped} nicht freigegeben übersprungen) in ${pkg.files.length - 1} Containern + Keyblock`);
console.log(`  packageId ${pkg.packageId.slice(0, 16)}…  (Selbsttest mit dem App-Leser bestanden)`);
console.log('Vor dem Commit prüft der Klartext-Guard die Dateien automatisch (npm run guard).');
