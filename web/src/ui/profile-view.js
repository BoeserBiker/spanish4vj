/**
 * Profilauswahl (wer lernt?): Profile wechseln, anlegen, löschen. Zeigt je Profil den EIGENEN Lernstand.
 * Reine Ansicht: Speicherzugriffe laufen über die Callbacks (siehe app-shell.js).
 *
 * Barrierefreiheit: Auswahl = echte Buttons mit sprechendem Namen („Profil Anna wählen, Quote 80 %, …“),
 * aktives Profil per aria-current, Fehler per role=alert, Löschen nur mit zweiter Bestätigung.
 */
import { formatAccuracy } from '../app/learning.js';
import { PROFILE_COLORS, avatar, h } from './dom.js';

/** Eine Zeile Kennzahlen, auch für Screenreader lesbar. */
export function statLine(overview) {
  if (!overview) return '';
  if (overview.answered === 0) return 'Noch nichts geübt';
  return `Quote ${formatAccuracy(overview.accuracy)} · ${overview.itemsPracticed} geübt · ${overview.learned} gelernt · ${overview.dueCount} fällig`;
}

/**
 * @param {Document} doc
 * @param {object} o
 * @param {{profile: any, overview: any}[]} o.entries
 * @param {string|null} o.activeId
 * @param {boolean} o.canCancel                 Zurück zur Startseite möglich (es gibt ein aktives Profil)
 * @param {(profileId: string) => Promise<void>|void} o.onSelect
 * @param {(input: {displayName: string, color: string}) => Promise<void>} o.onCreate   wirft bei ungültiger Eingabe
 * @param {(profileId: string) => Promise<void>} o.onDelete
 * @param {() => void} o.onCancel
 * @param {() => void} [o.onOpenTransfer]       „Sichern & Wiederherstellen“ öffnen (auch ohne Profil, z. B. neues Gerät)
 * @returns {HTMLElement}
 */
