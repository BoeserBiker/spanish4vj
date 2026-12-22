/**
 * Multiple Choice – Oberfläche (DOM). Enthält keine Auswertungslogik: Sie zeigt den Zustand einer
 * `createMcSession()`-Sitzung (mc-logic.js) und reicht Eingaben an sie weiter.
 *
 * Barrierefreiheit:
 *  - Frage = `<fieldset>` mit nativen Radio-Buttons (Pfeiltasten, Screenreader-Semantik).
 *  - Antwort wählen → „Prüfen“ (verhindert Fehltipps auf dem Handy). Tasten 1–4 wählen, Enter prüft/geht weiter.
 *  - Fokus: neue Frage → Fragetext; nach dem Prüfen → „Weiter“ (beschreibt das Feedback per aria-describedby);
 *    Ergebnis → Überschrift; Ende/Abbruch → zurück zum Auslöser liegt beim Aufrufer (onExit).
 *  - Status nie nur über Farbe: Symbol + Text („Richtig“, „Deine Antwort“, „Falsch“).
 *  - Fortschritt: `role="progressbar"` mit Wert; Abbruch-Dialog als natives `<dialog>` (Fokusfalle, Esc).
 *  - Touch: Ziele ≥ 48 px, `touch-action: manipulation`, Aktionsleiste unten (Daumenbereich, Safe-Area).
 *  - Inhalte werden nur per `textContent` eingefügt (nie als HTML).
 */
import '../styles/mc.css';
import '../styles/speech.css';
import { createSpeakButton } from '../speech/speech-ui.js';
import { asSentence } from '../speech/speech.js';

/** Kleiner DOM-Helfer. */
function h(doc, tag, props = {}, ...children) {
  const el = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) el.append(child);
  return el;
}

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
let uid = 0;

/**
 * @param {HTMLElement} root
 * @param {object} config
 * @param {() => ReturnType<import('./mc-logic.js').createMcSession>} config.createSession  frische Sitzung (auch für „Nochmal“)
 * @param {(info: {result: object, completed: boolean}) => void} [config.onExit]  „Fertig“ bzw. Abbruch bestätigt
 * @param {string} [config.title]
 * @param {import('../speech/speech.js').Speaker} [config.speech]  optionale Sprachausgabe; ohne (oder ohne Unterstützung) gibt es keine Vorlesen-Buttons
 * @returns {{destroy(): void, readonly session: object}}
 */
