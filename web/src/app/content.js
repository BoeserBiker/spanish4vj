/**
 * Zugriff auf die Lerninhalte (Lektionen). Die App kennt nur dieses Modul, nie den Speicherort.
 *
 * Produktion: Inhalte liegen verschlüsselt im Paket (Container-Layout: `crypto/content-package.js`,
 * EIN Container = EINE Lektion) und werden nach der Freischaltung über `unlock.readContainer()`
 * entschlüsselt – nur im RAM (Konzept E4). Jeder Container wird einzeln gelesen: Ein fehlender oder
 * beschädigter Container sperrt nicht alle anderen Lektionen, sondern wird als „fehlt“/„fehlerhaft“ gemeldet.
 *
 * Entwicklung: `?content=demo` (nur `npm run dev`) lädt SYNTHETISCHE Lektionen aus `dev/demo-content.js`.
 */
import { ContentError } from '../core/errors.js';
import { getUnlockStatus, listContainers, readContainer } from '../unlock/unlock.js';

/**
 * Zustand eines Inhaltscontainers für die Anzeige.
 * @typedef {object} ContainerInfo
 * @property {string} id                 z. B. 'c01'
 * @property {'geladen'|'fehlt'|'fehlerhaft'} state
 * @property {string|null} title         Lektionstitel (nur wenn geladen)
 * @property {string|null} [code]        ContentError-Code bei fehlt/fehlerhaft
 */

/**
 * @typedef {object} ContentResult
 * @property {'ready'|'locked'|'unavailable'} state
 * @property {unknown[]} lessons
 * @property {ContainerInfo[]} [containers]
 * @property {string|null} [reason]      bei 'locked'/'unavailable': Grund (z. B. 'first-run', 'device-key-missing', ContentError-Code)
 * @property {boolean} [demo]            synthetische Dev-Inhalte
 */

/** Container-Code → Anzeige-Zustand. */
export function containerState(code) {
  return code === 'fehlt' ? 'fehlt' : 'fehlerhaft';
}

/**
 * Liest alle Lektionen des aktiven Pakets (je Container einzeln).
 * @param {{listContainers?: () => Promise<string[]>, readContainer?: (id: string) => Promise<{lesson: object}>}} [source]
 * @returns {Promise<{lessons: object[], containers: ContainerInfo[]}>}
 */
export async function readLessons(source = {}) {
  const list = source.listContainers ?? listContainers;
  const read = source.readContainer ?? readContainer;
  const ids = await list();
  const lessons = [];
  const containers = [];
  for (const id of ids) {
    try {
      const { lesson } = await read(id);
      lessons.push(lesson);
      containers.push({ id, state: 'geladen', title: typeof lesson?.titel === 'string' ? lesson.titel : null, code: null });
    } catch (error) {
      if (!(error instanceof ContentError)) console.warn('Inhaltscontainer nicht lesbar:', id, error?.name);
      containers.push({ id, state: containerState(error?.code), title: null, code: error?.code ?? 'unbekannt' });
    }
  }
  return { lessons, containers };
}

/**
 * @param {{getStatus?: () => Promise<{unlocked: boolean, reason?: string|null}>,
 *          readLessons?: () => Promise<unknown[]|{lessons: unknown[], containers: ContainerInfo[]}>}} [source]
 * @returns {Promise<ContentResult>}
 */
export async function loadContent(source = {}) {
  const getStatus = source.getStatus ?? getUnlockStatus;
  const read = source.readLessons ?? readLessons;
  const status = await getStatus();
  if (!status?.unlocked) return { state: 'locked', lessons: [], containers: [], reason: status?.reason ?? null };
  try {
    const result = await read();
    const lessons = Array.isArray(result) ? result : Array.isArray(result?.lessons) ? result.lessons : [];
    const containers = Array.isArray(result?.containers) ? result.containers : [];
    return { state: lessons.length ? 'ready' : 'unavailable', lessons, containers, reason: lessons.length ? null : 'keine-lesbaren-inhalte' };
  } catch (error) {
    if (!(error instanceof ContentError)) console.warn('Inhalte konnten nicht gelesen werden:', error?.name);
    return { state: 'unavailable', lessons: [], containers: [], reason: error?.code ?? 'unbekannt' };
  }
}
