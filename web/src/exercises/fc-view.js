/**
 * Karteikarten – Oberfläche (DOM). Enthält keine Auswertungslogik: Sie zeigt den Zustand einer
 * `createFcSession()`-Sitzung (fc-logic.js) und reicht Eingaben an sie weiter.
 * Layout, Kopfzeile, Buttons, Dialog und Ergebnis teilen sich die Klassen/Styles der
 * Multiple-Choice-Übung (mc.css); Karteikarten-Eigenes steht in fc.css.
 *
 * Bedienung:
 *  - Touch/Maus: Karte antippen (oder „Umdrehen“) → Rückseite; dann „Gewusst“ / „Nicht gewusst“.
 *  - Tastatur: Leertaste/Enter dreht um (auf der Karte oder im Dokument), danach `1`/← = nicht gewusst,
 *    `2`/→ = gewusst. Esc fragt nach dem Beenden. Tab erreicht Karte und Buttons in logischer Reihenfolge.
 *
 * Barrierefreiheit:
 *  - Die Karte ist ein echter `<button>` mit Namen „Vorderseite/Rückseite: Text“; der Fokus bleibt beim
 *    Umdrehen auf der Karte, eine unsichtbare `role=status`-Region sagt die neue Seite an.
 *  - Neue Karte → Fokus auf die Karte. Ergebnis → Überschrift.
 *  - Status nie nur per Farbe: Symbol + Text („✓ Gewusst“, „✗ Nicht gewusst“, „Wiederholung“).
 *  - Fortschritt als `role="progressbar"`; Abbruch als natives `<dialog>` (Fokusfalle, Esc).
 *  - Touch: Ziele ≥ 48 px, `touch-action: manipulation`, Aktionsleiste unten (Daumenbereich, Safe-Area).
 *  - `prefers-reduced-motion`: keine Umdreh-Animation.
 *  - Inhalte werden nur per `textContent` eingefügt (nie als HTML).
 */
import '../styles/mc.css';
import '../styles/fc.css';
import '../styles/speech.css';
import { createSpeakButton } from '../speech/speech-ui.js';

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

let uid = 0;

/**
 * @param {HTMLElement} root
 * @param {object} config
 * @param {() => ReturnType<import('./fc-logic.js').createFcSession>} config.createSession  frische Sitzung (auch für „Nochmal“)
 * @param {(info: {result: object, completed: boolean}) => void} [config.onExit]  „Fertig“ bzw. Abbruch bestätigt
 * @param {string} [config.title]
 * @param {import('../speech/speech.js').Speaker} [config.speech]  optionale Sprachausgabe; ohne (oder ohne Unterstützung) gibt es keinen Vorlesen-Button
 * @returns {{destroy(): void, readonly session: object}}
 */
