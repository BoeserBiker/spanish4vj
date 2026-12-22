# Spanish 4 VJ – PWA-Grundgerüst

Private Spanisch-Lern-App (PWA) für zwei Personen mit getrennten Lernständen. Gehostet wird sie
öffentlich über GitHub Pages. Die Lerninhalte liegen dort **nur verschlüsselt** und werden in der
App einmalig mit einer gemeinsamen Passphrase freigeschaltet.

> **Stand:** lauffähiges Grundgerüst. Enthalten sind Manifest, Icons (Platzhalter), Design-Tokens
> und die Schnittstellen für Freischaltung, Profile und Speicher. Funktionen sind noch nicht
> implementiert und werfen `NotImplementedError`. Das Repo enthält **keine** Inhalte und **keine**
> Rohdaten.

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

Build für GitHub Pages unter einem Unterpfad (der Repo-Name ist noch offen, siehe unten):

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
  Installierbarkeitsprüfung findet man in DevTools › *Application*. Offline-Fähigkeit erfordert
  den Service Worker aus Task t_97f15c34.

## Verzeichnisstruktur

```
.
├── .gitignore               Rohdaten, Vorlagen, Secrets, Build; Allowlist für web/public/data/
├── .gitattributes           *.s4vj als binär
├── .editorconfig
├── .github/workflows/
│   └── deploy-pages.yml     CI: Tests + Build, Deploy nach GitHub Pages (nur main)
├── README.md
├── scripts/
│   └── make-placeholder-icons.py   erzeugt die Platzhalter-PNGs (nur stdlib)
└── web/                     die PWA (Vite, Vanilla JS, ES-Module)
    ├── index.html           App-Einstieg; bindet Manifest, theme-color, Icons ein
    ├── vite.config.js       base über S4VJ_BASE, appBuildId über S4VJ_BUILD_ID, keine Sourcemaps
    ├── package.json
    ├── public/              wird unverändert ausgeliefert
    │   ├── manifest.webmanifest   Web-App-Manifest (relative URLs → unabhängig vom Unterpfad)
    │   ├── icons/           favicon.svg, 192/512 any + maskable, apple-touch-icon 180 (PLATZHALTER)
    │   └── data/            NUR *.s4vj + manifest.json (verschlüsselte Pakete, Konzept §4.1)
    ├── scripts/
    │   └── check-pwa.mjs    Manifest-/Installierbarkeits-Check per headless Chrome
    ├── src/
    │   ├── main.js          Einstieg, rendert die App-Shell
    │   ├── core/            config.js (Build-ID, Schema-Bereich, D-06-Schalter), errors.js
    │   ├── unlock/          Freischaltung des Inhaltspakets – Schnittstelle
    │   ├── profiles/        Profile/Lernstände – Schnittstelle
    │   ├── storage/         IndexedDB-Namen/-Stores (Konzept §3.2) – Schnittstelle
    │   ├── crypto/          bewusst leer (eigener Task, siehe README darin)
    │   ├── ui/              App-Shell (Platzhalter für SCR-01/SCR-02)
    │   └── styles/          tokens.css (Design-Tokens 1:1 aus design-konzept §8), app.css
    └── tests/               node:test – Manifest/Icons/HTML, Modul-Schnittstellen
```

Die Ordnerkonvention `web/…` folgt der Vorlage Balkan-Ride-2027 und den Pfaden im
Krypto-Konzept (`web/public/data/`, `web/tests/fixtures/`, `web/dist/`).

## Modul-Schnittstellen (noch ohne Implementierung)

| Modul | Funktionen | Konzept-Bezug |
|---|---|---|
| `unlock/unlock.js` | `getUnlockStatus()`, `checkForUpdate()`, `downloadPackage()`, `unlockPackage(passphrase)`, `readContainer(id)`; `PACKAGE_STATES` | §4 Versions-/Hash-Erkennung, Paket-Lebenszyklus |
| `profiles/profiles.js` | `listProfiles()`, `createProfile()`, `unlockProfile()`, `lockProfile()`, `changePassphrase()`, `deleteProfile()`, `profileDbName()` | §3.2, §3.4 Profil-Lebenszyklus |
| `storage/db.js` | `openCoreDb()`, `openProfileDb()`; Konstanten für DB-/Store-Namen | §3.2 IndexedDB-Schema |
| `crypto/` | – (folgt) | §2, §4.1 Header-Layout |

