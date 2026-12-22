/**
 * App-Shell: verbindet Profilauswahl, Fortschrittsspeicher und Übungen.
 *
 *   Start → (kein aktives Profil) Profilauswahl ─ wählen/anlegen ─┐
 *        → (aktives Profil)      Startseite: Lernstand + Übungen ◄┘
 *                                   │ Übung starten (Multiple Choice / Karteikarten)
 *                                   ▼
 *                       Übung (Ergebnisse → recordResult → Speicher DIESES Profils) → zurück zur Startseite
 *
 * Alle Abhängigkeiten sind austauschbar (`deps`), damit Tests/Dev-Modi eigene Inhalte, Zufall und
 * Sitzungsgröße einsetzen können. Standard: echter Fortschrittsspeicher (IndexedDB) und die echte
 * Inhaltsquelle (`app/content.js`, bis zur Freischaltung „gesperrt“).
 */
import '../styles/shell.css';
import { APP_BUILD_ID } from '../core/config.js';
import { TransferError } from '../core/errors.js';
import { loadContent } from '../app/content.js';
import { EXERCISES, SESSION_SIZE, loadProfileOverview, prepareExercise } from '../app/learning.js';
import { mountFcExercise } from '../exercises/fc-view.js';
import { mountMcExercise } from '../exercises/mc-view.js';
import { openProgressStore } from '../storage/progress-store.js';
import { DEFAULT_SETTINGS } from '../storage/schema.js';
import { createSpeaker } from '../speech/speech.js';
import { applyImport, createExport, parseBundleText, planImport, readImportFile } from '../transfer/transfer.js';
import { downloadPackage, getUnlockStatus, unlockPackage } from '../unlock/unlock.js';
import { PROFILE_COLORS, h } from './dom.js';
import { renderHomeScreen } from './home-view.js';
import { renderProfileScreen } from './profile-view.js';
import { renderSpeechSettings } from './settings-view.js';
import { renderTransferScreen } from './transfer-view.js';

const MOUNT = Object.freeze({ 'multiple-choice': mountMcExercise, flashcards: mountFcExercise });

/** Lädt Text als Datei herunter (Blob-URL, kein Netzwerkzugriff). */
export function downloadTextFile(doc, { fileName, text }) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = doc.createElement('a');
  a.href = url;
  a.download = fileName;
  a.hidden = true;
  doc.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

const EMPTY_OVERVIEW = Object.freeze({
  answered: 0, accuracy: null, itemsPracticed: 0, learned: 0, dueCount: 0, correctTotal: 0, wrongTotal: 0, sessionsCount: 0, exercises: {},
});

/**
 * @param {HTMLElement} root
 * @param {object} [deps]
 * @param {Awaited<ReturnType<typeof openProgressStore>>} [deps.store]
 * @param {() => Promise<import('../app/content.js').ContentResult>} [deps.loadContent]
 * @param {() => Promise<{unlocked: boolean, state: string}>} [deps.getUnlockStatus]
 * @param {(options: object) => Promise<{state: string}>} [deps.downloadPackage]  Standard: unlock.downloadPackage
 * @param {(passphrase: string) => Promise<unknown>} [deps.unlockPackage]         Standard: unlock.unlockPackage
 * @param {number} [deps.sessionSize]
 * @param {() => number} [deps.rng]
 * @param {() => number} [deps.now]
 * @param {import('../speech/speech.js').Speaker} [deps.speaker]  Sprachausgabe (Tests: Fake); Standard: Browser-`speechSynthesis`
 * @param {(doc: Document, file: {fileName: string, text: string}) => void} [deps.download]  Datei-Download (Tests/E2E ersetzbar)
 */
