/**
 * Bereich „Lerninhalte“ auf der Startseite (Container-Layout, Konzept §4.4/§4.5): zeigt den Paket- und
 * Freischaltstatus, jeden Inhaltscontainer mit Zustand (geladen / fehlt / fehlerhaft) und die Bedienung
 * „Inhalte laden“ und „Freischalten“. Reine Ansicht: Laden/Freischalten erledigt die App-Shell über
 * `onDownload`/`onUnlock`, Meldungen kommen als deutsche ContentError-Texte (ohne Inhalte, ohne Passphrase).
 *
 * Die Passphrase lebt nur im Eingabefeld und wird nach jedem Versuch geleert; sie wird nie gespeichert.
 */
import { h } from './dom.js';

export const CONTAINER_STATE_LABEL = Object.freeze({ geladen: 'geladen', fehlt: 'fehlt', fehlerhaft: 'fehlerhaft' });

/** Erklärung, warum (erneut) freigeschaltet werden muss. */
const REASON_TEXT = Object.freeze({
  'first-run': 'Die Inhalte sind geladen. Bitte mit der Freischalt-Passphrase freischalten.',
  'package-updated': 'Neue Inhalte sind geladen. Bitte mit der Freischalt-Passphrase freischalten.',
  'app-updated': 'Nach dem App-Update bitte die Inhalte erneut freischalten.',
  'device-key-missing': 'Die Freischaltung auf diesem Gerät ist nicht mehr gültig. Bitte erneut freischalten.',
});

const messageOf = (error) => (error && typeof error.message === 'string' && error.name === 'ContentError'
  ? error.message
  : 'Das hat nicht geklappt. Bitte erneut versuchen.');

/**
 * @param {Document} doc
 * @param {object} o
 * @param {import('../unlock/unlock.js').UnlockStatus} o.unlock
 * @param {import('../app/content.js').ContentResult} o.content
 * @param {(options: {onProgress: (done: number, total: number) => void}) => Promise<void>} o.onDownload
 * @param {(passphrase: string) => Promise<void>} o.onUnlock
 * @returns {HTMLElement}
 */
export function renderContentSection(doc, o) {
  const { unlock, content } = o;
  const containers = Array.isArray(content.containers) ? content.containers : [];
  const broken = containers.filter((c) => c.state !== 'geladen');
  const hasPackage = unlock.state !== 'none' || unlock.pendingPackageVersion != null;
  const needsPassphrase = !unlock.unlocked ? hasPackage : !!unlock.updateAvailable;

  const statusText = unlock.unlocked
    ? `freigeschaltet · Paketversion ${unlock.packageVersion}`
    : hasPackage ? 'geladen, nicht freigeschaltet' : 'noch nicht geladen';

  const feedback = h(doc, 'p', { class: 'msg', 'data-role': 'content-feedback', hidden: true });
  const say = (kind, text) => {
    feedback.className = `msg msg--${kind}`;
    feedback.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    feedback.textContent = text;
    feedback.hidden = false;
  };

  const buttons = [];
  const setBusy = (busy) => { for (const b of buttons) b.disabled = busy; };

  async function download() {
    setBusy(true);
    say('info', 'Inhalte werden geladen …');
    try {
      await o.onDownload({ onProgress: (done, total) => say('info', `Inhalte werden geladen … ${done}/${total}`) });
    } catch (error) {
      say('error', messageOf(error));
      setBusy(false);
    }
  }

  const downloadBtn = h(doc, 'button', {
    type: 'button', class: hasPackage ? 'button--secondary' : null, 'data-action': 'download-content', onClick: download,
  }, hasPackage ? 'Inhalte erneut laden' : 'Inhalte laden');
  buttons.push(downloadBtn);

  let form = null;
  if (needsPassphrase) {
    const input = h(doc, 'input', {
      id: 'unlock-passphrase', class: 'field', type: 'password', name: 'unlock-passphrase', autocomplete: 'off',
      autocapitalize: 'none', spellcheck: 'false', 'data-role': 'unlock-passphrase', required: true,
    });
    const submit = h(doc, 'button', { type: 'submit', 'data-action': 'unlock' }, 'Freischalten');
    buttons.push(submit);
    form = h(doc, 'form', {
      class: 'stack', 'data-role': 'unlock-form', novalidate: true,
      onSubmit: async (event) => {
        event.preventDefault();
        const passphrase = input.value;
        input.value = ''; // Passphrase nicht länger als nötig im DOM halten
        if (!passphrase) { say('error', 'Bitte die Freischalt-Passphrase eingeben.'); input.focus(); return; }
        setBusy(true);
        input.removeAttribute('aria-invalid');
        say('info', 'Wird freigeschaltet … (das kann einige Sekunden dauern)');
        try {
          await o.onUnlock(passphrase);
        } catch (error) {
          say('error', messageOf(error));
          if (error?.code === 'passphrase-falsch') input.setAttribute('aria-invalid', 'true');
          setBusy(false);
          input.focus();
        }
      },
    },
    h(doc, 'label', { class: 'field-label', for: 'unlock-passphrase', text: 'Freischalt-Passphrase' }),
    input,
    h(doc, 'div', { class: 'row' }, submit));
  }

  const intro = !unlock.unlocked
    ? (hasPackage
      ? (REASON_TEXT[unlock.reason] ?? REASON_TEXT['first-run'])
      : 'Auf diesem Gerät sind noch keine Lerninhalte. Zum Laden ist einmalig eine Internetverbindung nötig; danach läuft alles offline.')
    : unlock.updateAvailable
      ? `Neue Inhalte (Version ${unlock.pendingPackageVersion}) sind geladen. Zum Übernehmen bitte freischalten – bis dahin bleiben die bisherigen Inhalte aktiv.`
      : null;

  return h(doc, 'section', { class: 'card', 'aria-labelledby': 'h-content', 'data-section': 'content', 'data-unlocked': unlock.unlocked ? 'true' : 'false' },
    h(doc, 'h2', { id: 'h-content', text: 'Lerninhalte' }),
    h(doc, 'p', { 'data-role': 'content-status' }, 'Status: ', h(doc, 'strong', { text: statusText })),
    intro ? h(doc, 'p', { class: 'sub', 'data-role': 'content-intro', text: intro }) : null,
    containers.length
      ? h(doc, 'ul', { class: 'container-list', 'data-role': 'container-list', 'aria-label': 'Inhaltscontainer' },
        containers.map((c, index) => h(doc, 'li', { class: `container-item container-item--${c.state}`, 'data-container-id': c.id, 'data-state': c.state },
          h(doc, 'span', { class: 'container-item__title', text: c.title || `Lektion ${index + 1}` }),
          h(doc, 'span', { class: 'container-item__state', text: CONTAINER_STATE_LABEL[c.state] ?? c.state }))))
      : null,
    broken.length
      ? h(doc, 'p', { class: 'msg msg--error', role: 'alert', 'data-role': 'container-problem',
        text: `${broken.length === 1 ? 'Eine Lektion ist' : `${broken.length} Lektionen sind`} auf diesem Gerät nicht lesbar. „Inhalte erneut laden“ (mit Internet) repariert das; die übrigen Lektionen kannst du weiter üben.` })
      : null,
    form,
    feedback,
    // Laden ist immer möglich: erstes Laden, Reparatur fehlender/fehlerhafter Container, neue Version holen.
    h(doc, 'div', { class: 'row' }, downloadBtn));
}
