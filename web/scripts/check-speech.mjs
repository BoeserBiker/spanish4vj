#!/usr/bin/env node
/**
 * Ende-zu-Ende-Check der Sprachausgabe in echtem (headless) Chrome per CDP (390×844, Touch, echte IndexedDB,
 * echte Reloads). Inhalte: SYNTHETISCHE Demo-Lektionen (`/?content=demo`).
 *
 * `speechSynthesis` wird vor dem Laden der Seite durch ein protokollierendes Fake ersetzt (Chrome headless hat
 * keine Stimmen); zusätzlich läuft ein Durchgang mit der ECHTEN Browser-API (darf nicht werfen) und einer
 * Umgebung OHNE Sprachausgabe (Feature-Detection, Fallback).
 *
 * Szenarien: Standard aus/ohne Buttons → Einschalten (je Profil, übersteht Reload, anderes Profil unberührt) →
 * MC: Frage+Antworten vorlesen, Antwort vorlesen, Ausgabe stoppt beim Weiter, Kernablauf unverändert →
 * Karteikarten: Vorder-/Rückseite vorlesen, Leertaste auf dem Button dreht NICHT um → Ausschalten →
 * nur englische Stimmen / ohne API / speak wirft / echte API: keine Fehler, Übungen laufen durch.
 *
 * Aufruf (in web/):  node scripts/check-speech.mjs [--shots <ordner>]   (CHROME_PATH überschreibt den Chrome-Pfad)
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const cdpPort = 10900 + Math.floor(Math.random() * 500);
const shotsDir = process.argv.includes('--shots') ? path.resolve(process.argv[process.argv.indexOf('--shots') + 1]) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}${detail !== '' ? `  – ${detail}` : ''}`);
}

const vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
await vite.listen();
const origin = vite.resolvedUrls.local[0].replace(/\/$/, '');

const profileDir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-speech-'));
const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

/** Fake-Quellen, die vor jedem Seitenstart ausgeführt werden. */
const FAKE = (voices, { throwOnSpeak = false } = {}) => `(() => {
  const sp = window.__sp = { log: [], utterances: [], cancels: 0, current: null, voices: ${JSON.stringify(voices)}, listeners: {} };
  const synth = {
    getVoices: () => sp.voices,
    speak(u) { if (${throwOnSpeak}) throw new Error('not-allowed'); sp.log.push(u.text); sp.utterances.push({ text: u.text, lang: u.lang, voice: u.voice?.name || null }); sp.current = u; },
    cancel() { sp.cancels += 1; sp.current = null; },
    addEventListener(type, fn) { sp.listeners[type] = fn; },
  };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(text) { this.text = text; };
})()`;
const SPANISH = [{ name: 'Lucia', lang: 'es-ES', localService: true }, { name: 'Sam', lang: 'en-US', localService: true }];
const ENGLISH_ONLY = [{ name: 'Sam', lang: 'en-US', localService: true }];
const NONE = `(() => {
  Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true });
  window.SpeechSynthesisUtterance = undefined;
})()`;

