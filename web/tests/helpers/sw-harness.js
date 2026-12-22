/**
 * Lädt das echte Service-Worker-Skript (src/sw/service-worker.js) in eine vm-Sandbox mit
 * nachgebauter Cache Storage, fetch, clients und Event-Dispatch – so wie es der Build als sw.js
 * ausliefert (Konfigurationszeile + Quelltext).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const swSource = await readFile(path.join(web, 'src/sw/service-worker.js'), 'utf8');

const keyOf = (req) => (typeof req === 'string' ? req : req.url);
const stripSearch = (u) => { const x = new URL(u); x.search = ''; x.hash = ''; return x.href; };

class FakeCache {
  constructor(storage) { this.storage = storage; this.entries = new Map(); }
  async match(req, opts = {}) {
    const key = opts.ignoreSearch ? stripSearch(keyOf(req)) : keyOf(req);
    for (const [k, res] of this.entries) {
      if ((opts.ignoreSearch ? stripSearch(k) : k) === key) return res.clone();
    }
    return undefined;
  }
  async put(req, res) { this.entries.set(keyOf(req), res.clone()); }
  async addAll(reqs) {
    const fetched = [];
    for (const r of reqs) {
      const res = await this.storage.fetch(r);
      if (!res.ok) throw new TypeError(`addAll: ${keyOf(r)} -> ${res.status}`);
      fetched.push([r, res]);
    }
    for (const [r, res] of fetched) await this.put(r, res);
  }
  async keys() { return [...this.entries.keys()].map((u) => new Request(u)); }
}

class FakeCacheStorage {
  constructor(fetchFn) { this.fetch = fetchFn; this.map = new Map(); }
  async open(name) { if (!this.map.has(name)) this.map.set(name, new FakeCache(this)); return this.map.get(name); }
  async has(name) { return this.map.has(name); }
  async keys() { return [...this.map.keys()]; }
  async delete(name) { return this.map.delete(name); }
  async match(req, opts) {
    for (const c of this.map.values()) { const r = await c.match(req, opts); if (r) return r; }
    return undefined;
  }
}

/**
 * @param {object} o
 * @param {string} o.scope       z. B. 'https://user.github.io/spanish4vj/'
 * @param {object} o.config      {version, buildId, precache}
 * @param {(req: Request) => Promise<Response>} [o.network]  Netz; Standard: 200 mit URL als Body
 */
export function loadServiceWorker({ scope, config, network }) {
  const state = { online: true, fetchLog: [], skipWaiting: 0, claimed: 0 };
  const defaultNet = async (req) => new Response(`net:${keyOf(req)}`, { status: 200 });
  const fetchFn = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    state.fetchLog.push(req.url);
    if (!state.online) throw new TypeError('Failed to fetch (offline)');
    return (network || defaultNet)(req);
  };
  const caches = new FakeCacheStorage(fetchFn);
  const listeners = {};
  const self = {
    __S4VJ_SW_CONFIG__: config,
    registration: { scope },
    location: new URL('sw.js', scope),
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    skipWaiting: async () => { state.skipWaiting += 1; },
    clients: { claim: async () => { state.claimed += 1; } },
  };
  const ctx = vm.createContext({
    self, caches, fetch: fetchFn, URL, Request, Response, Headers, Set, Map, Promise, console,
  });
  vm.runInContext(swSource, ctx, { filename: 'sw.js' });

  async function dispatch(type, props = {}) {
    const waits = [];
    let responded = null;
    const ev = {
      ...props,
      waitUntil: (p) => waits.push(p),
      respondWith: (p) => { if (responded) throw new Error('respondWith twice'); responded = Promise.resolve(p); },
    };
    for (const fn of listeners[type] || []) fn(ev);
    await Promise.all(waits);
    return { responded: responded !== null, response: responded ? await responded : undefined };
  }

  return {
    state,
    caches,
    install: () => dispatch('install'),
    activate: () => dispatch('activate'),
    message: (data, source) => dispatch('message', { data, source }),
    /** @param {string} url  @param {{mode?: string, method?: string}} [o] */
    fetch: (url, { mode = 'no-cors', method = 'GET', destination = '' } = {}) => {
      const request = new Request(url, { method });
      // mode/destination sind auf echten Requests read-only und nicht frei setzbar -> Proxy
      const proxied = new Proxy(request, {
        get: (t, k) => (k === 'mode' ? mode : k === 'destination' ? destination : Reflect.get(t, k, t)),
      });
      return dispatch('fetch', { request: proxied });
    },
  };
}
