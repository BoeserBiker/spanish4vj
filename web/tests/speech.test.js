import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { MAX_SPEECH_CHARS, asSentence, createSpeaker, detectSpeech, pickGermanVoice, prepareSpeechText } from '../src/speech/speech.js';
import { openProgressStore } from '../src/storage/progress-store.js';
import { DEFAULT_SETTINGS } from '../src/storage/schema.js';
import { StorageValidationError } from '../src/core/errors.js';

/** Fake für window.speechSynthesis: protokolliert Aufrufe, Ereignisse löst der Test selbst aus. */
function fakeWin({ voices = [], throwOn = null } = {}) {
  const log = [];
  const synth = {
    spoken: [],
    getVoices: () => voices,
    speak(u) { if (throwOn === 'speak') throw new Error('not-allowed'); log.push(['speak', u.text]); this.spoken.push(u); },
    cancel() { if (throwOn === 'cancel') throw new Error('boom'); log.push(['cancel']); },
    listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
  };
  class Utterance { constructor(text) { this.text = text; } }
  return { win: { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance }, synth, log };
}
const DE = { name: 'Anna', lang: 'de-DE', localService: true };
const EN = { name: 'Sam', lang: 'en-US', localService: true };

test('Feature-Detection: ohne speechSynthesis/Utterance → nicht unterstützt, nichts wirft', () => {
  for (const win of [{}, undefined, null, { speechSynthesis: {} }, { speechSynthesis: { speak() {}, cancel() {} } }]) {
    assert.equal(detectSpeech(win), null);
  }
  const speaker = createSpeaker({ win: {} });
  assert.equal(speaker.supported, false);
  assert.equal(speaker.availability(), 'unsupported');
  assert.equal(speaker.canSpeak(), false);
  assert.equal(speaker.speak('Hallo'), false);
  assert.doesNotThrow(() => speaker.cancel());
  assert.equal(speaker.isSpeaking(), false);
  assert.equal(typeof speaker.subscribe(() => {}), 'function');
});

test('Zugriff auf speechSynthesis wirft (Getter) → wie nicht unterstützt', () => {
  const win = { get speechSynthesis() { throw new Error('blockiert'); } };
  assert.equal(createSpeaker({ win }).supported, false);
});

test('Stimmenwahl: de-DE vor anderen de-*, lokal vor Netzwerk, nie eine fremde Sprache', () => {
  const net = { name: 'Netz', lang: 'de-DE', localService: false };
  const at = { name: 'Hannes', lang: 'de-AT', localService: true };
  assert.equal(pickGermanVoice([EN, at, DE, net]), DE);
  assert.equal(pickGermanVoice([EN, at, net]), at, 'lokale Stimme schlägt Netzwerk-Stimme');
  assert.equal(pickGermanVoice([net, EN]), net);
  assert.equal(pickGermanVoice([EN, { lang: 'es-ES' }]), null);
  assert.equal(pickGermanVoice([{ lang: 'de_DE' }]).lang, 'de_DE', 'Unterstrich-Schreibweise (Android)');
  assert.equal(pickGermanVoice([{ lang: 'deu-DEU' }]), null, 'kein Fehlgriff auf Präfix „de…“');
  assert.equal(pickGermanVoice(undefined), null);
});

test('speak: Text bereinigt, Sprache de-DE, deutsche Stimme gesetzt, vorherige Ausgabe abgebrochen', () => {
  const { win, synth, log } = fakeWin({ voices: [EN, DE] });
  const speaker = createSpeaker({ win });
  assert.equal(speaker.availability(), 'ready');
  assert.equal(speaker.speak('  Hola,\n  ¿qué   tal?  ', { key: 'k1' }), true);
  const u = synth.spoken[0];
  assert.equal(u.text, 'Hola, ¿qué tal?');
  assert.equal(u.lang, 'de-DE');
  assert.equal(u.voice, DE);
  assert.deepEqual(log.map((l) => l[0]), ['cancel', 'speak'], 'vor dem Sprechen wird Laufendes abgebrochen');
  assert.equal(speaker.isSpeaking(), true);
  assert.equal(speaker.currentKey(), 'k1');
});

