# Spanish 4 VJ – PWA-Grundgerüst

Private Spanisch-Lern-App (PWA) für zwei Personen mit getrennten Lernständen. Gehostet wird sie
öffentlich über GitHub Pages. Die Lerninhalte liegen dort **nur verschlüsselt** und werden in der
App einmalig mit einer gemeinsamen Passphrase freigeschaltet.

> **Stand:** `eb2f2f5` (Branch `container-unlock`, Arbeitsbaum sauber), 2026-12-23.
> Laufend: PWA mit Manifest, Service Worker (Offline, Update), Profil- und Lernstands-Speicher
> (`storage/progress-store.js`), Übungen (MC/Karteikarten), Export/Import mit Prüfsummen, Vorlesen
> sowie Laden und Freischaltung verschlüsselter Inhalte.
> Automatische Prüfungen am Stand: 19/19 (Inhalte), 48/48 (Export/Import), 17/17 (Offline/Update) —
> headless Chrome auf dem Desktop, kein iPhone.
> Nicht enthalten: das verschlüsselte Inhaltspaket, die Veröffentlichung über GitHub Pages und der
> Krypto-Lebenszyklus (Lock, Passphrase ändern, Profil löschen). `web/src/profiles/profiles.js` ist
> ein Platzhalter-Modul und nicht Teil des Laufwegs.
> Das Repo enthält **keine** Inhalte und **keine** Rohdaten.

## Schnellstart

Voraussetzung: Node.js ≥ 22 (getestet mit Node 26) und npm.

```bash
cd web
npm install
npm run dev        # Entwicklungsserver: http://localhost:5173/
npm test           # Unit-Tests (node --test)
npm run build      # Produktions-Build nach web/dist/
npm run preview    # Build lokal ausliefern: http://localhost:4173/
```

Build für GitHub Pages unter dem finalen Unterpfad (`spanish4vj` → `/spanish4vj/`, siehe „Offene Fragen“ 3):

```bash
S4VJ_BASE=/spanish4vj/ S4VJ_BUILD_ID=$(git rev-parse --short HEAD) npm run build
```

## Manifest prüfen

- **DevTools:** `npm run dev` → Chrome DevTools › *Application* › *Manifest*. Name, Icons und
  `display: standalone` werden angezeigt, unter *Installability* stehen keine Fehler.
- **Automatisch (headless Chrome per CDP):**
  ```bash
  node scripts/check-pwa.mjs http://127.0.0.1:5173/
  ```
  Ausgabe: Manifest-URL, Parser-Fehler (`Page.getAppManifest`) und Installierbarkeitsfehler
  (`Page.getInstallabilityErrors`). Liegt kein Manifest vor oder gibt es kritische Fehler, endet
  das Skript mit Exit-Code 1.
- **Lighthouse:** Seit Lighthouse 12 gibt es keine eigene „PWA“-Kategorie mehr. Die Manifest- und
  Installierbarkeitsprüfung findet man in DevTools › *Application*. Mit Lighthouse 11 lässt sich
  die PWA-Kategorie noch ausführen (siehe „Offline-Betrieb testen“).

## Offline-Betrieb (Service Worker)

Nach dem ersten Besuch funktioniert die App vollständig offline.

- **Erzeugung:** Beim `vite build` schreibt das Plugin `web/build/vite-plugin-sw.js` die Datei
  `dist/sw.js`. Sie besteht aus der Konfiguration (Version + Precache-Liste aus der tatsächlichen
  Build-Ausgabe) und `src/sw/service-worker.js`. Im Dev-Server ist kein Service Worker aktiv.
- **Precache (App-Shell):** `index.html`, gehashte JS/CSS aus `assets/`, `manifest.webmanifest`
  und alle Icons. Ausgenommen sind `data/**`, `*.map`, `sw.js` und Dotfiles.
- **Versionierung:** Der Cache heißt `s4vj-shell-<S4VJ_BUILD_ID>-<Inhalts-Hash>`. Bei `activate`
  werden alle älteren `s4vj-shell-*`-Caches gelöscht.
- **Strategie:** Vorgecachte Dateien kommen cache-first. Navigationen im Scope (auch Deep-Links
  und `?source=…`) bekommen die gecachte `index.html` als App-Shell.
  **`data/` (verschlüsselte Pakete, `manifest.json`) wird nie abgefangen und nie gecacht.** Auch
  sonst wird zur Laufzeit nichts in den Cache geschrieben, Klartext kann also nicht in der Cache
  Storage landen. Die entschlüsselten Inhalte verwaltet die App selbst (IndexedDB, verschlüsselt).
- **Pfade/GitHub Pages:** Registriert wird über `import.meta.env.BASE_URL`, also
  `<S4VJ_BASE>sw.js` mit Scope `<S4VJ_BASE>`. Im SW werden alle URLs relativ zu
  `registration.scope` aufgelöst. Das funktioniert unter `/` und unter jedem Unterpfad.
- **Update-Hinweis:** Eine neue Version installiert sich im Hintergrund und wartet. Die App zeigt
  dann das Banner „Neue Version der App verfügbar“. *Jetzt aktualisieren* → `SKIP_WAITING` →
  Neuladen mit der neuen Version. *Später* → die alte Version bleibt aktiv, bis alle App-Fenster
  geschlossen sind. Nach Updates wird beim Laden und beim Zurückkehren in die App gesucht
  (`visibilitychange`); `sw.js` wird dabei nie aus dem HTTP-Cache geholt (`updateViaCache: 'none'`).

### Offline-Betrieb testen

**Manuell (Chrome DevTools):**

1. `cd web && S4VJ_BASE=/spanish4vj/ npm run build && npx vite preview --base /spanish4vj/`
2. `http://localhost:4173/spanish4vj/` öffnen. Unter DevTools › *Application* › *Service workers*
   steht `sw.js` als „activated and is running“, unter *Cache storage* genau ein
   `s4vj-shell-…` (ohne `data/`).
3. Unter *Network* die Drosselung auf **Offline** stellen (oder den Preview-Server beenden) und neu
   laden. Die App erscheint. Auch ein Deep-Link wie `…/spanish4vj/irgendwas` lädt die App-Shell.
4. Update testen: Mit anderer `S4VJ_BUILD_ID` neu bauen, Preview neu starten, Tab wieder in den
   Vordergrund holen oder neu laden. Das Banner erscheint, *Jetzt aktualisieren* lädt die neue
   Version, und unter *Cache storage* ist nur noch der neue Cache vorhanden.

**Automatisch (headless Chrome, 17 Prüfungen inkl. Update-Flow):**

```bash
cd web
S4VJ_BASE=/spanish4vj/ S4VJ_BUILD_ID=v1 npx vite build --outDir dist-e2e-v1
S4VJ_BASE=/spanish4vj/ S4VJ_BUILD_ID=v2 npx vite build --outDir dist-e2e-v2
npm run check:offline -- --dist dist-e2e-v1 --dist2 dist-e2e-v2 --base /spanish4vj/
```

Das Skript startet einen eigenen Server und besucht die Seite einmal. Danach **stoppt es den
Server** und schaltet zusätzlich die DevTools-Offline-Emulation ein. Geprüft werden dann Reload,
Deep-Link, CSS, Scope, Cache-Inhalt, `data/` als network-only, Installierbarkeit und
Banner → neue Version → alter Cache gelöscht.

**Lighthouse (PWA-Kategorie, nur bis v11):**

```bash
npx vite preview --base /spanish4vj/ --port 4199 &
npx lighthouse@11 http://localhost:4199/spanish4vj/ --only-categories=pwa --chrome-flags="--headless=new" --view
```

Ergebnis beim Build dieses Tasks: PWA-Score 1.0 (*installable-manifest*, *maskable-icon*,
*splash-screen*, *themed-omnibox*, *viewport*, *content-width* bestanden). Lighthouse 11 enthält
keinen eigenen Offline-Audit mehr. Die Offline-Fähigkeit belegt deshalb `check:offline`.

## Verzeichnisstruktur

