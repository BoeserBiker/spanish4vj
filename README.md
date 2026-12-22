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
├── .gitignore               Rohdaten(-formate), Vorlagen, Secrets, Build; Allowlist für Datenpfade
├── .gitattributes           *.s4vj als binär
├── .editorconfig
├── .githooks/               pre-commit + pre-push → Klartext-Guard (Aktivierung über npm ci)
├── .github/workflows/
│   ├── deploy-pages.yml     CI: Klartext-Guard → Tests + Build → Deploy nach GitHub Pages (nur main)
│   └── plaintext-guard.yml  Klartext-Guard (wiederverwendbar; auch Branch-Pushes + wöchentlich)
├── README.md
├── scripts/
│   ├── make-placeholder-icons.py   erzeugt die Platzhalter-PNGs (nur stdlib)
│   ├── plaintext-guard.mjs         Klartext-Guard (Node, ohne Abhängigkeiten)
│   └── plaintext-guard.rules.json  einzige Regeldatei für Hook und CI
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
    └── tests/               node:test – Manifest/Icons/HTML, Modul-Schnittstellen, Klartext-Guard
        └── helpers/         s4vj-dummy.js: erzeugt synthetische S4VJ-Container für Tests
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

1. Branch anlegen, im Ordner `web/` `npm ci` ausführen (aktiviert dabei die Git-Hooks) und
   entwickeln (`npm run dev`).
2. Vor dem Commit `npm test` und `npm run build` ausführen.
3. **Niemals Klartext-Inhalte ins Repo legen.** Rohdaten bleiben außerhalb (bzw. im
   gitignorierten `inhalte_roh/` / `content-src/`). Nach `web/public/data/` kommen nur
   verschlüsselte `*.s4vj`. Hooks und CI prüfen das, siehe „Schutz vor Klartext-Rohdaten“.
4. Service Worker / Offline: Task t_97f15c34. Deployment: siehe unten.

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
9. **Manifest-Feldnamen (P9):** Das Konzept nennt nur „Formatversion, `packageVersion`, Liste
   `{id, file, size, sha256}`“. Der Guard erwartet deshalb vorläufig `formatVersion`,
   `packageVersion` und `containers`. Das Encrypt-Skript muss dieselben Namen verwenden, sonst
   ist die Regeldatei anzupassen.
10. **D-13 Erwartungsdateien:** In `web/tests/fixtures/` sind zurzeit nur `*.s4vj`,
    `manifest.json` und `.gitkeep` erlaubt. Für „erwartetes JSON“ zu Export-Fixtures wäre eine
    dokumentierte Ausnahme nötig.
