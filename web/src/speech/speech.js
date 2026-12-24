/**
 * Sprachausgabe über die Web Speech API (`speechSynthesis`) – ohne DOM, ohne Netzwerk.
 *
 * Grundsätze:
 *  - Feature-Detection: Fehlt `speechSynthesis` oder `SpeechSynthesisUtterance`, liefert `createSpeaker()`
 *    einen Sprecher mit `supported === false`, dessen Methoden harmlos nichts tun (kein Fehler).
 *  - Jeder Aufruf der Browser-API ist abgesichert: Wirft sie (z. B. Richtlinien, Safari-Eigenheiten),
 *    gilt das Vorlesen als gescheitert (Rückgabe `false`), die App läuft unverändert weiter.
 *  - Spanische Stimme: Es wird nach einer `es-*`-Stimme gesucht (es-ES bevorzugt) und `utterance.lang`
 *    gesetzt. Ist die Stimmenliste geladen und enthält keine spanische Stimme, meldet der Sprecher
 *    `availability === 'no-spanish-voice'` (die Oberfläche blendet die Buttons dann aus). Ist die Liste
 *    (noch) leer – Chrome lädt sie asynchron, manche Browser liefern sie nie –, wird es mit `lang` versucht.
 *  - Nur Vorlesen, nie Mikrofon/Aufnahme. Der Text verlässt das Gerät nicht, sofern die gewählte Stimme lokal ist
 *    (Browser-Stimmen mit `localService === false` werden bevorzugt NICHT gewählt).
 */

export const SPEECH_LANG = 'es-ES';
/** Längere Texte werden gekürzt (manche Browser brechen lange Äußerungen ab). */
export const MAX_SPEECH_CHARS = 600;

const ES_RE = /^es([-_]|$)/i;

/**
 * @param {any} [win]
 * @returns {{synth: any, Utterance: any} | null}
 */
export function detectSpeech(win = globalThis) {
  try {
    const synth = win?.speechSynthesis;
    const Utterance = win?.SpeechSynthesisUtterance;
    if (synth && typeof synth.speak === 'function' && typeof synth.cancel === 'function' && typeof Utterance === 'function') {
      return { synth, Utterance };
    }
  } catch { /* Zugriff verweigert → wie „nicht unterstützt“ */ }
  return null;
}

/**
 * Satzende sicherstellen, damit Teile beim Zusammensetzen eine Sprechpause bekommen, ohne „?.“ zu erzeugen:
 * vorhandenes Satzzeichen bleibt, sonst wird ein Punkt angehängt.
 */
export function asSentence(text) {
  const t = String(text ?? '').trim();
  return t && !/[.!?…:;]$/.test(t) ? `${t}.` : t;
}

/** Text für die Ausgabe vorbereiten: Leerraum glätten, kürzen; leer → null. */
export function prepareSpeechText(text) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return clean.length > MAX_SPEECH_CHARS ? `${clean.slice(0, MAX_SPEECH_CHARS - 1).trimEnd()}…` : clean;
}

/**
 * Wählt die beste spanische Stimme (es-ES vor anderen es-*, lokale vor Netzwerk-Stimmen). Keine → null.
 * @param {Array<{lang?: string, localService?: boolean, default?: boolean}>} voices
 * @param {string} [lang]
 */
export function pickSpanishVoice(voices, lang = SPEECH_LANG) {
  const spanish = (Array.isArray(voices) ? voices : []).filter((v) => typeof v?.lang === 'string' && ES_RE.test(v.lang));
  if (!spanish.length) return null;
  // Lokal zuerst (die App läuft offline; Netzwerk-Stimmen scheitern ohne Verbindung), dann exakte Sprache, dann Standard.
  const score = (v) => (v.lang.replace('_', '-').toLowerCase() === lang.toLowerCase() ? 4 : 0)
    + (v.localService === false ? 0 : 8) + (v.default ? 1 : 0);
  return [...spanish].sort((a, b) => score(b) - score(a))[0];
}