```
.
├── .gitignore               Rohdaten(-formate), Vorlagen, Secrets, Build; Allowlist für Datenpfade
├── .gitattributes           *.s4vj als binär
├── .editorconfig
├── .githooks/               pre-commit + pre-push → Klartext-Guard (Aktivierung über npm ci)
├── .github/workflows/
│   ├── deploy-pages.yml     CI: Klartext-Guard → Tests + Build → Deploy nach GitHub Pages (nur main)
│   └── plaintext-guard.yml  Klartext-Guard (wiederverwendbar; auch Branch-Pushes + wöchentlich)
├── README.md
├── scripts/
│   ├── make-icons.py                 erzeugt die finalen PNG-Icons (Pillow)
│   ├── plaintext-guard.mjs         Klartext-Guard (Node, ohne Abhängigkeiten)
│   └── plaintext-guard.rules.json  einzige Regeldatei für Hook und CI
└── web/                     die PWA (Vite, Vanilla JS, ES-Module)
    ├── index.html           App-Einstieg; bindet Manifest, theme-color, Icons ein
    ├── vite.config.js       base über S4VJ_BASE, appBuildId über S4VJ_BUILD_ID, keine Sourcemaps
    ├── build/               vite-plugin-sw.js + sw-precache.js: erzeugen dist/sw.js beim Build
    ├── package.json
    ├── public/              wird unverändert ausgeliefert
    │   ├── manifest.webmanifest   Web-App-Manifest (relative URLs → unabhängig vom Unterpfad)
    │   ├── icons/           favicon.svg, 192/512 any + maskable, apple-touch-icon 180
    │   └── data/            NUR *.s4vj + manifest.json (verschlüsselte Pakete, Konzept §4.1)
    ├── scripts/
    │   ├── check-pwa.mjs    Manifest-/Installierbarkeits-Check per headless Chrome
    │   ├── check-offline.mjs  Offline-/Update-E2E per headless Chrome
    │   ├── check-mc.mjs     Multiple-Choice-E2E (mobil/Touch/Tastatur) per headless Chrome
    │   ├── check-fc.mjs     Karteikarten-E2E per headless Chrome
    │   ├── check-app.mjs    App-E2E: Profile, Übungen, Lernstand je Profil (echte IndexedDB + Reload)
    │   ├── check-speech.mjs Sprachausgabe-E2E (Fake-speechSynthesis, ohne API, echte API)
    │   ├── check-transfer.mjs  Export/Import-E2E: Download, Upload, Roundtrip, Konflikte, ungültige Dateien
    │   └── check-storage.mjs  Fortschrittsspeicher-E2E (echte IndexedDB + Reload) per headless Chrome
    ├── src/
    │   ├── main.js          Einstieg: startet die App-Shell (Dev-Zweige für Demos)
    │   ├── app/             learning.js (Lernlogik ohne DOM), content.js (Inhaltsquelle, produktiv noch „gesperrt“)
    │   ├── dev/             NUR Entwicklung: demo-content.js, dev-demos.js (nicht im Build)
    │   ├── sw/              service-worker.js (SW-Quelltext), register.js (Registrierung/Update)
    │   ├── core/            config.js (Build-ID, Schema-Bereich, D-06-Schalter), errors.js
    │   ├── unlock/          Freischaltung des Inhaltspakets – Schnittstelle
    │   ├── profiles/        Profile – Krypto-Lebenszyklus (Schnittstelle)
    │   ├── storage/         IndexedDB (db.js, idb.js), Fortschrittsspeicher (progress-store.js, schema.js, srs.js)
    │   ├── transfer/        Export/Import: format.js (Format + Prüfung, ohne DOM), transfer.js (Export, Import, Konflikte)
    │   ├── exercises/       Multiple Choice: mc-logic.js (Logik), mc-view.js (UI), mc-demo.js (nur Dev)
    │   │                    Karteikarten:     fc-logic.js (Logik), fc-view.js (UI), fc-demo.js (nur Dev)
    │   ├── crypto/          bewusst leer (eigener Task, siehe README darin)
    │   ├── ui/              App-Shell, Profilauswahl, Startseite (profile-view.js, home-view.js, dom.js), settings-view.js, update-banner.js
    │   ├── speech/          Sprachausgabe: speech.js (Web Speech API, ohne DOM), speech-ui.js (Vorlesen-Button)
    │   └── styles/          tokens.css (Design-Tokens 1:1 aus design-konzept §8), app.css
    └── tests/               node:test – Manifest/Icons/HTML, Modul-Schnittstellen, Klartext-Guard
        └── helpers/         s4vj-dummy.js: erzeugt synthetische S4VJ-Container für Tests
```

Die Ordnerkonvention `web/…` folgt der Vorlage Balkan-Ride-2027 und den Pfaden im
Krypto-Konzept (`web/public/data/`, `web/tests/fixtures/`, `web/dist/`).

## Modul-Schnittstellen

| Modul | Funktionen | Konzept-Bezug |
|---|---|---|
| `unlock/unlock.js` | **implementiert**: `getUnlockStatus()`, `checkForUpdate()`, `downloadPackage()`, `unlockPackage(passphrase)`, `listContainers()`, `readContainer(id)`; `PACKAGE_STATES` – siehe „Lerninhalte: Container-Layout und Freischaltung“ | §4 Versions-/Hash-Erkennung, Paket-Lebenszyklus |
| `profiles/profiles.js` | Krypto-Lebenszyklus `unlockProfile()`, `lockProfile()`, `changePassphrase()` … (noch Platzhalter, wartet auf D-02/03/04); `profileDbName()` | §3.4 Profil-Lebenszyklus |
| `storage/db.js` | `openCoreDb()`, `openProfileDb()` (**implementiert**); Konstanten für DB-/Store-Namen | §3.2 IndexedDB-Schema |
| `storage/progress-store.js` | **implementiert**, siehe „Fortschrittsspeicher je Profil“ | §3.2, §3.3, §3.5 |
| `crypto/` | Inhaltspaket: `header.js` (S4VJ-Header, KDF-Grenzen), `kdf.js`/`kdf-client.js`/`kdf-worker.js` (Argon2id/PBKDF2 im Dedicated Worker), `content-package.js` (Manifest, Keyblock, Container), `limits.js`. Lernstand-Verschlüsselung (Profile) folgt | §2, §4.1 Header-Layout, §5.1 |

Regeln, die schon jetzt gelten:
- Freischaltung schreibt nur in die Core-DB, nie in Profil-DBs.
- Schlüssel und Passphrasen werden nie gespeichert oder geloggt; Schlüssel liegen nur im RAM.
- In IndexedDB werden nur `ArrayBuffer` abgelegt, keine `Blob`/`File`.
- Kryptografie läuft nur im Window oder in einem Dedicated Worker.

## Fortschrittsspeicher je Profil

`web/src/storage/progress-store.js` (+ `schema.js`, `srs.js`, `idb.js`). Speicher: **IndexedDB**,
passend zum Konzept (eine Datenbank je Profil, Konzept E5).

| Datenbank / Store | Inhalt |
|---|---|
| `s4vj-core` · `profiles` | Registry: `profileId` (UUID), `displayName`, `color?`, `monogram?`, `createdAt`, `lastUsedAt`, `sortOrder`, `schemaVersion` – **kein** Lernstand |
| `s4vj-core` · `meta` | `schema` (`schemaVersion`), `activeProfileId` |
| `s4vj-p-<profileId>` · `progress` | je Karte/Frage: `itemId`, `correctCount`, `wrongCount`, `streak`, `box` (1–5), `lastPracticedAt`, `dueAt`, `history` (≤ 10), `createdAt`, `updatedAt`, `schemaVersion` |
| `s4vj-p-<profileId>` · `journal` | Sitzungen: `type: 'session'`, `eid` (UUID), `exerciseType`, `startedAt`, `endedAt`, `answered`, `correct`, `wrong`, `itemIds`, `schemaVersion` |
| `s4vj-p-<profileId>` · `meta` | `schema`: `schemaVersion`, `profileId` (Schutz gegen vertauschte DBs), `createdAt`, ggf. `migratedFrom/At` |

Zeitstempel sind Millisekunden (Number). Wiederholungslogik (`srs.js`): Leitner mit 5 Boxen;
richtig → Box + 1, fällig nach 1/2/4/8/16 Tagen; falsch → Box 1, sofort fällig (Standard bis D-12).

