/**
 * „Sichern & Wiederherstellen“: Lernstand als Datei exportieren und aus einer Datei wiederherstellen.
 * Reine Ansicht – Export/Import laufen über Callbacks (siehe app-shell.js und transfer/transfer.js).
 *
 * Alle Texte aus der Datei (Profilnamen) werden nur als Text eingefügt (textContent), nie als HTML.
 * Barrierefreiheit: echte Buttons/Label, Fehler per role=alert, Ergebnisse per role=status,
 * Überschreiben nur mit zweiter Bestätigung, Fokus nach Aktionen auf die Meldung.
 */
import { h } from './dom.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Eine Zeile je Profil der Datei, z. B. „Anna – 12 Karten, 3 Sitzungen · gibt es schon (Name)“. */
export function describeSource(entry) {
  const base = `${entry.name} – ${plural(entry.items, 'Karte/Frage', 'Karten/Fragen')}, ${plural(entry.sessions, 'Sitzung', 'Sitzungen')}`;
  if (!entry.conflict) return `${base} · neu auf diesem Gerät`;
  return entry.conflict.kind === 'profileId'
    ? `${base} · gleiches Profil gibt es schon („${entry.conflict.existingName}“)`
    : `${base} · ein Profil mit diesem Namen gibt es schon`;
}

/**
 * @param {Document} doc
 * @param {object} o
 * @param {{profileId: string, displayName: string}|null} o.activeProfile
 * @param {number} o.profileCount
 * @param {(sel: {all: boolean}) => Promise<{fileName: string, bytes: number}>} o.onExport
 * @param {(file: File) => Promise<{exportedAt: string, scope: string, profiles: Array<{name: string, items: number, sessions: number, conflict: null|{kind: string, existingName: string}}>}>} o.onPrepare  wirft TransferError
 * @param {(opts: {onConflict: 'overwrite'|'new'|'abort'}) => Promise<{status: string, imported: Array<{displayName: string, mode: string, progress: number, sessions: number}>}>} o.onImport
 * @param {() => void} o.onBack
 * @returns {HTMLElement}
 */
