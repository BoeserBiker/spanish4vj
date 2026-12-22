#!/usr/bin/env node
/**
 * E2E-Check der Karteikarten-Übung in echtem (headless) Chrome per CDP – mobil emuliert
 * (390×844, Touch) und per Tastatur. Nutzt die synthetische Demo (src/exercises/fc-demo.js),
 * also keine echten Lerninhalte.
 *
 * Geprüft wird u. a.: komplette Sitzung per Touch (Umdrehen, gewusst/nicht gewusst, Wiederholung
 * unbekannter Karten), Sitzung per Tastatur (Leertaste/Enter, 1/2, Pfeile, Esc), Ergebnisübersicht,
 * gemeldete recordResult-Aufrufe (nur die erste Bewertung je Karte), Fokusführung, ARIA,
 * Touch-Zielgrößen (≥ 44 px, nicht überdeckt), kein horizontaler Überlauf (auch bei 360 px),
 * Abbruch-Dialog, Wiederholungsgrenze, Desktop-Smoke.
 *
 * Aufruf (in web/):  node scripts/check-fc.mjs [--shots <ordner>]   (CHROME_PATH überschreibt den Chrome-Pfad)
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
const cdpPort = 9800 + Math.floor(Math.random() * 500);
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

const profileDir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-fc-'));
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
    await sleep(350); // Einblend-Animation (180 ms) abwarten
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
    await sleep(60);
  }
  const KEYS = {
    Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
    Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
    Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
    1: { key: '1', code: 'Digit1', windowsVirtualKeyCode: 49, text: '1' },
    2: { key: '2', code: 'Digit2', windowsVirtualKeyCode: 50, text: '2' },
    3: { key: '3', code: 'Digit3', windowsVirtualKeyCode: 51, text: '3' },
    4: { key: '4', code: 'Digit4', windowsVirtualKeyCode: 52, text: '4' },
  };
  async function press(name) {
    const k = KEYS[name];
    await send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...k });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
    await sleep(60);
  }


  // ---------- Lesehilfen ----------
  const state = () => evaluate(`(() => {
    const card = document.querySelector('.fc-card');
    const ae = document.activeElement;
    const pb = document.querySelector('[role=progressbar]');
    return {
      phase: document.querySelector('.fc')?.dataset.phase,
      side: card?.dataset.side || null,
      cardText: card?.querySelector('.fc-card__text')?.textContent || null,
      cardLabel: card?.getAttribute('aria-label') || null,
      isRepeat: !!card?.querySelector('.fc-card__repeat'),
      repeatText: card?.querySelector('.fc-card__repeat')?.textContent || null,
      meta: document.querySelector('.fc-meta')?.textContent || null,
      hasRate: !!document.querySelector('[data-action="known"]') && !!document.querySelector('[data-action="unknown"]'),
      hasFlipBar: !!document.querySelector('[data-action="flip-bar"]'),
      live: document.querySelector('[data-live]')?.textContent || '',
      active: ae ? { tag: ae.tagName, action: ae.dataset?.action || null, focus: ae.dataset?.focus || null } : null,
      pb: pb && { now: pb.getAttribute('aria-valuenow'), max: pb.getAttribute('aria-valuemax'), text: pb.getAttribute('aria-valuetext') },
      dialogOpen: !!document.querySelector('dialog[open]'),
      dialogActive: document.querySelector('dialog[open]') ? (document.activeElement?.dataset?.action || null) : null,
      summary: document.querySelector('[data-result="summary"]')?.textContent || null,
      resultTitle: document.querySelector('[data-focus="result"]')?.textContent || null,
      relearned: document.querySelector('[data-result="relearned"]')?.textContent || null,
      reviewCount: document.querySelectorAll('.mc-review__item').length,
      stats: [...document.querySelectorAll('.mc-stat')].map((s) => s.textContent.replace(/\\s+/g, ' ').trim()),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  const recorded = () => evaluate('JSON.parse(JSON.stringify(globalThis.__fcRecorded || []))');
  const nOf = (s) => Number((String(s.cardText).match(/Demo-(?:Vorder|Rück)seite (\d)/) || [])[1]);
  const idOf = (s) => `DEMO-L01:fc:${nOf(s)}`;

  // Läuft eine Sitzung durch. `how(first)`: 'tap' | 'bar' | 'key'; `plan(n)`: erste Bewertung der n-ten neuen Karte.
  async function runSession({ flipBy, rateBy, plan, onCard }) {
    const firstRatings = []; const seenIds = new Set(); const log = []; let guard = 0;
    for (;;) {
      let s = await state();
      if (s.phase === 'done') break;
      if (++guard > 40) throw new Error('Sitzung endet nicht');
      if (s.side !== 'front') throw new Error(`Neue Karte beginnt mit ${s.side}`);
      const id = idOf(s);
      const repeat = s.isRepeat;
      const isNew = !seenIds.has(id);
      seenIds.add(id);
      await onCard?.(s, { repeat, index: log.length });
      await flipBy(s, log.length);
      s = await state();
      if (s.side !== 'back' || !s.hasRate) throw new Error('Rückseite/Bewertung fehlt nach dem Umdrehen');
      const known = isNew ? plan(firstRatings.length) : true;
      if (isNew) firstRatings.push([id, known]);
      log.push({ id, repeat, known });
      await rateBy(known, s);
    }
    return { firstRatings, log };
  }

  // ================= Mobil: 390×844, Touch =================
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.navigate', { url: `${origin}/?demo=fc&seed=1&gap=1` });
  check('Demo geladen (mobil 390×844)', await waitFor('!!document.querySelector(".fc-card")'));
  let s = await state();
  check('Start: Vorderseite, Karte 1 von 4, Fortschrittsbalken ARIA 0/4', s.phase === 'front' && s.side === 'front' && /Karte 1 von 4/.test(s.meta) && s.pb.now === '0' && s.pb.max === '4' && /0 von 4/.test(s.pb.text), JSON.stringify(s.pb));
  check('Start: Fokus liegt auf der Karte (Button mit Namen „Vorderseite: …“)', s.active?.focus === 'card' && /^Vorderseite: Demo-Vorderseite \d/.test(s.cardLabel), s.cardLabel);
  check('Start: nur „Umdrehen“, noch keine Bewertungsbuttons (erst ansehen, dann bewerten)', s.hasFlipBar && !s.hasRate);
  check('Kein horizontaler Überlauf (390 px)', s.overflowX <= 0, `overflow ${s.overflowX}`);
  await shot('01-vorderseite-mobil');

  // Touch-Ziele (Vorderseite)
  const hit = () => evaluate(`(() => [...document.querySelectorAll('.fc button')].map((el) => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { what: el.dataset.action, w: Math.round(r.width), h: Math.round(r.height), hit: el === top || el.contains(top) }; }))()`);
  const hitsFront = await hit();
  check('Touch-Ziele Vorderseite: Karte, Umdrehen, Schließen ≥ 44×44 px und nicht überdeckt', hitsFront.length === 3 && hitsFront.every((t) => t.w >= 44 && t.h >= 44 && t.hit), JSON.stringify(hitsFront));

  // Taste ohne Wirkung vor dem Umdrehen
  await press('1');
  s = await state();
  check('Taste „1“ auf der Vorderseite bewertet nicht', s.side === 'front' && (await recorded()).length === 0);

  // Komplette Sitzung per Touch: erste Bewertungen gewusst, nicht gewusst, gewusst, nicht gewusst
  const planTouch = [true, false, true, false];
  let flipCount = 0;
  const touchRun = await runSession({
    plan: (n) => planTouch[n],
    onCard: async (st, { repeat, index }) => {
      if (repeat) check('Wiederholte Karte ist als „↻ Wiederholung“ gekennzeichnet (Symbol + Text)', /Wiederholung/.test(st.repeatText || ''), st.repeatText);
      if (index === 0) await shot('02-vorderseite-mobil');
    },
    flipBy: async (st) => {
      flipCount += 1;
      if (flipCount === 2) await tap('[data-action="flip-bar"]'); else await tap('.fc-card');
      const after = await state();
      if (flipCount === 1) {
        check('Antippen der Karte dreht sie um (Rückseite, anderer Text)', after.side === 'back' && after.cardText === st.cardText.replace('Vorderseite', 'Rückseite'), `${st.cardText} → ${after.cardText}`);
        check('Umdrehen: Fokus bleibt auf der Karte, Ansage „Rückseite: …“ in der Live-Region', after.active?.focus === 'card' && /^Rückseite: Demo-Rückseite/.test(after.live), `${after.active?.focus} | ${after.live}`);
        check('Rückseite: Bewertungsbuttons „Gewusst“/„Nicht gewusst“ sichtbar', after.hasRate && !after.hasFlipBar);
        check('Rückseite: Name der Karte beginnt mit „Rückseite: …“', /^Rückseite: Demo-Rückseite/.test(after.cardLabel), after.cardLabel);
        const t = await hit();
        check('Touch-Ziele Rückseite: Karte, Gewusst, Nicht gewusst, Schließen ≥ 44×44 px und nicht überdeckt', t.length === 4 && t.every((x) => x.w >= 44 && x.h >= 44 && x.hit), JSON.stringify(t));
        check('Rückseite: kein horizontaler Überlauf', after.overflowX <= 0);
        await shot('03-rueckseite-mobil');
      }
      if (flipCount === 2) check('Umdrehen auch über den Button „Umdrehen“ (Touch)', after.side === 'back');
    },
    rateBy: async (known) => { await tap(known ? '[data-action="known"]' : '[data-action="unknown"]'); },
  });
  s = await state();
  check('Sitzung läuft komplett durch → Ergebnisübersicht', s.phase === 'done' && /Ergebnis/.test(s.resultTitle) && /Geschafft/.test(s.resultTitle));
  check('Nicht gewusste Karten kamen wieder: 6 Bewertungen für 4 Karten (2 Wiederholungen)', touchRun.log.length === 6 && touchRun.log.filter((l) => l.repeat).length === 2, JSON.stringify(touchRun.log.map((l) => [l.id.slice(-1), l.repeat])));
  check('Ergebnis: „2 von 4 gewusst (50 %)“', s.summary === '2 von 4 gewusst (50 %)', s.summary);
  check('Ergebnis: Statistik Gewusst 2 / Nicht gewusst 2, „In der Wiederholung gelernt: 2“, 2 Karten zum Wiederholen', s.stats.join('|') === 'Gewusst2|Nicht gewusst2' && /: 2$/.test(s.relearned) && s.reviewCount === 2, `${s.stats.join('|')} | ${s.relearned} | ${s.reviewCount}`);
  check('Ergebnis: fertige Sitzung zeigt Fortschritt 4/4', s.pb.now === '4' && s.pb.max === '4', JSON.stringify(s.pb));
  check('Ergebnis: Fokus auf der Überschrift, kein Überlauf', s.active?.focus === 'result' && s.overflowX <= 0);
  await shot('04-ergebnis-mobil');
  const rec = await recorded();
  check('recordResult(itemId, correct): je Karte genau EINMAL, nur die erste Bewertung, in Reihenfolge', JSON.stringify(rec.filter((c) => c[0] !== 'finish')) === JSON.stringify(touchRun.firstRatings), JSON.stringify(rec));
  check('Sitzungsende (finish) genau einmal, nach den Bewertungen', rec.filter((c) => c[0] === 'finish').length === 1 && rec[rec.length - 1][0] === 'finish');

  // ================= Tastatur =================
  await tap('[data-action="restart"]');
  s = await state();
  check('„Nochmal üben“ startet neue Sitzung (Fokus auf Karte, 0/4)', s.phase === 'front' && s.active?.focus === 'card' && s.pb.now === '0');
  const before = (await recorded()).length;
  await press('Space');
  s = await state();
  check('Leertaste auf der Karte dreht um (genau einmal), Fokus bleibt auf der Karte', s.side === 'back' && s.active?.focus === 'card');
  await press('Enter');
  s = await state();
  check('Enter auf der Karte dreht wieder zurück (Vorderseite)', s.side === 'front');
  await press('Enter');
  s = await state();
  check('Enter dreht erneut um', s.side === 'back');
  await press('Tab');
  s = await state();
  check('Tab von der Karte → erster Bewertungsbutton („Nicht gewusst“) in logischer Reihenfolge', s.active?.action === 'unknown', JSON.stringify(s.active));
  await press('Enter');
  s = await state();
  check('Enter auf „Nicht gewusst“ bewertet; nächste Karte zeigt die Vorderseite; Fokus auf Karte', s.side === 'front' && s.active?.focus === 'card' && (await recorded()).length === before + 1);
  check('Live-Region: „Nicht gewusst. Die Karte kommt gleich wieder.“', /kommt gleich wieder/.test((await state()).live), s.live);

  // Tasten 1/2 und Pfeile
  await press('Space'); await press('2');
  s = await state();
  check('Taste „2“ = gewusst (Rückseite → nächste Karte)', s.side === 'front' && s.pb.now === '1' && (await recorded()).length === before + 2, `fertig ${s.pb.now}`);
  // Pfeile: wiederholte Karten werden bewertet, aber nicht erneut gemeldet
  for (const [key, known] of [['ArrowLeft', false], ['ArrowRight', true]]) {
    const s0 = await state(); const n0 = (await recorded()).length;
    await press('Space'); await press(key);
    s = await state();
    const n1 = (await recorded()).length;
    const liveOk = known ? /^Gewusst/.test(s.live) : /^Nicht gewusst/.test(s.live);
    check(`Pfeil ${known ? '→ = gewusst' : '← = nicht gewusst'} (${s0.isRepeat ? 'Wiederholung: nicht erneut gemeldet' : 'erste Bewertung: gemeldet'})`, (s.side === 'front' || s.phase === 'done') && liveOk && n1 === n0 + (s0.isRepeat ? 0 : 1), `${s.live} | ${n0}→${n1}`);
  }
  const recKeys = (await recorded()).slice(before).filter((c) => c[0] !== 'finish');
  check('Alle gemeldeten Bewertungen sind erste Bewertungen: keine Karte doppelt', new Set(recKeys.map((c) => c[0])).size === recKeys.length, JSON.stringify(recKeys));

  // Fokus verloren (z. B. nach Antippen des Hintergrunds): Leertaste auf dem Dokument dreht trotzdem um
  await evaluate('document.activeElement.blur()');
  await press('Space');
  s = await state();
  check('Leertaste ohne Fokus auf einem Element dreht die Karte um', s.side === 'back');
  await press('Escape');
  s = await state();
  check('Esc öffnet Abbruch-Dialog, Fokus auf „Weiterüben“', s.dialogOpen && s.dialogActive === 'dialog-continue');
  await press('Escape');
  s = await state();
  check('Esc im Dialog schließt ihn, Übung läuft weiter (Rückseite bleibt)', !s.dialogOpen && s.phase === 'back');
  await tap('[data-action="close"]');
  s = await state();
  check('× mit bewerteten Karten fragt nach (Dialog)', s.dialogOpen);
  const recBeforeQuit = (await recorded()).length;
  await tap('[data-action="dialog-quit"]');
  s = await state();
  check('„Beenden“ → Ergebnis der Teilrunde („Übung beendet“, „Offen“ angezeigt)', s.phase === 'done' && /Übung beendet/.test(s.resultTitle) && s.stats.some((t) => /^Offen/.test(t)), `${s.resultTitle} | ${s.stats.join('|')}`);
  const rec2 = await recorded();
  check('Abbruch meldet nur finish() zusätzlich (bereits bewertete Karten bleiben, nichts doppelt)', rec2.length === recBeforeQuit + 1 && rec2[rec2.length - 1][0] === 'finish', `${rec2.length - recBeforeQuit} neue Meldungen`);
  await tap('[data-action="done"]');
  check('„Fertig“ ruft onExit', await waitFor('document.body.textContent.includes("Übung beendet (Demo)")'));

  // ================= Alles gewusst: keine Wiederholung =================
  await send('Page.navigate', { url: `${origin}/?demo=fc&seed=2&gap=1` });
  await waitFor('!!document.querySelector(".fc-card")');
  let n = 0;
  while ((await state()).phase !== 'done' && n < 20) { await tap('.fc-card'); await tap('[data-action="known"]'); n += 1; }
  s = await state();
  check('Alles gewusst: genau 4 Bewertungen, „4 von 4 gewusst (100 %)“, keine Fehlerliste, kein „Wiederholung gelernt“', n === 4 && s.summary === '4 von 4 gewusst (100 %)' && s.reviewCount === 0 && s.relearned === null, `${n} | ${s.summary}`);

  // ================= Wiederholungsgrenze: immer „nicht gewusst“ =================
  await send('Page.navigate', { url: `${origin}/?demo=fc&seed=3&gap=1&maxRepeats=1` });
  await waitFor('!!document.querySelector(".fc-card")');
  n = 0;
  while ((await state()).phase !== 'done' && n < 30) { await tap('.fc-card'); await tap('[data-action="unknown"]'); n += 1; }
  s = await state();
  const recAll = await recorded();
  check('Immer „nicht gewusst“ mit maxRepeats=1: Sitzung endet (4 Karten × 2 = 8 Bewertungen), 4 Meldungen, „0 von 4 gewusst“', n === 8 && s.summary === '0 von 4 gewusst (0 %)' && recAll.filter((c) => c[0] !== 'finish').length === 4 && recAll.every((c) => c[0] === 'finish' || c[1] === false), `${n} | ${s.summary} | ${recAll.length}`);
  check('Ergebnis zeigt „Noch nicht sicher“-Hinweis', await evaluate('!!document.querySelector("[data-result=dropped]")'));

  // ================= Schmal (360 px) und Desktop =================
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: `${origin}/?demo=fc&seed=2&gap=1` });
  await waitFor('!!document.querySelector(".fc-card")');
  let narrowOk = true; let detail = '';
  for (let i = 0; i < 4; i += 1) {
    s = await state();
    if (s.overflowX > 0) { narrowOk = false; detail += ` Vorderseite${i + 1}:+${s.overflowX}px`; }
    await tap('.fc-card');
    s = await state();
    if (s.overflowX > 0) { narrowOk = false; detail += ` Rückseite${i + 1}:+${s.overflowX}px`; }
    if (i === 2) await shot('05-rueckseite-360');
    const t = await hit();
    if (!t.every((x) => x.w >= 44 && x.h >= 44 && x.hit)) { narrowOk = false; detail += ` Ziele${i + 1}:${JSON.stringify(t)}`; }
    await tap('[data-action="known"]');
  }
  check('360×640: kein Überlauf, Touch-Ziele ok (Vorder-/Rückseite, inkl. langer Texte)', narrowOk && (await state()).overflowX <= 0, detail);
  await shot('06-ergebnis-360');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Page.navigate', { url: `${origin}/?demo=fc&seed=3` });
  await waitFor('!!document.querySelector(".fc-card")');
  s = await state();
  check('Desktop 1280×800: Karte sichtbar, kein Überlauf', s.side === 'front' && s.overflowX <= 0);
  await evaluate('document.querySelector(".fc-card").click()');
  await shot('07-rueckseite-desktop');
  check('Keine JavaScript-Fehler im Browser', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 200));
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
