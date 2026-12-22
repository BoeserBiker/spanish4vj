/**
 * Karteikarten – Logik ohne DOM (Kartenauswahl, Sitzung mit Wiederholungsschleife, Auswertung).
 *
 * Trennung von der UI: Dieses Modul kennt weder DOM noch IndexedDB. Ergebnisse werden über
 * dieselbe schmale Schnittstelle gemeldet wie bei Multiple Choice (siehe mc-logic.js):
 *
 *   { recordResult(itemId: string, correct: boolean): Promise|void,   // Pflicht
 *     finish?(): Promise|void }                                       // optional, am Sitzungsende
 *
 * `correct` = „gewusst“ (true) bzw. „nicht gewusst“ (false). Der Handle
 * `profile.startSession('flashcards')` des Fortschrittsspeichers erfüllt die Schnittstelle bereits.
 *
 * Wiederholungslogik – zwei Ebenen, bewusst getrennt:
 *
 *  1. Über Sitzungen hinweg (Leitner-Boxen, Fälligkeitsdatum): liegt im Fortschrittsspeicher
 *     (storage/srs.js). Diese Sitzung liefert dafür die Auswahl (fällige/nie geübte Karten zuerst,
 *     `dueItemIds`) und meldet je Karte GENAU EINE Bewertung: die erste in dieser Sitzung.
 *  2. Innerhalb der Sitzung: Eine „nicht gewusste“ Karte kommt nach `gap` weiteren Karten wieder
 *     (am Ende der Sitzung direkt hintereinander), bis sie gewusst wurde – höchstens `maxRepeats`
 *     Mal. Diese Wiederholungen sind Übung, KEINE neuen Ergebnisse: Sie werden nicht gemeldet,
 *     sonst würde dieselbe Karte im Speicher erst nach Box 1 zurückfallen und sofort wieder steigen
 *     und die Quote verfälschen. Bleibt eine Karte nach `maxRepeats` Wiederholungen unbekannt,
 *     verlässt sie die Sitzung (sie ist im Speicher ohnehin sofort wieder fällig).
 *
 * Fehler des Recorders blockieren die Übung nie; sie landen in `result.saveErrors`.
 */
import { shuffle, selectItems } from './mc-logic.js';

export { seededRng, shuffle, selectItems } from './mc-logic.js';

const LESSON_ID_RE = /^[A-Za-z0-9-]+$/;
export const DEFAULT_RELEARN_GAP = 3;
export const DEFAULT_MAX_REPEATS = 3;

// ---------------------------------------------------------------------------
// Inhalte → Karten
// ---------------------------------------------------------------------------

/**
 * @typedef {object} FcCard
 * @property {string} itemId   provisorisch `<lektion_id>:fc:<index>` (siehe README, offene Frage 11)
 * @property {string} lessonId
 * @property {string} front
 * @property {string} back
 */

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Liest die Karteikarten aus Lektionsobjekten (Schema inhalte_roh/README_schema.md:
 * `karteikarten: [{vorderseite, rueckseite}]`). Ungültige Einträge werden übersprungen und
 * gemeldet; der Index zählt weiter, damit die itemId stabil bleibt. Die Meldungen enthalten
 * nur Ort und Grund, nie Inhalte.
 * @param {unknown[]} lessons
 * @returns {{cards: FcCard[], problems: string[]}}
 */
export function extractFcCards(lessons) {
  /** @type {FcCard[]} */ const cards = [];
  /** @type {string[]} */ const problems = [];
  (Array.isArray(lessons) ? lessons : []).forEach((lesson, li) => {
    const lessonId = lesson && typeof lesson === 'object' ? lesson.lektion_id : undefined;
    if (typeof lessonId !== 'string' || !LESSON_ID_RE.test(lessonId)) {
      problems.push(`Lektion #${li}: ungültige oder fehlende lektion_id.`);
      return;
    }
    if (!Array.isArray(lesson.karteikarten)) {
      problems.push(`${lessonId}: kein karteikarten-Array.`);
      return;
    }
    lesson.karteikarten.forEach((entry, index) => {
      const at = `${lessonId}: Karte ${index}`;
      if (!entry || typeof entry !== 'object') { problems.push(`${at} ist kein Objekt.`); return; }
      if (!nonEmpty(entry.vorderseite)) { problems.push(`${at}: Vorderseite fehlt.`); return; }
      if (!nonEmpty(entry.rueckseite)) { problems.push(`${at}: Rückseite fehlt.`); return; }
      cards.push({
        itemId: `${lessonId}:fc:${index}`,
        lessonId,
        front: entry.vorderseite.trim(),
        back: entry.rueckseite.trim(),
      });
    });
  });
  return { cards, problems };
}