```js
import { openProgressStore } from './storage/progress-store.js';
const store = await openProgressStore();
const a = await store.createProfile({ displayName: 'Profil A', color: 'terracotta' }); // erstes Profil wird aktiv
await store.switchProfile(a.profileId);           // aktives Profil (überlebt Reload)
const p = await store.active();                   // oder store.progress(profileId)
await p.recordAnswer(itemId, true);               // = recordResult(itemId, correct)
const s = p.startSession('multiple-choice');      // Sitzungsstatistik
await s.recordResult(itemId, false); await s.finish();
await p.getProgress(itemId); await p.listProgress(); await p.listDueItemIds({ itemIds });
await p.getSummary();                             // Quote, fällige, Boxen, Sitzungen
await store.deleteProfile(a.profileId);           // löscht DB + Registry-Eintrag
```

Weitere Funktionen: `listProfiles`, `getProfile`, `renameProfile`, `getActiveProfile(Id)`,
`putProgress` (validierter Volldatensatz, z. B. für Import), `resetProgress`, `listSessions`, `close`.

- **Trennung:** Ein Handle `store.progress(id)` greift nur auf `s4vj-p-<id>` zu. Schreibvorgänge je
  Profil laufen über eine Warteschlange (keine verlorenen Updates bei schnellen Antworten).
- **`schemaVersion`:** an jedem Datensatz und in jeder DB-Meta. Ältere Daten werden beim ersten
  Öffnen des Profils in **einer** Transaktion über `MIGRATIONS` in `schema.js` angehoben; neuere
  Daten (von einer neueren App) werden nicht angefasst (`SchemaVersionError`).
- **Verschlüsselung:** noch **nicht** umgesetzt (D-02/03/04, `crypto/` leer). Der Lernstand liegt
  derzeit im Klartext in der lokalen IndexedDB des Geräts (nie im Repo). Vorbereitet ist der
  `codec`-Hook (`key`/`encode`/`decode`), der außerhalb der Transaktionen läuft und später AES-GCM
  und HMAC-`recKey` übernimmt.
- **Item-IDs:** Die Lektionsdateien haben noch keine stabilen IDs je Karte/Frage.
  `provisionalItemId('A1-L01', 'mc', 3)` → `A1-L01:mc:3` ist positionsbasiert und verliert den
  Fortschritt, wenn Einträge umsortiert werden (siehe Offene Fragen).

Prüfen: `npm test` (Unit-Tests mit `fake-indexeddb`) und `npm run check:storage`
(echter headless Chrome: zwei Profile, echter Seiten-Reload, Löschen).

## Übungstyp Multiple Choice

Code in `web/src/exercises/`, Styles in `web/src/styles/mc.css`. Logik und Oberfläche sind getrennt.

| Datei | Aufgabe |
|---|---|
| `mc-logic.js` | **Ohne DOM/IndexedDB.** `extractMcItems(lektionen)` (Lektionsschema → Items, ungültige Einträge werden mit Ort+Grund gemeldet, nie mit Inhalt), `selectItems` (fällige zuerst, `count`, `lessonIds`), `prepareQuestion`/`shuffle` (Optionen mischen, `correctIndex` wandert mit), `createMcSession` (Sitzung + Auswertung), `seededRng` (für Tests) |
| `mc-view.js` | `mountMcExercise(root, { createSession, onExit, title })` – zeigt eine Sitzung, enthält keine Wertung |
| `mc-demo.js` | nur Entwicklung: synthetische Platzhalterfragen (`npm run dev` → `/?demo=mc`, optional `&seed=1`); nicht im Produktions-Build |

**Schmale Schnittstelle zum Fortschritt** („Recorder“, wird an `createMcSession({ recorder })` übergeben):

```js
{ recordResult(itemId, correct),   // Pflicht – pro Antwort genau einmal
  finish() }                       // optional – am Sitzungsende/Abbruch genau einmal, NACH den Antworten
```

Der Handle `profile.startSession('multiple-choice')` des Fortschrittsspeichers erfüllt das bereits.
Anbindung (macht der Folge-Task „Übungen mit Fortschritt je Profil verbinden“):

```js
const progress = (await store.active());                              // Profil-Handle
const { items } = extractMcItems(lektionen);                          // Lektionen kommen aus unlock.readContainer()
const dueItemIds = await progress.listDueItemIds({ itemIds: items.map((i) => i.itemId) });
mountMcExercise(root, {
  createSession: () => createMcSession({ items, dueItemIds, count: 10, recorder: progress.startSession('multiple-choice') }),
  onExit: ({ result, completed }) => { /* zurück zum Lernpfad */ },
});
```

Verhalten: Optionen und Fragen werden gemischt. Eine Antwort wählen → *Prüfen* → sofortiges Feedback
(richtig/falsch, richtige Lösung, Erklärung nur wenn der Inhalt eine hat), *Weiter*. *Ich weiß es nicht*
zählt als falsch. Am Ende die Ergebnisübersicht (richtig/falsch/offen, Quote, Liste der Fehler mit Lösung).
Fehler des Recorders (z. B. IndexedDB) blockieren die Übung nie; die Übersicht zeigt dann einen Hinweis
und `result.saveErrors` enthält die Meldungen. Ein Abbruch (× oder Esc, mit Rückfrage) meldet die bereits
beantworteten Fragen und beendet die Sitzung normal – bereits gespeicherte Antworten bleiben erhalten.

**Bedienung/Barrierefreiheit:** Tippen oder Tasten `1`–`4` wählen, `Enter` prüft/geht weiter, `Esc` fragt
nach dem Beenden, Pfeiltasten wechseln in der Radiogruppe. Frage = `<fieldset>` mit nativen Radio-Buttons.
Fokus: neue Frage → Fragetext, nach dem Prüfen → *Weiter* (beschreibt das Feedback per `aria-describedby`),
Ergebnis → Überschrift. Status nie nur per Farbe (Symbol + Text). Fortschritt als `role="progressbar"`.
Touch-Ziele ≥ 44 px (Optionen 56 px, Buttons 48 px), Aktionsleiste unten im Daumenbereich mit Safe-Area,
`prefers-reduced-motion` wird beachtet. Inhalte werden nur per `textContent` eingefügt.

Prüfen: `npm test` (`tests/mc-logic.test.js`, inkl. Integration gegen den echten Fortschrittsspeicher mit
`fake-indexeddb`) und `npm run check:mc` (headless Chrome, mobil emuliert 390×844 + Touch, 360×640 und
Desktop; komplette Sitzung per Touch und per Tastatur, Fokus, ARIA, Zielgrößen, Überlauf, Abbruch-Dialog;
`--shots <Ordner>` legt Screenshots ab).

**Noch nicht enthalten:** Wiederholungsrunde für Fehler (`SCR-05c`), Lektionsabschluss mit Stempel (`SCR-06`).
Die Übung ist über die App-Shell erreichbar, siehe „Profile, Lernstand und Übungen in der App“.

## Übungstyp Karteikarten

Code in `web/src/exercises/`, Styles in `web/src/styles/fc.css` (ergänzt `mc.css`: Layout, Kopfzeile, Buttons,
Dialog und Ergebnis teilen sich die `mc-*`-Klassen). Logik und Oberfläche sind getrennt, genau wie bei Multiple Choice.

| Datei | Aufgabe |
|---|---|
| `fc-logic.js` | **Ohne DOM/IndexedDB.** `extractFcCards(lektionen)` (Schema `karteikarten: [{vorderseite, rueckseite}]` → Karten mit itemId `<lektion_id>:fc:<index>`; ungültige Einträge werden mit Ort+Grund gemeldet, nie mit Inhalt), `selectCards` (fällige zuerst, `count`, `lessonIds`; gleiche Regeln wie `selectItems`), `relearnPosition`, `createFcSession` (Sitzung mit Wiederholungsschleife + Auswertung) |
| `fc-view.js` | `mountFcExercise(root, { createSession, onExit, title })` – zeigt eine Sitzung, enthält keine Wertung |
| `fc-demo.js` | nur Entwicklung: synthetische Karten (`npm run dev` → `/?demo=fc`, optional `&seed=1&gap=1&maxRepeats=3`); nicht im Produktions-Build |

**Schnittstelle zum Fortschritt** – identisch zu Multiple Choice („Recorder“):

```js
{ recordResult(itemId, correct),   // Pflicht – correct = gewusst (true) / nicht gewusst (false)
  finish() }                       // optional – am Sitzungsende/Abbruch genau einmal, NACH den Bewertungen
```

