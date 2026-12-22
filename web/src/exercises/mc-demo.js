/**
 * Nur für die Entwicklung (`npm run dev` → /?demo=mc) und den E2E-Check: eine Übung mit
 * SYNTHETISCHEN Platzhalter-Fragen. Enthält bewusst keine echten Lerninhalte (die liegen nur
 * verschlüsselt im Paket). Wird im Produktions-Build nicht eingebunden (siehe main.js).
 */
import { createMcSession, extractMcItems, seededRng } from './mc-logic.js';
import { mountMcExercise } from './mc-view.js';

const q = (n, extra = {}) => ({
  frage: `Demo-Frage ${n}: Welche Option ist die richtige?`,
  optionen: [`Option A${n}`, `Option B${n}`, `Option C${n}`, `Option D${n}`],
  richtig_index: n % 4,
  erklaerung: `Demo-Erklärung ${n}.`,
  ...extra,
});

export const DEMO_LESSONS = [{
  lektion_id: 'DEMO-L01',
  titel: 'Demo (synthetisch)',
  niveau: 'A1',
  variante: 'es-ES kastilisch',
  vokabeln: [],
  beispielsaetze: [],
  multiple_choice: [
    q(0, { erklaerung: '' }), // ohne Erklärung
    q(1),
    q(2, {
      frage: 'Demo-Frage 2 mit sehr langem Text, der auf einem schmalen 5,4-Zoll-Display mehrfach umbrechen muss, ohne dass etwas abgeschnitten wird oder seitlich scrollt?',
      optionen: ['Eine ziemlich lange Antwortoption, die ebenfalls umbrechen muss', 'Kurz', 'Mittellange Option', 'Superlangeslangeswortohneleerzeichenumdenumbruchzutesten_und_mehr'],
    }),
    q(3),
    q(4),
  ],
  karteikarten: [],
  status: 'entwurf',
  quellen: ['synthetisch'],
}];

/** @param {HTMLElement} root @param {{seed?: number, recorder?: object, onExit?: Function}} [opts] */
export function mountMcDemo(root, opts = {}) {
  const { items } = extractMcItems(DEMO_LESSONS);
  const rng = opts.seed === undefined ? Math.random : seededRng(opts.seed);
  const recorder = opts.recorder ?? {
    // Zusätzlich in ein Array, damit der E2E-Check (scripts/check-mc.mjs) die Meldungen prüfen kann.
    recordResult: (itemId, correct) => { (globalThis.__mcRecorded ||= []).push([itemId, correct]); },
    finish: () => { (globalThis.__mcRecorded ||= []).push(['finish']); },
  };
  return mountMcExercise(root, {
    title: 'Multiple Choice (Demo)',
    createSession: () => createMcSession({ items, recorder, rng }),
    onExit: opts.onExit ?? (() => { root.textContent = 'Übung beendet (Demo).'; }),
  });
}
