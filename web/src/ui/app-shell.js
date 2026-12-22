/**
 * Minimale App-Shell: zeigt den Startzustand (Freischaltung → Profilauswahl).
 * Die echten Screens (SCR-01 … SCR-08, siehe design/wireframes/) folgen in eigenen Tasks.
 */
import { getUnlockStatus } from '../unlock/unlock.js';
import { listProfiles } from '../profiles/profiles.js';
import { APP_BUILD_ID } from '../core/config.js';

function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

/** @param {HTMLElement} root */
export async function renderAppShell(root) {
  const status = await getUnlockStatus();
  const profiles = await listProfiles();
  const installHint = isStandalone()
    ? ''
    : '<div class="banner" role="note">Tipp: Für dauerhaften Offline-Betrieb die App zum Home-Bildschirm hinzufügen.</div>';

  root.innerHTML = `
    <main class="shell">
      <h1>Spanish 4 VJ</h1>
      <p class="sub">Grundgerüst – noch ohne Inhalte.</p>
      ${installHint}
      <section class="card" aria-labelledby="h-unlock">
        <h2 id="h-unlock">Freischaltung</h2>
        <p>Status: <strong>${status.unlocked ? 'freigeschaltet' : 'nicht freigeschaltet'}</strong></p>
        <button type="button" disabled>Freischalten (folgt)</button>
      </section>
      <section class="card" aria-labelledby="h-profiles">
        <h2 id="h-profiles">Profilauswahl</h2>
        <p>${profiles.length ? `${profiles.length} Profil(e)` : 'Noch keine Profile angelegt.'}</p>
      </section>
      <p class="status">Build: ${APP_BUILD_ID} · Paket: ${status.state}</p>
    </main>`;
}