Regeln, die schon jetzt gelten:
- Freischaltung schreibt nur in die Core-DB, nie in Profil-DBs.
- Schlüssel und Passphrasen werden nie gespeichert oder geloggt; Schlüssel liegen nur im RAM.
- In IndexedDB werden nur `ArrayBuffer` abgelegt, keine `Blob`/`File`.
- Kryptografie läuft nur im Window oder in einem Dedicated Worker.

## Entwicklungsablauf

1. Branch anlegen, im Ordner `web/` entwickeln (`npm run dev`).
2. Vor dem Commit `npm test` und `npm run build` ausführen.
3. **Niemals Klartext-Inhalte ins Repo legen.** Rohdaten bleiben außerhalb (bzw. im
   gitignorierten `inhalte_roh/` / `content-src/`). Nach `web/public/data/` kommen nur
   verschlüsselte `*.s4vj`. Pre-Commit-/Pre-Push-Hooks und den CI-Check liefert Task t_7926c8ea.
4. Service Worker / Offline: Task t_97f15c34. Deployment: siehe nächster Abschnitt.

## Deployment (GitHub Pages)

Workflow: `.github/workflows/deploy-pages.yml`.

| Auslöser | Was passiert |
|---|---|
| Push auf `main`, manuell (`workflow_dispatch`) auf `main` | Tests → Build → Upload `web/dist` als Pages-Artefakt → Deploy |
| Pull Request auf `main` | nur Tests und Build (kein Upload, kein Deploy) |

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
- Offen: Der CI-Check gegen Klartext-Rohdaten (Task t_7926c8ea) wird vor „Build PWA“ eingehängt.
  Die Stelle ist im Workflow markiert.

## Offene Fragen (nicht geraten, bitte entscheiden)

1. **Ablageort/Übernahme:** Das Gerüst wurde im Kanban-Workspace erstellt und **nicht** nach
   `~/Projekte/Spanish4VJ` kopiert, weil dort ein Obsidian-Vault liegt und externe Pfade eine
   Freigabe brauchen. Soll es in die Wurzel von `~/Projekte/Spanish4VJ` übernommen werden?
2. **D-01 Repo-Architektur:** ein öffentliches Repo mit Hooks oder ein privates Quell-Repo plus
   öffentliches Deploy-Repo? Davon hängt ab, ob `docs/` und `design/` überhaupt ins Repo dürfen
   (D-14).
3. **Repo-Name / Pages-Unterpfad:** bestimmt `S4VJ_BASE` (Vorschlag `/spanish4vj/`). Das Manifest
   arbeitet mit relativen URLs und braucht keine Anpassung. Der CI-Workflow leitet den Pfad
   automatisch aus dem Repo-Namen ab; nur bei eigener Domain muss etwas eingestellt werden.
4. **Lesetest-Ergebnisse:** Es liegen keine vor (weder auf dem Board noch in `docs/`). Mögliche
   Auswirkungen auf Schriftgrößen und Typografie sind deshalb noch nicht berücksichtigt.
5. **Finales App-Icon / Profil-Icons:** Die Icons sind Platzhalter (Terrakotta-Siegel).
   Offene Design-Frage 3: Monogramm-Siegel oder Reise-Avatare?
6. **Schriften:** Fraunces, Source Sans 3 und IBM Plex Mono sollen selbst gehostet werden
   (woff2). Sie sind noch nicht eingebunden, bis dahin gelten System-Fallbacks.
7. **D-06:** Soll die Freischaltung auch bei einem reinen App-Update erneut nötig sein? Derzeit
   steht `REQUIRE_UNLOCK_ON_APP_UPDATE = true` in `core/config.js`; das entspricht der Empfehlung
   und ist leicht änderbar.
8. **Vite-Version:** Verwendet wird `vite ^7` (die Vorlage nutzt ^8). Tailwind wurde bewusst
   nicht übernommen, weil das Design mit eigenen Tokens arbeitet. Ist das so in Ordnung?