/**
 * @typedef {object} Speaker
 * @property {boolean} supported                 Browser kann grundsätzlich vorlesen
 * @property {() => 'ready'|'unknown'|'no-spanish-voice'|'unsupported'} availability
 * @property {() => boolean} canSpeak            unterstützt UND keine Gewissheit, dass die spanische Stimme fehlt
 * @property {(text: string, opts?: {key?: string, lang?: string}) => boolean} speak
 * @property {() => void} cancel
 * @property {() => boolean} isSpeaking
 * @property {() => string|null} currentKey      Schlüssel der laufenden Ausgabe (zur Zuordnung von Buttons)
 * @property {(fn: (state: {speaking: boolean, key: string|null}) => void) => () => void} subscribe
 */

/**
 * @param {object} [options]
 * @param {any} [options.win]     Fenster-Objekt (Tests: Fake mit speechSynthesis)
 * @param {string} [options.lang]
 * @returns {Speaker}
 */
export function createSpeaker(options = {}) {
  const lang = options.lang || SPEECH_LANG;
  const api = detectSpeech(options.win ?? globalThis);
  const listeners = new Set();

  if (!api) {
    return Object.freeze({
      supported: false,
      availability: () => 'unsupported',
      canSpeak: () => false,
      speak: () => false,
      cancel: () => {},
      isSpeaking: () => false,
      currentKey: () => null,
      subscribe: () => () => {},
    });
  }

  const { synth, Utterance } = api;
  let current = null;   // { utterance, key } – Referenz halten (Chrome sammelt sonst Äußerungen vorzeitig ein)

  const emit = () => {
    const state = { speaking: current !== null, key: current?.key ?? null };
    for (const fn of [...listeners]) { try { fn(state); } catch { /* ein Hörer darf die anderen nicht stören */ } }
  };

  const voices = () => { try { return synth.getVoices?.() ?? []; } catch { return []; } };

  function availability() {
    const list = voices();
    if (!list.length) return 'unknown';
    return list.some((v) => typeof v?.lang === 'string' && ES_RE.test(v.lang)) ? 'ready' : 'no-spanish-voice';
  }

  // Stimmenliste wird oft erst nach dem Start geladen → Oberfläche informieren.
  try {
    if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', emit);
    else if ('onvoiceschanged' in synth) synth.onvoiceschanged = emit;
  } catch { /* ohne Benachrichtigung weiterarbeiten */ }

  function finish(entry) {
    if (current === entry) { current = null; emit(); }
  }

  function cancel() {
    const had = current !== null;
    current = null;
    try { synth.cancel(); } catch { /* ignorieren */ }
    if (had) emit();
  }

  function speak(text, opts = {}) {
    const clean = prepareSpeechText(text);
    if (!clean) return false;
    if (availability() === 'no-spanish-voice') return false;
    try {
      // Laufende Ausgabe beenden; ihre Ereignisse dürfen die neue nicht beenden (Vergleich über `current`).
      current = null;
      synth.cancel();
      const utterance = new Utterance(clean);
      const useLang = opts.lang || lang;
      utterance.lang = useLang;
      const voice = pickSpanishVoice(voices(), useLang);
      if (voice && ES_RE.test(useLang)) utterance.voice = voice;
      const entry = { utterance, key: opts.key ?? null };
      utterance.onend = () => finish(entry);
      utterance.onerror = () => finish(entry);   // auch 'canceled'/'interrupted' → aufräumen, nie werfen
      current = entry;
      synth.speak(utterance);
      emit();
      return true;
    } catch {
      current = null;
      emit();
      return false;
    }
  }

  return Object.freeze({
    supported: true,
    availability,
    canSpeak: () => availability() !== 'no-spanish-voice',
    speak,
    cancel,
    isSpeaking: () => current !== null,
    currentKey: () => current?.key ?? null,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  });
}
