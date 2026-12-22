/**
 * Registrierung des Service Workers und Erkennung neuer App-Versionen.
 *
 * Ablauf bei einem Update:
 *  1. Browser findet eine geänderte sw.js (beim Start oder über checkForUpdate()).
 *  2. Neue Version installiert sich (Precache) und WARTET, solange die alte Seite läuft.
 *  3. onUpdateReady({ apply }) → die App zeigt einen Hinweis.
 *  4. Nutzer bestätigt → apply() schickt SKIP_WAITING → controllerchange → Seite lädt neu.
 * Ohne Bestätigung bleibt die alte Version aktiv; beim nächsten vollständigen Schließen aller
 * App-Fenster übernimmt der Browser die neue Version von selbst.
 */

/**
 * @typedef {{ apply: () => void, worker: ServiceWorker }} UpdateHandle
 * @param {object} o
 * @param {string} o.baseUrl  Vite BASE_URL, z. B. '/spanish4vj/' – bestimmt Skript-URL und Scope
 * @param {ServiceWorkerContainer|undefined} o.container  navigator.serviceWorker
 * @param {(u: UpdateHandle) => void} o.onUpdateReady
 * @param {() => void} [o.reload]
 * @returns {Promise<null | { registration: ServiceWorkerRegistration, checkForUpdate: () => Promise<void> }>}
 */
export async function registerServiceWorker({ baseUrl, container, onUpdateReady, reload = () => window.location.reload() }) {
  if (!container) return null;

  const registration = await container.register(`${baseUrl}sw.js`, {
    scope: baseUrl,
    updateViaCache: 'none', // sw.js nie aus dem HTTP-Cache (Pages: max-age=600)
  });

  let userAccepted = false;
  let reloaded = false;
  container.addEventListener('controllerchange', () => {
    if (!userAccepted || reloaded) return;
    reloaded = true;
    reload();
  });

  const announce = (worker) => {
    onUpdateReady({
      worker,
      apply: () => {
        userAccepted = true;
        worker.postMessage({ type: 'SKIP_WAITING' });
      },
    });
  };

  // Nur ein Update, wenn schon eine Version die Seite steuert (sonst: Erstinstallation).
  if (registration.waiting && container.controller) announce(registration.waiting);

  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    if (!worker) return;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && container.controller) announce(worker);
    });
  });

  return {
    registration,
    async checkForUpdate() {
      try {
        await registration.update();
      } catch {
        // offline oder Server nicht erreichbar: kein Update-Check, App läuft weiter
      }
    },
  };
}
