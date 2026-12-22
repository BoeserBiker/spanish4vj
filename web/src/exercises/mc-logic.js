/**
 * Multiple Choice – Logik ohne DOM (Fragenauswahl, Mischen, Sitzung, Auswertung).
 *
 * Trennung von der UI: Dieses Modul kennt weder DOM noch IndexedDB. Ergebnisse werden über
 * eine schmale Schnittstelle gemeldet, den „Recorder“:
 *
 *   { recordResult(itemId: string, correct: boolean): Promise|void,   // Pflicht
 *     finish?(): Promise|void }                                       // optional, am Sitzungsende
 *
 * Der Handle `profile.startSession('multiple-choice')` des Fortschrittsspeichers erfüllt diese
 * Schnittstelle bereits und kann später direkt übergeben werden (siehe README).
 * Fehler des Recorders blockieren die Übung nie; sie landen in `result.saveErrors`.
 */

const OPTION_COUNT = 4;
const LESSON_ID_RE = /^[A-Za-z0-9-]+$/;

// ---------------------------------------------------------------------------
// Zufall
// ---------------------------------------------------------------------------

/** Deterministischer Zufallsgenerator (mulberry32) für Tests. @param {number} seed */
export function seededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates; liefert ein neues Array. @template T @param {T[]} list @param {() => number} [rng] */
export function shuffle(list, rng = Math.random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Inhalte → Items
// ---------------------------------------------------------------------------

/**
 * @typedef {object} McItem
 * @property {string} itemId        provisorisch `<lektion_id>:mc:<index>` (siehe README, offene Frage 11)
 * @property {string} lessonId
 * @property {string} question
 * @property {string[]} options     in Inhaltsreihenfolge
 * @property {number} correctIndex  Index in `options`
 * @property {string|null} explanation
 */

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Liest die MC-Einträge aus Lektionsobjekten (Schema inhalte_roh/README_schema.md).
 * Ungültige Einträge werden übersprungen und gemeldet; der Index zählt weiter, damit die
 * itemId stabil bleibt. Die Meldungen enthalten nur Ort und Grund, nie Inhalte.
 * @param {unknown[]} lessons
 * @returns {{items: McItem[], problems: string[]}}
 */
export function extractMcItems(lessons) {
  /** @type {McItem[]} */ const items = [];
  /** @type {string[]} */ const problems = [];
  (Array.isArray(lessons) ? lessons : []).forEach((lesson, li) => {
    const lessonId = lesson && typeof lesson === 'object' ? lesson.lektion_id : undefined;
    if (typeof lessonId !== 'string' || !LESSON_ID_RE.test(lessonId)) {
      problems.push(`Lektion #${li}: ungültige oder fehlende lektion_id.`);
      return;
    }
    if (!Array.isArray(lesson.multiple_choice)) {
      problems.push(`${lessonId}: kein multiple_choice-Array.`);
      return;
    }
    lesson.multiple_choice.forEach((entry, index) => {
      const at = `${lessonId}: Eintrag ${index}`;
      if (!entry || typeof entry !== 'object') { problems.push(`${at} ist kein Objekt.`); return; }
      if (!nonEmpty(entry.frage)) { problems.push(`${at}: Frage fehlt.`); return; }
      const opts = entry.optionen;
      if (!Array.isArray(opts) || opts.length !== OPTION_COUNT || !opts.every(nonEmpty)) {
        problems.push(`${at}: optionen müssen genau ${OPTION_COUNT} nicht-leere Texte sein.`); return;
      }
      if (new Set(opts.map((o) => o.trim())).size !== opts.length) { problems.push(`${at}: doppelte Optionen.`); return; }
      if (!Number.isInteger(entry.richtig_index) || entry.richtig_index < 0 || entry.richtig_index >= opts.length) {
        problems.push(`${at}: richtig_index außerhalb 0–${OPTION_COUNT - 1}.`); return;
      }
      items.push({
        itemId: `${lessonId}:mc:${index}`,
        lessonId,
        question: entry.frage.trim(),
        options: opts.map((o) => o.trim()),
        correctIndex: entry.richtig_index,
        explanation: nonEmpty(entry.erklaerung) ? entry.erklaerung.trim() : null,
      });
    });
  });
  return { items, problems };
}

// ---------------------------------------------------------------------------
// Fragen vorbereiten und auswählen
// ---------------------------------------------------------------------------

/**
 * @typedef {object} McQuestion
 * @property {string} itemId
 * @property {string} lessonId
 * @property {string} question
 * @property {string[]} options       gemischt
 * @property {number} correctIndex    Index in den gemischten `options`
 * @property {string|null} explanation
 */

/** Mischt die Optionen und führt den Index der richtigen Antwort mit. @param {McItem} item @returns {McQuestion} */
export function prepareQuestion(item, rng = Math.random) {
  const order = shuffle(item.options.map((_, i) => i), rng);
  return {
    itemId: item.itemId,
    lessonId: item.lessonId,
    question: item.question,
    options: order.map((i) => item.options[i]),
    correctIndex: order.indexOf(item.correctIndex),
    explanation: item.explanation,
  };
}

/**
 * Wählt Fragen für eine Sitzung. Fällige/nie geübte Items (`dueItemIds`, z. B. aus
 * `profile.listDueItemIds({itemIds})`) kommen zuerst, der Rest füllt auf.
 * @param {McItem[]} pool
 * @param {{count?: number, rng?: () => number, dueItemIds?: string[], lessonIds?: string[]}} [opts]
 */
export function selectItems(pool, opts = {}) {
  const { count, rng = Math.random, dueItemIds, lessonIds } = opts;
  if (count !== undefined && (!Number.isInteger(count) || count < 1)) throw new RangeError('count muss eine ganze Zahl ≥ 1 sein.');
  let candidates = lessonIds ? pool.filter((i) => lessonIds.includes(i.lessonId)) : [...pool];
  if (!dueItemIds) return shuffle(candidates, rng).slice(0, count ?? candidates.length);
  const due = new Set(dueItemIds);
  const first = shuffle(candidates.filter((i) => due.has(i.itemId)), rng);
  const rest = shuffle(candidates.filter((i) => !due.has(i.itemId)), rng);
  candidates = [...first, ...rest];
  return candidates.slice(0, count ?? candidates.length);
}

// ---------------------------------------------------------------------------
// Sitzung
// ---------------------------------------------------------------------------

const cloneQuestion = (q) => ({ ...q, options: [...q.options] });
const errorText = (e) => (e instanceof Error ? e.message : String(e));

/**
 * @param {object} config
 * @param {McItem[]} config.items                 Pool (aus `extractMcItems`)
 * @param {{recordResult: Function, finish?: Function}} [config.recorder]
 * @param {() => number} [config.rng]
 * @param {number} [config.count]
 * @param {string[]} [config.dueItemIds]
 * @param {string[]} [config.lessonIds]
 * @param {() => number} [config.now]
 */
export function createMcSession(config) {
  const { recorder, rng = Math.random, now = () => Date.now() } = config;
  if (recorder !== undefined && typeof recorder?.recordResult !== 'function') {
    throw new TypeError('recorder braucht eine Methode recordResult(itemId, correct).');
  }
  const questions = shuffle(
    selectItems(config.items ?? [], { count: config.count, rng, dueItemIds: config.dueItemIds, lessonIds: config.lessonIds }),
    rng,
  ).map((item) => prepareQuestion(item, rng));

  const startedAt = now();
  let endedAt = null;
  let index = 0;
  let aborted = false;
  /** @type {null|object} */ let feedback = null;
  /** @type {object[]} */ const entries = [];
  /** @type {string[]} */ const saveErrors = [];
  /** @type {Promise<void>[]} */ const pending = [];

  /** Ruft den Recorder auf, ohne dass ein Fehler die Übung stört (auch synchrone Fehler). */
  function safely(label, call) {
    pending.push((async () => {
      try { await call(); } catch (e) { saveErrors.push(`${label}: ${errorText(e)}`); }
    })());
  }

  const isFinished = () => endedAt !== null;

  function end() {
    endedAt = now();
    feedback = null;
    // finish() erst NACH den noch laufenden recordResult-Aufrufen: Der Fortschrittsspeicher zählt
    // eine Antwort erst, wenn ihr Schreiben abgeschlossen ist (sonst fehlen Antworten in der Sitzung).
    if (typeof recorder?.finish === 'function') {
      const writes = [...pending];
      safely('finish', async () => { await Promise.all(writes); await recorder.finish(); });
    }
  }

  function grade(selectedIndex) {
    const q = questions[index];
    const correct = selectedIndex === q.correctIndex;
    feedback = {
      itemId: q.itemId,
      correct,
      selectedIndex,
      correctIndex: q.correctIndex,
      correctText: q.options[q.correctIndex],
      explanation: q.explanation,
    };
    entries.push({
      itemId: q.itemId,
      lessonId: q.lessonId,
      question: q.question,
      options: [...q.options],
      selectedIndex,
      selectedText: selectedIndex === null ? null : q.options[selectedIndex],
      correctIndex: q.correctIndex,
      correctText: q.options[q.correctIndex],
      correct,
      explanation: q.explanation,
    });
    if (recorder) safely(`recordResult(${q.itemId})`, () => recorder.recordResult(q.itemId, correct));
    return { ...feedback };
  }

  function requireQuestionPhase() {
    if (isFinished()) throw new Error('Die Sitzung ist beendet.');
    if (feedback) throw new Error('Diese Frage ist bereits beantwortet.');
  }

  if (questions.length === 0) end();

  return {
    get total() { return questions.length; },
    /** 1-basierte Nummer der aktuellen Frage (am Ende = total). */
    get position() { return isFinished() ? questions.length : index + 1; },
    /** 'question' | 'feedback' | 'done' */
    get phase() { return isFinished() ? 'done' : feedback ? 'feedback' : 'question'; },
    get isFinished() { return isFinished(); },
    get current() { return isFinished() ? null : cloneQuestion(questions[index]); },
    get feedback() { return feedback ? { ...feedback } : null; },
    get saveErrors() { return [...saveErrors]; },

    /** @param {number} optionIndex Index in `current.options` */
    answer(optionIndex) {
      requireQuestionPhase();
      const q = questions[index];
      if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= q.options.length) {
        throw new RangeError('Ungültige Option.');
      }
      return grade(optionIndex);
    },

    /** „Ich weiß es nicht“: zählt als falsch und zeigt die Lösung. */
    skip() {
      requireQuestionPhase();
      return grade(null);
    },

    /** Zur nächsten Frage bzw. ans Ende (→ Ergebnisübersicht). */
    next() {
      if (isFinished()) throw new Error('Die Sitzung ist beendet.');
      if (!feedback) throw new Error('Erst eine Antwort geben, dann weiter.');
      feedback = null;
      index += 1;
      if (index >= questions.length) end();
    },

    /** Vorzeitiges Beenden (idempotent). Bereits verbuchte Antworten bleiben gespeichert. */
    async abort() {
      if (!isFinished()) { aborted = true; end(); }
      await Promise.all(pending);
    },

    /** Wartet, bis alle Meldungen an den Recorder abgeschlossen sind (Fehler stehen in saveErrors). */
    async settled() { await Promise.all(pending); },

    /** Auswertung (Snapshot; auch mitten in der Sitzung abrufbar). */
    get result() {
      const correct = entries.filter((e) => e.correct).length;
      const answered = entries.length;
      const copy = entries.map((e) => ({ ...e, options: [...e.options] }));
      return {
        total: questions.length,
        answered,
        correct,
        wrong: answered - correct,
        percent: answered ? Math.round((correct / answered) * 100) : null,
        completed: isFinished() && !aborted,
        entries: copy,
        wrongEntries: copy.filter((e) => !e.correct),
        durationMs: (endedAt ?? now()) - startedAt,
        saveErrors: [...saveErrors],
      };
    },
  };
}