/**
 * Kartenauswahl: fällige/nie geübte Karten (`dueItemIds`, z. B. aus `profile.listDueItemIds`)
 * zuerst, der Rest füllt auf. Gleiche Regeln wie bei Multiple Choice (`selectItems`).
 * @param {FcCard[]} pool
 * @param {{count?: number, rng?: () => number, dueItemIds?: string[], lessonIds?: string[]}} [opts]
 */
export function selectCards(pool, opts = {}) {
  return selectItems(pool, opts);
}

/**
 * Position, an der eine „nicht gewusste“ Karte wieder in die Warteschlange kommt:
 * nach `gap` weiteren Karten, spätestens ans Ende. @param {number} queueLength Länge OHNE die Karte
 */
export function relearnPosition(queueLength, gap = DEFAULT_RELEARN_GAP) {
  return Math.max(0, Math.min(queueLength, gap));
}

// ---------------------------------------------------------------------------
// Sitzung
// ---------------------------------------------------------------------------

const errorText = (e) => (e instanceof Error ? e.message : String(e));

/**
 * @param {object} config
 * @param {FcCard[]} config.cards                 Pool (aus `extractFcCards`)
 * @param {{recordResult: Function, finish?: Function}} [config.recorder]
 * @param {() => number} [config.rng]
 * @param {number} [config.count]
 * @param {string[]} [config.dueItemIds]
 * @param {string[]} [config.lessonIds]
 * @param {number} [config.gap]         wie viele andere Karten dazwischen liegen, bevor eine unbekannte wiederkommt
 * @param {number} [config.maxRepeats]  wie oft eine unbekannte Karte höchstens wiederkommt (0 = nie)
 * @param {() => number} [config.now]
 */
