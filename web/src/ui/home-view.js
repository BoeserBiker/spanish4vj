/**
 * Startseite des aktiven Profils: Name + „Profil wechseln“, Lernstand (Fortschrittsanzeige) und die
 * Übungen. Reine Ansicht (Daten kommen fertig aus app-shell.js / app/learning.js).
 */
import { EXERCISES, EXERCISE_TYPES, formatAccuracy } from '../app/learning.js';
import { renderContentSection } from './content-view.js';
import { avatar, h } from './dom.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Untertitel der Übungs-Schaltfläche, z. B. „3 fällig · 2 neu“. */
export function exerciseHint(info) {
  if (!info || info.poolSize === 0) return 'Noch keine Inhalte';
  const parts = [];
  if (info.dueCount) parts.push(`${info.dueCount} fällig`);
  if (info.newCount) parts.push(`${info.newCount} neu`);
  return parts.length ? parts.join(' · ') : 'Alles erledigt – nächste Wiederholung später';
}

/**
 * @param {Document} doc
 * @param {object} o
 * @param {any} o.profile                      Registry-Eintrag des aktiven Profils
 * @param {any} o.overview                     Ergebnis von loadProfileOverview (mit `exercises`, falls Inhalte da)
 * @param {{state: string, demo?: boolean}} o.content
 * @param {{unlocked: boolean, state: string}} o.unlock
 * @param {string} o.buildId
 * @param {(type: string) => void} o.onStart
 * @param {() => void} o.onSwitchProfile
 * @param {(options: object) => Promise<void>} [o.onDownload]  Inhalte laden/reparieren (ui/content-view.js)
 * @param {(passphrase: string) => Promise<void>} [o.onUnlock]  Inhalte freischalten
 * @param {string} [o.notice]                  z. B. Hinweis nach einer Übung
 * @param {boolean} [o.installHint]            „Zum Home-Bildschirm hinzufügen“ anzeigen
 * @param {HTMLElement} [o.settingsSection]    fertiger Einstellungsbereich (ui/settings-view.js)
 * @returns {HTMLElement}
 */
export function renderHomeScreen(doc, o) {
  const { profile, overview, content } = o;
  const name = profile.displayName;
  const hasContent = content.state === 'ready';
  const stat = (key, label, value) => h(doc, 'div', { class: 'stat', 'data-stat': key }, h(doc, 'dt', { text: label }), h(doc, 'dd', { text: String(value) }));

  const contentHint = {
    ready: null,
    locked: 'Die Lerninhalte sind noch nicht freigeschaltet. Sobald das Paket freigeschaltet ist, kannst du hier üben (siehe „Lerninhalte“ unten).',
    unavailable: 'Die Lerninhalte sind auf diesem Gerät noch nicht lesbar (siehe „Lerninhalte“ unten).',
  }[content.state];

  return h(doc, 'main', { class: 'shell', 'data-screen': 'home', 'data-profile-id': profile.profileId },
    h(doc, 'header', { class: 'shell-head' },
      h(doc, 'h1', { tabindex: '-1', 'data-focus': 'screen', text: 'Spanish 4 VJ' }),
      h(doc, 'button', {
        type: 'button', class: 'profile-chip', 'data-action': 'switch-profile',
        'aria-label': `Aktives Profil: ${name}. Profil wechseln`, onClick: o.onSwitchProfile,
      }, avatar(doc, profile), h(doc, 'span', { class: 'profile-chip__name', 'data-role': 'active-name', 'aria-hidden': 'true', text: name }),
      h(doc, 'span', { class: 'profile-chip__action', 'aria-hidden': 'true', text: 'wechseln' }))),
    o.installHint ? h(doc, 'div', { class: 'banner', role: 'note', text: 'Tipp: Für dauerhaften Offline-Betrieb die App zum Home-Bildschirm hinzufügen.' }) : null,
    content.demo ? h(doc, 'div', { class: 'banner', role: 'note', text: 'Entwicklungsmodus: synthetische Demo-Inhalte.' }) : null,
    o.notice ? h(doc, 'p', { class: 'msg msg--info', role: 'status', text: o.notice }) : null,

    h(doc, 'section', { class: 'card', 'aria-labelledby': 'h-progress', 'data-section': 'progress' },
      h(doc, 'h2', { id: 'h-progress', text: `Lernstand von ${name}` }),
      overview.answered === 0
        ? h(doc, 'p', { class: 'sub', 'data-role': 'empty-progress', text: 'Noch nichts geübt. Starte unten eine Übung – dein Lernstand erscheint dann hier.' })
        : null,
      h(doc, 'dl', { class: 'stat-grid' },
        stat('accuracy', 'Quote richtig', formatAccuracy(overview.accuracy)),
        stat('practiced', 'Geübt', overview.itemsPracticed),
        stat('learned', 'Gelernt', overview.learned),
        stat('due', 'Fällig', overview.dueCount)),
      overview.answered > 0
        ? h(doc, 'p', { class: 'status', 'data-role': 'answers', text: `${plural(overview.correctTotal, 'richtige Antwort', 'richtige Antworten')} · ${plural(overview.wrongTotal, 'falsche Antwort', 'falsche Antworten')} · ${plural(overview.sessionsCount, 'Sitzung', 'Sitzungen')}` })
        : null),

    h(doc, 'section', { class: 'card', 'aria-labelledby': 'h-practice', 'data-section': 'practice' },
      h(doc, 'h2', { id: 'h-practice', text: 'Üben' }),
      contentHint ? h(doc, 'p', { class: 'sub', 'data-role': 'content-hint', text: contentHint }) : null,
      h(doc, 'ul', { class: 'exercise-list' }, EXERCISE_TYPES.map((type) => {
        const info = hasContent ? overview.exercises[type] : null;
        const disabled = !info || info.poolSize === 0;
        return h(doc, 'li', {},
          h(doc, 'button', {
            type: 'button', class: 'exercise-btn', 'data-action': 'start', 'data-type': type, disabled,
            'aria-describedby': `hint-${type}`, onClick: () => o.onStart(type),
          }, h(doc, 'span', { class: 'exercise-btn__label', text: EXERCISES[type].label }),
          h(doc, 'span', { id: `hint-${type}`, class: 'exercise-btn__hint', 'data-role': 'hint', text: exerciseHint(info) })));
      }))),

    // Container-Layout: Paketstatus, Container-Zustände, Laden/Freischalten (nicht im Dev-Demo-Modus).
    content.demo ? null : renderContentSection(doc, { unlock: o.unlock, content, onDownload: o.onDownload, onUnlock: o.onUnlock }),

    h(doc, 'section', { class: 'card', 'aria-labelledby': 'h-backup', 'data-section': 'backup' },
      h(doc, 'h2', { id: 'h-backup', text: 'Sichern & Wiederherstellen' }),
      h(doc, 'p', { class: 'sub', text: 'Lernstand als Datei sichern oder auf einem anderen Gerät wiederherstellen.' }),
      h(doc, 'button', { type: 'button', class: 'button--secondary', 'data-action': 'open-transfer', onClick: o.onOpenTransfer }, 'Sichern & Wiederherstellen')),

    o.settingsSection ?? null,
    h(doc, 'p', { class: 'status', text: `Build: ${o.buildId} · Paket: ${o.unlock.state}` }));
}
