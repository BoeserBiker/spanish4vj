#!/usr/bin/env node
/**
 * Ende-zu-Ende-Check der App in echtem (headless) Chrome per CDP – mobil emuliert (390×844, Touch),
 * echte IndexedDB, echte Seiten-Reloads. Inhalte: SYNTHETISCHE Demo-Lektionen (`/?content=demo`,
 * src/dev/demo-content.js). Es werden keine echten Lerninhalte verwendet.
 *
 * Abgedeckter Ablauf: erstes Profil anlegen → Multiple Choice (3/5 richtig) → Karteikarten →
 * Lernstand → zweites Profil anlegen (leerer, eigener Lernstand) → Karteikarten im 2. Profil →
 * Profilwechsel hin und zurück (jeweils eigener Lernstand) → Reload (aktives Profil bleibt) →
 * Kartenauswahl bevorzugt fällige Fragen → Profil löschen (nur dieses) → Gesperrt-Zustand ohne Inhalte.
 * Dazu: Fokusführung, Touch-Ziele ≥ 44 px, kein horizontaler Überlauf, keine JS-Fehler.
 * Ob Ergebnisse im RICHTIGEN Profil landen, wird direkt in den IndexedDB-Datenbanken geprüft.
 *
 * Aufruf (in web/):  node scripts/check-app.mjs [--shots <ordner>]   (CHROME_PATH überschreibt den Chrome-Pfad)
 * Mit S4VJ_BASE=/spanish4vj/ läuft derselbe Ablauf unter dem GitHub-Pages-Unterpfad.
 * Exit-Code 0 = alle Prüfungen bestanden.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const cdpPort = 10300 + Math.floor(Math.random() * 500);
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
const appBase = vite.config.base || '/';

const profileDir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-app-'));
const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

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
  /** Avatar-Anschnitt (CSS-Pixel × Device-Pixel-Ratio 3) für den visuellen/Pixel-Test. */
  const shotAvatar = async (name, selector) => {
    if (!shotsDir) return;
    const r = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y + window.scrollY, w: b.width, h: b.height };
    })()`);
    if (!r) return;
    await sleep(150);
    const data = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true, clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 } });
    if (!data.result?.data) throw new Error(`Avatar-Screenshot fehlgeschlagen: ${JSON.stringify(data)}`);
    await mkdir(shotsDir, { recursive: true });
    await writeFile(path.join(shotsDir, `${name}.png`), Buffer.from(data.result.data, 'base64'));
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
    await sleep(80);
  }
  async function typeInto(selector, text) {
    await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select?.(); })()`);
    await send('Input.insertText', { text });
    await sleep(40);
  }
  const KEYS = { Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 } };
  async function press(name) {
    const k = KEYS[name];
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
    await sleep(80);
  }
  const navigate = async (url) => {
    await send('Page.navigate', { url });
    await sleep(150);
  };
  const reload = async () => { await send('Page.reload'); await sleep(200); };

  // ---------- Lesehilfen ----------
  const screen = () => evaluate(`document.querySelector('[data-screen]')?.dataset.screen || null`);
  const waitScreen = (name, ms) => waitFor(`document.querySelector('[data-screen]')?.dataset.screen === ${JSON.stringify(name)}`, ms);
  const home = () => evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const ae = document.activeElement;
    return {
      screen: q('[data-screen]')?.dataset.screen,
      profileId: q('[data-screen]')?.dataset.profileId || null,
      name: q('[data-role="active-name"]')?.textContent || null,
      chipLabel: q('[data-action="switch-profile"]')?.getAttribute('aria-label') || null,
      chipAvatar: (() => {
        const el = q('[data-action="switch-profile"] .avatar');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { text: el.textContent, bg: cs.backgroundColor, hidden: el.getAttribute('aria-hidden') };
      })(),
      heading: q('#h-progress')?.textContent || null,
      stat: Object.fromEntries([...document.querySelectorAll('[data-stat]')].map((e) => [e.dataset.stat, e.querySelector('dd').textContent])),
      empty: !!q('[data-role="empty-progress"]'),
      answers: q('[data-role="answers"]')?.textContent || null,
      hints: Object.fromEntries([...document.querySelectorAll('[data-action="start"]')].map((b) => [b.dataset.type, { text: b.querySelector('[data-role="hint"]').textContent, disabled: b.disabled }])),
      contentHint: q('[data-role="content-hint"]')?.textContent || null,
      notice: q('.msg--info')?.textContent || null,
      demoBanner: /synthetische Demo/.test(document.body.textContent),
      stray: ['null', 'undefined', 'NaN', '[object'].some((w) => (document.querySelector('main')?.textContent || '').includes(w)),
      focus: ae ? { tag: ae.tagName, focus: ae.dataset?.focus || null } : null,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  const profilesScreen = () => evaluate(`(() => {
    const ae = document.activeElement;
    return {
      title: document.querySelector('h1')?.textContent,
      rows: [...document.querySelectorAll('.profile-row')].map((li) => ({
        name: li.querySelector('[data-role="name"]')?.textContent,
        stats: li.querySelector('[data-role="stats"]')?.textContent,
        active: li.querySelector('[data-action="select-profile"]')?.getAttribute('aria-current') === 'true',
        id: li.querySelector('[data-action="select-profile"]')?.dataset.profileId,
        label: li.querySelector('[data-action="select-profile"]')?.getAttribute('aria-label'),
        avatar: (() => {
          const el = li.querySelector('.avatar');
          if (!el) return null;
          const cs = getComputedStyle(el);
          return { text: el.textContent, bg: cs.backgroundColor, color: cs.color, radius: cs.borderRadius, hidden: el.getAttribute('aria-hidden') };
        })(),
      })),
      canGoBack: !!document.querySelector('[data-action="back"]'),
      alert: document.querySelector('[role="alert"]')?.textContent || null,
      stray: ['null', 'undefined', 'NaN', '[object'].some((w) => (document.querySelector('main')?.textContent || '').includes(w)),
      focus: ae ? { tag: ae.tagName, focus: ae.dataset?.focus || null, id: ae.id || null } : null,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  const hits = () => evaluate(`(() => [...document.querySelectorAll('main button, main input:not([type=radio]), main label.color-choice__item')].filter((el) => !el.disabled).map((el) => {
    el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { what: el.dataset.action || el.id || el.tagName, w: Math.round(r.width), h: Math.round(r.height), hit: el === top || el.contains(top) || top?.contains(el), hidden: r.width === 0 };
  }).filter((t) => !t.hidden))()`);
  const touchOk = (list) => list.length > 0 && list.every((t) => t.w >= 44 && t.h >= 44 && t.hit);

  /** Zustand der Datenbanken direkt aus IndexedDB (unabhängig von der UI). */
  const dump = () => evaluate(`(async () => {
    const base = ${JSON.stringify(appBase)};
    const { openProgressStore } = await import(base + 'src/storage/progress-store.js');
    const store = await openProgressStore();
    const out = {};
    for (const p of await store.listProfiles()) {
      const h = store.progress(p.profileId);
      out[p.displayName] = {
        profileId: p.profileId,
        items: (await h.listProgress()).map((r) => [r.itemId, r.correctCount, r.wrongCount, r.box]),
        sessions: (await h.listSessions()).map((s) => [s.exerciseType, s.answered, s.correct, s.wrong]),
      };
    }
    const active = await store.getActiveProfile();
    await store.close();
    return { out, active: active?.displayName ?? null };
  })()`);
  const dbNames = () => evaluate(`indexedDB.databases().then((l) => l.map((d) => d.name).sort())`);

  // ---------- Übungen bedienen ----------
  const mcState = () => evaluate(`(() => ({
    phase: document.querySelector('.mc')?.dataset.phase,
    question: document.querySelector('.mc-question')?.textContent || null,
    options: [...document.querySelectorAll('.mc-opt__text')].map((e) => e.textContent),
    summary: document.querySelector('[data-result="summary"]')?.textContent || null,
  }))()`);
  const questionNo = (s) => Number((String(s.question).match(/Demo-Frage (\d)/) || [])[1]);
  /** Beantwortet eine komplette MC-Sitzung. `wantCorrect(n)` entscheidet je Frage-Nr. */
  async function playMc(wantCorrect) {
    const seen = [];
    for (let guard = 0; guard < 20; guard += 1) {
      const s = await mcState();
      if (s.phase === 'done') break;
      const n = questionNo(s);
      const ok = wantCorrect(n);
      const idx = s.options.findIndex((t) => (ok ? t.startsWith('Richtig') : t.startsWith('Falsch')));
      await tap(`.mc-opt[data-index="${idx}"]`);
      await tap('[data-action="check"]');
      seen.push([n, ok]);
      await tap('[data-action="next"]');
    }
    return seen;
  }
  const fcState = () => evaluate(`(() => {
    const card = document.querySelector('.fc-card');
    return { phase: document.querySelector('.fc')?.dataset.phase, side: card?.dataset.side || null, text: card?.querySelector('.fc-card__text')?.textContent || null,
      summary: document.querySelector('[data-result="summary"]')?.textContent || null };
  })()`);
  /** Bewertet eine Karteikarten-Sitzung: erste Bewertung je Karte laut `known(n)`, Wiederholungen immer „gewusst“. */
  async function playFc(known) {
    const first = []; const seen = new Set();
    for (let guard = 0; guard < 40; guard += 1) {
      let s = await fcState();
      if (s.phase === 'done') break;
      const n = Number((s.text.match(/(\d)$/) || [])[1]);
      await tap('.fc-card');
      s = await fcState();
      const isFirst = !seen.has(n);
      seen.add(n);
      const k = isFirst ? known(n) : true;
      if (isFirst) first.push([n, k]);
      await tap(k ? '[data-action="known"]' : '[data-action="unknown"]');
    }
    return first;
  }
  const startExercise = async (type) => {
    await tap(`[data-action="start"][data-type="${type}"]`);
    await waitFor(type === 'flashcards' ? '!!document.querySelector(".fc-card")' : '!!document.querySelector(".mc-opt")');
  };
  const finishExercise = async () => {
    await tap('[data-action="done"]');
    await waitScreen('home');
    await sleep(150);
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  // ================= 1. Erster Start: Profil anlegen =================
  await navigate(`${origin}/?content=demo&seed=1`);
  check('Erster Start ohne Profil: Profilauswahl „Willkommen“ mit Formular', await waitScreen('profiles'));
  let p = await profilesScreen();
  check('Ohne Profil: keine Profilliste, kein „Zurück“, Fokus auf Überschrift, kein Überlauf, kein Stray-Text („null“)', p.title === 'Willkommen' && p.rows.length === 0 && !p.canGoBack && p.focus?.focus === 'screen' && p.overflowX <= 0 && !p.stray, JSON.stringify(p));
  await shot('01-erstes-profil');

  await tap('[data-action="create-profile"]');
  await waitFor(`!!document.querySelector('[role="alert"]')`);
  p = await profilesScreen();
  check('Leerer Name → verständliche Fehlermeldung (role=alert), kein Profil angelegt', !!p.alert && p.rows.length === 0, p.alert);

  await typeInto('#new-profile-name', 'Anna');
  await tap('[data-action="create-profile"]');
  check('Profil „Anna“ angelegt → Startseite von Anna', await waitScreen('home'));
  let hm = await home();
  const annaId = hm.profileId;
  check('Startseite zeigt aktives Profil „Anna“ (Chip, Überschrift „Lernstand von Anna“), Fokus auf Überschrift', hm.name === 'Anna' && hm.heading === 'Lernstand von Anna' && hm.focus?.focus === 'screen' && /Anna/.test(hm.chipLabel), JSON.stringify(hm));
  check('Avatar (Startseite): Monogramm „A“ auf Terrakotta, dekorativ (aria-hidden)', hm.chipAvatar?.text === 'A' && hm.chipAvatar?.bg === 'rgb(184, 66, 34)' && hm.chipAvatar?.hidden === 'true', JSON.stringify(hm.chipAvatar));
  check('Leerer Lernstand: Quote „–“, geübt 0, gelernt 0, fällig 0, Hinweis „Noch nichts geübt“', hm.empty && hm.stat.accuracy === '–' && hm.stat.practiced === '0' && hm.stat.learned === '0' && hm.stat.due === '0', JSON.stringify(hm.stat));
  check('Übungen mit Demo-Inhalten aktiv: „5 neu“ je Übungstyp', hm.hints['multiple-choice'].text === '5 neu' && hm.hints.flashcards.text === '5 neu' && !hm.hints['multiple-choice'].disabled && !hm.hints.flashcards.disabled, JSON.stringify(hm.hints));
  check('Demo-Banner sichtbar (synthetische Inhalte sind gekennzeichnet), kein Stray-Text', hm.demoBanner && !hm.stray);
  await shot('02-start-anna-leer');
  const homeHits = await hits();
  check('Touch-Ziele Startseite ≥ 44×44 px und nicht überdeckt, kein Überlauf', touchOk(homeHits) && hm.overflowX <= 0, JSON.stringify(homeHits.filter((t) => t.w < 44 || t.h < 44 || !t.hit)));

  // ================= 2. Multiple Choice (Anna) =================
  await startExercise('multiple-choice');
  const mcSeen = await playMc((n) => n % 2 === 0); // Fragen 0, 2, 4 richtig; 1, 3 falsch
  const mcRes = await mcState();
  check('MC: 5 Fragen beantwortet, Ergebnis „3 von 5“', mcSeen.length === 5 && /^3 von 5/.test(mcRes.summary), `${mcSeen.length} | ${mcRes.summary}`);
  await shot('03-mc-ergebnis');
  await finishExercise();
  hm = await home();
  check('Zurück auf der Startseite von Anna: Quote 60 %, geübt 5, gelernt 0, fällig 2', hm.name === 'Anna' && hm.stat.accuracy === '60 %' && hm.stat.practiced === '5' && hm.stat.learned === '0' && hm.stat.due === '2', JSON.stringify(hm.stat));
  check('MC-Hinweis: „2 fällig“ (falsch beantwortet), Karteikarten weiter „5 neu“', hm.hints['multiple-choice'].text === '2 fällig' && hm.hints.flashcards.text === '5 neu', JSON.stringify(hm.hints));
  check('Antwortzähler: 3 richtige, 2 falsche, 1 Sitzung', /3 richtige Antworten · 2 falsche Antworten · 1 Sitzung/.test(hm.answers), hm.answers);
  const wrongNs = mcSeen.filter(([, ok]) => !ok).map(([n]) => n).sort();
  const wrongIds = wrongNs.map((n) => `DEMO-L01:mc:${n}`);
  let db = await dump();
  check('IndexedDB: Anna hat 5 MC-Items (3 richtig, 2 falsch) und 1 MC-Sitzung', db.out.Anna.items.length === 5 && db.out.Anna.items.every((r) => r[0].includes(':mc:')) && db.out.Anna.items.filter((r) => r[1] === 1).length === 3 && db.out.Anna.items.filter((r) => r[2] === 1).length === 2 && JSON.stringify(db.out.Anna.sessions) === JSON.stringify([['multiple-choice', 5, 3, 2]]), JSON.stringify(db.out.Anna));
  check('IndexedDB: die falsch beantworteten Fragen sind genau die der Sitzung', JSON.stringify(db.out.Anna.items.filter((r) => r[2] === 1).map((r) => r[0]).sort()) === JSON.stringify(wrongIds));

  // ================= 3. Karteikarten (Anna) =================
  await startExercise('flashcards');
  const fcFirst = await playFc((n) => n < 2); // Karten 0, 1 gewusst; 2, 3, 4 nicht gewusst (kommen wieder)
  const fcRes = await fcState();
  check('Karteikarten: 5 Karten bewertet, Ergebnis „2 von 5 gewusst“', fcFirst.length === 5 && /^2 von 5/.test(fcRes.summary), `${fcFirst.length} | ${fcRes.summary}`);
  await finishExercise();
  hm = await home();
  // MC: 3 richtig, 2 falsch; FC: 2 gewusst, 3 nicht → 5 richtig von 10 = 50 %; 10 geübt; fällig: 2 MC + 3 FC = 5
  check('Lernstand von Anna nach beiden Übungstypen: Quote 50 %, geübt 10, fällig 5', hm.stat.accuracy === '50 %' && hm.stat.practiced === '10' && hm.stat.due === '5', JSON.stringify(hm.stat));
  check('Hinweise: MC „2 fällig“, Karteikarten „3 fällig“', hm.hints['multiple-choice'].text === '2 fällig' && hm.hints.flashcards.text === '3 fällig', JSON.stringify(hm.hints));
  db = await dump();
  const annaFc = db.out.Anna.items.filter((r) => r[0].includes(':fc:'));
  check('IndexedDB: Anna hat 5 Karten-Items, pro Karte nur die ERSTE Bewertung (2 gewusst, 3 nicht)', annaFc.length === 5 && annaFc.filter((r) => r[1] === 1 && r[2] === 0).length === 2 && annaFc.filter((r) => r[1] === 0 && r[2] === 1).length === 3, JSON.stringify(annaFc));
  check('IndexedDB: Anna hat 2 Sitzungen (multiple-choice, flashcards)', JSON.stringify(db.out.Anna.sessions.map((s) => s[0]).sort()) === JSON.stringify(['flashcards', 'multiple-choice']), JSON.stringify(db.out.Anna.sessions));
  await shot('04-start-anna-lernstand');

  // ================= 4. Profil wechseln: zweites Profil anlegen =================
  await tap('[data-action="switch-profile"]');
  check('„Profil wechseln“ öffnet die Profilauswahl', await waitScreen('profiles'));
  p = await profilesScreen();
  const annaRow = p.rows[0];
  check('Profilauswahl: Anna aktiv mit eigener Statistik, Zurück möglich, Fokus auf Überschrift „Wer lernt?“', p.title === 'Wer lernt?' && p.rows.length === 1 && annaRow.name === 'Anna' && annaRow.active && /Quote 50 % · 10 geübt · 0 gelernt · 5 fällig/.test(annaRow.stats) && p.canGoBack && p.focus?.focus === 'screen', JSON.stringify(p));
  check('Profil-Button hat sprechenden Namen (Name, Statistik, „Aktuell aktiv“)', /^Profil Anna wählen\. Quote 50 %/.test(annaRow.label) && /Aktuell aktiv/.test(annaRow.label), annaRow.label);
  check('Avatar (Profilauswahl): Monogramm „A“ auf Terrakotta, dekorativ, runder 40-px-Siegel', annaRow.avatar?.text === 'A' && annaRow.avatar?.bg === 'rgb(184, 66, 34)' && annaRow.avatar?.hidden === 'true' && annaRow.avatar?.radius === '9999px', JSON.stringify(annaRow.avatar));
  await shotAvatar('05-avatar-anna', '.profile-row:first-child .avatar');
  await shot('05-profilauswahl');

  await typeInto('#new-profile-name', 'anna');
  await tap('[data-action="create-profile"]');
  await waitFor(`!!document.querySelector('[role="alert"]')`);
  p = await profilesScreen();
  check('Doppelter Name (auch in anderer Schreibweise) wird abgelehnt', /gibt es schon/.test(p.alert || '') && p.rows.length === 1, p.alert);

  await typeInto('#new-profile-name', 'Ben');
  await tap('.color-choice__item--azulejo');
  await tap('[data-action="create-profile"]');
  check('Profil „Ben“ angelegt → Startseite von Ben', await waitScreen('home'));
  hm = await home();
  const benId = hm.profileId;
  check('Ben hat einen EIGENEN, leeren Lernstand (Quote –, geübt 0, fällig 0) – nichts von Anna', hm.name === 'Ben' && hm.heading === 'Lernstand von Ben' && hm.empty && hm.stat.accuracy === '–' && hm.stat.practiced === '0' && hm.stat.due === '0' && benId !== annaId, JSON.stringify(hm.stat));
  check('Ben: beide Übungen „5 neu“ (Annas Fälligkeiten gelten nicht für Ben)', hm.hints['multiple-choice'].text === '5 neu' && hm.hints.flashcards.text === '5 neu', JSON.stringify(hm.hints));
  const names = await dbNames();
  check('Je Profil eine eigene Datenbank s4vj-p-<id> (plus s4vj-core)', names.includes(`s4vj-p-${annaId}`) && names.includes(`s4vj-p-${benId}`) && names.includes('s4vj-core'), names.join(', '));
  await shot('06-start-ben-leer');

  // ================= 5. Karteikarten (Ben) =================
  await startExercise('flashcards');
  const benFc = await playFc(() => true);
  await finishExercise();
  hm = await home();
  check('Ben nach Karteikarten (alle gewusst): Quote 100 %, geübt 5, fällig 0, Hinweis „Alles erledigt…“', hm.stat.accuracy === '100 %' && hm.stat.practiced === '5' && hm.stat.due === '0' && /Alles erledigt/.test(hm.hints.flashcards.text) && benFc.length === 5, JSON.stringify([hm.stat, hm.hints.flashcards]));
  db = await dump();
  check('IndexedDB: Ben hat NUR Karteikarten-Ergebnisse (5), Anna unverändert (10 Items, 2 Sitzungen)', db.out.Ben.items.length === 5 && db.out.Ben.items.every((r) => r[0].includes(':fc:') && r[1] === 1 && r[2] === 0) && JSON.stringify(db.out.Ben.sessions) === JSON.stringify([['flashcards', 5, 5, 0]]) && db.out.Anna.items.length === 10 && db.out.Anna.sessions.length === 2, JSON.stringify(db.out.Ben));

  // ================= 6. Profilwechsel hin und zurück =================
  await tap('[data-action="switch-profile"]');
  await waitScreen('profiles');
  p = await profilesScreen();
  const rowOf = (name) => p.rows.find((r) => r.name === name);
  check('Profilauswahl zeigt beide Profile mit je eigener Statistik, Ben aktiv, kein Stray-Text', p.rows.length === 2 && !p.stray && /Quote 50 %/.test(rowOf('Anna').stats) && /Quote 100 % · 5 geübt · 0 gelernt · 0 fällig/.test(rowOf('Ben').stats) && rowOf('Ben').active && !rowOf('Anna').active, JSON.stringify(p.rows.map((r) => [r.name, r.stats, r.active])));
  check('Avatar bei zwei Profilen: Anna „A“/Terrakotta, Ben „B“/Azulejo, beide dekorativ', rowOf('Anna').avatar?.text === 'A' && rowOf('Anna').avatar?.bg === 'rgb(184, 66, 34)' && rowOf('Ben').avatar?.text === 'B' && rowOf('Ben').avatar?.bg === 'rgb(27, 77, 126)' && rowOf('Anna').avatar?.hidden === 'true' && rowOf('Ben').avatar?.hidden === 'true', JSON.stringify([rowOf('Anna').avatar, rowOf('Ben').avatar]));
  await shotAvatar('07-avatar-anna', '.profile-row:nth-child(1) .avatar');
  await shotAvatar('07-avatar-ben', '.profile-row:nth-child(2) .avatar');
  await shot('07-profilauswahl-zwei');
  await tap(`[data-profile-id="${annaId}"][data-action="select-profile"]`);
  await waitScreen('home');
  hm = await home();
  check('Wechsel zu Anna: Annas Lernstand (Quote 50 %, geübt 10, fällig 5)', hm.name === 'Anna' && hm.stat.accuracy === '50 %' && hm.stat.practiced === '10' && hm.stat.due === '5', JSON.stringify(hm.stat));
  await tap('[data-action="switch-profile"]');
  await waitScreen('profiles');
  await tap(`[data-profile-id="${benId}"][data-action="select-profile"]`);
  await waitScreen('home');
  hm = await home();
  check('Wechsel zu Ben: Bens Lernstand (Quote 100 %, geübt 5, fällig 0)', hm.name === 'Ben' && hm.stat.accuracy === '100 %' && hm.stat.practiced === '5' && hm.stat.due === '0', JSON.stringify(hm.stat));

  // ================= 7. Reload: aktives Profil und Lernstand bleiben =================
  await reload();
  await waitScreen('home');
  hm = await home();
  check('Nach echtem Reload: weiter Ben aktiv mit Bens Lernstand', hm.name === 'Ben' && hm.stat.accuracy === '100 %' && hm.stat.practiced === '5', JSON.stringify(hm.stat));

  // ================= 8. Auswahl berücksichtigt den Fortschritt =================
  await tap('[data-action="switch-profile"]');
  await waitScreen('profiles');
  await tap(`[data-profile-id="${annaId}"][data-action="select-profile"]`);
  await waitScreen('home');
  // Sitzung mit nur 2 Fragen (count=2): es müssen genau die 2 fälligen (falsch beantworteten) sein.
  await navigate(`${origin}/?content=demo&seed=7&count=2`);
  await waitScreen('home');
  hm = await home();
  check('Neu geladen mit count=2: Anna ist weiter aktiv', hm.name === 'Anna', hm.name);
  await startExercise('multiple-choice');
  const pickedNs = [];
  for (let guard = 0; guard < 5; guard += 1) {
    const s = await mcState();
    if (s.phase === 'done') break;
    pickedNs.push(questionNo(s));
    const idx = s.options.findIndex((t) => t.startsWith('Richtig'));
    await tap(`.mc-opt[data-index="${idx}"]`);
    await tap('[data-action="check"]');
    await tap('[data-action="next"]');
  }
  check('Kartenauswahl: bei 2 von 5 Fragen kommen genau die 2 fälligen (zuvor falschen)', JSON.stringify([...pickedNs].sort()) === JSON.stringify(wrongNs), `${pickedNs} vs ${wrongNs}`);
  await finishExercise();
  hm = await home();
  check('Danach: Fragen richtig beantwortet → MC „Alles erledigt…“, Karteikarten weiter „3 fällig“', /Alles erledigt/.test(hm.hints['multiple-choice'].text) && hm.hints.flashcards.text === '3 fällig', JSON.stringify(hm.hints));
  // „Nochmal üben“ greift auf den Stand NACH der ersten Sitzung zu
  await startExercise('flashcards');
  const fcPicked = [];
  for (let guard = 0; guard < 5; guard += 1) {
    const s = await fcState();
    if (s.phase === 'done') break;
    fcPicked.push(Number((s.text.match(/(\d)$/) || [])[1]));
    await tap('.fc-card');
    await tap('[data-action="known"]');
  }
  const fcDueNs = fcFirst.filter(([, k]) => !k).map(([n]) => n).sort();
  check('Karteikarten mit count=2: es kommen 2 der 3 fälligen (nicht gewussten) Karten, keine gewussten', fcPicked.length === 2 && fcPicked.every((n) => fcDueNs.includes(n)), `${fcPicked} aus fällig ${fcDueNs}`);
  await tap('[data-action="restart"]');
  const again = [];
  for (let guard = 0; guard < 5; guard += 1) {
    const s = await fcState();
    if (s.phase === 'done') break;
    again.push(Number((s.text.match(/(\d)$/) || [])[1]));
    await tap('.fc-card');
    await tap('[data-action="known"]');
  }
  check('„Nochmal üben“ kennt den Stand nach der ersten Sitzung: die noch fällige Karte ist dabei', again.length === 2 && again.includes(fcDueNs.find((n) => !fcPicked.includes(n))), `${again} nach ${fcPicked}`);
  await finishExercise();
  db = await dump();
  check('IndexedDB: weiter richtige Trennung – Ben unverändert (5 Items, 1 Sitzung), Anna hat zusätzliche Sitzungen', db.out.Ben.items.length === 5 && db.out.Ben.sessions.length === 1 && db.out.Anna.sessions.length === 5, JSON.stringify([db.out.Ben.sessions, db.out.Anna.sessions.length]));

  // ================= 9. Abbrechen speichert bereits gegebene Antworten =================
  await startExercise('multiple-choice');
  const before = (await dump()).out.Anna.items.reduce((n, r) => n + r[1] + r[2], 0);
  const s0 = await mcState();
  const idx0 = s0.options.findIndex((t) => t.startsWith('Richtig'));
  await tap(`.mc-opt[data-index="${idx0}"]`);
  await tap('[data-action="check"]');
  await press('Escape');
  await tap('[data-action="dialog-quit"]');
  await waitFor('!!document.querySelector("[data-action=\"done\"]")');
  await tap('[data-action="done"]');
  await waitScreen('home');
  await sleep(200);
  const after = (await dump()).out.Anna.items.reduce((n, r) => n + r[1] + r[2], 0);
  check('Abbruch nach einer Antwort: diese Antwort bleibt in Annas Lernstand (+1), App ist wieder auf der Startseite', after === before + 1 && (await home()).name === 'Anna', `${before} → ${after}`);

  // ================= 10. Schmale Anzeige =================
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true });
  await sleep(200);
  hm = await home();
  check('360×640: kein horizontaler Überlauf auf der Startseite', hm.overflowX <= 0, `+${hm.overflowX}`);
  await tap('[data-action="switch-profile"]');
  await waitScreen('profiles');
  p = await profilesScreen();
  const wideHits = await hits();
  check('360×640: Profilauswahl ohne Überlauf, Touch-Ziele ≥ 44 px', p.overflowX <= 0 && touchOk(wideHits), JSON.stringify(wideHits.filter((t) => t.w < 44 || t.h < 44 || !t.hit)));
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

  // ================= 11. Profil löschen =================
  await tap(`[data-action="delete-profile"][data-profile-id="${benId}"]`);
  let confirmText = await evaluate(`document.querySelector('.profile-confirm__text')?.textContent || null`);
  check('Löschen verlangt eine zweite Bestätigung mit dem Profilnamen', /Ben/.test(confirmText || '') && /unwiderruflich/.test(confirmText || ''), confirmText);
  await tap('[data-action="delete-cancel"]');
  p = await profilesScreen();
  check('Abbrechen: beide Profile bleiben', p.rows.length === 2);
  await tap(`[data-action="delete-profile"][data-profile-id="${benId}"]`);
  await tap('[data-action="delete-confirm"]');
  await waitFor(`document.querySelectorAll('.profile-row').length === 1`);
  p = await profilesScreen();
  db = await dump();
  const names2 = await dbNames();
  check('Ben gelöscht: nur Anna bleibt (Liste, Registry, Datenbank), Annas Lernstand unverändert', p.rows.length === 1 && p.rows[0].name === 'Anna' && !db.out.Ben && db.out.Anna.items.length === 10 && !names2.includes(`s4vj-p-${benId}`) && names2.includes(`s4vj-p-${annaId}`), JSON.stringify([p.rows.map((r) => r.name), Object.keys(db.out), names2]));
  check('Löschen eines NICHT aktiven Profils lässt das aktive unberührt (Anna bleibt aktiv, Zurück möglich)', db.active === 'Anna' && p.rows[0].active === true && p.canGoBack, JSON.stringify([db.active, p.canGoBack]));
  // Aktives Profil löschen: danach ist keins aktiv
  await typeInto('#new-profile-name', 'Cleo');
  await tap('[data-action="create-profile"]');
  await waitScreen('home');
  check('Cleo angelegt und aktiv (leerer Lernstand)', (await home()).name === 'Cleo' && (await home()).empty);
  await tap('[data-action="switch-profile"]');
  await waitScreen('profiles');
  const cleoId = (await profilesScreen()).rows.find((r) => r.name === 'Cleo').id;
  await tap(`[data-action="delete-profile"][data-profile-id="${cleoId}"]`);
  await tap('[data-action="delete-confirm"]');
  await waitFor(`document.querySelectorAll('.profile-row').length === 1`);
  p = await profilesScreen();
  db = await dump();
  check('Nach dem Löschen des AKTIVEN Profils ist keins aktiv (kein stilles Weiterlernen in einem anderen), Anna unverändert', db.active === null && p.rows.length === 1 && p.rows[0].active === false && !p.canGoBack && db.out.Anna.items.length === 10, JSON.stringify([db.active, p.canGoBack]));
  await tap(`[data-profile-id="${annaId}"][data-action="select-profile"]`);
  await waitScreen('home');
  hm = await home();
  check('Anna wieder gewählt: eigener Lernstand vollständig vorhanden', hm.name === 'Anna' && hm.stat.practiced === '10', JSON.stringify(hm.stat));

  // ================= 12. Ohne Freischaltung (Produktionsverhalten): keine Inhalte, Übungen aus =================
  await navigate(`${origin}/`);
  await waitScreen('home');
  hm = await home();
  check('Ohne Inhalte (gesperrt): Übungen deaktiviert mit Erklärung, Lernstand von Anna trotzdem sichtbar, kein Demo-Banner', hm.name === 'Anna' && hm.hints['multiple-choice'].disabled && hm.hints.flashcards.disabled && /nicht freigeschaltet/.test(hm.contentHint || '') && hm.stat.practiced === '10' && !hm.demoBanner, JSON.stringify([hm.hints, hm.contentHint, hm.stat]));
  await shot('08-gesperrt');

  // ================= 13. Desktop =================
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await sleep(200);
  hm = await home();
  check('Desktop 1280×800: Startseite ohne Überlauf', hm.overflowX <= 0);
  check('Keine JavaScript-Fehler im Browser', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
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