test('Ereignisse: onend beendet; veraltetes onend/onerror einer abgebrochenen Äußerung beendet die neue NICHT', () => {
  const { win, synth } = fakeWin({ voices: [DE] });
  const speaker = createSpeaker({ win });
  const states = [];
  speaker.subscribe((s) => states.push(`${s.speaking}:${s.key}`));
  speaker.speak('eins', { key: 'a' });
  speaker.speak('zwei', { key: 'b' });
  synth.spoken[0].onerror({ error: 'interrupted' });   // Chrome meldet das Abbrechen der alten Äußerung
  assert.equal(speaker.isSpeaking(), true);
  assert.equal(speaker.currentKey(), 'b');
  synth.spoken[1].onend();
  assert.equal(speaker.isSpeaking(), false);
  assert.equal(speaker.currentKey(), null);
  assert.deepEqual(states, ['true:a', 'true:b', 'false:null']);
});

test('cancel: beendet, meldet Zustand, ist ohne laufende Ausgabe still', () => {
  const { win } = fakeWin({ voices: [DE] });
  const speaker = createSpeaker({ win });
  const states = [];
  speaker.subscribe((s) => states.push(s.speaking));
  speaker.cancel();
  assert.deepEqual(states, []);
  speaker.speak('x');
  speaker.cancel();
  assert.deepEqual(states, [true, false]);
});

test('Hörer: ein werfender Hörer stört weder andere Hörer noch das Sprechen; unsubscribe wirkt', () => {
  const { win } = fakeWin({ voices: [DE] });
  const speaker = createSpeaker({ win });
  let got = 0;
  speaker.subscribe(() => { throw new Error('kaputt'); });
  const off = speaker.subscribe(() => { got += 1; });
  assert.equal(speaker.speak('x'), true);
  assert.equal(got, 1);
  off();
  speaker.cancel();
  assert.equal(got, 1);
});

test('Browser-API wirft (speak/cancel) → false/still, kein hängender Zustand', () => {
  const a = createSpeaker({ win: fakeWin({ voices: [DE], throwOn: 'speak' }).win });
  assert.equal(a.speak('x'), false);
  assert.equal(a.isSpeaking(), false);
  const b = createSpeaker({ win: fakeWin({ voices: [DE], throwOn: 'cancel' }).win });
  assert.doesNotThrow(() => b.cancel());
  assert.equal(b.speak('x'), false);
  assert.equal(b.isSpeaking(), false);
});

test('Stimmenliste: leer → es wird mit lang versucht; ohne deutsche Stimme → nicht vorlesen', () => {
  const loading = fakeWin({ voices: [] });
  const s1 = createSpeaker({ win: loading.win });
  assert.equal(s1.availability(), 'unknown');
  assert.equal(s1.canSpeak(), true);
  assert.equal(s1.speak('x'), true);
  assert.equal(loading.synth.spoken[0].lang, 'de-DE');
  assert.equal(loading.synth.spoken[0].voice, undefined);

  const noGerman = fakeWin({ voices: [EN] });
  const s2 = createSpeaker({ win: noGerman.win });
  assert.equal(s2.availability(), 'no-german-voice');
  assert.equal(s2.canSpeak(), false);
  assert.equal(s2.speak('x'), false, 'sonst würde ein englischer Sprecher deutschen Text vorlesen');
  assert.equal(noGerman.synth.spoken.length, 0);
});

test('voiceschanged: Hörer werden informiert (Stimmen kommen asynchron)', () => {
  const env = fakeWin({ voices: [] });
  const speaker = createSpeaker({ win: env.win });
  let calls = 0;
  speaker.subscribe(() => { calls += 1; });
  env.synth.listeners.voiceschanged();
  assert.equal(calls, 1);
});

test('Text: leer/kein String → nichts sprechen; lange Texte werden gekürzt', () => {
  assert.equal(asSentence('Frage?'), 'Frage?');
  assert.equal(asSentence('  Antwort  '), 'Antwort.');
  assert.equal(asSentence('A: Haus'), 'A: Haus.');
  assert.equal(asSentence(''), '');
  assert.equal(asSentence(null), '');
  const { win, synth } = fakeWin({ voices: [DE] });
  const speaker = createSpeaker({ win });
  for (const bad of ['', '   \n ', null, undefined, 42, {}]) assert.equal(speaker.speak(bad), false);
  assert.equal(synth.spoken.length, 0);
  assert.equal(prepareSpeechText('a'.repeat(5000)).length, MAX_SPEECH_CHARS);
  assert.equal(prepareSpeechText('kurz'), 'kurz');
});

