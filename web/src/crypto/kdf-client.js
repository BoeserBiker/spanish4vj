/**
 * Schlüsselableitung für die App: im Browser in einem Dedicated Worker (`kdf-worker.js`), sonst
 * (Node-Tests, Browser ohne Worker, Worker nicht ladbar) im aktuellen Kontext. Ergebnis ist identisch,
 * weil beide Wege `deriveKeyBytes` aus `kdf.js` ausführen.
 */
import { ContentError } from '../core/errors.js';
import { deriveKeyBytes } from './kdf.js';

function deriveInWorker(input) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./kdf-worker.js', import.meta.url), { type: 'module' });
    } catch (error) {
      reject(Object.assign(new Error('worker-unavailable'), { cause: error, fallback: true }));
      return;
    }
    const finish = () => worker.terminate();
    worker.onmessage = (event) => {
      finish();
      const data = event.data || {};
      if (data.ok) resolve(new Uint8Array(data.bytes));
      else reject(data.code ? new ContentError(data.code, data.message) : Object.assign(new Error(data.message), { fallback: true }));
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      finish();
      reject(Object.assign(new Error('worker-failed'), { fallback: true }));
    };
    worker.postMessage(input);
  });
}

/**
 * @param {{kdfId: number, kdfParams: object, salt: Uint8Array, passphrase: string}} input
 * @returns {Promise<Uint8Array>}
 */
export async function deriveKey(input) {
  if (typeof Worker === 'function' && typeof window !== 'undefined') {
    try {
      return await deriveInWorker(input);
    } catch (error) {
      if (!error?.fallback) throw error;
      console.warn('Schlüsselableitung im Worker nicht möglich, rechne im Hauptthread.');
    }
  }
  return deriveKeyBytes(input);
}