let ws;
try {
  let targets;
  for (let i = 0; i < 50 && !targets; i += 1) {
    try { targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json(); } catch { await sleep(200); }
  }
  const page = targets.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') pageErrors.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    id += 1; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'JS-Fehler');
    return r.result?.result?.value;
  };
  const waitFor = async (expression, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await evaluate(expression)) return true; } catch { /* Seite lädt */ }
      await sleep(60);
    }
    return false;
  };
  const shot = async (name) => {
    if (!shotsDir) return;
    await sleep(350);
    await mkdir(shotsDir, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(shotsDir, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };

  // ---------- Eingabe ----------
  const rectOf = (selector) => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  })()`);
  async function tap(selector) {
    const r = await rectOf(selector);
    if (!r) throw new Error(`Element fehlt: ${selector}`);
    await sleep(40);
    const r2 = await rectOf(selector);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r2.x, y: r2.y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(90);
  }
  async function typeInto(selector, text) {
    await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select?.(); })()`);
    await send('Input.insertText', { text });
    await sleep(40);
  }
  const KEYS = {
    Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
    Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  };
  async function press(name) {
    const k = KEYS[name];
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
    await sleep(100);
  }
  let injected = null;
  /** Setzt die Umgebung (Fake-Quelle) für ALLE folgenden Seitenstarts. */
  async function setEnv(source) {
    if (injected) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected });
    injected = source ? (await send('Page.addScriptToEvaluateOnNewDocument', { source })).result.identifier : null;
  }
  const navigate = async (url) => { await send('Page.navigate', { url }); await sleep(250); };
  const waitScreen = (name, ms) => waitFor(`document.querySelector('[data-screen]')?.dataset.screen === ${JSON.stringify(name)}`, ms);
  const sp = () => evaluate('window.__sp ? ({ log: [...window.__sp.log], cancels: window.__sp.cancels, utterances: [...window.__sp.utterances] }) : null');
  const endSpeech = () => evaluate('(() => { const u = window.__sp.current; if (u) { u.onend?.(); } return !!u; })()');
  const speakButtons = () => evaluate(`[...document.querySelectorAll('[data-speak-key]:not([hidden])')].map((b) => ({ action: b.dataset.action, label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), h: Math.round(b.getBoundingClientRect().height), w: Math.round(b.getBoundingClientRect().width) }))`);
  const settingsState = () => evaluate(`(() => {
    const c = document.querySelector('#speech-toggle');
    return { present: !!c, checked: c?.checked, disabled: c?.disabled, hint: document.querySelector('[data-role="speech-hint"]')?.textContent || null,
      test: !!document.querySelector('[data-action="speech-test"]'), error: document.querySelector('[data-role="speech-error"]:not([hidden])')?.textContent || null };
  })()`);
  const mcState = () => evaluate(`(() => ({
    phase: document.querySelector('.mc')?.dataset.phase,
    question: document.querySelector('.mc-question')?.textContent || null,
    options: [...document.querySelectorAll('.mc-opt__text')].map((e) => e.textContent),
    summary: document.querySelector('[data-result="summary"]')?.textContent || null,
  }))()`);
  const fcState = () => evaluate(`(() => { const card = document.querySelector('.fc-card');
    return { phase: document.querySelector('.fc')?.dataset.phase, side: card?.dataset.side || null, text: card?.querySelector('.fc-card__text')?.textContent || null, summary: document.querySelector('[data-result="summary"]')?.textContent || null }; })()`);
  const startExercise = async (type) => {
    await tap(`[data-action="start"][data-type="${type}"]`);
    await waitFor(type === 'flashcards' ? '!!document.querySelector(".fc-card")' : '!!document.querySelector(".mc-opt")');
  };
  /** Komplette MC-Sitzung beantworten (immer richtig). */
  async function playMc() {
    let n = 0;
    for (let guard = 0; guard < 20; guard += 1) {
      const s = await mcState();
      if (s.phase === 'done') break;
      const idx = s.options.findIndex((t) => t.startsWith('Richtig'));
      await tap(`.mc-opt[data-index="${idx}"]`);
      await tap('[data-action="check"]');
      n += 1;
      await tap('[data-action="next"]');
    }
    return n;
  }
  async function playFc() {
    let n = 0;
    for (let guard = 0; guard < 20; guard += 1) {
      const s = await fcState();
      if (s.phase === 'done') break;
      await tap('.fc-card');
      await tap('[data-action="known"]');
      n += 1;
    }
    return n;
  }
  const finishExercise = async () => { await tap('[data-action="done"]'); await waitScreen('home'); await sleep(150); };
  /** Übung ohne Antwort per „×“ verlassen (führt direkt zur Startseite). */
  const closeExercise = async () => { await tap('[data-action="close"]'); await waitScreen('home'); await sleep(150); };
  /** Gespeicherte Einstellungen direkt aus IndexedDB (unabhängig von der UI). */
  const storedSettings = () => evaluate(`(async () => {
    const { openProgressStore } = await import('/src/storage/progress-store.js');
    const store = await openProgressStore();
    const out = {};
    for (const p of await store.listProfiles()) out[p.displayName] = (await store.progress(p.profileId).getSettings()).speechEnabled;
    const sum = {};
    for (const p of await store.listProfiles()) sum[p.displayName] = (await store.progress(p.profileId).getSummary()).correctTotal;
    await store.close();
    return { out, sum };
  })()`);

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  // ================= 1. Standard: aus, keine Buttons =================
  await setEnv(FAKE(SPANISH));
  await navigate(`${origin}/?content=demo&seed=1&count=3`);
  await waitScreen('profiles');
  await typeInto('#new-profile-name', 'Anna');
  await tap('[data-action="create-profile"]');
  await waitScreen('home');
  let st = await settingsState();
  check('Startseite hat den Bereich „Einstellungen“ mit Schalter, standardmäßig AUS, bedienbar, ohne Testbutton', st.present && st.checked === false && st.disabled === false && !st.test && /Vorlesen-Button/.test(st.hint || ''), JSON.stringify(st));
  await startExercise('multiple-choice');
  check('Ausgeschaltet: Multiple Choice ohne Vorlesen-Buttons (Verhalten wie vorher)', (await speakButtons()).length === 0);
  await closeExercise();

  // ================= 2. Einschalten, je Profil, Reload =================
  await tap('#speech-toggle');
  await waitFor('!!document.querySelector("[data-action=\\"speech-test\\"]")');
  st = await settingsState();
  check('Einschalten: Schalter an, „Stimme testen“ erscheint', st.checked === true && st.test, JSON.stringify(st));
  await shot('01-einstellungen-an');
  await tap('[data-action="speech-test"]');
  let s1 = await sp();
  check('„Stimme testen“ ruft speechSynthesis.speak mit spanischer Sprache und spanischer Stimme auf', s1.utterances.length === 1 && s1.utterances[0].lang === 'es-ES' && s1.utterances[0].voice === 'Lucia' && /Hallo/.test(s1.utterances[0].text), JSON.stringify(s1.utterances));
  check('Test-Button zeigt „spricht gerade“ (aria-pressed)', (await speakButtons())[0]?.pressed === 'true');
  await endSpeech();
  check('Nach Ende der Ausgabe wieder aria-pressed=false', (await speakButtons())[0]?.pressed === 'false');
  let db = await storedSettings();
  check('Einstellung ist in IndexedDB im Profil Anna gespeichert', db.out.Anna === true, JSON.stringify(db.out));

  await navigate(`${origin}/?content=demo&seed=1&count=3`);
  await waitScreen('home');
  st = await settingsState();
  check('Nach Reload: Schalter weiterhin an (aus dem Profil gelesen)', st.checked === true && st.test, JSON.stringify(st));

  // zweites Profil: eigene Einstellung
  await tap('[data-action="switch-profile"]');
  await waitScreen('profiles');
  await typeInto('#new-profile-name', 'Ben');
  await tap('[data-action="create-profile"]');
  await waitScreen('home');
  st = await settingsState();
  check('Zweites Profil „Ben“: Schalter AUS (Einstellung gilt je Profil)', st.checked === false && !st.test, JSON.stringify(st));
  await startExercise('flashcards');
  check('Ben (aus): keine Vorlesen-Buttons in den Karteikarten', (await speakButtons()).length === 0);
  await closeExercise();
  db = await storedSettings();
  check('IndexedDB: Anna an, Ben aus', db.out.Anna === true && db.out.Ben === false, JSON.stringify(db.out));
  await tap('[data-action="switch-profile"]');
  await waitScreen('profiles');
  await tap('[data-action="select-profile"][data-profile-id]:not([aria-current="true"])');
  await waitScreen('home');
  check('Zurück zu Anna: Schalter an', (await settingsState()).checked === true);

  // ================= 3. Multiple Choice mit Sprachausgabe =================
  await startExercise('multiple-choice');
  let btns = await speakButtons();
  check('MC (an): genau ein Button „Frage vorlesen“, Touch-Ziel ≥ 44 px', btns.length === 1 && btns[0].action === 'speak' && /Frage/.test(btns[0].label) && btns[0].h >= 44 && btns[0].w >= 44, JSON.stringify(btns));
  await shot('02-mc-vorlesen');
  const q = await mcState();
  q.question = q.question.replace(/^Frage \d+ von \d+: /, '');   // unsichtbarer Präfix für Screenreader
  const before = (await sp()).log.length;
  await tap('[data-action="speak"]');
  let after = await sp();
  check('Frage vorlesen: Text = Frage + alle vier Antwortmöglichkeiten (A–D)', after.log.length === before + 1 && after.log.at(-1).startsWith(q.question) && q.options.every((o) => after.log.at(-1).includes(o)) && /A: /.test(after.log.at(-1)) && /D: /.test(after.log.at(-1)), after.log.at(-1));
  check('Frage vorlesen: Button zeigt aria-pressed=true', (await speakButtons())[0].pressed === 'true');
  await tap('[data-action="speak"]');
  check('Zweiter Klick auf denselben Button stoppt die Ausgabe', (await speakButtons())[0].pressed === 'false' && (await sp()).log.length === before + 1);
  // Kernablauf unverändert: Antwort wählen, prüfen
  const idx = q.options.findIndex((t) => t.startsWith('Richtig'));
  await tap(`.mc-opt[data-index="${idx}"]`);
  await tap('[data-action="speak"]');   // Ausgabe läuft, während man antwortet
  await tap('[data-action="check"]');
  const fb = await evaluate(`document.querySelector('.mc-feedback')?.dataset.feedback || null`);
  btns = await speakButtons();
  check('Nach dem Prüfen: Rückmeldung „richtig“ wie gewohnt; zusätzlich „Antwort vorlesen“; laufende Ausgabe wurde beendet', fb === 'correct' && btns.map((b) => b.action).join() === 'speak,speak-answer' && btns.every((b) => b.pressed === 'false'), JSON.stringify([fb, btns]));
  await tap('[data-action="speak-answer"]');
  after = await sp();
  check('Antwort vorlesen: richtige Antwort + Erklärung', /^Richtig \d\. Demo-Erklärung \d\.$/.test(after.log.at(-1)), after.log.at(-1));
  await tap('[data-action="next"]');
  after = await sp();
  const stillSpeaking = await evaluate('window.__sp.current !== null');
  check('„Weiter“ beendet die laufende Ausgabe und zeigt die nächste Frage mit eigenem Button', !stillSpeaking && (await speakButtons()).length === 1 && (await mcState()).phase === 'question');
  // Rest der Sitzung ohne weiteres Zutun durchspielen
  const rest = await playMc();
  check('Sitzung läuft bis zum Ergebnis durch (3 Fragen), Ergebnis wie gewohnt', rest === 2 && /3 von 3 richtig/.test((await mcState()).summary || ''), JSON.stringify([rest, (await mcState()).summary]));
  check('Ergebnisansicht ohne Vorlesen-Buttons', (await speakButtons()).length === 0);
  await finishExercise();
  db = await storedSettings();
  check('Fortschritt wurde gespeichert (3 richtige Antworten), Einstellung unverändert an', db.sum.Anna === 3 && db.out.Anna === true, JSON.stringify(db));

  // ================= 4. Karteikarten =================
  await startExercise('flashcards');
  btns = await speakButtons();
  check('Karteikarten (an): ein Button „Vorderseite vorlesen“', btns.length === 1 && btns[0].label === 'Vorderseite vorlesen' && btns[0].h >= 44, JSON.stringify(btns));
  await shot('03-fc-vorlesen');
  let fc = await fcState();
  await tap('[data-action="speak"]');
  after = await sp();
  check('Vorderseite vorlesen: Text der Vorderseite', after.log.at(-1) === fc.text && /^Vorderseite \d$/.test(fc.text), `${after.log.at(-1)} / ${fc.text}`);
  // Fokus auf den Button und per Tastatur (Leertaste, Enter) bedienen: darf NICHT umdrehen
  await evaluate(`document.querySelector('[data-action="speak"]').focus()`);
  const cBefore = (await sp()).log.length;
  await press('Space');
  await press('Enter');
  fc = await fcState();
  check('Leertaste/Enter auf dem Vorlesen-Button lösen das Vorlesen aus, drehen die Karte aber NICHT um', fc.phase === 'front' && (await sp()).log.length >= cBefore + 1, JSON.stringify([fc.phase, (await sp()).log.length - cBefore]));
  await tap('.fc-card');
  const stillSpeakingFc = await evaluate('window.__sp.current !== null');
  fc = await fcState();
  btns = await speakButtons();
  check('Umdrehen: Button heißt jetzt „Rückseite vorlesen“; die laufende Ausgabe der Vorderseite wurde gestoppt', fc.side === 'back' && btns[0].label === 'Rückseite vorlesen' && btns[0].pressed === 'false' && !stillSpeakingFc, JSON.stringify([fc.side, btns, stillSpeakingFc]));
  await tap('[data-action="speak"]');
  after = await sp();
  check('Rückseite vorlesen: Text der Rückseite', after.log.at(-1) === fc.text && /^Rückseite \d$/.test(fc.text), `${after.log.at(-1)} / ${fc.text}`);
  await tap('[data-action="known"]');
  const rest2 = await playFc();
  check('Karteikarten-Sitzung läuft durch (3 Karten), Ergebnis wie gewohnt', rest2 === 2 && /3 von 3 gewusst/.test((await fcState()).summary || ''), JSON.stringify([rest2, (await fcState()).summary]));
  await finishExercise();

  // ================= 5. Ausschalten =================
  await tap('#speech-toggle');
  await waitFor('!document.querySelector("[data-action=\\"speech-test\\"]")');
  st = await settingsState();
  db = await storedSettings();
  check('Ausschalten: Schalter aus, Testbutton weg, in IndexedDB false', st.checked === false && !st.test && db.out.Anna === false, JSON.stringify([st, db.out]));
  await startExercise('multiple-choice');
  check('Ausgeschaltet: wieder keine Vorlesen-Buttons', (await speakButtons()).length === 0);
  await closeExercise();
  await tap('#speech-toggle');   // für die folgenden Umgebungen wieder an (gespeichert)
  await waitFor('(document.querySelector("#speech-toggle") || {}).checked === true');

  // ================= 6. Nur englische Stimmen =================
  await setEnv(FAKE(ENGLISH_ONLY));
  await navigate(`${origin}/?content=demo&seed=1&count=3`);
  await waitScreen('home');
  st = await settingsState();
  check('Ohne spanische Stimme: Hinweis im Einstellungsbereich, Testbutton fehlt', st.checked === true && !st.test && /keine spanische Stimme/.test(st.hint || ''), JSON.stringify(st));
  await startExercise('multiple-choice');
  check('Ohne spanische Stimme: keine Vorlesen-Buttons (es würde englisch klingen), Übung läuft', (await speakButtons()).length === 0 && (await playMc()) === 3);
  await finishExercise();

  // ================= 7. Stimmen laden erst nach dem Start (voiceschanged) =================
  await setEnv(FAKE([]));
  await navigate(`${origin}/?content=demo&seed=1&count=3`);
  await waitScreen('home');
  await startExercise('multiple-choice');
  check('Stimmenliste noch leer: Button erscheint (Versuch mit lang=es-ES)', (await speakButtons()).length === 1);
  await evaluate(`(() => { window.__sp.voices = ${JSON.stringify(ENGLISH_ONLY)}; window.__sp.listeners.voiceschanged?.(); })()`);
  check('Stimmen kommen nachträglich, keine spanische darunter: Button wird ausgeblendet', (await speakButtons()).length === 0);
  await closeExercise();

  // ================= 8. speak() wirft =================
  await setEnv(FAKE(SPANISH, { throwOnSpeak: true }));
  await navigate(`${origin}/?content=demo&seed=1&count=3`);
  await waitScreen('home');
  const errBefore = pageErrors.length;
  await startExercise('flashcards');
  await tap('[data-action="speak"]');
  await tap('.fc-card');
  await tap('[data-action="speak"]');
  check('speechSynthesis.speak wirft: kein Fehler, kein „spricht“-Zustand, Karte lässt sich weiter bedienen', pageErrors.length === errBefore && (await speakButtons())[0].pressed === 'false' && (await fcState()).side === 'back', pageErrors.slice(errBefore).join(' | '));
  await tap('[data-action="known"]');
  check('… und die Sitzung läuft durch', (await playFc()) >= 2);
  await finishExercise();

  // ================= 9. Ganz ohne Web Speech API =================
  await setEnv(NONE);
  await navigate(`${origin}/?content=demo&seed=1&count=3`);
  await waitScreen('home');
  st = await settingsState();
  check('Ohne API: Schalter deaktiviert und AUS angezeigt, erklärender Hinweis, kein Testbutton', st.present && st.disabled === true && st.checked === false && /unterstützt keine Sprachausgabe/.test(st.hint || '') && !st.test, JSON.stringify(st));
  await shot('04-ohne-unterstuetzung');
  const e9 = pageErrors.length;
  await startExercise('multiple-choice');
  check('Ohne API: MC ohne Buttons, vollständig bedienbar', (await speakButtons()).length === 0 && (await playMc()) === 3 && /3 von 3 richtig/.test((await mcState()).summary || ''));
  await finishExercise();
  await startExercise('flashcards');
  check('Ohne API: Karteikarten ohne Button, vollständig bedienbar', (await speakButtons()).length === 0 && (await playFc()) === 3 && /3 von 3 gewusst/.test((await fcState()).summary || ''));
  await finishExercise();
  check('Ohne API: keine JavaScript-Fehler', pageErrors.length === e9, pageErrors.slice(e9).join(' | '));
  db = await storedSettings();
  check('Ohne API wird die gespeicherte Einstellung nicht verändert (bleibt an für Browser mit Unterstützung)', db.out.Anna === true, JSON.stringify(db.out));

  // ================= 10. Echte Browser-API (ohne Fake) =================
  await setEnv(null);
  await navigate(`${origin}/?content=demo&seed=1&count=3`);
  await waitScreen('home');
  const real = await evaluate(`({ synth: typeof window.speechSynthesis, utt: typeof window.SpeechSynthesisUtterance })`);
  const e10 = pageErrors.length;
  await startExercise('multiple-choice');
  const realBtns = await speakButtons();
  if (real.synth === 'object' && real.utt === 'function') {
    await tap('[data-action="speak"]');
    await tap('[data-action="speak"]');
    await tap('[data-action="speak"]');
  }
  check(`Echte Browser-API (${real.synth}/${real.utt}): Buttons ${realBtns.length ? 'vorhanden und bedienbar' : 'ausgeblendet (keine spanische Stimme)'}, keine Fehler`, pageErrors.length === e10, pageErrors.slice(e10).join(' | '));
  await closeExercise();
  await evaluate('speechSynthesis.cancel()');
  check('Keine JavaScript-Fehler im Browser (gesamter Lauf)', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
} finally {
  try { ws?.close(); } catch { /* ignorieren */ }
  proc.kill();
  await vite.close();
  await sleep(300);
  await rm(profileDir, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} Prüfungen bestanden.`);
process.exit(failed.length ? 1 : 0);