Anbindung (macht der Folge-Task „Übungen mit Fortschritt je Profil verbinden“):

```js
const progress = await store.active();                                // Profil-Handle
const { cards } = extractFcCards(lektionen);                          // Lektionen kommen aus unlock.readContainer()
const dueItemIds = await progress.listDueItemIds({ itemIds: cards.map((c) => c.itemId) });
mountFcExercise(root, {
  createSession: () => createFcSession({ cards, dueItemIds, count: 15, recorder: progress.startSession('flashcards') }),
  onExit: ({ result, completed }) => { /* zurück zum Lernpfad */ },
});
```

**Wiederholungslogik – zwei Ebenen:**

1. *Über Sitzungen hinweg* (Leitner-Boxen 1–5, Fälligkeitsdatum 1/2/4/8/16 Tage): im Fortschrittsspeicher
   (`storage/srs.js`). Die Sitzung liefert dafür die Auswahl (fällige/nie geübte Karten zuerst) und meldet je Karte
   **genau eine** Bewertung: die **erste** in dieser Sitzung.
2. *Innerhalb einer Sitzung*: Eine „nicht gewusste“ Karte kommt nach `gap` (Standard 3) weiteren Karten wieder – am
   Ende der Sitzung direkt hintereinander –, bis sie gewusst wurde, höchstens `maxRepeats` (Standard 3) Mal. Danach
   verlässt sie die Sitzung („Noch nicht sicher“ in der Übersicht); im Speicher ist sie ohnehin sofort wieder fällig.
   Wiederholungen sind Übung und werden **nicht** gemeldet; sonst würde dieselbe Karte im Speicher erst nach Box 1 fallen
   und sofort wieder steigen und die Quote verfälschen. Die Übersicht zeigt die Quote nach erster Bewertung und
   „In der Wiederholung gelernt“ getrennt.

Verhalten: Karte (Vorderseite) → umdrehen → *Gewusst* / *Nicht gewusst*. Bewertet werden kann erst, wenn die
Rückseite gesehen wurde (Logik erzwingt es). Ergebnisübersicht am Ende: gewusst/nicht gewusst/offen, Quote, Liste der
nicht gewussten Karten mit Rückseite. Fehler des Recorders blockieren die Übung nie (`result.saveErrors`, Hinweis in
der Übersicht). Abbruch (× oder Esc, mit Rückfrage) beendet die Sitzung normal; bereits gemeldete Bewertungen bleiben.

