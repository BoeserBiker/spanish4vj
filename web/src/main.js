import './styles/app.css';
import { renderAppShell } from './ui/app-shell.js';
import { registerServiceWorker } from './sw/register.js';
import { showUpdateBanner } from './ui/update-banner.js';

const root = document.getElementById('app');

// Nur Entwicklung: Multiple-Choice-Demo mit synthetischen Fragen (/?demo=mc). Im Produktions-Build
// ist `import.meta.env.DEV` false, der Zweig samt Demo-Modul wird entfernt.
if (import.meta.env.DEV && new URLSearchParams(location.search).get('demo') === 'mc') {
  import('./exercises/mc-demo.js').then(({ mountMcDemo }) => {
    const seed = new URLSearchParams(location.search).get('seed');
    window.__mcDemo = mountMcDemo(root, { seed: seed === null ? undefined : Number(seed) });
  });
} else if (import.meta.env.DEV && new URLSearchParams(location.search).get('demo') === 'fc') {
  // Nur Entwicklung: Karteikarten-Demo mit synthetischen Karten (/?demo=fc, optional &seed=1&gap=1&maxRepeats=3).
  import('./exercises/fc-demo.js').then(({ mountFcDemo }) => {
    const params = new URLSearchParams(location.search);
    const num = (key) => (params.get(key) === null ? undefined : Number(params.get(key)));
    window.__fcDemo = mountFcDemo(root, { seed: num('seed'), gap: num('gap'), maxRepeats: num('maxRepeats') });
  });
} else {
  renderAppShell(root).catch((error) => {
    console.error(error);
    root.textContent = 'Fehler beim Start der App.';
  });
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