export function mountMcExercise(root, config) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const title = config.title || 'Multiple Choice';
  const id = `mc${(uid += 1)}`;
  let session = config.createSession();
  let selected = null;
  let dialog = null;
  let destroyed = false;

  root.replaceChildren();
  // #app ist in index.html eine aria-live-Region; die Übung steuert ihre Ansagen selbst (Fokus, describedby).
  const previousLive = root.getAttribute('aria-live');
  root.setAttribute('aria-live', 'off');
  const host = h(doc, 'section', { class: 'mc', 'aria-label': title });
  root.append(host);

  // ---------- Hilfsfunktionen ----------

  const focusLater = (el) => { if (el && !destroyed) el.focus({ preventScroll: false }); };

  function exit(completedFlag) {
    const result = session.result;
    config.onExit?.({ result, completed: completedFlag });
  }

  function requestClose() {
    if (session.isFinished || session.result.answered === 0) {
      session.abort().finally(() => exit(session.result.completed));
      return;
    }
    openDialog();
  }

  function openDialog() {
    if (dialog) return;
    dialog = h(doc, 'dialog', { class: 'mc-dialog', 'aria-labelledby': `${id}-dlg-t`, 'aria-describedby': `${id}-dlg-d` },
      h(doc, 'h2', { id: `${id}-dlg-t`, text: 'Übung beenden?' }),
      h(doc, 'p', { id: `${id}-dlg-d`, text: 'Bereits beantwortete Fragen bleiben gespeichert. Die übrigen Fragen dieser Runde entfallen.' }),
      h(doc, 'div', { class: 'mc-dialog__actions' },
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--secondary', 'data-action': 'dialog-continue', text: 'Weiterüben', onClick: () => closeDialog() }),
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--danger', 'data-action': 'dialog-quit', text: 'Beenden', onClick: () => { closeDialog(); session.abort().finally(() => { render(); }); } }),
      ),
    );
    dialog.addEventListener('close', () => { dialog?.remove(); dialog = null; });
    host.append(dialog);
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
      dialog.querySelector('[data-action="dialog-continue"]').focus();
    } else if (win.confirm('Übung beenden? Bereits beantwortete Fragen bleiben gespeichert.')) {
      dialog.remove(); dialog = null; session.abort().finally(() => render());
    } else { dialog.remove(); dialog = null; }
  }

  function closeDialog() {
    if (dialog?.open) dialog.close(); else { dialog?.remove(); dialog = null; }
  }

  // ---------- Kopfzeile ----------

  function header() {
    const total = session.total;
    const done = session.phase === 'done' ? session.result.answered : session.position - 1 + (session.phase === 'feedback' ? 1 : 0);
    const pct = total ? Math.round((done / total) * 100) : 0;
    return h(doc, 'header', { class: 'mc-head' },
      h(doc, 'button', { type: 'button', class: 'mc-close', 'data-action': 'close', 'aria-label': 'Übung beenden', onClick: requestClose }, h(doc, 'span', { 'aria-hidden': 'true', text: '×' })),
      h(doc, 'div', {
        class: 'mc-progress', role: 'progressbar', 'aria-label': 'Fortschritt der Übung',
        'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': done, 'aria-valuetext': `${done} von ${total} Fragen beantwortet`,
      }, h(doc, 'div', { class: 'mc-progress__fill', style: `width:${pct}%` })),
      h(doc, 'span', { class: 'mc-count', 'aria-hidden': 'true', text: `${Math.min(done + (session.phase === 'question' ? 1 : 0), total)} / ${total}` }),
    );
  }

  // ---------- Frage ----------

  function renderQuestion() {
    const q = session.current;
    const fb = session.feedback;
    const answered = session.phase === 'feedback';
    const qId = `${id}-q${session.position}`;

    const heading = h(doc, 'h2', { class: 'mc-question', id: qId, tabindex: '-1', 'data-focus': 'question' },
      h(doc, 'span', { class: 'sr-only', text: `Frage ${session.position} von ${session.total}: ` }),
      doc.createTextNode(q.question),
    );

    const options = q.options.map((text, i) => {
      const inputId = `${qId}-o${i}`;
      const isCorrect = answered && i === fb.correctIndex;
      const isWrongPick = answered && i === fb.selectedIndex && !fb.correct;
      const input = h(doc, 'input', {
        type: 'radio', name: `${qId}-opt`, id: inputId, value: String(i), class: 'mc-opt__input',
        checked: !answered && selected === i, disabled: answered, 'data-index': i,
      });
      if (answered && i === fb.selectedIndex) input.checked = true;
      input.addEventListener('change', () => select(i));
      const badge = isCorrect ? h(doc, 'span', { class: 'mc-opt__badge', text: '✓ Richtig' })
        : isWrongPick ? h(doc, 'span', { class: 'mc-opt__badge', text: '✗ Deine Antwort' })
          : null;
      return h(doc, 'label', {
        class: `mc-opt${isCorrect ? ' is-correct' : ''}${isWrongPick ? ' is-wrong' : ''}`, for: inputId, 'data-index': i,
      },
        input,
        h(doc, 'span', { class: 'mc-opt__key', 'aria-hidden': 'true', text: LETTERS[i] }),
        h(doc, 'span', { class: 'mc-opt__text', text }),
        badge,
      );
    });

    const group = h(doc, 'fieldset', { class: 'mc-options', 'aria-labelledby': qId }, h(doc, 'legend', { class: 'sr-only', text: 'Antwortmöglichkeiten' }), options);

    const hint = answered ? null : h(doc, 'p', { class: 'mc-hint', role: 'status', 'aria-live': 'polite' });
    return [heading, speakRow(q, fb, answered), group, hint, answered ? feedbackBar(fb) : actionBar()];
  }

  /** Vorlesen (optional): Frage samt Antwortmöglichkeiten; nach dem Prüfen zusätzlich die richtige Antwort. */
  function speakRow(q, fb, answered) {
    const speakQuestion = createSpeakButton(doc, config.speech, {
      key: `${id}-q${session.position}`, label: 'Frage und Antwortmöglichkeiten vorlesen', text: 'Frage vorlesen',
      getText: () => [asSentence(q.question), ...q.options.map((text, i) => asSentence(`${LETTERS[i]}: ${text}`))].join(' '),
    });
    const speakAnswer = answered ? createSpeakButton(doc, config.speech, {
      key: `${id}-a${session.position}`, label: 'Richtige Antwort vorlesen', text: 'Antwort vorlesen', action: 'speak-answer',
      getText: () => [fb.correctText, fb.explanation].filter(Boolean).map(asSentence).join(' '),
    }) : null;
    return speakQuestion || speakAnswer ? h(doc, 'div', { class: 'speak-row' }, speakQuestion, speakAnswer) : null;
  }

  function actionBar() {
    return h(doc, 'div', { class: 'mc-bar' },
      h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--primary', 'data-action': 'check', 'aria-disabled': selected === null ? 'true' : 'false', text: 'Prüfen', onClick: check }),
      h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--quiet', 'data-action': 'skip', text: 'Ich weiß es nicht', onClick: skip }),
    );
  }

  function feedbackBar(fb) {
    const fbId = `${id}-fb`;
    const last = session.position >= session.total;
    return h(doc, 'div', { class: `mc-bar mc-feedback ${fb.correct ? 'is-correct' : 'is-wrong'}`, 'data-feedback': fb.correct ? 'correct' : 'wrong' },
      h(doc, 'div', { class: 'mc-feedback__body', id: fbId },
        h(doc, 'p', { class: 'mc-feedback__title' },
          h(doc, 'span', { class: 'mc-feedback__icon', 'aria-hidden': 'true', text: fb.correct ? '✓' : '✗' }),
          doc.createTextNode(fb.correct ? '¡Muy bien! Richtig.' : (fb.selectedIndex === null ? 'Kein Problem – richtig ist:' : 'Fast – richtig ist:')),
        ),
        fb.correct ? null : h(doc, 'p', { class: 'mc-feedback__answer', text: fb.correctText }),
        fb.explanation ? h(doc, 'p', { class: 'mc-feedback__explanation', text: fb.explanation }) : null,
      ),
      h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--next', 'data-action': 'next', 'aria-describedby': fbId, text: last ? 'Ergebnis ansehen' : 'Weiter', onClick: next }),
    );
  }

  // ---------- Ergebnis ----------

  function renderResult() {
    const r = session.result;
    const hasAny = r.answered > 0;
    const summary = hasAny ? `${r.correct} von ${r.answered} richtig${r.percent !== null ? ` (${r.percent} %)` : ''}` : 'Keine Fragen beantwortet';
    const wrong = r.wrongEntries;
    return [
      h(doc, 'h2', { class: 'mc-result__title', tabindex: '-1', 'data-focus': 'result', text: r.completed ? 'Geschafft – Ergebnis' : 'Übung beendet – Ergebnis' }),
      h(doc, 'p', { class: 'mc-result__summary', 'data-result': 'summary', text: summary }),
      hasAny ? h(doc, 'div', {
        class: 'mc-meter', role: 'img', 'aria-label': `${r.correct} richtig, ${r.wrong} falsch`,
      }, h(doc, 'div', { class: 'mc-meter__ok', style: `width:${(r.correct / r.answered) * 100}%` })) : null,
      h(doc, 'dl', { class: 'mc-stats' },
        stat('Richtig', r.correct), stat('Falsch', r.wrong),
        r.answered < r.total ? stat('Offen', r.total - r.answered) : null,
      ),
      r.saveErrors.length ? h(doc, 'p', { class: 'mc-warn', role: 'alert', text: 'Nicht alle Ergebnisse konnten gespeichert werden. Die Übung selbst ist davon nicht betroffen.' }) : null,
      wrong.length ? h(doc, 'section', { class: 'mc-review', 'aria-labelledby': `${id}-rev` },
        h(doc, 'h3', { id: `${id}-rev`, text: `Das solltest du wiederholen (${wrong.length})` }),
        h(doc, 'ul', { class: 'mc-review__list' }, wrong.map((e) => h(doc, 'li', { class: 'mc-review__item' },
          h(doc, 'p', { class: 'mc-review__q', text: e.question }),
          h(doc, 'p', { class: 'mc-review__a' }, h(doc, 'span', { class: 'sr-only', text: 'Richtige Antwort: ' }), h(doc, 'span', { 'aria-hidden': 'true', text: '✓ ' }), doc.createTextNode(e.correctText)),
          e.selectedText !== null ? h(doc, 'p', { class: 'mc-review__mine' }, h(doc, 'span', { class: 'sr-only', text: 'Deine Antwort: ' }), h(doc, 'span', { 'aria-hidden': 'true', text: '✗ ' }), doc.createTextNode(e.selectedText)) : null,
          e.explanation ? h(doc, 'p', { class: 'mc-review__e', text: e.explanation }) : null,
        ))),
      ) : (hasAny ? h(doc, 'p', { class: 'mc-result__praise', text: '¡Enhorabuena! Alles richtig.' }) : null),
      h(doc, 'div', { class: 'mc-bar' },
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--primary', 'data-action': 'restart', text: 'Nochmal üben', onClick: restart }),
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--secondary', 'data-action': 'done', text: 'Fertig', onClick: () => exit(session.result.completed) }),
      ),
    ];
  }

  function stat(label, value) {
    return h(doc, 'div', { class: 'mc-stat' }, h(doc, 'dt', { text: label }), h(doc, 'dd', { text: String(value) }));
  }

  // ---------- Aktionen ----------

  function select(i) {
    if (session.phase !== 'question') return;
    selected = i;
    host.querySelector('[data-action="check"]')?.setAttribute('aria-disabled', 'false');
    const input = host.querySelector(`input[data-index="${i}"]`);
    if (input) input.checked = true;
  }

  function check() {
    if (session.phase !== 'question') return;
    if (selected === null) { announceHint(); return; }
    session.answer(selected);
    selected = null;
    render();
  }

  function skip() {
    if (session.phase !== 'question') return;
    session.skip();
    selected = null;
    render();
  }

  function next() {
    if (session.phase !== 'feedback') return;
    session.next();
    selected = null;
    render();
  }

  function restart() {
    session = config.createSession();
    selected = null;
    render();
  }

  function announceHint() {
    const hint = host.querySelector('.mc-hint');
    if (hint) hint.textContent = 'Bitte wähle zuerst eine Antwort aus.';
  }

  // ---------- Tastatur ----------

  function onKeydown(ev) {
    if (destroyed || !host.isConnected || dialog || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const tag = ev.target.tagName;
    if (ev.key === 'Escape') { ev.preventDefault(); requestClose(); return; }
    if (session.phase === 'question') {
      if (/^[1-9]$/.test(ev.key)) {
        const i = Number(ev.key) - 1;
        const input = host.querySelector(`input[data-index="${i}"]`);
        if (input) { ev.preventDefault(); select(i); input.focus(); }
      } else if (ev.key === 'Enter' && (tag === 'INPUT' || tag === 'BODY' || tag === 'H2')) {
        ev.preventDefault(); check();
      }
    } else if (session.phase === 'feedback' && ev.key === 'Enter' && tag !== 'BUTTON') {
      ev.preventDefault(); next();
    }
  }

  // ---------- Rendern ----------

  function render() {
    if (destroyed) return;
    config.speech?.cancel();   // neue Frage/Rückmeldung/Ergebnis → laufende Ausgabe beenden
    const phase = session.phase;
    host.dataset.phase = phase;
    const body = phase === 'done' ? renderResult() : renderQuestion();
    host.replaceChildren(header(), h(doc, 'div', { class: 'mc-body' }, body));
    // Fokus je Phase (siehe Kopfkommentar)
    if (phase === 'feedback') focusLater(host.querySelector('[data-action="next"]'));
    else if (phase === 'done') focusLater(host.querySelector('[data-focus="result"]'));
    else focusLater(host.querySelector('[data-focus="question"]'));
    // sichtbar machen, ohne dass die feste Leiste etwas verdeckt
    host.querySelector('[data-focus]')?.scrollIntoView?.({ block: 'nearest' });
  }

  // Am Dokument (nicht am Host), damit Tasten auch nach Fokusverlust (z. B. nach dem Dialog) ankommen.
  doc.addEventListener('keydown', onKeydown);
  render();

  return {
    get session() { return session; },
    destroy() {
      destroyed = true;
      config.speech?.cancel();
      doc.removeEventListener('keydown', onKeydown);
      if (previousLive === null) root.removeAttribute('aria-live'); else root.setAttribute('aria-live', previousLive);
      dialog?.remove();
      host.remove();
    },
  };
}
