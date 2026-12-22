/**
 * Freischaltung des Inhaltspakets und Lesen der Container (Konzept §4 Versions-/Hash-Erkennung,
 * §4.4 Paket-Lebenszyklus, §4.5 Re-Freischaltung, E4 „Klartext nur im RAM“).
 *
 * Dieses Modul orchestriert nur: Format/Krypto liegen in `src/crypto/` (Header, KDF, Container-Layout).
 *
 * Ablage (nur Core-DB `s4vj-core`, nie Profil-DBs):
 *   packages    {packageId, packageVersion, state, manifest(ArrayBuffer), containerIds, createdAt, updatedAt,
 *                failReason?, contentSchemaVersion?, minAppSchema?, containers?(authentifizierte Liste)}
 *   containers  {packageId, containerId, bytes(ArrayBuffer, verschlüsselt), size, sha256, hashOk}  ('k' = Keyblock)
 *   grants      {packageId, appBuildId, bindsAppBuild, iv, wrappedCdk, dkId, createdAt}   GCM(DK, CDK)
 *   deviceKeys  {id: 'dk-v1', key: CryptoKey (AES-GCM-256, nicht exportierbar), createdAt}
 *   meta        activePackageId, previousPackageId, highestPackageVersion
 *
 * Invarianten: Freischaltung schreibt nur in die Core-DB. Passphrase, KEK und CDK werden nie gespeichert
 * oder geloggt; der CDK liegt nur als nicht exportierbarer CryptoKey im RAM bzw. per Geräteschlüssel verpackt.
 * Entschlüsselter Inhalt wird nie persistiert.
 */
import { APP_BUILD_ID, DATA_PATH, REQUIRE_UNLOCK_ON_APP_UPDATE, SUPPORTED_CONTENT_SCHEMA, APP_CONTENT_SCHEMA } from '../core/config.js';
import { ContentError } from '../core/errors.js';
import {
  assertManifestMatchesKeyblock, decryptContainer, gcmDecrypt, gcmEncrypt, importAesKey, openKeyblock, sha256Hex, validateManifest,
} from '../crypto/content-package.js';
import { deriveKey } from '../crypto/kdf-client.js';
import { IV_LENGTH, MAX_CONTAINER_BYTES, MAX_KEYBLOCK_BYTES, MAX_MANIFEST_BYTES } from '../crypto/limits.js';
import { defaultIdbFactory, openCoreDb } from '../storage/db.js';
import { readTx, requestToPromise, writeTx } from '../storage/idb.js';

/**
 * Paket-Zustände (Konzept §4.4).
 * @typedef {'none'|'staging'|'downloaded'|'verified'|'active'|'superseded'|'failed'} PackageState
 */
export const PACKAGE_STATES = Object.freeze(['none', 'staging', 'downloaded', 'verified', 'active', 'superseded', 'failed']);

/**
 * @typedef {object} UnlockStatus
 * @property {boolean} unlocked            Gültiger Grant für das aktive Paket vorhanden
 * @property {string|null} activePackageId SHA-256 (hex) des aktiven Keyblocks
 * @property {number|null} packageVersion
 * @property {boolean} updateAvailable     Neueres Paket lokal geladen, noch nicht freigeschaltet
 * @property {PackageState} state
 * @property {null|'first-run'|'app-updated'|'package-updated'|'device-key-missing'} reason
 * @property {number|null} [pendingPackageVersion]  Version des geladenen, noch nicht freigeschalteten Pakets
 */

/** Startzustand: App wurde noch nie freigeschaltet. */
export const INITIAL_STATUS = Object.freeze({
  unlocked: false,
  activePackageId: null,
  packageVersion: null,
  updateAvailable: false,
  state: 'none',
  reason: 'first-run',
});

const DK_ID = 'dk-v1';
const META = Object.freeze({ active: 'activePackageId', previous: 'previousPackageId', highest: 'highestPackageVersion' });
const MAX_TRIES = 3;
const enc = new TextEncoder();

/** AAD des Grants (Konzept §2.5): `s4vj/grant/v1 ‖ packageId ‖ appBuildId` (ohne D-06-Bindung: '*'). */
export function grantAad(packageId, appBuildId) {
  return enc.encode(['s4vj/grant/v1', packageId, appBuildId].join('\u001f'));
}

