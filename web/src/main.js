import './styles/app.css';
import { renderAppShell } from './ui/app-shell.js';
import { registerServiceWorker } from './sw/register.js';
import { showUpdateBanner } from './ui/update-banner.js';

const root = document.getElementById('app');

renderAppShell(root).catch((error) => {
  console.error(error);
  root.textContent = 'Fehler beim Start der App.';
});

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
