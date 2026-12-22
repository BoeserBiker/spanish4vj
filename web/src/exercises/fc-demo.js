/**
 * Nur für die Entwicklung (`npm run dev` → /?demo=fc) und den E2E-Check: eine Karteikarten-Übung
 * mit SYNTHETISCHEN Platzhalter-Karten. Enthält bewusst keine echten Lerninhalte (die liegen nur
 * verschlüsselt im Paket). Wird im Produktions-Build nicht eingebunden (siehe main.js).
 */
import { createFcSession, extractFcCards, seededRng } from './fc-logic.js';
import { mountFcExercise } from './fc-view.js';

export const DEMO_LESSONS = [{
  lektion_id: 'DEMO-L01',
  titel: 'Demo (synthetisch)',
  niveau: 'A1',
  variante: 'es-ES kastilisch',
  vokabeln: [],
  beispielsaetze: [],
  multiple_choice: [],
  karteikarten: [
    { vorderseite: 'Demo-Vorderseite 0', rueckseite: 'Demo-Rückseite 0' },
    { vorderseite: 'Demo-Vorderseite 1', rueckseite: 'Demo-Rückseite 1' },
    {
      vorderseite: 'Demo-Vorderseite 2 mit sehr langem Text, der auf einem schmalen 5,4-Zoll-Display mehrfach umbrechen muss, ohne dass etwas abgeschnitten wird?',
      rueckseite: 'Superlangeslangeswortohneleerzeichenumdenumbruchzutesten_und_eine_ziemlich_lange_Rückseite_die_ebenfalls_umbrechen_muss',
    },
    { vorderseite: 'Demo-Vorderseite 3', rueckseite: 'Demo-Rückseite 3' },
  ],
  status: 'entwurf',
  quellen: ['synthetisch'],
}];

/** @param {HTMLElement} root @param {{seed?: number, recorder?: object, onExit?: Function, gap?: number, maxRepeats?: number}} [opts] */
export function mountFcDemo(root, opts = {}) {
  const { cards } = extractFcCards(DEMO_LESSONS);
  const rng = opts.seed === undefined ? Math.random : seededRng(opts.seed);
  const recorder = opts.recorder ?? {
    // Zusätzlich in ein Array, damit der E2E-Check (scripts/check-fc.mjs) die Meldungen prüfen kann.
    recordResult: (itemId, correct) => { (globalThis.__fcRecorded ||= []).push([itemId, correct]); },
    finish: () => { (globalThis.__fcRecorded ||= []).push(['finish']); },
  };
  return mountFcExercise(root, {
    title: 'Karteikarten (Demo)',
    createSession: () => createFcSession({ cards, recorder, rng, gap: opts.gap ?? 1, maxRepeats: opts.maxRepeats }),
    onExit: opts.onExit ?? (() => { root.textContent = 'Übung beendet (Demo).'; }),
  });
}