export function createFcSession(config) {
  const { recorder, rng = Math.random, now = () => Date.now() } = config;
  const gap = config.gap ?? DEFAULT_RELEARN_GAP;
  const maxRepeats = config.maxRepeats ?? DEFAULT_MAX_REPEATS;
  if (recorder !== undefined && typeof recorder?.recordResult !== 'function') {
    throw new TypeError('recorder braucht eine Methode recordResult(itemId, correct).');
  }
  if (!Number.isInteger(gap) || gap < 0) throw new RangeError('gap muss eine ganze Zahl ≥ 0 sein.');
  if (!Number.isInteger(maxRepeats) || maxRepeats < 0) throw new RangeError('maxRepeats muss eine ganze Zahl ≥ 0 sein.');

  const selected = shuffle(
    selectCards(config.cards ?? [], { count: config.count, rng, dueItemIds: config.dueItemIds, lessonIds: config.lessonIds }),
    rng,
  );
  /** Warteschlange: vorn die aktuelle Karte. @type {{card: FcCard, repeats: number, reported: boolean}[]} */
  const queue = selected.map((card) => ({ card, repeats: 0, reported: false }));
  const total = queue.length;

  const startedAt = now();
  let endedAt = null;
  let aborted = false;
  let side = 'front';           // 'front' | 'back'
  let finishedCards = 0;        // gewusst oder aus der Sitzung entlassen
  let reviews = 0;              // alle Bewertungen inkl. Wiederholungen
  /** @type {null|object} */ let lastRating = null;
  /** erste Bewertung je Karte, in Reihenfolge @type {object[]} */ const entries = [];
  /** @type {string[]} */ const saveErrors = [];
  /** @type {Promise<void>[]} */ const pending = [];

  function safely(label, call) {
    pending.push((async () => {
      try { await call(); } catch (e) { saveErrors.push(`${label}: ${errorText(e)}`); }
    })());
  }

  const isFinished = () => endedAt !== null;

  function end() {
    endedAt = now();
    side = 'front';
    // finish() erst NACH den noch laufenden recordResult-Aufrufen (der Speicher zählt eine Antwort
    // erst nach abgeschlossenem Schreiben; sonst fehlen Antworten in der Sitzungsstatistik).
    if (typeof recorder?.finish === 'function') {
      const writes = [...pending];
      safely('finish', async () => { await Promise.all(writes); await recorder.finish(); });
    }
  }

  function requireActive() {
    if (isFinished()) throw new Error('Die Sitzung ist beendet.');
  }

  if (total === 0) end();

  const publicCard = () => {
    if (isFinished()) return null;
    const { card, repeats, reported } = queue[0];
    return { itemId: card.itemId, lessonId: card.lessonId, front: card.front, back: card.back, isRepeat: reported, repeats };
  };

  return {
    get total() { return total; },
    /** Karten, die abgeschlossen sind (gewusst oder entlassen). */
    get done() { return finishedCards; },
    /** Karten, die noch kommen (inkl. der aktuellen und Wiederholungen). */
    get remaining() { return queue.length; },
    /** 'front' | 'back' | 'done' */
    get phase() { return isFinished() ? 'done' : side; },
    get isFinished() { return isFinished(); },
    get current() { return publicCard(); },
    /** Die zuletzt abgegebene Bewertung, z. B. für eine Ansage „kommt gleich wieder“. */
    get lastRating() { return lastRating ? { ...lastRating } : null; },
    get saveErrors() { return [...saveErrors]; },

    /** Karte umdrehen (Vorderseite ↔ Rückseite). Gibt die nun sichtbare Seite zurück. */
    flip() {
      requireActive();
      side = side === 'front' ? 'back' : 'front';
      return side;
    },

    /**
     * Selbstbewertung. Nur bei sichtbarer Rückseite (erst ansehen, dann bewerten).
     * @param {boolean} known true = gewusst, false = nicht gewusst
     */
    rate(known) {
      requireActive();
      if (typeof known !== 'boolean') throw new TypeError('known muss true oder false sein.');
      if (side !== 'back') throw new Error('Erst die Karte umdrehen, dann bewerten.');
      const item = queue.shift();
      const { card } = item;
      const isRepeat = item.reported;
      reviews += 1;

      if (!item.reported) {
        item.reported = true;
        entries.push({
          itemId: card.itemId, lessonId: card.lessonId, front: card.front, back: card.back,
          known, relearned: false, dropped: false,
        });
        // Nur die erste Bewertung geht an den Fortschrittsspeicher (siehe Kopfkommentar).
        if (recorder) safely(`recordResult(${card.itemId})`, () => recorder.recordResult(card.itemId, known));
      }
      const entry = entries.find((e) => e.itemId === card.itemId);

      let willRepeat = false;
      if (known) {
        finishedCards += 1;
        if (!entry.known) entry.relearned = true;
      } else if (item.repeats < maxRepeats) {
        item.repeats += 1;
        willRepeat = true;
        queue.splice(relearnPosition(queue.length, gap), 0, item);
      } else {
        finishedCards += 1;
        entry.dropped = true;
      }

      lastRating = { itemId: card.itemId, known, willRepeat, isRepeat };
      side = 'front';
      if (queue.length === 0) end();
      return { ...lastRating };
    },

    /** Vorzeitiges Beenden (idempotent). Bereits gemeldete Bewertungen bleiben gespeichert. */
    async abort() {
      if (!isFinished()) { aborted = true; end(); }
      await Promise.all(pending);
    },

    /** Wartet, bis alle Meldungen an den Recorder abgeschlossen sind (Fehler stehen in saveErrors). */
    async settled() { await Promise.all(pending); },

    /** Auswertung (Snapshot; auch mitten in der Sitzung abrufbar). */
    get result() {
      const answered = entries.length;
      const known = entries.filter((e) => e.known).length;
      const copy = entries.map((e) => ({ ...e }));
      return {
        total,
        answered,
        known,
        unknown: answered - known,
        percent: answered ? Math.round((known / answered) * 100) : null,
        /** In dieser Sitzung zunächst nicht gewusst, dann in der Wiederholung gewusst. */
        relearned: entries.filter((e) => e.relearned).length,
        /** Nach `maxRepeats` Wiederholungen weiter unbekannt. */
        dropped: entries.filter((e) => e.dropped).length,
        reviews,
        completed: isFinished() && !aborted,
        entries: copy,
        unknownEntries: copy.filter((e) => !e.known),
        durationMs: (endedAt ?? now()) - startedAt,
        saveErrors: [...saveErrors],
      };
    },
  };
}