function dataBase() {
  const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
  const origin = typeof location !== 'undefined' ? location.href : 'http://localhost/';
  return new URL(`${base}${DATA_PATH}`, origin).href;
}

/**
 * @param {object} [deps]
 * @param {() => IDBFactory} [deps.idbFactory]
 * @param {typeof fetch} [deps.fetch]
 * @param {string} [deps.dataUrl]                 Basis-URL von data/ (mit abschließendem '/')
 * @param {string} [deps.appBuildId]
 * @param {boolean} [deps.requireUnlockOnAppUpdate]  D-06
 * @param {(input: object) => Promise<Uint8Array>} [deps.derive]
 * @param {SubtleCrypto} [deps.subtle]
 * @param {() => number} [deps.now]
 */
export function createUnlockService(deps = {}) {
  const subtle = deps.subtle ?? globalThis.crypto.subtle;
  const getFactory = deps.idbFactory ?? defaultIdbFactory;
  const doFetch = deps.fetch ?? ((...a) => globalThis.fetch(...a));
  const appBuildId = deps.appBuildId ?? APP_BUILD_ID;
  const bindApp = deps.requireUnlockOnAppUpdate ?? REQUIRE_UNLOCK_ON_APP_UPDATE;
  const derive = deps.derive ?? deriveKey;
  const now = deps.now ?? (() => Date.now());
  const appSchema = deps.appContentSchema ?? APP_CONTENT_SCHEMA;
  const supported = deps.supportedContentSchema ?? SUPPORTED_CONTENT_SCHEMA;
  let dataUrl = deps.dataUrl ?? null;

  let dbPromise = null;
  /** RAM-Cache: packageId → nicht exportierbarer CDK (CryptoKey). */
  const cdkCache = new Map();

  function db() {
    if (!dbPromise) {
      dbPromise = (async () => openCoreDb(getFactory()))().catch((error) => {
        dbPromise = null;
        throw new ContentError('speicher', 'Der lokale Speicher ist nicht verfügbar.', { cause: error });
      });
    }
    return dbPromise;
  }
  const get = async (store, key) => readTx(await db(), store, (tx) => requestToPromise(tx.objectStore(store).get(key)));
  const getAll = async (store) => readTx(await db(), store, (tx) => requestToPromise(tx.objectStore(store).getAll()));
  const metaValue = async (key) => (await get('meta', key))?.value ?? null;
  async function write(stores, fn) {
    try {
      await writeTx(await db(), stores, fn);
    } catch (error) {
      if (error instanceof ContentError) throw error;
      throw new ContentError('speicher', error?.name === 'QuotaExceededError'
        ? 'Auf dem Gerät ist nicht genug Speicherplatz für die Inhalte.'
        : 'Die Inhalte konnten nicht lokal gespeichert werden.', { cause: error });
    }
  }

  async function fetchBytes(url, limit) {
    let response;
    try {
      response = await doFetch(url, { cache: 'no-store', credentials: 'same-origin' });
    } catch (error) {
      throw new ContentError('offline', 'Keine Verbindung. Für das Laden der Inhalte ist Internet nötig.', { cause: error });
    }
    if (response.status === 404) throw new ContentError('fehlt', 'Auf dem Server liegt (noch) kein Inhaltspaket.');
    if (!response.ok) throw new ContentError('beschaedigt', `Die Inhalte konnten nicht geladen werden (HTTP ${response.status}).`);
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > limit) throw new ContentError('format', 'Eine Inhaltsdatei ist zu groß.');
    return new Uint8Array(buffer);
  }

  // ------------------------------------------------------------------ Geräteschlüssel + Grant

  async function deviceKey({ create }) {
    const entry = await get('deviceKeys', DK_ID);
    if (entry?.key) return entry.key;
    if (!create) return null;
    const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await write('deviceKeys', (tx) => tx.objectStore('deviceKeys').put({ id: DK_ID, key, createdAt: now() }));
    return key;
  }

  /** Grant prüfen und CDK in den RAM holen. Liefert {ok, reason}. */
  async function loadGrant(packageId) {
    if (cdkCache.has(packageId)) return { ok: true, reason: null };
    const grant = await get('grants', packageId);
    if (!grant) return { ok: false, reason: 'package-updated' };
    if (bindApp && grant.appBuildId !== appBuildId) return { ok: false, reason: 'app-updated' };
    const dk = await deviceKey({ create: false });
    if (!dk) return { ok: false, reason: 'device-key-missing' };
    const aad = grantAad(packageId, grant.bindsAppBuild ? grant.appBuildId : '*');
    const raw = await gcmDecrypt(dk, new Uint8Array(grant.iv), new Uint8Array(grant.wrappedCdk), aad, subtle);
    if (!raw) return { ok: false, reason: 'device-key-missing' };
    try {
      cdkCache.set(packageId, await importAesKey(raw, ['decrypt'], subtle));
    } finally {
      raw.fill(0);
    }
    return { ok: true, reason: null };
  }

  // ------------------------------------------------------------------ Status

  /** @returns {Promise<UnlockStatus>} */
  async function getUnlockStatus() {
    let activeId;
    let packages;
    try {
      activeId = await metaValue(META.active);
      packages = await getAll('packages');
    } catch (error) {
      if (error instanceof ContentError && error.code === 'speicher') return { ...INITIAL_STATUS };
      throw error;
    }
    const active = activeId ? packages.find((p) => p.packageId === activeId) : null;
    const pending = packages
      .filter((p) => (p.state === 'downloaded' || p.state === 'verified') && (!active || p.packageVersion > active.packageVersion))
      .sort((a, b) => b.packageVersion - a.packageVersion)[0] ?? null;
    if (!active) {
      return { ...INITIAL_STATUS, state: pending ? pending.state : 'none', pendingPackageVersion: pending?.packageVersion ?? null };
    }
    const grant = await loadGrant(active.packageId);
    return {
      unlocked: grant.ok,
      activePackageId: active.packageId,
      packageVersion: active.packageVersion,
      updateAvailable: !!pending,
      state: 'active',
      reason: grant.ok ? null : grant.reason,
      pendingPackageVersion: pending?.packageVersion ?? null,
    };
  }

  // ------------------------------------------------------------------ Update/Download

  async function fetchManifest() {
    const base = dataUrl ?? (dataUrl = dataBase());
    const bytes = await fetchBytes(`${base}manifest.json`, MAX_MANIFEST_BYTES);
    let json;
    try {
      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new ContentError('format', 'Das Paketverzeichnis (manifest.json) ist ungültig (kein JSON).');
    }
    return { info: validateManifest(json), bytes };
  }

  /**
   * Prüft online, ob ein neueres Paket vorliegt (manifest.json mit cache: 'no-store').
   * @returns {Promise<{available: boolean, packageVersion?: number, packageId?: string}>}
   */
  async function checkForUpdate() {
    const { info } = await fetchManifest();
    const activeId = await metaValue(META.active);
    const highest = (await metaValue(META.highest)) ?? 0;
    const available = info.packageId !== activeId && info.packageVersion > highest;
    return { available, packageVersion: info.packageVersion, packageId: info.packageId };
  }

  /**
   * Lädt Keyblock + Container in den Staging-Bereich (fortsetzbar, size + sha256 je Datei geprüft).
   * @param {{onProgress?: (done: number, total: number) => void}} [options]
   * @returns {Promise<{packageId: string, state: PackageState, packageVersion: number}>}
   */
  async function downloadPackage({ onProgress } = {}) {
    const { info, bytes: manifestBytes } = await fetchManifest();
    const { packageId, packageVersion } = info;
    const highest = (await metaValue(META.highest)) ?? 0;
    const activeId = await metaValue(META.active);
    if (packageVersion < highest || (packageVersion === highest && packageId !== activeId)) {
      // Rollback-Schutz (Konzept §4.3, F12/F14): ältere oder gleich nummerierte fremde Version nie übernehmen.
      throw new ContentError('veraltet', 'Der Server liefert eine ältere Inhaltsversion als die bereits freigeschaltete.');
    }
    const existing = await get('packages', packageId);
    if (existing?.state === 'active') {
      // Container können lokal fehlen/beschädigt sein → fehlende nachladen, Status bleibt aktiv.
      await stageFiles(info, packageId, onProgress);
      return { packageId, state: 'active', packageVersion };
    }
    const t = now();
    await write('packages', (tx) => tx.objectStore('packages').put({
      ...(existing ?? {}), packageId, packageVersion, state: 'staging', manifest: manifestBytes.buffer.slice(0),
      containerIds: info.containers.map((c) => c.id), createdAt: existing?.createdAt ?? t, updatedAt: t, failReason: null,
    }));
    try {
      await stageFiles(info, packageId, onProgress);
    } catch (error) {
      const reason = error instanceof ContentError ? error.code : 'speicher';
      if (reason !== 'offline') {
        const current = await get('packages', packageId);
        await write('packages', (tx) => tx.objectStore('packages').put({ ...current, state: 'failed', failReason: reason, updatedAt: now() }));
      }
      throw error;
    }
    const current = await get('packages', packageId);
    await write('packages', (tx) => tx.objectStore('packages').put({ ...current, state: 'downloaded', updatedAt: now() }));
    return { packageId, state: 'downloaded', packageVersion };
  }

  async function stageFiles(info, packageId, onProgress) {
    const entries = [info.keyblock, ...info.containers];
    let done = 0;
    onProgress?.(done, entries.length);
    for (const entry of entries) {
      const stored = await get('containers', [packageId, entry.id]);
      if (!(stored?.hashOk && stored.sha256 === entry.sha256 && stored.size === entry.size && stored.bytes?.byteLength === entry.size
        && (await sha256Hex(stored.bytes, subtle)) === entry.sha256)) {
        const bytes = await fetchVerified(entry);
        await write('containers', (tx) => tx.objectStore('containers').put({
          packageId, containerId: entry.id, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
          size: bytes.length, sha256: entry.sha256, hashOk: true,
        }));
      }
      done += 1;
      onProgress?.(done, entries.length);
    }
  }

  async function fetchVerified(entry) {
    const limit = entry.id === 'k' ? MAX_KEYBLOCK_BYTES : MAX_CONTAINER_BYTES;
    if (entry.size > limit) throw new ContentError('format', 'Eine Inhaltsdatei ist zu groß.');
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
      // Ab dem 2. Versuch mit Cache-Buster (Konzept §4.5 Schritt 3).
      const bytes = await fetchBytes(`${dataUrl}${entry.file}${attempt > 1 ? `?v=${attempt}-${now()}` : ''}`, limit);
      if (bytes.length === entry.size && (await sha256Hex(bytes, subtle)) === entry.sha256) return bytes;
      lastError = new ContentError('beschaedigt', 'Eine Inhaltsdatei kam beschädigt an (Prüfsumme stimmt nicht).');
    }
    throw lastError;
  }

  // ------------------------------------------------------------------ Freischalten

  /** Neuestes freischaltbares Paket: geladen/geprüft oder das aktive Paket ohne gültigen Grant. */
  async function unlockTarget() {
    const packages = await getAll('packages');
    const candidates = packages.filter((p) => ['downloaded', 'verified', 'active'].includes(p.state)).sort((a, b) => b.packageVersion - a.packageVersion);
    return candidates[0] ?? null;
  }

  /**
   * Schaltet das geladene Paket mit der gemeinsamen Freischalt-Passphrase (FP) frei.
   * Die Passphrase wird nur an src/crypto weitergereicht, nie gespeichert oder geloggt.
   * Bei falscher Passphrase wird NICHTS geschrieben (Paket bleibt `downloaded`).
   * @param {string} passphrase
   * @returns {Promise<UnlockStatus>}
   */
  async function unlockPackage(passphrase) {
    const pkg = await unlockTarget();
    if (!pkg) throw new ContentError('fehlt', 'Es ist noch kein Inhaltspaket geladen.');
    const info = validateManifest(JSON.parse(new TextDecoder().decode(new Uint8Array(pkg.manifest))));
    const kbRecord = await get('containers', [pkg.packageId, 'k']);
    if (!kbRecord) throw new ContentError('fehlt', 'Der Schlüsselblock des Pakets fehlt. Bitte die Inhalte erneut laden.');
    const kbBytes = new Uint8Array(kbRecord.bytes);
    if ((await sha256Hex(kbBytes, subtle)) !== pkg.packageId) throw new ContentError('beschaedigt', 'Der Schlüsselblock ist beschädigt. Bitte die Inhalte erneut laden.');

    const { cdkRaw, payload, header } = await openKeyblock(kbBytes, passphrase, { derive, subtle });
    try {
      if (header.packageVersion !== pkg.packageVersion) throw new ContentError('inkonsistent', 'Das Inhaltspaket ist in sich nicht stimmig (Versionsangaben weichen ab).');
      assertManifestMatchesKeyblock(info, payload);
      if (payload.minAppSchema > appSchema || payload.contentSchemaVersion < supported[0] || payload.contentSchemaVersion > supported[1]) {
        throw new ContentError('app-zu-alt', 'Diese Inhalte brauchen eine neuere App-Version. Bitte die App aktualisieren.');
      }
      const cdk = await importAesKey(cdkRaw, ['decrypt'], subtle);
      // Probe-Entschlüsselung aller Container (Dry-Run, Konzept §4.5 Schritt 5) – Ergebnis wird verworfen.
      for (const c of payload.containers) {
        const rec = await get('containers', [pkg.packageId, c.id]);
        if (!rec) throw new ContentError('fehlt', 'Nicht alle Inhalte sind geladen. Bitte die Inhalte erneut laden.');
        const bytes = new Uint8Array(rec.bytes);
        if (bytes.length !== c.size || (await sha256Hex(bytes, subtle)) !== c.sha256) throw new ContentError('beschaedigt', 'Ein Inhaltscontainer ist beschädigt. Bitte die Inhalte erneut laden.');
        await decryptContainer(bytes, cdk, { containerId: c.id, packageVersion: pkg.packageVersion, subtle });
      }

      // Grant: CDK unter dem Geräteschlüssel verpacken (D-06: an appBuildId gebunden nur mit Build-Schalter).
      const dk = await deviceKey({ create: true });
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH));
      const wrappedCdk = await gcmEncrypt(dk, iv, cdkRaw, grantAad(pkg.packageId, bindApp ? appBuildId : '*'), subtle);
      const previousId = await metaValue(META.active);
      const highest = Math.max((await metaValue(META.highest)) ?? 0, pkg.packageVersion);
      const all = await getAll('packages');
      const t = now();

      // Umschalt-Commit: EINE Transaktion über meta/packages/grants (Konzept §4.5 Schritt 6).
      await write(['meta', 'packages', 'grants'], (tx) => {
        tx.objectStore('grants').put({
          packageId: pkg.packageId, appBuildId, bindsAppBuild: bindApp, iv: iv.buffer, wrappedCdk: wrappedCdk.buffer, dkId: DK_ID, createdAt: t,
        });
        tx.objectStore('packages').put({
          ...pkg, state: 'active', updatedAt: t, failReason: null,
          contentSchemaVersion: payload.contentSchemaVersion, minAppSchema: payload.minAppSchema,
          containers: payload.containers.map((c) => ({ id: c.id, size: c.size, sha256: c.sha256 })),
        });
        for (const other of all) {
          if (other.packageId !== pkg.packageId && other.state === 'active') tx.objectStore('packages').put({ ...other, state: 'superseded', updatedAt: t });
        }
        if (previousId && previousId !== pkg.packageId) tx.objectStore('meta').put({ key: META.previous, value: previousId });
        tx.objectStore('meta').put({ key: META.active, value: pkg.packageId });
        tx.objectStore('meta').put({ key: META.highest, value: highest });
      });
      cdkCache.clear();
      cdkCache.set(pkg.packageId, cdk);
      await collectGarbage(pkg.packageId, previousId && previousId !== pkg.packageId ? previousId : null);
    } finally {
      cdkRaw.fill(0);
    }
    return getUnlockStatus();
  }

  /** Behält genau das aktive und ein Vorgängerpaket; alles andere (inkl. failed/ältere Staging-Reste) wird gelöscht. */
  async function collectGarbage(activeId, previousId) {
    const keep = new Set([activeId, previousId].filter(Boolean));
    const all = await getAll('packages');
    const drop = all.filter((p) => !keep.has(p.packageId));
    if (!drop.length) return;
    const containerKeys = [];
    for (const p of drop) for (const id of ['k', ...(p.containerIds ?? [])]) containerKeys.push([p.packageId, id]);
    await write(['packages', 'containers', 'grants'], (tx) => {
      for (const p of drop) {
        tx.objectStore('packages').delete(p.packageId);
        tx.objectStore('grants').delete(p.packageId);
      }
      for (const key of containerKeys) tx.objectStore('containers').delete(key);
    });
  }

  // ------------------------------------------------------------------ Lesen

  async function activeContext() {
    const activeId = await metaValue(META.active);
    const pkg = activeId ? await get('packages', activeId) : null;
    if (!pkg || pkg.state !== 'active') throw new ContentError('nicht-freigeschaltet', 'Die Lerninhalte sind noch nicht freigeschaltet.');
    const grant = await loadGrant(pkg.packageId);
    if (!grant.ok) throw new ContentError('nicht-freigeschaltet', 'Die Lerninhalte müssen erneut freigeschaltet werden.');
    return { pkg, cdk: cdkCache.get(pkg.packageId) };
  }

  /**
   * Container-IDs des aktiven Pakets in Lektionsreihenfolge (aus der AUTHENTIFIZIERTEN Liste im Keyblock).
   * @returns {Promise<string[]>}
   */
  async function listContainers() {
    const { pkg } = await activeContext();
    return pkg.containers.map((c) => c.id);
  }

  /**
   * Liefert den entschlüsselten Inhalt eines Containers – nur im RAM (Konzept E4).
   * Fehler (ContentError): nicht-freigeschaltet · fehlt · beschaedigt · schluessel-falsch · veraltet · format · kdf-grenzen
   * @param {string} containerId z. B. 'c01'
   * @returns {Promise<{containerId: string, contentSchemaVersion: number, lesson: object}>}
   */
  async function readContainer(containerId) {
    const { pkg, cdk } = await activeContext();
    const listed = pkg.containers.find((c) => c.id === containerId);
    if (!listed) throw new ContentError('fehlt', 'Diesen Inhaltscontainer gibt es im aktiven Paket nicht.');
    const rec = await get('containers', [pkg.packageId, containerId]);
    if (!rec?.bytes) throw new ContentError('fehlt', 'Ein Inhaltscontainer fehlt auf diesem Gerät. Bitte die Inhalte erneut laden.');
    const bytes = new Uint8Array(rec.bytes);
    if (bytes.length > MAX_CONTAINER_BYTES || bytes.length !== listed.size || (await sha256Hex(bytes, subtle)) !== listed.sha256) {
      throw new ContentError('beschaedigt', 'Ein Inhaltscontainer ist auf diesem Gerät beschädigt. Bitte die Inhalte erneut laden.');
    }
    return decryptContainer(bytes, cdk, { containerId, packageVersion: pkg.packageVersion, subtle });
  }

  /** Vergisst Schlüssel im RAM (z. B. Tests, Sperren). */
  function forgetKeys() {
    cdkCache.clear();
  }

  async function close() {
    forgetKeys();
    if (dbPromise) {
      const handle = await dbPromise.catch(() => null);
      handle?.close();
      dbPromise = null;
    }
  }

  return Object.freeze({
    getUnlockStatus, checkForUpdate, downloadPackage, unlockPackage, readContainer, listContainers, forgetKeys, close,
  });
}