export async function renderAppShell(root, deps = {}) {
  const doc = root.ownerDocument;
  // Die Shell steuert Ansagen selbst über Fokus auf die Überschrift (kein Vorlesen des ganzen #app).
  root.setAttribute('aria-live', 'off');

  let store;
  try {
    store = deps.store ?? await openProgressStore();
  } catch (error) {
    console.error(error);
    root.replaceChildren(h(doc, 'main', { class: 'shell', 'data-screen': 'fatal' },
      h(doc, 'h1', { tabindex: '-1', text: 'Spanish 4 VJ' }),
      h(doc, 'p', { class: 'msg msg--error', role: 'alert', text: 'Der Lernstand kann auf diesem Gerät nicht gespeichert werden (lokaler Speicher nicht verfügbar). Bitte die App nicht im privaten Modus öffnen.' })));
    return null;
  }

  let unlock = await (deps.getUnlockStatus ?? getUnlockStatus)();
  let content = await (deps.loadContent ?? loadContent)();
  const sessionSize = deps.sessionSize ?? SESSION_SIZE;
  // Sprachausgabe: ohne Browser-Unterstützung ist das ein „stummer“ Sprecher (supported=false), nie ein Fehler.
  const speaker = deps.speaker ?? createSpeaker();
  let token = 0; // verwirft veraltete asynchrone Darstellungen (schnelles Hin- und Herwechseln)

  function show(element) {
    root.replaceChildren(element);
    element.querySelector('[data-focus="screen"]')?.focus({ preventScroll: false });
    window.scrollTo?.(0, 0);
  }

  /** Freischaltstatus und Inhalte neu lesen (nach Laden/Freischalten). */
  async function refreshContent() {
    unlock = await (deps.getUnlockStatus ?? getUnlockStatus)();
    content = await (deps.loadContent ?? loadContent)();
  }

  /** Paket laden bzw. fehlende/beschädigte Container nachladen (braucht Internet). Fehler zeigt content-view.js. */
  async function onDownload({ onProgress } = {}) {
    const result = await (deps.downloadPackage ?? downloadPackage)({ onProgress });
    await refreshContent();
    await showHome({
      notice: result?.state === 'active'
        ? 'Inhalte geprüft und fehlende Teile nachgeladen.'
        : unlock.unlocked && !unlock.updateAvailable ? 'Inhalte sind aktuell.' : 'Inhalte geladen. Bitte jetzt freischalten.',
    });
  }

  /** Freischalten mit der Freischalt-Passphrase. Die Passphrase wird nur weitergereicht, nie gespeichert. */
  async function onUnlock(passphrase) {
    await (deps.unlockPackage ?? unlockPackage)(passphrase);
    await refreshContent();
    await showHome({
      notice: content.state === 'ready' ? 'Inhalte freigeschaltet – die Übungen sind bereit.' : 'Freigeschaltet, aber die Inhalte sind nicht lesbar.',
    });
  }

  /** Einstellungen des Profils; bei Lesefehler Standardwerte (die Übungen laufen dann ohne Sprachausgabe weiter). */
  async function settingsOf(profileId) {
    try {
      return await store.progress(profileId).getSettings();
    } catch (error) {
      console.error('Einstellungen nicht lesbar:', error);
      return { ...DEFAULT_SETTINGS };
    }
  }

  async function overviewOf(profileId, withLessons) {
    try {
      return await loadProfileOverview(store.progress(profileId), { lessons: withLessons ? content.lessons : undefined, at: deps.now?.() });
    } catch (error) {
      console.error('Lernstand nicht lesbar:', error);
      return null;
    }
  }

  async function showProfiles() {
    const mine = ++token;
    const profiles = await store.listProfiles();
    const activeId = await store.getActiveProfileId();
    const entries = [];
    for (const profile of profiles) entries.push({ profile, overview: await overviewOf(profile.profileId, false) });
    if (mine !== token) return;
    const activeExists = profiles.some((p) => p.profileId === activeId);
    show(renderProfileScreen(doc, {
      entries,
      activeId: activeExists ? activeId : null,
      canCancel: activeExists,
      onSelect: async (profileId) => { await store.switchProfile(profileId); await showHome(); },
      onCreate: async ({ displayName, color }) => {
        const created = await store.createProfile({ displayName, color: PROFILE_COLORS.some((c) => c.id === color) ? color : undefined });
        await store.switchProfile(created.profileId);
        await showHome();
      },
      onDelete: async (profileId) => { await store.deleteProfile(profileId); await showProfiles(); },
      onCancel: () => { showHome(); },
      onOpenTransfer: () => { showTransfer({ from: 'profiles' }); },
    }));
  }

  /** Sichern & Wiederherstellen. `prepared` = geprüfte, noch nicht importierte Datei (nur im Speicher). */
  async function showTransfer({ from }) {
    const mine = ++token;
    const profiles = await store.listProfiles();
    const activeId = await store.getActiveProfileId();
    const activeProfile = profiles.find((p) => p.profileId === activeId) ?? null;
    if (mine !== token) return;
    let prepared = null;
    show(renderTransferScreen(doc, {
      activeProfile,
      profileCount: profiles.length,
      onBack: () => { (from === 'home' && activeProfile ? showHome() : showProfiles()); },
      onExport: async ({ all }) => {
        const result = await createExport(store, all ? { all: true } : { profileId: activeProfile?.profileId }, { now: deps.now });
        (deps.download ?? downloadTextFile)(doc, { fileName: result.fileName, text: result.text });
        return { fileName: result.fileName, bytes: result.bytes };
      },
      onPrepare: async (file) => {
        prepared = null;
        const bundle = await parseBundleText(await readImportFile(file));
        const plan = await planImport(store, bundle);
        prepared = bundle;
        return {
          exportedAt: bundle.exportedAt,
          scope: bundle.scope,
          profiles: plan.map(({ source, conflict }) => ({
            name: source.displayName,
            items: source.progress.length,
            sessions: source.sessions.length,
            conflict: conflict ? { kind: conflict.kind, existingName: conflict.existing.displayName } : null,
          })),
        };
      },
      onCancelPrepared: () => { prepared = null; },
      onImport: async ({ onConflict }) => {
        if (!prepared) throw new TransferError('fehlgeschlagen', 'Es ist keine geprüfte Datei ausgewählt. Bitte die Datei erneut wählen.');
        const result = await applyImport(store, prepared, { onConflict });
        prepared = null;
        return result;
      },
    }));
  }

  async function showHome({ notice } = {}) {
    const mine = ++token;
    const activeId = await store.getActiveProfileId();
    const profile = activeId ? await store.getProfile(activeId) : null;
    if (!profile) { await showProfiles(); return; }
    const overview = (await overviewOf(profile.profileId, true)) ?? EMPTY_OVERVIEW;
    const settings = await settingsOf(profile.profileId);
    if (mine !== token) return;
    speaker.cancel();
    show(renderHomeScreen(doc, {
      profile, overview, content, unlock, buildId: APP_BUILD_ID, notice, installHint: !isStandalone(),
      settingsSection: renderSpeechSettings(doc, {
        speaker,
        enabled: settings.speechEnabled,
        // Gespeichert wird im Profil, das diese Startseite zeigt (nicht im „gerade aktiven“ nach einem Wechsel).
        onToggle: async (enabled) => { await store.progress(profile.profileId).saveSettings({ speechEnabled: enabled }); },
      }),
      onStart: (type) => { startExercise(type); },
      onSwitchProfile: () => { showProfiles(); },
      onOpenTransfer: () => { showTransfer({ from: 'home' }); },
      onDownload,
      onUnlock,
    }));
  }

  async function startExercise(type) {
    const mine = ++token;
    // Das Handle wird JETZT an das aktive Profil gebunden: Alle Antworten dieser Sitzung gehen in dieses Profil.
    const profileId = await store.getActiveProfileId();
    if (!profileId) { await showProfiles(); return; }
    let prepared;
    try {
      prepared = await prepareExercise({
        type, profile: store.progress(profileId), lessons: content.lessons, count: sessionSize, rng: deps.rng, now: deps.now,
      });
    } catch (error) {
      console.error(error);
      await showHome({ notice: 'Die Übung konnte nicht gestartet werden.' });
      return;
    }
    if (mine !== token) return;
    if (prepared.poolSize === 0) { await showHome({ notice: 'Für diese Übung gibt es noch keine Inhalte.' }); return; }
    // Sprachausgabe nur, wenn im Profil eingeschaltet und im Browser vorhanden.
    const speech = speaker.supported && (await settingsOf(profileId)).speechEnabled ? speaker : undefined;
    if (mine !== token) return;

    root.replaceChildren();
    const handle = MOUNT[type](root, {
      title: EXERCISES[type].label,
      speech,
      createSession: prepared.createSession,
      onExit: async ({ result }) => {
        try { await handle.session.settled?.(); } catch { /* Fehler stehen in result.saveErrors */ }
        handle.destroy();
        const notices = [];
        if (result.saveErrors?.length) notices.push('Nicht alle Ergebnisse konnten gespeichert werden.');
        if (prepared.problems.length) notices.push(`${prepared.problems.length} ungültige Einträge wurden übersprungen.`);
        await showHome({ notice: notices.join(' ') || undefined });
      },
    });
  }

  await showHome();
  return Object.freeze({ store, showHome, showProfiles, startExercise });
}
