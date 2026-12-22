/**
 * Nur für die Entwicklung (`npm run dev` → /?content=demo) und die E2E-Checks: SYNTHETISCHE Lektionen.
 * Enthält bewusst keine echten Lerninhalte (die liegen nur verschlüsselt im Paket). Wird im
 * Produktions-Build nicht eingebunden (siehe main.js: `import.meta.env.DEV`).
 *
 * Konvention für Tests: Die richtige Antwort beginnt immer mit „Richtig“, falsche mit „Falsch“;
 * Karten heißen „Vorderseite <n>“ / „Rückseite <n>“.
 */

const question = (n) => ({
  frage: `Demo-Frage ${n}: Welche Option ist die richtige?`,
  optionen: [`Falsch ${n}a`, `Falsch ${n}b`, `Richtig ${n}`, `Falsch ${n}c`],
  richtig_index: 2,
  erklaerung: `Demo-Erklärung ${n}.`,
});

const card = (n) => ({ vorderseite: `Vorderseite ${n}`, rueckseite: `Rückseite ${n}` });

export const DEMO_LESSONS = Object.freeze([{
  lektion_id: 'DEMO-L01',
  titel: 'Demo (synthetisch)',
  niveau: 'A1',
  variante: 'es-ES kastilisch',
  vokabeln: [],
  beispielsaetze: [],
  multiple_choice: [0, 1, 2, 3, 4].map(question),
  karteikarten: [0, 1, 2, 3, 4].map(card),
  status: 'entwurf',
  quellen: ['synthetisch'],
}]);

/** @returns {Promise<import('../app/content.js').ContentResult>} */
export async function loadDemoContent() {
  return { state: 'ready', lessons: structuredClone(DEMO_LESSONS), demo: true };
}