// ------------------------------------------------------------------ Standard-Instanz (Browser)

let defaultService = null;
const service = () => (defaultService ??= createUnlockService());

/**
 * Liest den Freischaltstatus aus der Core-DB (ohne Passphrase).
 * @returns {Promise<UnlockStatus>}
 */
export async function getUnlockStatus() {
  try {
    return await service().getUnlockStatus();
  } catch (error) {
    console.warn('Freischaltstatus nicht lesbar:', error?.code || error?.name);
    return { ...INITIAL_STATUS };
  }
}

/** @returns {Promise<{available: boolean, packageVersion?: number, packageId?: string}>} */
export function checkForUpdate() {
  return service().checkForUpdate();
}

/**
 * @param {{onProgress?: (done: number, total: number) => void}} [options]
 * @returns {Promise<{packageId: string, state: PackageState, packageVersion: number}>}
 */
export function downloadPackage(options = {}) {
  return service().downloadPackage(options);
}

/** @param {string} passphrase @returns {Promise<UnlockStatus>} */
export function unlockPackage(passphrase) {
  return service().unlockPackage(passphrase);
}

/** @returns {Promise<string[]>} */
export function listContainers() {
  return service().listContainers();
}

/**
 * Liefert den entschlüsselten Inhalt eines Containers – nur im RAM (Konzept E4).
 * @param {string} containerId z. B. 'c01'
 * @returns {Promise<{containerId: string, contentSchemaVersion: number, lesson: object}>}
 */
export function readContainer(containerId) {
  return service().readContainer(containerId);
}
