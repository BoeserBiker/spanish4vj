# src/crypto/ – bewusst leer

Krypto-Implementierung (Argon2id/PBKDF2, AES-256-GCM, `S4VJ`-Header, Key-Wrapping)
folgt in einem eigenen Task gemäß `docs/krypto-datenmodell-speicherkonzept.md` §2 und §4.1,
sobald D-02, D-03 und D-04 entschieden sind. `unlock/` und `profiles/` rufen später nur
diese Schicht auf und implementieren selbst keine Kryptografie.

Regel E8: Krypto nur im Window oder Dedicated Worker, nie im SharedWorker/Service Worker.
