import './styles/app.css';
import { renderAppShell } from './ui/app-shell.js';
import { registerServiceWorker } from './sw/register.js';
import { showUpdateBanner } from './ui/update-banner.js';

const root = document.getElementById('app');
const params = new URLSearchParams(location.search);

/** Startet die App-Shell (Profilauswahl → Lernstand → Übungen). */
function startApp(deps = {}) {
  renderAppShell(root, deps).catch((error) => {
    console.error(error);
    root.textContent = 'Fehler beim Start der App.';
  });
}

// Nur Entwicklung (`import.meta.env.DEV`; im Produktions-Build entfallen diese Zweige samt Modulen):
//  - /?demo=mc bzw. /?demo=fc   einzelne Übung mit synthetischen Inhalten, ohne Profil
//  - /?content=demo             komplette App mit synthetischen Lektionen (optional &seed=1&count=3)
if (import.meta.env.DEV && ['mc', 'fc'].includes(params.get('demo'))) {
  import('./dev/dev-demos.js').then(({ mountDevDemo }) => mountDevDemo(root, params));
} else if (import.meta.env.DEV && params.get('content') === 'demo') {
  Promise.all([import('./dev/demo-content.js'), import('./exercises/mc-logic.js')]).then(([{ loadDemoContent }, { seededRng }]) => {
    const num = (key) => (params.get(key) === null ? undefined : Number(params.get(key)));
    const seed = num('seed');
    startApp({ loadContent: loadDemoContent, sessionSize: num('count'), rng: seed === undefined ? undefined : seededRng(seed) });
  });
} else {
  startApp();
}

// Service Worker nur im Produktions-Build (dist/sw.js entsteht erst beim `vite build`).
// BASE_URL = S4VJ_BASE, z. B. '/spanish4vj/' auf GitHub Pages → Skript und Scope unter dem Unterpfad.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const sw = await registerServiceWorker({
        baseUrl: import.meta.env.BASE_URL,
        container: navigator.serviceWorker,
        onUpdateReady: (update) => showUpdateBanner(document, { onApply: update.apply }),
      });
      // Bei Rückkehr in die App (z. B. Home-Bildschirm) nach neuer Version fragen – offline still.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') sw?.checkForUpdate();
      });
    } catch (error) {
      console.warn('Service Worker nicht registriert:', error);
    }
  });
}