**Bedienung/Barrierefreiheit:** Touch/Maus: Karte antippen (oder *Umdrehen*), dann *Gewusst*/*Nicht gewusst*.
Tastatur: `Leertaste`/`Enter` dreht um (Fokus bleibt auf der Karte, eine `role="status"`-Region sagt die Seite an),
danach `1` oder `←` = nicht gewusst, `2` oder `→` = gewusst, `Esc` fragt nach dem Beenden. Die Karte ist ein echter
`<button>` mit Namen „Vorderseite/Rückseite: Text“; neue Karte → Fokus auf die Karte, Ergebnis → Überschrift. Status
nie nur per Farbe (✓/✗ + Text, „↻ Wiederholung“). Fortschritt als `role="progressbar"`. Touch-Ziele ≥ 44 px (Bewertung
56 px), Aktionsleiste unten im Daumenbereich mit Safe-Area, `prefers-reduced-motion` wird beachtet, Inhalte nur per
`textContent`.

Prüfen: `npm test` (`tests/fc-logic.test.js`, inkl. Integration gegen den echten Fortschrittsspeicher mit
`fake-indexeddb`) und `npm run check:fc` (headless Chrome, mobil emuliert 390×844 + Touch, 360×640 und Desktop;
komplette Sitzung per Touch und per Tastatur, Wiederholungsgrenze, Fokus, ARIA, Zielgrößen, Überlauf, Abbruch-Dialog;
`--shots <Ordner>` legt Screenshots ab).

**Noch nicht enthalten:** Rückwärts-Richtung (Rückseite → Vorderseite abfragen), Lektionsabschluss mit Stempel
(`SCR-06`). Die Übung ist über die App-Shell erreichbar, siehe „Profile, Lernstand und Übungen in der App“.

## Profile, Lernstand und Übungen in der App

Die App-Shell (`web/src/ui/app-shell.js`) verbindet Profilauswahl, Fortschrittsspeicher und beide Übungstypen.

```
Start ─ kein aktives Profil ─► Profilauswahl („Willkommen“ / „Wer lernt?“) ─ wählen oder anlegen ─┐
      └ aktives Profil ───────► Startseite: Lernstand + Übungen ◄────────────────────────────────┘
                                   │ Multiple Choice / Karteikarten
                                   ▼
                  Übung ── recordResult(itemId, correct) ──► Speicher DIESES Profils ── „Fertig“ ──► Startseite
```

| Datei | Aufgabe |
|---|---|
| `src/app/learning.js` | **Ohne DOM.** `prepareExercise({type, profile, lessons, count, …})` → `{createSession, poolSize, dueCount, newCount, problems}`: holt Fragen/Karten, wählt fällige und neue zuerst, schreibt jede Antwort über `profile.startSession(type)` ins Profil. `loadProfileOverview(profile)` → Quote, geübt, gelernt, fällig (+ je Übungstyp fällig/neu). `rankDueItems` |
| `src/app/content.js` | `loadContent()` → `{state: 'ready'\|'locked'\|'unavailable', lessons, containers, reason}`. Liest nach der Freischaltung jeden Container einzeln über `unlock.readContainer()`; ein fehlender/fehlerhafter Container sperrt die übrigen Lektionen nicht |
| `src/ui/content-view.js` | Bereich „Lerninhalte“ auf der Startseite: Status, Container-Liste (geladen/fehlt/fehlerhaft), „Inhalte laden“, Passphrase-Formular „Freischalten“ |
| `src/ui/app-shell.js` | Ablaufsteuerung, Router, bindet die Übungs-Views ein |
| `src/ui/profile-view.js` | Profilauswahl: wechseln, anlegen (Name, Farbe), löschen (mit Bestätigung); je Profil eine Statistikzeile; Avatar = Monogramm auf Profilfarbe (dekorativ) |
| `src/ui/home-view.js` | Startseite: aktives Profil + „wechseln“, Fortschrittsanzeige, Übungsliste („3 fällig · 2 neu“) |
| `src/dev/` | **Nur Entwicklung** (`import.meta.env.DEV`, nicht im Build): `demo-content.js` (synthetische Lektionen), `dev-demos.js` (`/?demo=mc`, `/?demo=fc`) |

**Zuordnung der Ergebnisse:** Beim Start einer Übung wird ein Handle `store.progress(profileId)` an das *dann
aktive* Profil gebunden. Alle Antworten der Sitzung gehen über dieses Handle; ein späterer Wechsel des aktiven
Profils (z. B. in einem zweiten Tab) ändert daran nichts. Ein Wechsel ist in der App nur auf der Startseite/Profilauswahl möglich, nicht mitten in einer Übung.

**Fortschrittsanzeige (je Profil):** *Quote richtig* = richtige / alle Antworten beider Übungstypen; *Geübt* = Items mit
mindestens einer Antwort; *Gelernt* = Items ab Leitner-Box 3 (`LEARNED_MIN_BOX` in `learning.js`, Entscheidung dieses
Tasks, leicht änderbar); *Fällig* = geübte Items, deren Wiederholung ansteht. Je Übung zusätzlich „fällig“ und „neu“
(noch nie geübt) bezogen auf die geladenen Inhalte.

**Kartenauswahl mit Fortschritt:** Pro Sitzung `SESSION_SIZE` = 10 Items. Reihenfolge der Priorität: bereits geübte,
fällige Items (am längsten überfällig zuerst), dann nie geübte, dann nicht fällige als Auffüllung. Nach „Nochmal üben“
gilt der Stand nach der vorigen Sitzung.

**Entwicklung mit Demo-Inhalten:** `npm run dev` → `http://localhost:5173/?content=demo` (optional `&seed=1&count=3`)
startet die komplette App mit synthetischen Lektionen. Ohne `?content=demo` sieht man das Produktionsverhalten
(Inhalte gesperrt).

Prüfen: `npm test` (`tests/learning.test.js`: echter Fortschrittsspeicher mit `fake-indexeddb`, echte Sitzungslogik
beider Übungstypen, zwei Profile, Auswahl, Quote/gelernt/fällig) und `npm run check:app` (**Ende-zu-Ende**, headless
Chrome, mobil 390×844 mit Touch, echte IndexedDB, echte Reloads; `--shots <Ordner>` legt Screenshots ab). Der Check
durchläuft: erstes Profil anlegen → Multiple Choice → Karteikarten → Lernstand → zweites Profil mit leerem Lernstand →
Karteikarten im zweiten Profil → Wechsel hin und zurück (jeweils eigener Lernstand) → Reload → Auswahl bevorzugt
Fälliges → Abbruch speichert → Profil löschen (aktiv / nicht aktiv) → gesperrter Zustand. Ob Ergebnisse im richtigen
Profil landen, wird direkt in den IndexedDB-Datenbanken der Profile geprüft, nicht nur über die Anzeige.

## Sichern & Wiederherstellen (Export/Import des Lernstands)

Der Lernstand lässt sich als JSON-Datei sichern und auf einem anderen Gerät (oder nach einem Datenverlust)
wiederherstellen. Erreichbar über *Startseite → Sichern & Wiederherstellen* und – für ein neues Gerät ohne Profil –
über die Profilauswahl (*Lernstand aus Datei wiederherstellen*).

| Datei | Aufgabe |
|---|---|
| `src/transfer/format.js` | **Ohne DOM/Speicher.** Dateiformat, Limits, kanonische Prüfsumme, `parseBundleText(text)` – prüft strikt und liefert ein neu aufgebautes, bereinigtes Bundle |
| `src/transfer/transfer.js` | `createExport(store, {profileId}\|{all:true})`, `planImport`, `applyImport(store, bundle, {onConflict})`, `importFromText`, `readImportFile(file)` |
| `src/ui/transfer-view.js` | Ansicht (Sichern, Datei wählen, Zusammenfassung, Konfliktwahl, Bestätigung); Verdrahtung in `app-shell.js` |
| `progress-store.js` | neu: `handle.replaceAll({progress, sessions})` (alles-oder-nichts in **einer** IndexedDB-Transaktion), `createProfile({profileId?, createdAt?})` für die Wiederherstellung |

**Dateiformat** (UTF-8, `spanish4vj-lernstand-<profil|alle-profile>-<JJJJ-MM-TT>.json`):

```jsonc
{
  "format": "spanish4vj-lernstand",
  "schemaVersion": 1,                       // = storage/schema.js; jeder Datensatz trägt sie ebenfalls
  "exportedAt": "2026-12-22T08:00:00.000Z",
  "scope": "profile",                       // oder "all"
  "profiles": [{ "profileId": "<uuid>", "displayName": "Anna", "color": "azulejo", "monogram": "A", "createdAt": 1797…,
                 "progress": [ /* ProgressRecord je Karte/Frage */ ], "sessions": [ /* SessionRecord */ ] }],
  "checksum": { "algorithm": "SHA-256", "value": "<64 Hex>" }   // über die kanonische Form (sortierte Schlüssel) ohne checksum
}
```

Nicht exportiert werden gerätebezogene Werte (aktives Profil, `lastUsedAt`, `sortOrder`). **Die Datei enthält den
Lernstand unverschlüsselt** (die Krypto-Schicht fehlt noch, siehe oben); die App weist beim Sichern darauf hin.

**Prüfung beim Import** (alles *bevor* geschrieben wird; Fehler → deutsche Meldung, `TransferError` mit `code`, nichts wird geändert):

| Prüfung | Code |
|---|---|
| Größe ≤ 10 MB (bei Dateiauswahl vor dem Lesen, im Text auch in Bytes) | `zu-gross` |
| leer / kein lesbares JSON / kein Objekt / falsches `format` | `leer`, `kein-json`, `falsches-format` |
| `schemaVersion` fehlt/ungültig; **neuer** als die App („App aktualisieren“) | `version-ungueltig`, `version-neuer` |
| Prüfsumme fehlt/ungültig/stimmt nicht (von Hand geändert, unvollständig) | `schema`, `pruefsumme` |
| strikte Feld-Whitelist (unbekannte Felder werden abgelehnt), Typen, Wertebereiche (Box 1–5, Zähler ≥ 0, Zeiten), `history` ≤ 10, Sitzungen konsistent (`correct + wrong = answered`), keine Duplikate (`itemId`, `eid`, `profileId`, Name), Profil-ID nur UUID, Name 1–40 Zeichen ohne Steuerzeichen, Mengenlimits (10 Profile, 50 000 Einträge, 20 000 Sitzungen) | `schema` |

Ältere Dateiversionen laufen über dieselbe Migrationskette `MIGRATIONS` wie die lokale Datenbank (heute gibt es nur
Version 1: die Kette ist verdrahtet, aber mangels Schritt noch nicht testbar – beim ersten `SCHEMA_VERSION`-Anstieg gehört ein Importtest mit Altdatei dazu).

**Konfliktstrategie** (nur für Profile, die es schon gibt – gleiche Profil-ID *oder* gleicher Name ohne Groß/Klein; alle
anderen Profile werden als neue Profile angelegt, mit ihrer Original-ID):

- *Als neues Profil importieren* (Standard, nicht destruktiv): zusätzliches Profil; bei belegtem Namen „Anna (importiert)“,
  „Anna (importiert 2)“ …; bei belegter ID neue ID.
- *Vorhandenes Profil überschreiben* (mit zweiter Bestätigung): ersetzt Fortschritt **und** Sitzungen, Name/Farbe/ID des
  vorhandenen Profils bleiben.
- *Abbrechen*: nichts wird geändert (`applyImport(..., {onConflict: 'abort'})` ist der Standard).

**Sicherheit/Datenerhalt:** `JSON.parse` ohne `eval`, Inhalte nur per `textContent`, keine URLs/Ressourcen werden geladen
oder aufgelöst (Download/Upload nur über Blob und `<input type=file>`); gespeichert wird nur neu zusammengesetztes, durch
dieselbe Validierung wie beim normalen Schreiben gelaufenes Material. Je Profil wird in **einer** Transaktion
geschrieben; scheitert ein späteres Profil, werden neu angelegte Profile wieder gelöscht und überschriebene aus einer
vorher gelesenen Kopie wiederhergestellt. **Grenze:** Die Prüfsumme schützt vor Beschädigung und Änderungen von Hand,
nicht vor gezielter Fälschung (wer sie neu berechnet, kann sie fälschen – es gibt keinen Schlüssel). Gegen unsinnige Daten
schützt die strenge Validierung; eine Datei aus fremder Quelle kann dennoch einen *gültigen*, aber falschen Lernstand
enthalten.

Prüfen: `npm test` (`tests/transfer.test.js`: Export-Inhalt, Roundtrip einzeln/alle/leeres Profil/Überschreiben,
Byte-Gleichheit Export→Import→Export, alle drei Konfliktstrategien, 60+ Ablehnungsfälle – jeweils mit Prüfung, dass der
bestehende Lernstand unverändert bleibt –, Rollback bei Schreibfehler, Atomarität von `replaceAll`) und
`npm run check:transfer` (**Ende-zu-Ende**, headless Chrome 390×844: echter Download und Upload, „neues Gerät“,
Roundtrip mit Vergleich direkt in IndexedDB, Konflikte, kaputte/manipulierte/zu große Dateien; `--shots <Ordner>`).

**Noch nicht getestet:** iOS Safari (Download per `<a download>` und Dateiauswahl in der installierten PWA).

## Sprachausgabe (Bonus)

Optionales Vorlesen über die Web Speech API (`speechSynthesis`) – rein lokal im Browser, ohne Netzwerk-Dienst
der App und ohne Mikrofon.

- **Einschalter je Profil:** Startseite → „Einstellungen“ → „Sprachausgabe (Vorlesen)“. Standard **aus**. Der Wert
  steht im Store `settings` der Profil-Datenbank (`progress(profileId).getSettings()/saveSettings({speechEnabled})`,
  Whitelist-Validierung, Standardwerte in `DEFAULT_SETTINGS`). Jedes Profil hat seinen eigenen Wert; er übersteht
  Reload und Profilwechsel. Mit eingeschalteter Sprachausgabe erscheint „Stimme testen“.
- **Multiple Choice:** „Frage vorlesen“ (Frage + Antworten A–D); nach dem Prüfen zusätzlich „Antwort vorlesen“
  (richtige Antwort + Erklärung).
- **Karteikarten:** „Vorlesen“ liest die gerade sichtbare Seite („Vorderseite/Rückseite vorlesen“).
- **Verhalten:** Zweiter Klick stoppt. Wer weiterblättert, beantwortet, umdreht oder die Übung verlässt, beendet die
  laufende Ausgabe. Die Buttons lösen nie Antworten oder Umdrehen aus (Leertaste/Enter auf dem Button nur Vorlesen);
  der Lernablauf und die Ergebnisse sind unverändert.
- **Feature-Detection / Fallback:** Fehlt `speechSynthesis` oder `SpeechSynthesisUtterance`, gibt es einen „stummen“
  Sprecher (`supported: false`): keine Buttons, der Schalter ist deaktiviert und erklärt es. Jeder Browser-Aufruf ist
  abgefangen (wirft `speak()`, passiert nichts). Die gespeicherte Einstellung bleibt unverändert.
- **Spanische Stimme:** Gewählt wird eine `es-*`-Stimme (`es-ES` bevorzugt, dann andere `es-*`, lokal vor Netzwerk-Stimmen, weil die App offline läuft), `utterance.lang = 'es-ES'`. Deutsche Stimmen werden nicht verwendet. Ist die Stimmenliste geladen und enthält **keine** spanische Stimme, bleiben die Buttons ausgeblendet und die Einstellungen sagen warum. Ist die Liste noch leer (Chrome lädt sie asynchron), wird es mit `lang` versucht; kommt später eine Liste ohne spanische Stimme, verschwinden die Buttons wieder (`voiceschanged`).
- **Code:** `src/speech/speech.js` (Sprecher, ohne DOM, testbar mit Fake), `src/speech/speech-ui.js` (Button),
  `src/ui/settings-view.js` (Schalter), die Übungs-Views bekommen optional `config.speech` (ohne bleibt alles wie vorher;
  die Dev-Demos `/?demo=mc|fc` haben bewusst keine Sprachausgabe).
- **Prüfen:** `npm test` (`tests/speech.test.js`: Sprecher mit Fake-`speechSynthesis`, Fallbacks, Einstellungen je Profil)
  und `npm run check:speech` (headless Chrome 390×844 Touch, echte IndexedDB und Reloads; `speechSynthesis` wird durch ein
  protokollierendes Fake ersetzt, außerdem Läufe nur mit englischer Stimme, ohne API, mit werfendem `speak()` und mit der echten
  Browser-API).


## Lerninhalte: Container-Layout und Freischaltung

Die Lektionen liegen **verschlüsselt** unter `web/public/data/` (Konzept §4.1/§4.2, Format in
`src/crypto/content-package.js`):

| Datei | Inhalt |
|---|---|
| `manifest.json` | neutral: `{formatVersion: 1, packageVersion, containers: [{id, file, size, sha256}]}` – ein Eintrag `k` (Keyblock), sonst `c01`, `c02`, … |
| `keyblock.s4vj` | Typ 0x03, Argon2id (m=19456, t=2, p=1); enthält den Inhaltsschlüssel (CDK) und die **authentifizierte** Containerliste |
| `cNN.s4vj` | Typ 0x01, AES-256-GCM mit dem CDK, Header = AAD; **eine Lektion je Container** (`{format: "s4vj-content", containerId, kind: "lesson", lesson}`) |

Ablauf in der App (Bereich „Lerninhalte“ auf der Startseite):

1. **Inhalte laden** (einmalig online): Manifest mit `cache: 'no-store'`, jede Datei mit Größe + SHA-256
   geprüft (bis 3 Versuche), Ablage verschlüsselt in der Core-DB. Ältere Paketversionen werden abgelehnt (Rollback-Schutz).
2. **Freischalten** mit der gemeinsamen Freischalt-Passphrase: KDF-Grenzen werden **vor** der Ableitung geprüft
   (präparierte Dateien lösen keinen teuren Lauf aus), Ableitung im Dedicated Worker, Probe-Entschlüsselung aller
   Container, dann Umschalten in **einer** Transaktion. Der CDK wird nur unter einem nicht exportierbaren
   Geräteschlüssel verpackt gespeichert (Grant) – Passphrase und Klartext nie.
3. **`readContainer(id)`** entschlüsselt beim App-Start jeden Container einzeln **nur im RAM**. Ergebnis je Container:
   `geladen`, `fehlt` (lokal nicht vorhanden) oder `fehlerhaft` (Prüfsumme/GCM/Format, falscher Schlüssel,
   Container einer älteren Paketversion). Defekte Container sperren die übrigen Lektionen nicht; „Inhalte erneut laden“ repariert.
4. Danach läuft alles offline; nach einem App-Update bleibt die Freischaltung bestehen (D-06, Entscheidung 8b).

Fehlercodes (`ContentError.code`, Meldungen ohne Inhalte): `nicht-freigeschaltet`, `fehlt`, `format`, `kdf-grenzen`,
`passphrase-falsch`, `schluessel-falsch`, `beschaedigt`, `veraltet`, `inkonsistent`, `app-zu-alt`, `offline`, `speicher`.

**Paket erzeugen (nur lokal bei Jörg):**

```bash
cd web
npm run encrypt -- --src "<Vault>/…/inhalte_roh"     # Passphrase wird verdeckt abgefragt (oder S4VJ_FP)
npm run guard && git add public/data && git commit   # Guard prüft Header, Typen, KDF-Grenzen, Manifest
```

`--src` muss außerhalb des Repos liegen; aufgenommen werden nur Lektionen mit `status: "freigegeben"`
(`--alle-status` für alle). Die Paketversion steigt automatisch. Vor dem Schreiben prüft das Skript das Paket per
Round-Trip mit dem App-Leser. Die Passphrase wird nie als Argument übergeben, gespeichert oder ausgegeben.

**Prüfen:** `npm test` (`tests/unlock.test.js`, `tests/content-package.test.js`: Negativfälle fehlender Container,
falscher Schlüssel, alter Container, KDF-Grenzen, Rollback, Inkonsistenz, „kein Klartext in der DB“) und
`npm run check:content` (headless Chrome 390×844, echtes Argon2id-Paket aus synthetischen Lektionen: laden →
falsche/richtige Passphrase → Multiple Choice + Karteikarten → Reload ohne Server → Container „fehlt“/„fehlerhaft“ →
Reparatur → Klartext-Suche in IndexedDB/Cache/localStorage).


## Entwicklungsablauf

1. Branch anlegen, im Ordner `web/` `npm ci` ausführen (aktiviert dabei die Git-Hooks) und
   entwickeln (`npm run dev`).
2. Vor dem Commit `npm test` und `npm run build` ausführen.
3. **Niemals Klartext-Inhalte ins Repo legen.** Rohdaten bleiben außerhalb (bzw. im
   gitignorierten `inhalte_roh/` / `content-src/`). Nach `web/public/data/` kommen nur
   verschlüsselte `*.s4vj`. Hooks und CI prüfen das, siehe „Schutz vor Klartext-Rohdaten“.
4. Service Worker / Offline: siehe „Offline-Betrieb (Service Worker)“. Deployment: siehe unten.

## Schutz vor Klartext-Rohdaten

Das Repo wird öffentlich. Jeder Push veröffentlicht sofort, auch auf einem Feature-Branch.
Deshalb gibt es mehrere Schutzschichten (Krypto-Konzept §6):
`.gitignore` → **pre-commit** → **pre-push** → **CI-Job `plaintext-guard`** → Guard auf
`web/dist` → Deploy. Alle Schichten nutzen dasselbe Skript `scripts/plaintext-guard.mjs` und
dieselbe Regeldatei `scripts/plaintext-guard.rules.json`. Das Skript braucht nur Node und hat
keine Abhängigkeiten. Einen Schlüssel kennt es nicht, es prüft rein strukturell.

**Einrichtung (einmal pro Klon):** `cd web && npm ci`. Das `prepare`-Skript setzt dabei
`git config core.hooksPath .githooks`. Manuell geht das mit
`git config core.hooksPath .githooks`. Prüfen kannst du es mit `git config core.hooksPath`
(Ausgabe: `.githooks`).

**Was wird geprüft?**

| Regel | Prüfung | Beispiel für Ablehnung |
|---|---|---|
| P1 | verbotene Pfade/Dateitypen, auch bei `git add -f`: `inhalte_roh/`, `content-src/`, `_vorlage/`, `daten/`, `/export/`, `.obsidian/`, `.env*`, `*.pem/.key/.p12`, `*passphrase*`, `*secret*`, `*.csv/.tsv/.xlsx/.xls/.ods/.numbers/.apkg/.sqlite/.db` | `git add -f inhalte_roh/lektion01.json` |
| P2 | Allowlist in `web/public/data/` und `web/tests/fixtures/`: nur `*.s4vj`, `manifest.json`, `.gitkeep` | `web/public/data/c01.json` |
| P3 | Header jeder `*.s4vj` (Konzept §4.1): Magic `S4VJ`, Formatversion `0x01`, Typ, KDF-ID je Typ, Längen, Container-ID, KDF-Mindest-/Höchstwerte (Argon2id m ≥ 19456 KiB, t ≥ 2, p ≥ 1; PBKDF2 ≥ 600 000). Ort: Typ `0x01`/`0x03` nur in `web/public/data/`, Typ `0x02` (Export) nur in `web/tests/fixtures/export/` | Klartext mit Endung `.s4vj`, PBKDF2 mit 1000 Iterationen |
| P4 | Body nach dem Header muss zufällig aussehen: ab 1 KiB Entropie ≥ 7,5 Bit/Byte, darunter < 85 % druckbare Zeichen | gültiger Header + Klartext dahinter (Encrypt-Bug) |
| P9 | `manifest.json` im Datenpfad: nur `formatVersion`, `packageVersion`, `containers[{id, file, size, sha256}]`, keine freien Textfelder | `"title": "Lektion 1"` im Manifest |

Bei einem Verstoß endet das Skript mit Exit-Code 1. Die Meldung nennt Regel, Pfad, Grund und
Abhilfe, aber **nie** den Dateiinhalt. Bei Bedienfehlern oder einem internen Fehler endet es mit
Exit-Code 2 (fail closed). Auch ein fehlendes `node` blockiert den Hook.

**Modi:**

```bash
node scripts/plaintext-guard.mjs --staged          # Index (pre-commit)
node scripts/plaintext-guard.mjs --tracked         # alle getrackten Dateien   (npm run guard)
node scripts/plaintext-guard.mjs --commits HEAD    # jede Dateiversion der Historie (npm run guard:history)
node scripts/plaintext-guard.mjs --dir web/dist    # Build-Ausgabe; dist/data/ zählt als Datenpfad
```

- **pre-commit** prüft den Index, nicht das Arbeitsverzeichnis.
- **pre-push** prüft jeden Commit, den das Remote noch nicht hat. Wird Klartext in Commit A
  eingecheckt und in Commit B wieder gelöscht, wird der Push trotzdem abgelehnt, denn A würde
  sonst veröffentlicht. Abhilfe: Historie umschreiben (`git rebase -i`).
- **CI:** `.github/workflows/plaintext-guard.yml` führt die Guard-Selbsttests aus und prüft
  danach den aktuellen Stand und die gesamte Historie (`fetch-depth: 0`). `deploy-pages.yml` ruft
  den Workflow als eigenen Job `plaintext-guard` auf. `build` hängt von ihm ab (`needs`), ohne
  grünen Guard gibt es also weder Build noch Deploy. Nach dem Build läuft der Guard zusätzlich auf
  `web/dist`. Für Pushes auf andere Branches und den wöchentlichen Vollscan läuft der Workflow
  eigenständig.
- **Umgehung:** `git commit --no-verify` umgeht nur die lokalen Hooks, die CI fängt den Fall
  trotzdem ab. Wenn die CI auf einem Feature-Branch anschlägt, ist der Inhalt **bereits
  öffentlich**. Dann gilt der Notfallablauf im Krypto-Konzept §6.6 (Schlüssel rotieren, Historie
  bereinigen).

**Tests:** `web/tests/plaintext-guard.test.js` (läuft mit `npm test`). Jeder Test baut ein
Wegwerf-Git-Repo im Temp-Ordner. Er arbeitet **nur mit synthetischen Dummy-Daten**: Die
verschlüsselten Container erzeugt `tests/helpers/s4vj-dummy.js` mit echtem AES-256-GCM und einem
Zufallsschlüssel, der danach verworfen wird. Das Repo enthält keine Fixture-Dateien. Abgedeckt sind
unter anderem:

- verschlüsselter Dummy-Container besteht
- Klartext-JSON im Datenpfad wird abgelehnt (P2)
- als `.s4vj` getarnter Klartext wird abgelehnt (P3)
- gültiger Header mit Klartext-Body wird abgelehnt (P4)
- per `-f` erzwungene Rohdaten-Pfade werden abgelehnt (P1)
- Manifest-Schema (P9)
- Historien-Scan, `--dir`, echter `git commit` gegen den pre-commit-Hook, echter `git push`
  gegen den pre-push-Hook

Die Tests prüfen außerdem, dass keine Fehlermeldung Klartext ausgibt.

**Regeln ändern:** nur in `plaintext-guard.rules.json`, immer zusammen mit einem Positiv- und
einem Negativtest. Ein Guard, der nie anschlägt, ist von einem defekten nicht zu unterscheiden.

**Noch nicht umgesetzt (aus Konzept §6.3, eigene Tasks nötig):**

- P5 Klartext-Canary (der Canary-Wert ist noch nicht festgelegt)
- P6 Secret-Scan mit gitleaks
- P7 Warn-Heuristik „sieht aus wie Lerninhalt“
- P8-Rest: Canary in `dist`, Warnung bei Größensprung des Bundles
- CI-Prüfung auf wiederverwendete Salt+IV-Paare
- GitHub-seitig: Secret Scanning/Push Protection, Branch-Protection mit `plaintext-guard` als
  Pflicht-Check, Actions per SHA pinnen

## Deployment (GitHub Pages)

Workflow: `.github/workflows/deploy-pages.yml`.

| Auslöser | Was passiert |
|---|---|
| Push auf `main`, manuell (`workflow_dispatch`) auf `main` | Klartext-Guard → Tests → Build → Guard auf `web/dist` → Upload `web/dist` als Pages-Artefakt → Deploy |
| Pull Request auf `main` | Klartext-Guard, Tests und Build (kein Upload, kein Deploy) |

**Einmalige Einstellung im Repo (sonst schlägt der Deploy-Job fehl):**

1. *Settings › Pages › Build and deployment › Source* auf **GitHub Actions** stellen
   (nicht „Deploy from a branch“).
2. *Settings › Environments › github-pages*: Unter *Deployment branches and tags* nur `main`
   erlauben (wird beim ersten Lauf automatisch angelegt, Standard ist meist schon richtig).
3. Optional: *Settings › Secrets and variables › Actions › Variables* → `S4VJ_BASE`.
   Ohne Variable baut der Workflow mit `/<Repo-Name>/` (Projektseite
   `https://<user>.github.io/<repo>/`). Bei eigener Domain oder einem Repo `<user>.github.io`
   `S4VJ_BASE=/` setzen.

