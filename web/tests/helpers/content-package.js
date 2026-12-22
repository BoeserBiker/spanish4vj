// Testhilfe: SYNTHETISCHE Lektionen und ein verschlüsseltes Testpaket mit Wegwerf-Passphrase.
// Keine echten Inhalte, keine echten Passphrasen. Pakete entstehen zur Laufzeit (keine Fixtures im Repo, D-13).
import { buildContentPackage } from '../../scripts/lib/package-writer.mjs';

export const TEST_PASSPHRASE = 'test-nur-synthetisch-Ü-ñ-0001';
/** Erkennungswert im Klartext der synthetischen Lektionen (prüft „kein Klartext auf der Platte“). */
export const CANARY = 'KLARTEXT-CANARY-7f3a';

export function syntheticLesson(n, { mc = 4, cards = 4 } = {}) {
  const id = `T-L${String(n).padStart(2, '0')}`;
  return {
    lektion_id: id,
    titel: `Testlektion ${n} ${CANARY}`,
    niveau: 'A1',
    variante: 'es-ES kastilisch',
    vokabeln: [],
    beispielsaetze: [],
    multiple_choice: Array.from({ length: mc }, (_, i) => ({
      frage: `Frage ${n}.${i} ${CANARY}`, optionen: [`Richtig ${n}.${i}`, `Falsch ${n}.${i}a`, `Falsch ${n}.${i}b`, `Falsch ${n}.${i}c`], richtig_index: 0, erklaerung: `Erklärung ${n}.${i}`,
    })),
    karteikarten: Array.from({ length: cards }, (_, i) => ({ vorderseite: `Vorderseite ${n}.${i}`, rueckseite: `Rückseite ${n}.${i}` })),
    status: 'freigegeben',
    quellen: ['synthetisch'],
  };
}

/** Schnelle Tests: PBKDF2 mit Mindest-Iterationen; Argon2id wird gezielt separat getestet. */
export async function testPackage({ lessons = [1, 2, 3].map((n) => syntheticLesson(n)), packageVersion = 1, kdf = 'pbkdf2', passphrase = TEST_PASSPHRASE, ...rest } = {}) {
  return buildContentPackage({ lessons, passphrase, packageVersion, kdf, createdAt: '2026-12-22T00:00:00.000Z', ...rest });
}

/** Fake-Server für data/: Map Dateiname → Bytes; zählt Abrufe; `offline` simuliert fehlendes Netz. */
export function fakeServer(pkg) {
  const files = new Map();
  const server = {
    files,
    calls: [],
    offline: false,
    /** Überschreibt Dateien (z. B. beschädigt) */
    set(name, bytes) { files.set(name, bytes); },
    load(p) {
      files.clear();
      files.set('manifest.json', new TextEncoder().encode(p.manifestText));
      for (const f of p.files) files.set(f.name, f.bytes);
    },
    fetch: async (url, init) => {
      server.calls.push({ url: String(url), cache: init?.cache });
      if (server.offline) throw new TypeError('Failed to fetch');
      const name = new URL(String(url)).pathname.split('/').pop();
      const body = files.get(name);
      if (!body) return new Response('not found', { status: 404 });
      return new Response(body.slice(), { status: 200 });
    },
  };
  if (pkg) server.load(pkg);
  return server;
}
