/*
 * Spanish4VJ – Service Worker (klassisches Skript, keine ES-Module → läuft auch auf älteren iOS).
 *
 * Der Build (web/build/vite-plugin-sw.js) schreibt dist/sw.js als
 *   self.__S4VJ_SW_CONFIG__ = { version, buildId, precache: [relative Pfade] };
 *   + dieser Quelltext
 *
 * Strategie (Konzept §4.3, §7.1):
 *  - Precache der App-Shell beim install in einen versionierten Cache 's4vj-shell-<version>'.
 *  - activate: alte 's4vj-shell-*'-Caches löschen, Clients übernehmen.
 *  - Navigation im Scope → gecachte index.html (App-Shell), auch für Deep-Links und ?source=…
 *  - Vorgecachte statische Dateien → cache-first.
 *  - data/** (manifest.json, *.s4vj) → NICHT abfangen, NIE cachen (network-only; Container
 *    speichert die App selbst verschlüsselt in IndexedDB).
 *  - Alles andere → Netz, ohne Laufzeit-Cache. Es wird nie eine Antwort zur Laufzeit gecacht,
 *    damit niemals Klartext-Inhalte in der Cache Storage landen.
 *  - Kein automatisches skipWaiting: Die App zeigt einen Update-Hinweis und schickt erst nach
 *    Bestätigung {type: 'SKIP_WAITING'}.
 *
 * Alle Pfade werden relativ zu registration.scope aufgelöst → funktioniert unter jedem
 * GitHub-Pages-Unterpfad (z. B. /spanish4vj/) und unter '/'.
 */
'use strict';

(function s4vjServiceWorker() {
  var CONFIG = self.__S4VJ_SW_CONFIG__;
  if (!CONFIG || !Array.isArray(CONFIG.precache)) {
    throw new Error('S4VJ SW: Konfiguration fehlt (sw.js nicht über den Build erzeugt?)');
  }

  var CACHE_PREFIX = 's4vj-shell-';
  var CACHE_NAME = CACHE_PREFIX + CONFIG.version;
  var SCOPE = new URL(self.registration.scope);
  var SHELL_URL = new URL('index.html', SCOPE).href;
  var NETWORK_ONLY_PREFIXES = ['data/'];

  var PRECACHE_URLS = CONFIG.precache.map(function (p) { return new URL(p, SCOPE).href; });
  var PRECACHED = new Set(PRECACHE_URLS);

  /** Pfad relativ zum Scope oder null, wenn außerhalb (andere Origin / anderer Pfad). */
  function scopedPath(url) {
    if (url.origin !== SCOPE.origin) return null;
    if (url.pathname.indexOf(SCOPE.pathname) !== 0) return null;
    return url.pathname.slice(SCOPE.pathname.length);
  }

  function withoutSearch(url) {
    return url.origin + url.pathname;
  }

  function fromShellCache(href) {
    return caches.open(CACHE_NAME).then(function (cache) { return cache.match(href); });
  }

  function offlinePage() {
    return new Response(
      '<!doctype html><html lang="de"><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width, initial-scale=1">'
      + '<title>Spanish 4 VJ – offline</title>'
      + '<p style="font-family:system-ui;padding:2rem">Du bist offline und die App ist auf diesem Gerät '
      + 'noch nicht gespeichert. Bitte einmal mit Internet öffnen.</p></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }

  self.addEventListener('install', function (event) {
    event.waitUntil(
      caches.open(CACHE_NAME).then(function (cache) {
        // cache: 'reload' umgeht den HTTP-Cache (GitHub Pages: max-age=600), damit nie eine
        // veraltete Datei in einen neuen Versions-Cache gerät.
        return cache.addAll(PRECACHE_URLS.map(function (u) { return new Request(u, { cache: 'reload' }); }));
      }),
    );
  });

  self.addEventListener('activate', function (event) {
    event.waitUntil(
      caches.keys()
        .then(function (names) {
          return Promise.all(names
            .filter(function (n) { return n.indexOf(CACHE_PREFIX) === 0 && n !== CACHE_NAME; })
            .map(function (n) { return caches.delete(n); }));
        })
        .then(function () { return self.clients.claim(); }),
    );
  });

  self.addEventListener('message', function (event) {
    var data = event.data || {};
    if (data.type === 'SKIP_WAITING') {
      event.waitUntil(self.skipWaiting());
    } else if (data.type === 'GET_VERSION' && event.source) {
      event.source.postMessage({ type: 'VERSION', version: CONFIG.version, buildId: CONFIG.buildId });
    }
  });

  self.addEventListener('fetch', function (event) {
    var request = event.request;
    if (request.method !== 'GET') return;

    var url = new URL(request.url);
    var rel = scopedPath(url);
    if (rel === null || rel === 'sw.js') return;
    for (var i = 0; i < NETWORK_ONLY_PREFIXES.length; i += 1) {
      if (rel.indexOf(NETWORK_ONLY_PREFIXES[i]) === 0) return; // network-only, nie cachen
    }

    var key = withoutSearch(url);
    if (PRECACHED.has(key) && key !== SHELL_URL) {
      // cache-first für statische Assets (auch wenn per Navigation geöffnet)
      event.respondWith(fromShellCache(key).then(function (hit) { return hit || fetch(request); }));
      return;
    }

    if (request.mode === 'navigate') {
      event.respondWith(
        fromShellCache(SHELL_URL).then(function (shell) {
          return shell || fetch(request).catch(offlinePage);
        }),
      );
    }
    // sonstige Anfragen: Browser-Standard (Netz), kein Laufzeit-Cache
  });
}());