**Permissions:** Auf Workflow-Ebene gilt nur `contents: read`. Ausschließlich der Deploy-Job
bekommt `pages: write` und `id-token: write` (OIDC für `deploy-pages`). Der Checkout speichert
keine Zugangsdaten (`persist-credentials: false`).

**Concurrency:** `build-<ref>` bricht veraltete Builds desselben Branches/PRs ab. `pages` lässt
Deployments nacheinander laufen und bricht keines ab.

**Build-Parameter im CI:** `S4VJ_BASE` (siehe oben), `S4VJ_BUILD_ID = github.sha` (→ `appBuildId`).
Nach dem Build wird geprüft, dass `dist/index.html` und `dist/manifest.webmanifest` existieren und
**keine** `*.map`-Dateien enthalten sind (Commit-Schutz P8).

**Abweichungen von der Vorlage Balkan-Ride-2027 (`deploy-pages.yml`):**

- Python-Setup und -Tests, Playwright/Chromium und der Visual-Check (inkl. `visual-report`-Artefakt)
  entfallen, weil es hier keinen Python-Code und keine Visual-Tests gibt.
- Tests laufen über `npm test` in `web/` (dort `node --test tests/`) statt über einen direkten Glob.
- Neu: `S4VJ_BASE`/`S4VJ_BUILD_ID` als Job-Umgebung. Balkan-Ride hat den Base-Pfad in
  `vite.config.js` fest eingetragen; hier wird er aus dem Repo-Namen abgeleitet, weil der
  Repo-Name noch offen ist.
