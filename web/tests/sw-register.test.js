import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerServiceWorker } from '../src/sw/register.js';

/** Minimaler Nachbau von navigator.serviceWorker / Registration / ServiceWorker. */
function fakeWorker(state = 'installing') {
  const w = new EventTarget();
  w.state = state;
  w.messages = [];
  w.postMessage = (m) => w.messages.push(m);
  w.setState = (s) => { w.state = s; w.dispatchEvent(new Event('statechange')); };
  return w;
}

function fakeContainer({ controller = null, waiting = null } = {}) {
  const c = new EventTarget();
  c.controller = controller;
  c.calls = [];
  const reg = new EventTarget();
  reg.waiting = waiting;
  reg.installing = null;
  reg.updates = 0;
  reg.update = async () => { reg.updates += 1; };
  c.register = async (url, opts) => { c.calls.push({ url, opts }); return reg; };
  c.reg = reg;
  c.newVersion = () => {
    const w = fakeWorker();
    reg.installing = w;
    reg.dispatchEvent(new Event('updatefound'));
    return w;
  };
  return c;
}

test('registriert sw.js relativ zur Basis mit passendem Scope (GitHub-Pages-Unterpfad)', async () => {
  const container = fakeContainer();
  await registerServiceWorker({ baseUrl: '/spanish4vj/', container, onUpdateReady: () => {} });
  assert.deepEqual(container.calls, [{ url: '/spanish4vj/sw.js', opts: { scope: '/spanish4vj/', updateViaCache: 'none' } }]);
});

test('ohne Service-Worker-Unterstützung: kein Fehler, Rückgabe null', async () => {
  assert.equal(await registerServiceWorker({ baseUrl: '/', container: undefined, onUpdateReady: () => {} }), null);
});

test('Erstinstallation (noch kein Controller) löst KEINEN Update-Hinweis aus', async () => {
  const container = fakeContainer({ controller: null });
  const seen = [];
  await registerServiceWorker({ baseUrl: '/', container, onUpdateReady: (u) => seen.push(u) });
  container.newVersion().setState('installed');
  assert.equal(seen.length, 0);
});

test('neue Version installiert während eine alte aktiv ist → Update-Hinweis', async () => {
  const container = fakeContainer({ controller: fakeWorker('activated') });
  const seen = [];
  await registerServiceWorker({ baseUrl: '/', container, onUpdateReady: (u) => seen.push(u) });
  const w = container.newVersion();
  w.setState('installing');
  assert.equal(seen.length, 0);
  w.setState('installed');
  assert.equal(seen.length, 1);
});

test('bereits wartende Version beim Start → sofort Update-Hinweis', async () => {
  const waiting = fakeWorker('installed');
  const container = fakeContainer({ controller: fakeWorker('activated'), waiting });
  const seen = [];
  await registerServiceWorker({ baseUrl: '/', container, onUpdateReady: (u) => seen.push(u) });
  assert.equal(seen.length, 1);
});

test('apply(): schickt SKIP_WAITING an die neue Version und lädt nach controllerchange genau einmal neu', async () => {
  const container = fakeContainer({ controller: fakeWorker('activated') });
  let update;
  let reloads = 0;
  await registerServiceWorker({
    baseUrl: '/', container, onUpdateReady: (u) => { update = u; }, reload: () => { reloads += 1; },
  });
  const w = container.newVersion();
  w.setState('installed');
  update.apply();
  assert.deepEqual(w.messages, [{ type: 'SKIP_WAITING' }]);
  container.dispatchEvent(new Event('controllerchange'));
  container.dispatchEvent(new Event('controllerchange'));
  assert.equal(reloads, 1);
});

test('controllerchange ohne Nutzer-Bestätigung (z. B. erste Übernahme) lädt NICHT neu', async () => {
  const container = fakeContainer({ controller: null });
  let reloads = 0;
  await registerServiceWorker({ baseUrl: '/', container, onUpdateReady: () => {}, reload: () => { reloads += 1; } });
  container.dispatchEvent(new Event('controllerchange'));
  assert.equal(reloads, 0);
});

test('checkForUpdate() fragt den Server; Fehler (offline) werden geschluckt', async () => {
  const container = fakeContainer();
  const api = await registerServiceWorker({ baseUrl: '/', container, onUpdateReady: () => {} });
  await api.checkForUpdate();
  assert.equal(container.reg.updates, 1);
  container.reg.update = async () => { throw new TypeError('offline'); };
  await api.checkForUpdate(); // darf nicht werfen
});