export function mountFcExercise(root, config) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const title = config.title || 'Karteikarten';
  const id = `fc${(uid += 1)}`;
  let session = config.createSession();
  let dialog = null;
  let destroyed = false;
  let renderedCardKey = null;   // um „neue Karte“ von „umgedreht“ zu unterscheiden

  root.replaceChildren();
  // #app ist in index.html eine aria-live-Region; die Übung steuert ihre Ansagen selbst.
  const previousLive = root.getAttribute('aria-live');
  root.setAttribute('aria-live', 'off');
  const host = h(doc, 'section', { class: 'mc fc', 'aria-label': title });
  // Eigene Ansage-Region, überlebt jedes Neu-Rendern (neu eingefügte Live-Regionen werden oft nicht vorgelesen).
  const live = h(doc, 'div', { class: 'sr-only', role: 'status', 'aria-live': 'polite', 'data-live': '' });
  root.append(host, live);

  // Synchron setzen; abwechselnd mit angehängtem Leerzeichen, damit auch ein gleicher Text erneut angesagt wird.
  let announceFlip = false;
  const announce = (text) => { announceFlip = !announceFlip; live.textContent = announceFlip ? text : `${text}\u00a0`; };
  const focusLater = (el) => { if (el && !destroyed) el.focus({ preventScroll: false }); };

  // ---------- Beenden / Dialog ----------

  function exit(completedFlag) {
    config.onExit?.({ result: session.result, completed: completedFlag });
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
      h(doc, 'p', { id: `${id}-dlg-d`, text: 'Bereits bewertete Karten bleiben gespeichert. Die übrigen Karten dieser Runde entfallen.' }),
      h(doc, 'div', { class: 'mc-dialog__actions' },
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--secondary', 'data-action': 'dialog-continue', text: 'Weiterüben', onClick: () => closeDialog() }),
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--danger', 'data-action': 'dialog-quit', text: 'Beenden', onClick: () => { closeDialog(); session.abort().finally(() => render()); } }),
      ),
    );
    dialog.addEventListener('close', () => { dialog?.remove(); dialog = null; });
    host.append(dialog);
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
      dialog.querySelector('[data-action="dialog-continue"]').focus();
    } else if (win.confirm('Übung beenden? Bereits bewertete Karten bleiben gespeichert.')) {
      dialog.remove(); dialog = null; session.abort().finally(() => render());
    } else { dialog.remove(); dialog = null; }
  }

  function closeDialog() {
    if (dialog?.open) dialog.close(); else { dialog?.remove(); dialog = null; }
  }

  // ---------- Kopfzeile ----------

  function header() {
    const total = session.total;
    const done = session.done;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return h(doc, 'header', { class: 'mc-head' },
      h(doc, 'button', { type: 'button', class: 'mc-close', 'data-action': 'close', 'aria-label': 'Übung beenden', onClick: requestClose }, h(doc, 'span', { 'aria-hidden': 'true', text: '×' })),
      h(doc, 'div', {
        class: 'mc-progress', role: 'progressbar', 'aria-label': 'Fortschritt der Übung',
        'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': done, 'aria-valuetext': `${done} von ${total} Karten gelernt`,
      }, h(doc, 'div', { class: 'mc-progress__fill', style: `width:${pct}%` })),
      h(doc, 'span', { class: 'mc-count', 'aria-hidden': 'true', text: `${done} / ${total}` }),
    );
  }

  // ---------- Karte ----------

  function renderCard(flipped) {
    const card = session.current;
    const back = session.phase === 'back';
    const sideLabel = back ? 'Rückseite' : 'Vorderseite';
    const text = back ? card.back : card.front;
    const cardEl = h(doc, 'button', {
      type: 'button',
      class: `fc-card${back ? ' is-back' : ''}${flipped ? ' is-flipping' : ''}`,
      'data-action': 'flip', 'data-focus': 'card', 'data-side': back ? 'back' : 'front',
      'aria-label': `${sideLabel}: ${text}. Zum Umdrehen Enter oder Leertaste drücken.`,
      'aria-keyshortcuts': 'Space Enter',
      onClick: flip,
    },
      h(doc, 'span', { class: 'fc-card__side', 'aria-hidden': 'true', text: sideLabel }),
      card.isRepeat ? h(doc, 'span', { class: 'fc-card__repeat', 'aria-hidden': 'true', text: '↻ Wiederholung' }) : null,
      h(doc, 'span', { class: 'fc-card__text', 'aria-hidden': 'true', text }),
      h(doc, 'span', { class: 'fc-card__hint', 'aria-hidden': 'true', text: back ? 'Tippen zum Zurückdrehen' : 'Tippen zum Umdrehen' }),
    );
    const bar = back
      ? h(doc, 'div', { class: 'mc-bar fc-rate' },
        h(doc, 'button', { type: 'button', class: 'mc-btn fc-btn-unknown', 'data-action': 'unknown', 'aria-keyshortcuts': '1 ArrowLeft', onClick: () => rate(false) },
          h(doc, 'span', { 'aria-hidden': 'true', text: '✗ ' }), doc.createTextNode('Nicht gewusst')),
        h(doc, 'button', { type: 'button', class: 'mc-btn fc-btn-known', 'data-action': 'known', 'aria-keyshortcuts': '2 ArrowRight', onClick: () => rate(true) },
          h(doc, 'span', { 'aria-hidden': 'true', text: '✓ ' }), doc.createTextNode('Gewusst')),
      )
      : h(doc, 'div', { class: 'mc-bar' },
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--primary', 'data-action': 'flip-bar', onClick: flip, text: 'Umdrehen' }),
      );
    const speakBtn = createSpeakButton(doc, config.speech, {
      key: `${id}-${session.current.itemId}#${session.current.repeats}-${back ? 'b' : 'f'}`,
      label: `${sideLabel} vorlesen`, text: 'Vorlesen', getText: () => text,
    });
    return [
      h(doc, 'p', { class: 'fc-meta', 'aria-hidden': 'true', text: `Karte ${Math.min(session.done + 1, session.total)} von ${session.total}` }),
      cardEl,
      speakBtn ? h(doc, 'div', { class: 'speak-row' }, speakBtn) : null,
      h(doc, 'p', { class: 'fc-keys', 'aria-hidden': 'true', text: back ? 'Tasten: 1 oder ← nicht gewusst · 2 oder → gewusst' : 'Tasten: Leertaste oder Enter dreht die Karte um' }),
      bar,
    ];
  }

  // ---------- Ergebnis ----------

  function stat(label, value) {
    return h(doc, 'div', { class: 'mc-stat' }, h(doc, 'dt', { text: label }), h(doc, 'dd', { text: String(value) }));
  }

  function renderResult() {
    const r = session.result;
    const hasAny = r.answered > 0;
    const summary = hasAny ? `${r.known} von ${r.answered} gewusst${r.percent !== null ? ` (${r.percent} %)` : ''}` : 'Keine Karten bewertet';
    const unknown = r.unknownEntries;
    return [
      h(doc, 'h2', { class: 'mc-result__title', tabindex: '-1', 'data-focus': 'result', text: r.completed ? 'Geschafft – Ergebnis' : 'Übung beendet – Ergebnis' }),
      h(doc, 'p', { class: 'mc-result__summary', 'data-result': 'summary', text: summary }),
      hasAny ? h(doc, 'div', { class: 'mc-meter', role: 'img', 'aria-label': `${r.known} gewusst, ${r.unknown} nicht gewusst` },
        h(doc, 'div', { class: 'mc-meter__ok', style: `width:${(r.known / r.answered) * 100}%` })) : null,
      h(doc, 'dl', { class: 'mc-stats' },
        stat('Gewusst', r.known), stat('Nicht gewusst', r.unknown),
        r.answered < r.total ? stat('Offen', r.total - r.answered) : null,
      ),
      r.relearned > 0 ? h(doc, 'p', { class: 'fc-note', 'data-result': 'relearned', text: `In der Wiederholung gelernt: ${r.relearned}` }) : null,
      r.dropped > 0 ? h(doc, 'p', { class: 'fc-note', 'data-result': 'dropped', text: `Noch nicht sicher: ${r.dropped} – ${r.dropped === 1 ? 'diese Karte kommt' : 'diese Karten kommen'} bald wieder dran.` }) : null,
      r.saveErrors.length ? h(doc, 'p', { class: 'mc-warn', role: 'alert', text: 'Nicht alle Ergebnisse konnten gespeichert werden. Die Übung selbst ist davon nicht betroffen.' }) : null,
      unknown.length ? h(doc, 'section', { class: 'mc-review', 'aria-labelledby': `${id}-rev` },
        h(doc, 'h3', { id: `${id}-rev`, text: `Das solltest du wiederholen (${unknown.length})` }),
        h(doc, 'ul', { class: 'mc-review__list' }, unknown.map((e) => h(doc, 'li', { class: 'mc-review__item' },
          h(doc, 'p', { class: 'mc-review__q' }, h(doc, 'span', { class: 'sr-only', text: 'Vorderseite: ' }), doc.createTextNode(e.front)),
          h(doc, 'p', { class: 'mc-review__a' }, h(doc, 'span', { class: 'sr-only', text: 'Rückseite: ' }), h(doc, 'span', { 'aria-hidden': 'true', text: '→ ' }), doc.createTextNode(e.back)),
        ))),
      ) : (hasAny ? h(doc, 'p', { class: 'mc-result__praise', text: '¡Enhorabuena! Alles gewusst.' }) : null),
      h(doc, 'div', { class: 'mc-bar' },
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--primary', 'data-action': 'restart', text: 'Nochmal üben', onClick: restart }),
        h(doc, 'button', { type: 'button', class: 'mc-btn mc-btn--secondary', 'data-action': 'done', text: 'Fertig', onClick: () => exit(session.result.completed) }),
      ),
    ];
  }

  // ---------- Aktionen ----------

  function flip() {
    if (session.isFinished) return;
    const side = session.flip();
    const card = session.current;
    announce(`${side === 'back' ? 'Rückseite' : 'Vorderseite'}: ${side === 'back' ? card.back : card.front}`);
    render({ flipped: true });
  }

  function rate(known) {
    if (session.phase !== 'back') return;
    const r = session.rate(known);
    announce(known ? 'Gewusst.' : (r.willRepeat ? 'Nicht gewusst. Die Karte kommt gleich wieder.' : 'Nicht gewusst.'));
    render();
  }

  function restart() {
    session = config.createSession();
    renderedCardKey = null;
    render();
  }

  // ---------- Tastatur ----------

  function onKeydown(ev) {
    if (destroyed || !host.isConnected || dialog || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const tag = ev.target.tagName;
    if (ev.key === 'Escape') { ev.preventDefault(); requestClose(); return; }
    const onButton = tag === 'BUTTON';
    if (session.phase === 'front' || session.phase === 'back') {
      // Leertaste/Enter auf einem Button löst dessen eigenes Klick-Ereignis aus; nur sonst selbst umdrehen.
      if ((ev.key === ' ' || ev.key === 'Enter') && !onButton && tag !== 'A') { ev.preventDefault(); flip(); return; }
    }
    if (session.phase === 'back') {
      if (ev.key === '1' || ev.key === 'ArrowLeft') { ev.preventDefault(); rate(false); } else if (ev.key === '2' || ev.key === 'ArrowRight') { ev.preventDefault(); rate(true); }
    }
  }

  // ---------- Rendern ----------

  function render({ flipped = false } = {}) {
    if (destroyed) return;
    config.speech?.cancel();   // andere Seite/neue Karte/Ergebnis → laufende Ausgabe beenden
    const phase = session.phase;
    host.dataset.phase = phase;
    const cardKey = phase === 'done' ? 'done' : `${session.current.itemId}#${session.current.repeats}`;
    const isNewCard = cardKey !== renderedCardKey;
    renderedCardKey = cardKey;
    const body = phase === 'done' ? renderResult() : renderCard(flipped);
    host.replaceChildren(header(), h(doc, 'div', { class: 'mc-body' }, body));
    if (dialog) host.append(dialog);
    if (phase === 'done') focusLater(host.querySelector('[data-focus="result"]'));
    else focusLater(host.querySelector('[data-focus="card"]'));
    if (isNewCard || phase === 'done') host.querySelector('[data-focus]')?.scrollIntoView?.({ block: 'nearest' });
  }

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
      live.remove();
    },
  };
}