- Neu: Prüfschritt für die Build-Ausgabe (Pflichtdateien, keine Sourcemaps).
- Neu: `persist-credentials: false`, `timeout-minutes` je Job und eine Concurrency-Gruppe für den
  Build-Job. Balkan-Ride hat nur die `pages`-Gruppe im Deploy-Job.
- Gleich geblieben: Trigger, `contents: read` global, `pages`/`id-token` nur im Deploy-Job,
  `upload-pages-artifact@v5` mit `web/dist`, `deploy-pages@v5`, Environment `github-pages`,
  Node 22 mit npm-Cache.
- Neu: eigener, vorgeschalteter Job `plaintext-guard` (wiederverwendbarer Workflow) und
  Guard-Schritt auf `web/dist`, siehe „Schutz vor Klartext-Rohdaten“.

## Offene Fragen (nicht geraten, bitte entscheiden)

Die Punkte 3 (Repo-Name) und 5 (Profil-Icons) sind durch die Nachbesserung V4 entschieden/umgesetzt;
die übrigen bleiben offen.

1. **Ablageort/Übernahme:** Das Gerüst wurde im Kanban-Workspace erstellt und **nicht** nach
   `~/Projekte/Spanish4VJ` kopiert, weil dort ein Obsidian-Vault liegt und externe Pfade eine
   Freigabe brauchen. Soll es in die Wurzel von `~/Projekte/Spanish4VJ` übernommen werden?