test('Sprache pro Aufruf überschreibbar (z. B. es-ES), deutsche Stimme wird dann nicht erzwungen', () => {
  const { win, synth } = fakeWin({ voices: [DE] });
  const speaker = createSpeaker({ win });
  speaker.speak('hola', { lang: 'es-ES' });
  assert.equal(synth.spoken[0].lang, 'es-ES');
  assert.equal(synth.spoken[0].voice, undefined);
});

// ---------- Einstellungen im Profil ----------

function env() {
  const factory = new IDBFactory();
  let n = 0;
  return { factory, open: () => openProgressStore({ indexedDB: factory, now: () => 1_800_000_000_000, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` }) };
}

test('Einstellungen: Standard aus; speichern, neu öffnen (Reload) bleibt; je Profil getrennt', async () => {
  const e = env();
  let store = await e.open();
  const a = await store.createProfile({ displayName: 'A' });
  const b = await store.createProfile({ displayName: 'B' });
  assert.deepEqual(await store.progress(a.profileId).getSettings(), DEFAULT_SETTINGS);
  assert.deepEqual(await store.progress(a.profileId).saveSettings({ speechEnabled: true }), { speechEnabled: true });
  assert.equal((await store.progress(a.profileId).getSettings()).speechEnabled, true);
  assert.equal((await store.progress(b.profileId).getSettings()).speechEnabled, false, 'Profil B bleibt unberührt');
  await store.close();

  store = await e.open();
  assert.equal((await store.progress(a.profileId).getSettings()).speechEnabled, true, 'nach „Neustart“ erhalten');
  assert.equal((await store.progress(b.profileId).getSettings()).speechEnabled, false);
  await store.progress(a.profileId).saveSettings({ speechEnabled: false });
  assert.equal((await store.progress(a.profileId).getSettings()).speechEnabled, false);
  await store.close();
});

test('Einstellungen: Validierung (unbekanntes Feld, falscher Typ, kein Objekt) und Fortschritt bleibt unberührt', async () => {
  const store = await env().open();
  const p = await store.createProfile({ displayName: 'A' });
  const h = store.progress(p.profileId);
  await h.recordAnswer('A1-L01:mc:0', true);
  for (const bad of [{ speechEnabled: 'ja' }, { speechEnabled: 1 }, { evil: true }, null, [], 'x', undefined]) {
    assert.throws(() => h.saveSettings(bad), StorageValidationError, JSON.stringify(bad));
  }
  assert.equal((await h.getSettings()).speechEnabled, false, 'ungültige Werte wurden nicht gespeichert');
  await h.saveSettings({ speechEnabled: true });
  assert.equal((await h.listProgress()).length, 1, 'Einstellungen landen nicht im Fortschritt');
  assert.deepEqual((await h.listProgress()).map((r) => r.itemId), ['A1-L01:mc:0']);
  assert.equal((await h.getSummary()).correctTotal, 1);
  await store.close();
});

test('Einstellungen: schnelle Folge von Änderungen geht nicht verloren (Warteschlange)', async () => {
  const store = await env().open();
  const p = await store.createProfile({ displayName: 'A' });
  const h = store.progress(p.profileId);
  await Promise.all([h.saveSettings({ speechEnabled: true }), h.saveSettings({ speechEnabled: false }), h.saveSettings({ speechEnabled: true })]);
  assert.equal((await h.getSettings()).speechEnabled, true);
  await store.close();
});

test('Einstellungen: nach Löschen startet ein neues Profil mit Standardwerten', async () => {
  const e = env();
  const store = await e.open();
  const p = await store.createProfile({ displayName: 'A' });
  const h = store.progress(p.profileId);
  await h.saveSettings({ speechEnabled: true });
  await store.deleteProfile(p.profileId);
  const again = await store.createProfile({ displayName: 'A' });
  assert.equal((await store.progress(again.profileId).getSettings()).speechEnabled, false, 'neues Profil startet mit Standard');
  await store.close();
});
