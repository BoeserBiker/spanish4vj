#!/usr/bin/env node
/**
 * E2E-Check der Multiple-Choice-Übung in echtem (headless) Chrome per CDP – mobil emuliert
 * (390×844, Touch) und per Tastatur. Nutzt die synthetische Demo (src/exercises/mc-demo.js),
 * also keine echten Lerninhalte.
 *
 * Geprüft wird u. a.: komplette Sitzung per Touch, komplette Sitzung per Tastatur, sofortiges
 * Feedback (richtig/falsch + Erklärung), Ergebnisübersicht, gemeldete recordResult-Aufrufe,
 * Fokusführung, ARIA-Attribute, Touch-Zielgrößen (≥ 44 px, nicht überdeckt), kein horizontaler
 * Überlauf (auch bei 360 px), Abbruch-Dialog (Esc), Desktop-Smoke.
 *
 * Aufruf (in web/):  node scripts/check-mc.mjs [--shots <ordner>]   (CHROME_PATH überschreibt den Chrome-Pfad)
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

// Richtige Antworten der Demo-Fragen (Inhalt, nicht Position – die Optionen werden gemischt).
const CORRECT = {
  0: 'Option A0', 1: 'Option B1', 2: 'Mittellange Option', 3: 'Option D3', 4: 'Option A4',
};

const vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
await vite.listen();
const origin = vite.resolvedUrls.local[0].replace(/\/$/, '');

const profileDir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 's4vj-mc-'));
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
    const q = document.querySelector('.mc-question');
    const opts = [...document.querySelectorAll('.mc-opt')].map((l) => ({
      text: l.querySelector('.mc-opt__text').textContent, checked: l.querySelector('input').checked,
      disabled: l.querySelector('input').disabled, cls: l.className, badge: l.querySelector('.mc-opt__badge')?.textContent || null,
    }));
    const fb = document.querySelector('.mc-feedback');
    const nextBtn = document.querySelector('[data-action="next"]');
    const ae = document.activeElement;
    return {
      phase: document.querySelector('.mc')?.dataset.phase,
      question: q ? q.textContent.replace(/^Frage \\d+ von \\d+: /, '') : null,
      qNum: q ? Number((q.textContent.match(/^Frage (\\d+) von/) || [])[1]) : null,
      opts, hasFb: !!fb, fbKind: fb?.dataset.feedback || null, fbText: fb?.textContent.trim() || null,
      describedBy: nextBtn?.getAttribute('aria-describedby') || null,
      describedText: nextBtn && nextBtn.getAttribute('aria-describedby') ? document.getElementById(nextBtn.getAttribute('aria-describedby'))?.textContent.trim() : null,
      active: ae ? { tag: ae.tagName, action: ae.dataset?.action || null, focus: ae.dataset?.focus || null, type: ae.type || null } : null,
      hint: document.querySelector('.mc-hint')?.textContent || '',
      checkDisabled: document.querySelector('[data-action="check"]')?.getAttribute('aria-disabled') || null,
      pb: (() => { const p = document.querySelector('[role=progressbar]'); return p && { now: p.getAttribute('aria-valuenow'), max: p.getAttribute('aria-valuemax'), text: p.getAttribute('aria-valuetext') }; })(),
      dialogOpen: !!document.querySelector('dialog[open]'),
      dialogActive: document.querySelector('dialog[open]') ? (document.activeElement?.dataset?.action || null) : null,
      summary: document.querySelector('[data-result="summary"]')?.textContent || null,
      resultTitle: document.querySelector('[data-focus="result"]')?.textContent || null,
      reviewCount: document.querySelectorAll('.mc-review__item').length,
      stats: [...document.querySelectorAll('.mc-stat')].map((s) => s.textContent.replace(/\\s+/g, ' ').trim()),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  const recorded = () => evaluate('JSON.parse(JSON.stringify(globalThis.__mcRecorded || []))');
  const nOf = (s) => Number((s.question.match(/Demo-Frage (\d)/) || [])[1]);
  const idxOf = (s, text) => s.opts.findIndex((o) => o.text === text);
  const wrongIdxOf = (s) => s.opts.findIndex((o) => o.text !== CORRECT[nOf(s)]);

  // ================= Mobil: 390×844, Touch =================
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.navigate', { url: `${origin}/?demo=mc&seed=1` });
  check('Demo geladen (mobil 390×844)', await waitFor('!!document.querySelector(".mc-question")'));
  let s = await state();
  check('Start: Frage 1 von 5, Phase „question“, Fortschrittsbalken ARIA', s.phase === 'question' && s.qNum === 1 && s.pb.now === '0' && s.pb.max === '5' && /0 von 5/.test(s.pb.text), JSON.stringify(s.pb));
  check('Start: 4 Radio-Optionen in einer fieldset-Gruppe (ARIA-Name = Frage)', s.opts.length === 4 && await evaluate(`(() => { const f = document.querySelector('fieldset'); return f && document.getElementById(f.getAttribute('aria-labelledby')) === document.querySelector('.mc-question') && f.querySelectorAll('input[type=radio]').length === 4; })()`));
  check('Start: Fokus liegt auf der Frage (Screenreader liest sie vor)', s.active?.focus === 'question');
  check('Start: „Prüfen“ ist aria-disabled', s.checkDisabled === 'true');
  check('Kein horizontaler Überlauf (390 px)', s.overflowX <= 0, `overflow ${s.overflowX}`);
  await shot('01-frage-mobil');

  // Touch-Ziele: Größe ≥ 44 und nicht von der festen Leiste überdeckt
  const hitTargets = await evaluate(`(() => {
    const list = [...document.querySelectorAll('.mc button, .mc label.mc-opt')];
    return list.map((el) => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { what: el.dataset.action || el.className, w: Math.round(r.width), h: Math.round(r.height), hit: el === top || el.contains(top) }; });
  })()`);
  const small = hitTargets.filter((t) => t.w < 44 || t.h < 44);
  const covered = hitTargets.filter((t) => !t.hit);
  check('Touch-Ziele: alle Buttons/Optionen ≥ 44×44 px', hitTargets.length >= 6 && small.length === 0, small.length ? JSON.stringify(small) : `${hitTargets.length} Ziele`);
  check('Touch-Ziele: nicht überdeckt (Treffertest in der Mitte)', covered.length === 0, covered.length ? JSON.stringify(covered) : '');

  // Prüfen ohne Auswahl → Hinweis, keine Wertung
  await tap('[data-action="check"]');
  s = await state();
  check('„Prüfen“ ohne Auswahl: Hinweis (role=status), keine Wertung', /wähle zuerst/.test(s.hint) && s.phase === 'question' && (await recorded()).length === 0);

  // Komplette Sitzung per Touch: richtig, falsch, richtig, falsch, richtig
  const plan = [true, false, true, false, true];
  const expected = [];
  for (let i = 0; i < plan.length; i += 1) {
    s = await state();
    const n = nOf(s);
    const pick = plan[i] ? idxOf(s, CORRECT[n]) : wrongIdxOf(s);
    await tap(`.mc-opt[data-index="${pick}"]`);
    s = await state();
    if (i === 0) check('Auswahl per Tippen: Option markiert, „Prüfen“ aktiv', s.opts[pick].checked && s.checkDisabled === 'false');
    await tap('[data-action="check"]');
    s = await state();
    expected.push([`DEMO-L01:mc:${n}`, plan[i]]);
    const okFb = s.phase === 'feedback' && s.fbKind === (plan[i] ? 'correct' : 'wrong');
    check(`Frage ${i + 1}: sofortiges Feedback ${plan[i] ? 'richtig' : 'falsch'}`, okFb, s.fbText?.slice(0, 70));
    if (i === 0) {
      check('Feedback: Fokus auf „Weiter“, beschreibt das Feedback (aria-describedby)', s.active?.action === 'next' && s.describedBy && /Richtig/.test(s.describedText));
      check('Feedback richtig: Option mit Symbol+Text „✓ Richtig“, alle Optionen gesperrt', s.opts.some((o) => /✓ Richtig/.test(o.badge || '')) && s.opts.every((o) => o.disabled));
      check('Fortschrittsbalken nach Antwort 1/5', s.pb.now === '1');
    }
    if (n === 0) check(`Frage ${i + 1} (ohne Erklärung im Inhalt): keine leere Erklärung angezeigt`, !/Demo-Erklärung/.test(s.fbText) && !(await evaluate('!!document.querySelector(".mc-feedback__explanation")')));
    if (!plan[i]) {
      check(`Frage ${i + 1}: falsch zeigt richtige Lösung + Erklärung + „Deine Antwort“`,
        s.fbText.includes(CORRECT[n]) && /Demo-Erklärung/.test(s.fbText) && s.opts.some((o) => /✗ Deine Antwort/.test(o.badge || '')) && s.opts.some((o) => /✓ Richtig/.test(o.badge || '')), s.fbText.slice(0, 90));
      if (i === 1) { check('Kein horizontaler Überlauf im Feedback', (await state()).overflowX <= 0); await shot('02-feedback-falsch-mobil'); }
    }
    if (i === 2) await shot('03-lange-texte-mobil');
    await tap('[data-action="next"]');
  }
  s = await state();
  check('Sitzung läuft komplett durch → Ergebnisübersicht', s.phase === 'done' && /Ergebnis/.test(s.resultTitle));
  check('Ergebnis: „3 von 5 richtig (60 %)“', s.summary === '3 von 5 richtig (60 %)', s.summary);
  check('Ergebnis: Fehlerliste mit 2 Einträgen, Statistik Richtig 3 / Falsch 2', s.reviewCount === 2 && s.stats.join('|') === 'Richtig3|Falsch2', s.stats.join('|'));
  check('Ergebnis: Fokus auf der Überschrift', s.active?.focus === 'result');
  check('Ergebnis: kein horizontaler Überlauf', s.overflowX <= 0);
  await shot('04-ergebnis-mobil');
  const rec = await recorded();
  check('recordResult(itemId, correct) für jede Antwort genau einmal gemeldet', JSON.stringify(rec.filter((c) => c[0] !== 'finish')) === JSON.stringify(expected), JSON.stringify(rec));
  check('Sitzungsende gemeldet (finish) genau einmal, nach den Antworten', rec.filter((c) => c[0] === 'finish').length === 1 && rec[rec.length - 1][0] === 'finish');

  // ================= Tastatur: Nochmal üben =================
  await tap('[data-action="restart"]');
  s = await state();
  check('„Nochmal üben“ startet neue Sitzung (Frage 1, Fokus auf Frage)', s.phase === 'question' && s.qNum === 1 && s.active?.focus === 'question');
  const before = (await recorded()).length;
  await press('Tab');
  s = await state();
  check('Tab von der Frage → erste Antwort (Radio) fokussiert', s.active?.tag === 'INPUT' && s.active?.type === 'radio');
  await press('ArrowDown');
  s = await state();
  check('Pfeiltaste wählt die nächste Option (native Radiogruppe)', s.opts.filter((o) => o.checked).length === 1 && s.opts[1].checked);
  await press('Enter');
  s = await state();
  check('Enter in der Auswahl prüft', s.phase === 'feedback' && (await recorded()).length === before + 1);
  await press('Enter');
  s = await state();
  check('Enter auf „Weiter“ → nächste Frage, Fokus auf Frage', s.phase === 'question' && s.qNum === 2 && s.active?.focus === 'question');

  // Esc → Abbruch-Dialog
  await press('Escape');
  s = await state();
  check('Esc öffnet Abbruch-Dialog, Fokus auf „Weiterüben“', s.dialogOpen && s.dialogActive === 'dialog-continue');
  await press('Escape');
  s = await state();
  check('Esc im Dialog schließt ihn, Übung läuft weiter', !s.dialogOpen && s.phase === 'question' && s.qNum === 2);
  await press('1'); await press('Enter');
  s = await state();
  check('Taste „1“ wählt Option 1, Enter prüft', s.phase === 'feedback' && s.opts[0].checked);
  await press('Enter');
  // × → Dialog → Beenden
  await tap('[data-action="close"]');
  s = await state();
  check('× mit beantworteten Fragen fragt nach (Dialog)', s.dialogOpen);
  await tap('[data-action="dialog-quit"]');
  s = await state();
  check('„Beenden“ → Ergebnis der Teilrunde (2 von 5 beantwortet, „Offen“ angezeigt)', s.phase === 'done' && /Übung beendet/.test(s.resultTitle) && s.stats.some((t) => /^Offen3/.test(t)), `${s.resultTitle} | ${s.stats.join('|')}`);
  const rec2 = await recorded();
  check('Abbruch meldet die beantworteten Fragen (2) und finish() (insgesamt 2 finish)', rec2.filter((c) => c[0] === 'finish').length === 2 && rec2.length === rec.length + 3, `${rec2.length - rec.length} neue Meldungen`);
  await tap('[data-action="done"]');
  check('„Fertig“ ruft onExit', await waitFor('document.body.textContent.includes("Übung beendet (Demo)")'));

  // ================= Schmal (360 px) und Desktop =================
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: `${origin}/?demo=mc&seed=2` });
  await waitFor('!!document.querySelector(".mc-question")');
  let narrowOk = true; let detail = '';
  for (let i = 0; i < 5; i += 1) {
    s = await state();
    if (s.overflowX > 0) { narrowOk = false; detail += ` Frage${i + 1}:+${s.overflowX}px`; }
    await tap(`.mc-opt[data-index="0"]`); await tap('[data-action="check"]');
    s = await state();
    if (s.overflowX > 0) { narrowOk = false; detail += ` Feedback${i + 1}:+${s.overflowX}px`; }
    await tap('[data-action="next"]');
  }
  check('360×640: kein horizontaler Überlauf in Frage/Feedback/Ergebnis', narrowOk && (await state()).overflowX <= 0, detail);
  await shot('05-ergebnis-360');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Page.navigate', { url: `${origin}/?demo=mc&seed=3` });
  await waitFor('!!document.querySelector(".mc-question")');
  s = await state();
  check('Desktop 1280×800: Übung sichtbar, kein Überlauf', s.opts.length === 4 && s.overflowX <= 0);
  await shot('06-frage-desktop');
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