2. **D-01 Repo-Architektur:** ein öffentliches Repo mit Hooks oder ein privates Quell-Repo plus
   öffentliches Deploy-Repo? Davon hängt ab, ob `docs/` und `design/` überhaupt ins Repo dürfen
   (D-14).
3. **Repo-Name / Pages-Unterpfad:** erledigt – Repo `spanish4vj` (github.com/BoeserBiker/spanish4vj),
   Pages-Unterpfad `/spanish4vj/`; `S4VJ_BASE` wird dafür gesetzt (CI: `vars.S4VJ_BASE ||
   /<repo-name>/`). Das Manifest arbeitet mit relativen URLs und braucht keine Anpassung. Die
   GitHub-/Pages-URL ist bereits `https://boeserbiker.github.io/spanish4vj/`; ein anderer Name
   würde auch den Repo- und den Pages-Namen ändern (separat zu entscheiden, nicht Teil dieser
   Nachbesserung). Nur bei eigener Domain muss `S4VJ_BASE=/` gesetzt werden.
4. **Lesetest-Ergebnisse:** Es liegen keine vor (weder auf dem Board noch in `docs/`). Mögliche
   Auswirkungen auf Schriftgrößen und Typografie sind deshalb noch nicht berücksichtigt.
5. **App-Icon / Profil-Icons:** Das App-Icon ist umgesetzt (Terrakotta, cremefarbene Sprechblase mit blauer 4; any- und maskable-192/512 plus 180 px apple-touch-icon). Profil-Icons: **Monogramm** entschieden – genau ein Buchstabe des Anzeigennamens (führende Ziffern/Sonderzeichen werden übersprungen, sobald ein Buchstabe folgt; ohne Buchstabe bleibt das erste Zeichen (z. B. „123“ → „1“); uppercase, locale `de`), optional ein gespeichertes Ein-Zeichen-Monogramm, auf der Profilfarbe; dekorativ (`aria-hidden`), der Name steht immer daneben. Begründung: Profile werden zur Laufzeit mit beliebigen Namen angelegt – ein Symbol wäre nicht zuweisbar und bräuchte Assets; das Monogramm braucht keine Assets, ist über den Namen zugänglich und passt zu den Farbtokens. Umsetzung in `ui/dom.js` (`monogramOf`/`avatar`), Test `tests/avatar.test.js`, E2E-Abdeckung in `check:app` (Startseiten-Chip und Profilliste, zwei Profile). Kein Eingriff in bestehende Profile nötig.
6. **Schriften:** Fraunces, Source Sans 3 und IBM Plex Mono sollen selbst gehostet werden
   (woff2). Sie sind noch nicht eingebunden, bis dahin gelten System-Fallbacks.
7. **D-06:** Soll die Freischaltung auch bei einem reinen App-Update erneut nötig sein? Derzeit
   steht `REQUIRE_UNLOCK_ON_APP_UPDATE = true` in `core/config.js`; das entspricht der Empfehlung
   und ist leicht änderbar.
8. **Vite-Version:** Verwendet wird `vite ^7` (die Vorlage nutzt ^8). Tailwind wurde bewusst
   nicht übernommen, weil das Design mit eigenen Tokens arbeitet. Ist das so in Ordnung?
9. **Manifest-Feldnamen (P9):** Das Konzept nennt nur „Formatversion, `packageVersion`, Liste
   `{id, file, size, sha256}`“. Der Guard erwartet deshalb vorläufig `formatVersion`,
   `packageVersion` und `containers`. Das Encrypt-Skript muss dieselben Namen verwenden, sonst
   ist die Regeldatei anzupassen.
10. **D-13 Erwartungsdateien:** In `web/tests/fixtures/` sind zurzeit nur `*.s4vj`,
    `manifest.json` und `.gitkeep` erlaubt. Für „erwartetes JSON“ zu Export-Fixtures wäre eine
    dokumentierte Ausnahme nötig.
11. **Stabile Item-IDs im Inhalt:** Karten/Fragen in den Lektionsdateien haben keine eigene ID.
    Der Fortschritt hängt deshalb vorläufig an `lektion_id:art:index`. Vorschlag: ein Feld `id`
    je Eintrag im Lektionsschema (Konzept §3.3 „stabile Inhalts-ID“).
12. **Verschlüsselung des Lernstands:** Der Fortschrittsspeicher schreibt bis zur Krypto-Schicht
    (D-02/D-03/D-04, Profil-Passphrase D-07) im Klartext in die lokale IndexedDB.
13. **SRS (D-12):** Standard ist Leitner (5 Boxen, 1/2/4/8/16 Tage). Andere Intervalle oder
    SM-2/FSRS sind nur `srs.js` + eine Migration.
14. **Inhaltsquelle:** erledigt (Freigabe 11a) – `unlock.readContainer()` und das Container-Layout
    (eine Lektion je Container `cNN`, siehe „Lerninhalte: Container-Layout und Freischaltung“) sind umgesetzt.
    Offen bleibt nur, dass Jörg das echte Paket mit `npm run encrypt` erzeugt und committet.
15. **Profile ohne Passphrase:** Profilwechsel in der UI ist derzeit ungeschützt (jeder am Gerät kann beide
    Profile öffnen). Passphrase/Entsperren (D-07) kommt mit der Krypto-Schicht; die Profilauswahl ist dafür
    der Einstiegspunkt. Auch „Profil löschen“ verlangt bisher nur eine Bestätigung, nicht die Passphrase.
16. **„Gelernt“:** Als gelernt zählt ein Item ab Leitner-Box 3 (`LEARNED_MIN_BOX`). Passt das zur gewünschten
    Anzeige (z. B. erst ab Box 4/5)? Eine Zahl in `learning.js`.
17. **Sprache beim Vorlesen:** Umgesetzt: Standard `es-ES`, gesucht wird eine `es-*`-Stimme (lokal bevorzugt), `utterance.lang = 'es-ES'`. Deutsche Stimmen werden nicht verwendet. Pro Textteil (`lang` in `speak`) ist möglich; im Lektionsschema fehlt bisher ein Sprachfeld. Für die aktuellen spanischen Lektionen reicht der Standard.
18. **Einstellungen und Export:** Die Einstellungen (nur `speechEnabled`) liegen im Profil, werden aber vom
    Export/Import des Lernstands (`replaceAll`: Fortschritt + Sitzungen) nicht mitgenommen – nach einer
    Wiederherstellung ist die Sprachausgabe wieder aus. Sollen Einstellungen mit ins Exportformat?
