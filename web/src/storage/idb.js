/**
 * Schlanke Promise-Hülle um IndexedDB (ohne Fremdbibliothek).
 *
 * Wichtig (Konzept §3.5, M1): Innerhalb einer Transaktion nur synchron `put`/`delete`
 * aufrufen. Jedes `await` auf etwas anderes als einen IDB-Request (z. B. WebCrypto)
 * beendet die Transaktion. Deshalb wird vor dem Öffnen der Schreib-Transaktion
 * alles vorbereitet (inkl. späterer Verschlüsselung) und erst dann geschrieben.
 */

/** @param {IDBRequest} request */
export function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Erfolg erst bei `oncomplete` melden (nicht schon beim letzten Request).
 * @param {IDBTransaction} tx
 */
export function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new DOMException('Transaktion abgebrochen', 'AbortError'));
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Öffnet eine Datenbank und legt in `onupgradeneeded` fehlende Stores an.
 * @param {IDBFactory} factory
 * @param {string} name
 * @param {number} version
 * @param {(db: IDBDatabase, oldVersion: number, tx: IDBTransaction) => void} upgrade
 * @returns {Promise<IDBDatabase>}
 */
export function openDatabase(factory, name, version, upgrade) {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, version);
    request.onupgradeneeded = (event) => upgrade(request.result, event.oldVersion, request.transaction);
    request.onsuccess = () => {
      const db = request.result;
      // Anderer Tab will upgraden/löschen → Verbindung freigeben statt zu blockieren.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new DOMException(`Datenbank ${name} ist in einem anderen Tab geöffnet`, 'InvalidStateError'));
  });
}

/**
 * @param {IDBFactory} factory
 * @param {string} name
 */
export function deleteDatabase(factory, name) {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new DOMException(`Datenbank ${name} ist noch in einem anderen Tab geöffnet`, 'InvalidStateError'));
  });
}

/**
 * Liest Werte in einer readonly-Transaktion.
 * @template T
 * @param {IDBDatabase} db
 * @param {string|string[]} stores
 * @param {(tx: IDBTransaction) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function readTx(db, stores, fn) {
  const tx = db.transaction(stores, 'readonly');
  const done = transactionDone(tx);
  const result = await fn(tx);
  await done;
  return result;
}

/**
 * Schreibt in EINER readwrite-Transaktion; `fn` darf nur synchron Requests absetzen.
 * @param {IDBDatabase} db
 * @param {string|string[]} stores
 * @param {(tx: IDBTransaction) => void} fn
 */
export async function writeTx(db, stores, fn) {
  const tx = db.transaction(stores, 'readwrite');
  const done = transactionDone(tx);
  try {
    fn(tx);
  } catch (error) {
    try { tx.abort(); } catch { /* schon beendet */ }
    await done.catch(() => {});
    throw error;
  }
  await done;
}
