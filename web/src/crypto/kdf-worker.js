/**
 * Dedicated Worker für die Schlüsselableitung (Konzept §4.5 Schritt 5, E8: nie SharedWorker/Service Worker).
 * Hält die Oberfläche während Argon2id (≈ 0,5–1 s) bedienbar. Die Passphrase lebt nur für diesen Aufruf.
 */
import { deriveKeyBytes } from './kdf.js';

self.onmessage = async (event) => {
  const { kdfId, kdfParams, salt, passphrase } = event.data || {};
  try {
    const bytes = await deriveKeyBytes({ kdfId, kdfParams, salt, passphrase });
    self.postMessage({ ok: true, bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ ok: false, code: error?.code || null, message: error?.message || 'Ableitung fehlgeschlagen' });
  }
};
