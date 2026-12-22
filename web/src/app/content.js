/**
 * Zugriff auf die Lerninhalte (Lektionen). Die App kennt nur dieses Modul, nie den Speicherort.
 *
 * Produktion: Inhalte liegen verschlüsselt im Paket und sind nur nach der Freischaltung lesbar
 * (`unlock/unlock.js`, Konzept E4: entschlüsselt nur im RAM). `readContainer()` ist noch nicht
 * implementiert; bis dahin meldet `loadContent()` ehrlich „gesperrt“ bzw. „nicht verfügbar“ und die
 * Übungen bleiben deaktiviert – es werden keine Inhalte erfunden.
 *
 * Entwicklung: `?content=demo` (nur `npm run dev`) lädt SYNTHETISCHE Lektionen aus `dev/demo-content.js`.
 */
import { NotImplementedError } from '../core/errors.js';
import { getUnlockStatus } from '../unlock/unlock.js';

/**
 * @typedef {object} ContentResult
 * @property {'ready'|'locked'|'unavailable'} state
 * @property {unknown[]} lessons
 * @property {boolean} [demo]   synthetische Dev-Inhalte
 */

/**
 * Platzhalter, bis Container-Layout und `unlock.readContainer()` stehen (siehe README „Offene Fragen“).
 * @returns {Promise<unknown[]>}
 */
export async function readLessons() {
  throw new NotImplementedError('content.readLessons (wartet auf unlock.readContainer und das Container-Layout)');
}

/**
 * @param {{getStatus?: () => Promise<{unlocked: boolean}>, readLessons?: () => Promise<unknown[]>}} [source]
 * @returns {Promise<ContentResult>}
 */
export async function loadContent(source = {}) {
  const getStatus = source.getStatus ?? getUnlockStatus;
  const read = source.readLessons ?? readLessons;
  const status = await getStatus();
  if (!status?.unlocked) return { state: 'locked', lessons: [] };
  try {
    const lessons = await read();
    return { state: 'ready', lessons: Array.isArray(lessons) ? lessons : [] };
  } catch (error) {
    if (!(error instanceof NotImplementedError)) console.warn('Inhalte konnten nicht gelesen werden:', error);
    return { state: 'unavailable', lessons: [] };
  }
}
