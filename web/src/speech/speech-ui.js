/**
 * Vorlesen-Schaltfläche für die Übungen. Erscheint nur, wenn ein nutzbarer Sprecher übergeben wird
 * (`speaker.supported` und die spanische Stimme ist nicht nachweislich nicht vorhanden); sonst `null` –
 * die Übung sieht dann genau so aus wie ohne Sprachausgabe.
 *
 * Bedienung/Barrierefreiheit: Umschalter-Button (`aria-pressed` = es wird gerade vorgelesen). Ein zweiter
 * Klick stoppt. Der Button löst nie Antworten, Umdrehen oder Weiter aus; er ändert den Lernablauf nicht.
 */

/**
 * @param {Document} doc
 * @param {import('./speech.js').Speaker | null | undefined} speaker
 * @param {object} o
 * @param {string} o.key                   Schlüssel zur Zuordnung der laufenden Ausgabe zu diesem Button
 * @param {string} o.label                 Zugänglicher Name, z. B. „Frage vorlesen“
 * @param {string} [o.text]                sichtbarer Text (Standard „Vorlesen“)
 * @param {() => string} o.getText         liefert den Text im Moment des Klicks
 * @param {string} [o.action]              data-action (Standard „speak“)
 * @param {string} [o.className]
 * @returns {HTMLButtonElement | null}
 */
export function createSpeakButton(doc, speaker, o) {
  if (!speaker || !speaker.supported || !speaker.canSpeak()) return null;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = o.className || 'mc-btn mc-btn--secondary speak-btn';
  button.dataset.action = o.action || 'speak';
  button.dataset.speakKey = o.key;
  button.setAttribute('aria-label', o.label);
  button.setAttribute('aria-pressed', 'false');
  const icon = doc.createElement('span');
  icon.setAttribute('aria-hidden', 'true');
  icon.className = 'speak-btn__icon';
  icon.textContent = '🔊';
  const text = doc.createElement('span');
  text.className = 'speak-btn__text';
  text.textContent = o.text || 'Vorlesen';
  button.append(icon, text);

  const sync = () => {
    // Eine Stimmenliste ohne spanische Stimme kann erst nach dem Rendern eintreffen → dann ausblenden.
    button.hidden = !speaker.canSpeak();
    button.setAttribute('aria-pressed', speaker.isSpeaking() && speaker.currentKey() === o.key ? 'true' : 'false');
  };
  const unsubscribe = speaker.subscribe(() => {
    if (!button.isConnected && button.dataset.wasConnected === '1') { unsubscribe(); return; }
    sync();
  });
  // Erst nach dem Einfügen ins Dokument gilt „nicht mehr verbunden“ = entfernt (Neu-Rendern der Übung).
  Promise.resolve().then(() => { if (button.isConnected) button.dataset.wasConnected = '1'; });

  button.addEventListener('click', () => {
    if (speaker.isSpeaking() && speaker.currentKey() === o.key) { speaker.cancel(); return; }
    speaker.speak(o.getText(), { key: o.key });
  });
  return button;
}