export function renderTransferScreen(doc, o) {
  const main = h(doc, 'main', { class: 'shell', 'data-screen': 'transfer' });
  let message = null; // { kind: 'error'|'info', text }
  let pending = null; // geprüfte Datei: Zusammenfassung
  let confirming = false;
  let done = null; // Ergebnis des Imports
  let busy = false;

  const run = async (task, { focusMessage = true } = {}) => {
    if (busy) return;
    busy = true;
    render();
    try { await task(); } catch (error) {
      message = { kind: 'error', text: error instanceof Error ? error.message : String(error) };
      pending = null; confirming = false;
    }
    busy = false;
    render();
    if (focusMessage) main.querySelector('[data-role="message"]')?.focus();
  };

  const exportSection = () => h(doc, 'section', { class: 'card', 'aria-labelledby': 'h-export', 'data-section': 'export' },
    h(doc, 'h2', { id: 'h-export', text: 'Sichern' }),
    h(doc, 'p', { class: 'sub', text: 'Speichert den Lernstand als Datei – z. B. um ihn auf ein anderes Gerät zu übertragen.' }),
    h(doc, 'p', { class: 'sub', 'data-role': 'plaintext-hint', text: 'Hinweis: Die Datei enthält den Lernstand unverschlüsselt. Bitte nur an einem sicheren Ort aufbewahren.' }),
    h(doc, 'div', { class: 'stack' },
      o.activeProfile ? h(doc, 'button', {
        type: 'button', 'data-action': 'export-profile', disabled: busy,
        onClick: () => run(async () => {
          const r = await o.onExport({ all: false });
          message = { kind: 'info', text: `Gesichert: ${r.fileName}. Die Datei liegt in deinen Downloads.` };
          done = null;
        }),
      }, `Lernstand von ${o.activeProfile.displayName} sichern`) : null,
      o.profileCount > 1 ? h(doc, 'button', {
        type: 'button', class: 'button--secondary', 'data-action': 'export-all', disabled: busy,
        onClick: () => run(async () => {
          const r = await o.onExport({ all: true });
          message = { kind: 'info', text: `Gesichert: ${r.fileName}. Die Datei liegt in deinen Downloads.` };
          done = null;
        }),
      }, 'Alle Profile sichern') : null,
      o.profileCount === 0 ? h(doc, 'p', { class: 'sub', text: 'Es gibt noch kein Profil, das gesichert werden könnte.' }) : null));

  function importSection() {
    const inputId = 'import-file';
    const children = [
      h(doc, 'h2', { id: 'h-import', text: 'Wiederherstellen' }),
      h(doc, 'p', { class: 'sub', text: 'Liest eine Sicherungsdatei von Spanish 4 VJ ein. Vorher wird die Datei geprüft; bei Problemen bleibt dein Lernstand unverändert.' }),
      h(doc, 'label', { for: inputId, class: 'field-label', text: 'Sicherungsdatei (.json)' }),
      h(doc, 'input', {
        id: inputId, type: 'file', class: 'field', accept: '.json,application/json', 'data-action': 'choose-file', disabled: busy,
        onChange: (ev) => {
          const file = ev.target.files?.[0];
          if (!file) return;
          run(async () => {
            message = null; done = null; confirming = false; pending = null;
            pending = await o.onPrepare(file);
          });
        },
      }),
    ];
    if (pending) {
      const conflicts = pending.profiles.filter((p) => p.conflict).length;
      children.push(
        h(doc, 'div', { class: 'import-summary', 'data-role': 'import-summary', role: 'group', 'aria-label': 'Inhalt der Datei' },
          h(doc, 'p', { text: `Die Datei ist in Ordnung (gesichert am ${formatDate(pending.exportedAt)}). Sie enthält:` }),
          h(doc, 'ul', { class: 'import-list' }, pending.profiles.map((p) => h(doc, 'li', { 'data-role': 'import-profile', text: describeSource(p) })))),
      );
      if (conflicts === 0) {
        children.push(h(doc, 'div', { class: 'row' },
          h(doc, 'button', { type: 'button', 'data-action': 'import-go', disabled: busy, onClick: () => doImport('new') }, 'Importieren'),
          h(doc, 'button', { type: 'button', class: 'button--secondary', 'data-action': 'import-cancel', disabled: busy, onClick: cancelImport }, 'Abbrechen')));
      } else if (!confirming) {
        children.push(
          h(doc, 'p', { class: 'msg msg--info', role: 'note', 'data-role': 'conflict-hint', text: 'Mindestens ein Profil gibt es auf diesem Gerät schon. Was soll passieren?' }),
          h(doc, 'div', { class: 'stack' },
            h(doc, 'button', { type: 'button', 'data-action': 'import-new', disabled: busy, onClick: () => doImport('new') }, 'Als neues Profil importieren'),
            h(doc, 'button', { type: 'button', class: 'button--secondary', 'data-action': 'import-overwrite', disabled: busy, onClick: () => { confirming = true; render(); main.querySelector('[data-role="overwrite-confirm"]')?.focus(); } }, 'Vorhandenes Profil überschreiben'),
            h(doc, 'button', { type: 'button', class: 'button--quiet', 'data-action': 'import-cancel', disabled: busy, onClick: cancelImport }, 'Abbrechen – nichts ändern')));
      } else {
        children.push(h(doc, 'div', { class: 'profile-confirm', role: 'group', tabindex: '-1', 'data-role': 'overwrite-confirm', 'aria-label': 'Überschreiben bestätigen' },
          h(doc, 'p', { class: 'profile-confirm__text', text: 'Der jetzige Lernstand der betroffenen Profile auf diesem Gerät wird durch den Stand aus der Datei ersetzt. Das lässt sich nicht rückgängig machen.' }),
          h(doc, 'div', { class: 'row' },
            h(doc, 'button', { type: 'button', class: 'button--danger', 'data-action': 'import-overwrite-confirm', disabled: busy, onClick: () => doImport('overwrite') }, 'Ja, überschreiben'),
            h(doc, 'button', { type: 'button', class: 'button--secondary', 'data-action': 'import-overwrite-cancel', disabled: busy, onClick: () => { confirming = false; render(); } }, 'Zurück'))));
      }
    }
    return h(doc, 'section', { class: 'card', 'aria-labelledby': 'h-import', 'data-section': 'import' }, ...children);
  }

  function cancelImport() {
    pending = null; confirming = false; message = { kind: 'info', text: 'Import abgebrochen. Es wurde nichts geändert.' };
    o.onCancelPrepared?.();
    render();
    main.querySelector('[data-role="message"]')?.focus();
  }

  function doImport(onConflict) {
    return run(async () => {
      const result = await o.onImport({ onConflict });
      pending = null; confirming = false;
      if (result.status === 'aborted') {
        message = { kind: 'info', text: 'Import abgebrochen. Es wurde nichts geändert.' };
      } else {
        done = result;
        message = { kind: 'info', text: `Fertig: ${plural(result.imported.length, 'Profil', 'Profile')} wiederhergestellt.` };
      }
    });
  }

  function render() {
    main.replaceChildren(...[
      h(doc, 'button', { type: 'button', class: 'button--quiet back-link', 'data-action': 'back', onClick: o.onBack }, '← Zurück'),
      h(doc, 'h1', { tabindex: '-1', 'data-focus': 'screen', text: 'Sichern & Wiederherstellen' }),
      message ? h(doc, 'p', {
        class: `msg msg--${message.kind}`, role: message.kind === 'error' ? 'alert' : 'status', tabindex: '-1', 'data-role': 'message', text: message.text,
      }) : null,
      done ? h(doc, 'ul', { class: 'import-list', 'data-role': 'import-result' }, done.imported.map((r) => h(doc, 'li', {
        text: `${r.displayName}: ${r.mode === 'overwritten' ? 'überschrieben' : 'neu angelegt'} (${plural(r.progress, 'Karte/Frage', 'Karten/Fragen')}, ${plural(r.sessions, 'Sitzung', 'Sitzungen')})`,
      }))) : null,
      exportSection(),
      importSection(),
    ].filter(Boolean));
  }

  render();
  return main;
}

function formatDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unbekanntem Datum';
  return d.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
}
