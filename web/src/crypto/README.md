# src/crypto/ – Krypto-Schicht

Inhaltspaket (Konzept `docs/krypto-datenmodell-speicherkonzept.md` §2, §4.1, §5.1):

| Datei | Aufgabe |
|---|---|
| `limits.js` | Formatkonstanten und KDF-Grenzen (müssen `scripts/plaintext-guard.rules.json` entsprechen; Test vergleicht beide) |
| `header.js` | S4VJ-Header lesen/schreiben; alle Prüfungen inkl. KDF-Grenzen **vor** jeder Ableitung |
| `kdf.js` | Argon2id (hash-wasm) bzw. PBKDF2 nur, wenn die Datei es verlangt; Passphrase NFC + UTF-8 |
| `kdf-client.js` / `kdf-worker.js` | Ableitung im Dedicated Worker (Fallback Hauptthread) |
| `content-package.js` | Manifest, Keyblock, Inhaltscontainer (eine Lektion je Container), AES-256-GCM |

`unlock/` orchestriert nur (Download, Freischaltung, Grant, `readContainer`) und implementiert selbst keine
Kryptografie. Das Encrypt-Skript (`scripts/encrypt-content.mjs` → `scripts/lib/package-writer.mjs`) nutzt
dieselben Module (Round-Trip, Konzept R-06).

Lernstand-Verschlüsselung der Profile (D-07) folgt in einem eigenen Task; `profiles/` ruft dann ebenfalls nur
diese Schicht auf.

Regel E8: Krypto nur im Window oder Dedicated Worker, nie im SharedWorker/Service Worker.