export function renderProfileScreen(doc, o) {
  const main = h(doc, 'main', { class: 'shell', 'data-screen': 'profiles' });
  let confirmingId = null;
  let message = null; // { kind: 'error'|'info', text }
  let nameDraft = '';
  let colorDraft = PROFILE_COLORS[o.entries.length % PROFILE_COLORS.length].id;
  let busy = false;

  const run = async (task) => {
    if (busy) return;
    busy = true;
    try { await task(); message = null; } catch (error) { message = { kind: 'error', text: error instanceof Error ? error.message : String(error) }; }
    busy = false;
    render();
  };

  function profileRow({ profile, overview }) {
    const isActive = profile.profileId === o.activeId;
    const confirming = confirmingId === profile.profileId;
    const name = profile.displayName;
    const pick = h(doc, 'button', {
      type: 'button', class: 'profile-pick', 'data-action': 'select-profile', 'data-profile-id': profile.profileId,
      'aria-current': isActive ? 'true' : null,
      'aria-label': `Profil ${name} wählen. ${statLine(overview)}${isActive ? '. Aktuell aktiv' : ''}`,
      onClick: () => run(() => o.onSelect(profile.profileId)),
    },
    avatar(doc, profile),
    h(doc, 'span', { class: 'profile-pick__text', 'aria-hidden': 'true' },
      h(doc, 'span', { class: 'profile-pick__name', 'data-role': 'name', text: name }),
      h(doc, 'span', { class: 'profile-pick__stats', 'data-role': 'stats', text: statLine(overview) })),
    isActive ? h(doc, 'span', { class: 'profile-pick__badge', 'aria-hidden': 'true', text: 'aktiv' }) : null);

    const del = confirming
      ? h(doc, 'div', { class: 'profile-confirm', role: 'group', 'aria-label': `${name} löschen bestätigen` },
        h(doc, 'p', { class: 'profile-confirm__text', text: `Den gesamten Lernstand von „${name}“ unwiderruflich löschen?` }),
        h(doc, 'div', { class: 'row' },
          h(doc, 'button', { type: 'button', class: 'button--danger', 'data-action': 'delete-confirm', onClick: () => run(async () => { confirmingId = null; await o.onDelete(profile.profileId); }) }, 'Ja, löschen'),
          h(doc, 'button', { type: 'button', class: 'button--secondary', 'data-action': 'delete-cancel', onClick: () => { confirmingId = null; render(); } }, 'Abbrechen')))
      : h(doc, 'button', {
        type: 'button', class: 'button--quiet profile-delete', 'data-action': 'delete-profile', 'data-profile-id': profile.profileId,
        'aria-label': `Profil ${name} löschen`, onClick: () => { confirmingId = profile.profileId; render(); },
      }, 'Löschen');
    return h(doc, 'li', { class: 'profile-row' }, pick, del);
  }

  function createForm() {
    const nameId = 'new-profile-name';
    const first = o.entries.length === 0;
    return h(doc, 'form', {
      class: 'card profile-form', 'aria-labelledby': 'h-new-profile', novalidate: true,
      onSubmit: (ev) => {
        ev.preventDefault();
        const displayName = nameDraft;
        run(async () => { await o.onCreate({ displayName, color: colorDraft }); nameDraft = ''; });
      },
    },
    h(doc, 'h2', { id: 'h-new-profile', text: first ? 'Erstes Profil anlegen' : 'Neues Profil' }),
    h(doc, 'label', { for: nameId, class: 'field-label', text: 'Name' }),
    h(doc, 'input', {
      id: nameId, name: 'displayName', type: 'text', class: 'field', maxlength: 40, autocomplete: 'off', enterkeyhint: 'done',
      value: nameDraft, 'aria-describedby': message?.kind === 'error' ? 'profile-msg' : null,
      'aria-invalid': message?.kind === 'error' ? 'true' : null,
      onInput: (ev) => { nameDraft = ev.target.value; },
    }),
    h(doc, 'fieldset', { class: 'color-choice' },
      h(doc, 'legend', { class: 'field-label', text: 'Farbe' }),
      PROFILE_COLORS.map((c) => h(doc, 'label', { class: `color-choice__item color-choice__item--${c.id}` },
        h(doc, 'input', { type: 'radio', name: 'color', value: c.id, checked: colorDraft === c.id, onChange: () => { colorDraft = c.id; } }),
        h(doc, 'span', { class: 'color-choice__swatch', 'aria-hidden': 'true' }),
        h(doc, 'span', { text: c.label })))),
    h(doc, 'button', { type: 'submit', 'data-action': 'create-profile', text: 'Profil anlegen' }));
  }

  function render() {
    const focusedId = doc.activeElement?.id;
    const hadFocusInForm = focusedId === 'new-profile-name';
    const list = o.entries.length
      ? h(doc, 'ul', { class: 'profile-list', 'aria-label': 'Profile' }, o.entries.map(profileRow))
      : h(doc, 'p', { class: 'sub', text: 'Es gibt noch kein Profil. Lege eines an – jedes Profil hat seinen eigenen Lernstand.' });
    main.replaceChildren(...[
      o.canCancel ? h(doc, 'button', { type: 'button', class: 'button--quiet back-link', 'data-action': 'back', onClick: o.onCancel }, '← Zurück') : null,
      h(doc, 'h1', { tabindex: '-1', 'data-focus': 'screen', text: o.entries.length ? 'Wer lernt?' : 'Willkommen' }),
      list,
      message ? h(doc, 'p', { id: 'profile-msg', class: `msg msg--${message.kind}`, role: message.kind === 'error' ? 'alert' : 'status', text: message.text }) : null,
      createForm(),
      o.onOpenTransfer ? h(doc, 'p', { class: 'profile-transfer' },
        h(doc, 'button', { type: 'button', class: 'button--quiet', 'data-action': 'open-transfer', onClick: o.onOpenTransfer }, 'Lernstand aus Datei wiederherstellen / sichern')) : null,
    ].filter(Boolean)); // replaceChildren(null) würde den Text „null“ einfügen
    if (hadFocusInForm) main.querySelector('#new-profile-name')?.focus();
  }

  render();
  return main;
}
