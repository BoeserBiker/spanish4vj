/**
 * Einstellungen des Profils auf der Startseite: Sprachausgabe ein/aus.
 * Reine Ansicht – Speichern übernimmt der Aufrufer (`onToggle`), der Wert ist je Profil gespeichert.
 */
import '../styles/speech.css';
import { createSpeakButton } from '../speech/speech-ui.js';
import { h } from './dom.js';

export const SPEECH_TEST_TEXT = 'Hallo! So klingt die Sprachausgabe.';

/** Hinweistext je Verfügbarkeit des Browsers. */
export function speechHint(speaker) {
  switch (speaker.availability()) {
    case 'unsupported': return 'Dein Browser unterstützt keine Sprachausgabe. Die Übungen funktionieren ganz normal ohne.';
    case 'no-spanish-voice': return 'Auf diesem Gerät ist keine spanische Stimme installiert. Die Vorlesen-Buttons bleiben deshalb ausgeblendet.';
    default: return 'Zeigt in den Übungen einen Vorlesen-Button für Fragen, Antworten und Karteikarten.';
  }
}

/**
 * @param {Document} doc
 * @param {object} o
 * @param {import('../speech/speech.js').Speaker} o.speaker
 * @param {boolean} o.enabled                   gespeicherter Wert des aktiven Profils
 * @param {(enabled: boolean) => Promise<void>} o.onToggle   speichert; wirft bei Fehler (dann wird zurückgesetzt)
 * @returns {HTMLElement}
 */
export function renderSpeechSettings(doc, o) {
  const { speaker } = o;
  const supported = speaker.supported;
  let enabled = supported && o.enabled;
  let busy = false;

  const hintId = 'speech-hint';
  const input = h(doc, 'input', { type: 'checkbox', id: 'speech-toggle', 'data-action': 'toggle-speech', 'aria-describedby': hintId, disabled: !supported });
  input.checked = enabled;
  const hint = h(doc, 'span', { id: hintId, class: 'setting-row__hint', 'data-role': 'speech-hint', text: speechHint(speaker) });
  const message = h(doc, 'p', { class: 'msg msg--error', role: 'alert', 'data-role': 'speech-error', hidden: true });
  const testSlot = h(doc, 'div', { class: 'speech-test' });

  const refreshTest = () => {
    testSlot.replaceChildren();
    if (!enabled || !supported) return;
    const test = createSpeakButton(doc, speaker, {
      key: 'speech-test', label: 'Stimme testen', text: 'Stimme testen', action: 'speech-test', getText: () => SPEECH_TEST_TEXT,
    });
    if (test) testSlot.append(test);
  };

  input.addEventListener('change', async () => {
    if (busy) { input.checked = enabled; return; }
    const wanted = input.checked;
    busy = true;
    message.hidden = true;
    try {
      await o.onToggle(wanted);
      enabled = wanted;
      if (!wanted) speaker.cancel();
    } catch (error) {
      console.error(error);
      input.checked = enabled;
      message.textContent = 'Die Einstellung konnte nicht gespeichert werden.';
      message.hidden = false;
    } finally {
      busy = false;
      refreshTest();
    }
  });
  // Stimmenliste kann erst nach dem Rendern eintreffen → Hinweis aktuell halten (Hörer endet mit dem Element).
  const unsubscribe = speaker.subscribe(() => {
    if (!input.isConnected) { if (input.dataset.wasConnected === '1') unsubscribe(); return; }
    hint.textContent = speechHint(speaker);
  });
  Promise.resolve().then(() => { if (input.isConnected) input.dataset.wasConnected = '1'; });
  refreshTest();

  return h(doc, 'section', { class: 'card', 'aria-labelledby': 'h-settings', 'data-section': 'settings' },
    h(doc, 'h2', { id: 'h-settings', text: 'Einstellungen' }),
    h(doc, 'label', { class: 'setting-row', for: 'speech-toggle' }, input,
      h(doc, 'span', { class: 'setting-row__text' },
        h(doc, 'span', { class: 'setting-row__label', text: 'Sprachausgabe (Vorlesen)' }), hint)),
    message,
    testSlot);
}
