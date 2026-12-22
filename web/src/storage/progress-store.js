/**
 * Fortschrittsspeicher je Profil (IndexedDB) – Profile anlegen/wechseln/löschen,
 * Fortschritt je Karte/Frage lesen/schreiben, Sitzungsstatistik.
 *
 * Trennung der Profile (Konzept E5): Jedes Profil hat seine EIGENE Datenbank
 * `s4vj-p-<profileId>`. Ein Handle aus `store.progress(id)` kann technisch nur seine
 * eigene Datenbank lesen/schreiben; zusätzlich wird beim Öffnen geprüft, dass die
 * Datenbank-Meta zur profileId passt. Die Registry (`s4vj-core.profiles`) enthält nur
 * Name/Farbe/Zeitstempel, keinen Lernstand.
 *
 * Verschlüsselung: noch NICHT umgesetzt (D-02/D-03/D-04 offen, src/crypto/ leer).
 * Vorbereitet ist ein austauschbarer `codec` ({key, encode, decode}), der später
 * recKey-Verschleierung (HMAC) und AES-GCM übernimmt. Er wird immer VOR/NACH der
 * IDB-Transaktion aufgerufen, nie darin (async Crypto würde die Transaktion beenden).
 *
 * Verwendung:
 *   const store = await openProgressStore();
 *   const jo = await store.createProfile({ displayName: 'Jörg' });
 *   await store.switchProfile(jo.profileId);
 *   const p = store.active();                     // Handle für das aktive Profil
 *   await p.recordAnswer('A1-L01:mc:0', true);    // = recordResult(itemId, correct)
 *   const s = p.startSession('multiple-choice');  await s.recordResult(id, ok);  await s.finish();
 */
import { ProfileNotFoundError, SchemaVersionError, StorageValidationError } from '../core/errors.js';
import { defaultIdbFactory, openCoreDb, openProfileDb, profileDbName } from './db.js';
import { deleteDatabase, readTx, requestToPromise, writeTx } from './idb.js';
import {
  DEFAULT_SETTINGS, MIGRATIONS, SCHEMA_VERSION, assertItemId, migrateRecord, newProgressRecord, normalizeDisplayName,
  validateProgressRecord, validateSettingsPatch,
} from './schema.js';
import { MAX_BOX, applyAnswer, isDue } from './srs.js';

const META_SCHEMA_KEY = 'schema';
const META_ACTIVE_KEY = 'activeProfileId';
const SETTINGS_KEY = 'prefs';
const EXERCISE_TYPE_RE = /^[a-z][a-z0-9-]{0,39}$/;
/** Form einer von `crypto.randomUUID()` erzeugten Profil-ID (schützt u. a. den Datenbanknamen `s4vj-p-<id>`). */
export const PROFILE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Klartext-Codec (Standard bis zur Krypto-Schicht). Alle Methoden dürfen auch Promises liefern.
 * @typedef {object} RecordCodec
 * @property {string} name
 * @property {(itemId: string, ctx: {profileId: string}) => string|Promise<string>} key
 * @property {(value: any, ctx: {profileId: string, store: string}) => any} encode
 * @property {(stored: any, ctx: {profileId: string, store: string}) => any} decode
 */
/** @type {RecordCodec} */
export const plainCodec = Object.freeze({
  name: 'plain',
  key: (itemId) => itemId,
  encode: (value) => value,
  decode: (stored) => stored,
});

function defaultNewId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  throw new Error('crypto.randomUUID ist nicht verfügbar (sicherer Kontext/HTTPS nötig).');
}

/**
 * @param {object} [options]
 * @param {IDBFactory} [options.indexedDB]    Standard: globales `indexedDB`
 * @param {() => number} [options.now]         Uhr (ms), für Tests injizierbar
 * @param {() => string} [options.newId]       ID-Erzeugung (UUID)
 * @param {RecordCodec} [options.codec]
 * @param {number} [options.schemaVersion]     nur für Migrations-Tests überschreiben
 * @param {Record<number, (r: any) => any>} [options.migrations]
 */
export async function openProgressStore(options = {}) {
  const factory = options.indexedDB || defaultIdbFactory();
  const now = options.now || (() => Date.now());
  const newId = options.newId || defaultNewId;
  const codec = options.codec || plainCodec;
  const targetVersion = options.schemaVersion ?? SCHEMA_VERSION;
  const migrations = options.migrations || MIGRATIONS;

  const core = await openCoreDb(factory);
  await initCoreMeta(core, targetVersion, now());

  /** @type {Map<string, Promise<IDBDatabase>>} */
  const profileDbs = new Map();
  /** Schreibvorgänge je Profil serialisieren (kein Lost Update bei schnellen Doppelklicks). */
  /** @type {Map<string, Promise<unknown>>} */
  const queues = new Map();
  const deleted = new Set();
  let closed = false;

  const ensureOpen = () => { if (closed) throw new Error('Fortschrittsspeicher wurde geschlossen.'); };

  // ---------- Registry (s4vj-core) ----------

  async function listProfiles() {
    ensureOpen();
    const all = await readTx(core, 'profiles', (tx) => requestToPromise(tx.objectStore('profiles').getAll()));
    return all.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  }

  /** @param {string} profileId */
  async function getProfile(profileId) {
    ensureOpen();
    if (typeof profileId !== 'string' || !profileId) return null;
    return (await readTx(core, 'profiles', (tx) => requestToPromise(tx.objectStore('profiles').get(profileId)))) || null;
  }

  async function requireProfile(profileId) {
    const profile = await getProfile(profileId);
    if (!profile || deleted.has(profileId)) throw new ProfileNotFoundError(String(profileId));
    return profile;
  }

  /**
   * Legt ein Profil an (eigene Datenbank + Registry-Eintrag). Ist noch kein Profil aktiv,
   * wird das neue Profil aktiv.
   * @param {{displayName: string, color?: string, monogram?: string, profileId?: string, createdAt?: number}} input
   *   `profileId`/`createdAt` nur für den Import (Wiederherstellung auf einem anderen Gerät); sonst erzeugt der Speicher beides.
   */
  async function createProfile(input) {
    ensureOpen();
    const displayName = normalizeDisplayName(input?.displayName);
    const existing = await listProfiles();
    if (existing.some((p) => p.displayName.toLocaleLowerCase('de') === displayName.toLocaleLowerCase('de'))) {
      throw new StorageValidationError(`Ein Profil „${displayName}“ gibt es schon.`);
    }
    if (input.profileId !== undefined && (typeof input.profileId !== 'string' || !PROFILE_ID_RE.test(input.profileId))) {
      throw new StorageValidationError('Ungültige Profil-ID.');
    }
    if (input.createdAt !== undefined && !(Number.isFinite(input.createdAt) && input.createdAt >= 0)) {
      throw new StorageValidationError('Ungültiger Zeitstempel createdAt.');
    }
    const profileId = input.profileId ?? newId();
    if (typeof profileId !== 'string' || !profileId || existing.some((p) => p.profileId === profileId)) {
      throw new Error('Profil-ID konnte nicht eindeutig erzeugt werden.');
    }
    const t = now();
    /** @type {import('./schema.js').Profile} */
    const profile = {
      schemaVersion: targetVersion,
      profileId,
      displayName,
      ...(typeof input.color === 'string' && input.color ? { color: input.color } : {}),
      ...(typeof input.monogram === 'string' && input.monogram ? { monogram: input.monogram.slice(0, 2) } : {}),
      createdAt: input.createdAt ?? t,
      lastUsedAt: null,
      sortOrder: existing.reduce((m, p) => Math.max(m, p.sortOrder), -1) + 1,
    };
    // 1) Profil-DB anlegen und mit Meta versehen, 2) Registry-Eintrag (+ ggf. aktiv setzen).
    deleted.delete(profileId);
    await profileDb(profileId, { creating: true });
    try {
      const active = await getActiveProfileId();
      await writeTx(core, ['profiles', 'meta'], (tx) => {
        tx.objectStore('profiles').add(profile);
        if (!active) tx.objectStore('meta').put({ key: META_ACTIVE_KEY, value: profileId });
      });
    } catch (error) {
      await dropProfileDb(profileId).catch(() => {});
      throw error;
    }
    return profile;
  }

  /** @param {string} profileId @param {string} displayName */
  async function renameProfile(profileId, displayName) {
    ensureOpen();
    const profile = await requireProfile(profileId);
    const name = normalizeDisplayName(displayName);
    const others = (await listProfiles()).filter((p) => p.profileId !== profileId);
    if (others.some((p) => p.displayName.toLocaleLowerCase('de') === name.toLocaleLowerCase('de'))) {
      throw new StorageValidationError(`Ein Profil „${name}“ gibt es schon.`);
    }
    const updated = { ...profile, displayName: name };
    await writeTx(core, 'profiles', (tx) => tx.objectStore('profiles').put(updated));
    return updated;
  }

  /** Aktives Profil wechseln (wird gespeichert und überlebt einen Reload). */
  async function switchProfile(profileId) {
    ensureOpen();
    const profile = await requireProfile(profileId);
    const updated = { ...profile, lastUsedAt: now() };
    await writeTx(core, ['profiles', 'meta'], (tx) => {
      tx.objectStore('profiles').put(updated);
      tx.objectStore('meta').put({ key: META_ACTIVE_KEY, value: profileId });
    });
    return updated;
  }

  async function getActiveProfileId() {
    ensureOpen();
    const entry = await readTx(core, 'meta', (tx) => requestToPromise(tx.objectStore('meta').get(META_ACTIVE_KEY)));
    return entry?.value || null;
  }

  async function getActiveProfile() {
    const id = await getActiveProfileId();
    return id ? getProfile(id) : null;
  }

  /**
   * Löscht Profil-Datenbank (gesamter Lernstand) und Registry-Eintrag.
   * Reihenfolge laut Konzept §3.4: erst deleteDatabase, dann Registry.
   * War es das aktive Profil, ist danach KEIN Profil aktiv (bewusst kein automatischer Wechsel).
   */
  async function deleteProfile(profileId) {
    ensureOpen();
    await requireProfile(profileId);
    await enqueue(profileId, async () => {
      deleted.add(profileId); // ab jetzt keine neuen Zugriffe auf dieses Profil
      try {
        await dropProfileDb(profileId);
      } catch (error) {
        deleted.delete(profileId);
        throw error;
      }
      const active = await getActiveProfileId();
      await writeTx(core, ['profiles', 'meta'], (tx) => {
        tx.objectStore('profiles').delete(profileId);
        if (active === profileId) tx.objectStore('meta').delete(META_ACTIVE_KEY);
      });
    });
  }

  // ---------- Profil-Datenbanken ----------

  async function dropProfileDb(profileId) {
    const pending = profileDbs.get(profileId);
    profileDbs.delete(profileId);
    if (pending) {
      try { (await pending).close(); } catch { /* Öffnen war fehlgeschlagen */ }
    }
    await deleteDatabase(factory, profileDbName(profileId));
  }

  /**
   * Öffnet (gecacht) die DB eines Profils, prüft/legt Meta an und migriert bei Bedarf.
   * @param {string} profileId
   * @param {{creating?: boolean}} [opts]
   */
  function profileDb(profileId, opts = {}) {
    ensureOpen();
    if (deleted.has(profileId)) return Promise.reject(new ProfileNotFoundError(profileId));
    let pending = profileDbs.get(profileId);
    if (!pending) {
      pending = (async () => {
        if (!opts.creating) await requireProfile(profileId);
        const db = await openProfileDb(profileId, factory);
        try {
          await prepareProfileDb(db, profileId);
        } catch (error) {
          db.close();
          throw error;
        }
        return db;
      })();
      profileDbs.set(profileId, pending);
      pending.catch(() => { if (profileDbs.get(profileId) === pending) profileDbs.delete(profileId); });
    }
    return pending;
  }

  async function prepareProfileDb(db, profileId) {
    const meta = await readTx(db, 'meta', (tx) => requestToPromise(tx.objectStore('meta').get(META_SCHEMA_KEY)));
    if (!meta) {
      await writeTx(db, 'meta', (tx) => tx.objectStore('meta').put({
        key: META_SCHEMA_KEY, schemaVersion: targetVersion, profileId, createdAt: now(),
      }));
      return;
    }
    if (meta.profileId !== profileId) {
      throw new Error('Profil-Datenbank gehört nicht zu diesem Profil (profileId-Abweichung).');
    }
    if (meta.schemaVersion > targetVersion) throw new SchemaVersionError(meta.schemaVersion, targetVersion);
    if (meta.schemaVersion < targetVersion) await migrateProfileDb(db, profileId, meta);
  }

  /** Hebt alle Datensätze eines Profils in EINER Transaktion auf die aktuelle schemaVersion. */
  async function migrateProfileDb(db, profileId, meta) {
    const stores = ['progress', 'journal'];
    // Alle Requests synchron absetzen, dann gemeinsam abwarten (Transaktion bleibt aktiv).
    const raw = await readTx(db, stores, async (tx) => {
      const requests = stores.map((name) => {
        const store = tx.objectStore(name);
        return Promise.all([requestToPromise(store.getAllKeys()), requestToPromise(store.getAll())]);
      });
      const results = await Promise.all(requests);
      return Object.fromEntries(stores.map((name, i) => {
        const [keys, values] = results[i];
        return [name, keys.map((key, j) => ({ key, value: values[j] }))];
      }));
    });
    const prepared = {};
    for (const name of stores) {
      prepared[name] = [];
      for (const { key, value } of raw[name]) {
        const ctx = { profileId, store: name };
        const record = migrateRecord(await codec.decode(value, ctx), targetVersion, migrations);
        prepared[name].push({ key, value: await codec.encode(record, ctx) });
      }
    }
    await writeTx(db, [...stores, 'meta'], (tx) => {
      for (const name of stores) for (const { key, value } of prepared[name]) tx.objectStore(name).put(value, key);
      tx.objectStore('meta').put({ ...meta, schemaVersion: targetVersion, migratedAt: now(), migratedFrom: meta.schemaVersion });
    });
  }

  function enqueue(profileId, task) {
    const previous = queues.get(profileId) || Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    queues.set(profileId, run);
    run.finally(() => { if (queues.get(profileId) === run) queues.delete(profileId); }).catch(() => {});
    return run;
  }

  /** Lazy-Absicherung je Datensatz (falls ein Datensatz die DB-Migration verpasst hat). */
  function checkVersion(record) {
    if (!record || typeof record !== 'object') throw new Error('Beschädigter Datensatz im Lernstand.');
    const version = Number.isInteger(record.schemaVersion) ? record.schemaVersion : 0;
    if (version > targetVersion) throw new SchemaVersionError(version, targetVersion);
    return version < targetVersion ? migrateRecord(record, targetVersion, migrations) : record;
  }

  // ---------- Fortschritt je Profil ----------

  /**
   * Handle auf den Lernstand GENAU EINES Profils.
   * @param {string} profileId
   */
  function progress(profileId) {
    ensureOpen();
    if (typeof profileId !== 'string' || !profileId) throw new ProfileNotFoundError(String(profileId));
    const ctx = (store) => ({ profileId, store });

    async function readProgressRaw(itemId) {
      const db = await profileDb(profileId);
      const key = await codec.key(itemId, { profileId });
      const stored = await readTx(db, 'progress', (tx) => requestToPromise(tx.objectStore('progress').get(key)));
      return { db, key, record: stored === undefined ? null : checkVersion(await codec.decode(stored, ctx('progress'))) };
    }

    async function writeProgress(db, key, record) {
      validateProgressRecord(record, MAX_BOX);
      const value = await codec.encode(record, ctx('progress'));
      await writeTx(db, 'progress', (tx) => tx.objectStore('progress').put(value, key));
      return record;
    }

    /** @param {string} itemId @returns {Promise<import('./schema.js').ProgressRecord|null>} */
    async function getProgress(itemId) {
      assertItemId(itemId);
      return (await readProgressRaw(itemId)).record;
    }

    /** @returns {Promise<import('./schema.js').ProgressRecord[]>} */
    async function listProgress() {
      const db = await profileDb(profileId);
      const values = await readTx(db, 'progress', (tx) => requestToPromise(tx.objectStore('progress').getAll()));
      const out = [];
      for (const v of values) out.push(checkVersion(await codec.decode(v, ctx('progress'))));
      return out.sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
    }

    /**
     * Schreibt einen vollständigen Fortschritts-Datensatz (z. B. aus Import/Migration).
     * @param {import('./schema.js').ProgressRecord} record
     */
    function putProgress(record) {
      return enqueue(profileId, async () => {
        const db = await profileDb(profileId);
        const key = await codec.key(assertItemId(record?.itemId), { profileId });
        return writeProgress(db, key, { ...record });
      });
    }

    /**
     * Antwort verbuchen: Zähler, Box, letzte Übung, Fälligkeit. Entspricht `recordResult(itemId, correct)`.
     * @param {string} itemId @param {boolean} correct
     */
    function recordAnswer(itemId, correct) {
      assertItemId(itemId);
      if (typeof correct !== 'boolean') throw new StorageValidationError('correct muss true oder false sein.');
      return enqueue(profileId, async () => {
        const { db, key, record } = await readProgressRaw(itemId);
        const t = now();
        return writeProgress(db, key, applyAnswer(record || newProgressRecord(itemId, t), correct, t));
      });
    }

    /** Löscht den Fortschritt eines Items (z. B. „Karte zurücksetzen“). */
    function resetProgress(itemId) {
      assertItemId(itemId);
      return enqueue(profileId, async () => {
        const db = await profileDb(profileId);
        const key = await codec.key(itemId, { profileId });
        await writeTx(db, 'progress', (tx) => tx.objectStore('progress').delete(key));
      });
    }

    /**
     * Fällige Items. Mit `itemIds` (z. B. alle Karten einer Lektion) zählen nie geübte Items als fällig.
     * @param {{itemIds?: string[], at?: number}} [opts]
     * @returns {Promise<string[]>}
     */
    async function listDueItemIds(opts = {}) {
      const at = opts.at ?? now();
      const records = await listProgress();
      if (!opts.itemIds) return records.filter((r) => isDue(r, at)).sort((a, b) => a.dueAt - b.dueAt).map((r) => r.itemId);
      const byId = new Map(records.map((r) => [r.itemId, r]));
      return opts.itemIds.filter((id) => { const r = byId.get(id); return !r || isDue(r, at); });
    }

    /** Sitzungsstatistik speichern (normalerweise über startSession().finish()). */
    async function saveSession(session) {
      const record = validateSession({ ...session, schemaVersion: targetVersion, type: 'session' });
      return enqueue(profileId, async () => {
        const db = await profileDb(profileId);
        const value = await codec.encode(record, ctx('journal'));
        await writeTx(db, 'journal', (tx) => tx.objectStore('journal').add(value));
        return record;
      });
    }

    // ---------- Einstellungen je Profil (Store `settings`) ----------

    /**
     * Einstellungen dieses Profils; fehlender Datensatz/Felder → Standardwerte (`DEFAULT_SETTINGS`).
     * @returns {Promise<{speechEnabled: boolean}>}
     */
    async function getSettings() {
      const db = await profileDb(profileId);
      const key = await codec.key(SETTINGS_KEY, { profileId });
      const stored = await readTx(db, 'settings', (tx) => requestToPromise(tx.objectStore('settings').get(key)));
      if (stored === undefined) return { ...DEFAULT_SETTINGS };
      const record = checkVersion(await codec.decode(stored, ctx('settings')));
      const out = { ...DEFAULT_SETTINGS };
      for (const field of Object.keys(DEFAULT_SETTINGS)) {
        if (typeof record[field] === typeof DEFAULT_SETTINGS[field]) out[field] = record[field];
      }
      return out;
    }

    /**
     * Ändert einzelne Einstellungen (Rest bleibt). Lesen und Schreiben laufen in der Warteschlange des Profils.
     * @param {Partial<{speechEnabled: boolean}>} patch
     * @returns {Promise<{speechEnabled: boolean}>}
     */
    function saveSettings(patch) {
      const changes = validateSettingsPatch(patch);
      return enqueue(profileId, async () => {
        const merged = { ...(await getSettings()), ...changes };
        const db = await profileDb(profileId);
        const key = await codec.key(SETTINGS_KEY, { profileId });
        const value = await codec.encode({ schemaVersion: targetVersion, type: 'settings', ...merged, updatedAt: now() }, ctx('settings'));
        await writeTx(db, 'settings', (tx) => tx.objectStore('settings').put(value, key));
        return merged;
      });
    }

    /**
     * Ersetzt den gesamten Lernstand dieses Profils (Fortschritt + Sitzungen) ALLES-ODER-NICHTS:
     * Zuerst wird alles geprüft und (ggf. verschlüsselt) vorbereitet, dann in EINER Transaktion
     * geschrieben. Schlägt irgendetwas fehl, bleibt der bisherige Lernstand unverändert.
     * Für Import/Wiederherstellung. Einstellungen/Schlüsselbund werden nicht angefasst.
     * @param {{progress?: import('./schema.js').ProgressRecord[], sessions?: import('./schema.js').SessionRecord[]}} data
     */
    async function replaceAll(data = {}) {
      const progressIn = data.progress ?? [];
      const sessionsIn = data.sessions ?? [];
      if (!Array.isArray(progressIn) || !Array.isArray(sessionsIn)) throw new StorageValidationError('Lernstand hat ein ungültiges Format.');
      return enqueue(profileId, async () => {
        const db = await profileDb(profileId);
        const progressRows = [];
        const keys = new Set();
        for (const input of progressIn) {
          const record = validateProgressRecord({ ...input }, MAX_BOX);
          const key = await codec.key(record.itemId, { profileId });
          if (keys.has(key)) throw new StorageValidationError('Fortschritt doppelt vorhanden (Feld itemId).');
          keys.add(key);
          progressRows.push([key, await codec.encode(record, ctx('progress'))]);
        }
        const sessionRows = [];
        const eids = new Set();
        for (const input of sessionsIn) {
          const record = validateSession({ ...input, schemaVersion: targetVersion, type: 'session' });
          if (eids.has(record.eid)) throw new StorageValidationError('Sitzung doppelt vorhanden (Feld eid).');
          eids.add(record.eid);
          sessionRows.push(await codec.encode(record, ctx('journal')));
        }
        // Bisherige Sitzungen im journal finden (andere Journal-Einträge bleiben unangetastet).
        const { keys: journalKeys, values: journalValues } = await readTx(db, 'journal', async (tx) => {
          const journalStore = tx.objectStore('journal');
          const [k, v] = await Promise.all([requestToPromise(journalStore.getAllKeys()), requestToPromise(journalStore.getAll())]);
          return { keys: k, values: v };
        });
        const oldSessionKeys = [];
        for (let i = 0; i < journalValues.length; i += 1) {
          const decoded = await codec.decode(journalValues[i], ctx('journal'));
          if (decoded?.type === 'session') oldSessionKeys.push(journalKeys[i]);
        }
        await writeTx(db, ['progress', 'journal'], (tx) => {
          const progressStore = tx.objectStore('progress');
          progressStore.clear();
          for (const [key, value] of progressRows) progressStore.put(value, key);
          const journal = tx.objectStore('journal');
          for (const key of oldSessionKeys) journal.delete(key);
          for (const value of sessionRows) journal.add(value);
        });
        return { progress: progressRows.length, sessions: sessionRows.length };
      });
    }

    /** @param {{limit?: number}} [opts] neueste zuerst */
    async function listSessions(opts = {}) {
      const db = await profileDb(profileId);
      const values = await readTx(db, 'journal', (tx) => requestToPromise(tx.objectStore('journal').getAll()));
      const out = [];
      for (const v of values) {
        const rec = checkVersion(await codec.decode(v, ctx('journal')));
        if (rec?.type === 'session') out.push(rec);
      }
      out.sort((a, b) => b.endedAt - a.endedAt);
      return Number.isInteger(opts.limit) ? out.slice(0, opts.limit) : out;
    }

    /**
     * Startet eine Übungssitzung. `recordResult` verbucht sofort im Profil (überlebt Reload),
     * die Sitzungsstatistik wird bei `finish()` gespeichert (nur wenn mindestens eine Antwort).
     * @param {string} exerciseType z. B. 'multiple-choice' | 'flashcards'
     */
    function startSession(exerciseType) {
      if (typeof exerciseType !== 'string' || !EXERCISE_TYPE_RE.test(exerciseType)) {
        throw new StorageValidationError('Ungültiger Übungstyp.');
      }
      const state = { eid: newId(), exerciseType, startedAt: now(), answered: 0, correct: 0, wrong: 0, itemIds: [] };
      let finished = false;
      return {
        get stats() { return { ...state, itemIds: [...state.itemIds] }; },
        async recordResult(itemId, correct) {
          if (finished) throw new Error('Sitzung ist bereits beendet.');
          const record = await recordAnswer(itemId, correct);
          state.answered += 1;
          if (correct) state.correct += 1; else state.wrong += 1;
          if (!state.itemIds.includes(itemId)) state.itemIds.push(itemId);
          return record;
        },
        async finish() {
          if (finished) throw new Error('Sitzung ist bereits beendet.');
          finished = true;
          if (state.answered === 0) return null;
          return saveSession({ ...state, itemIds: [...state.itemIds], endedAt: now() });
        },
      };
    }

    /** Kennzahlen für die Fortschrittsanzeige. */
    async function getSummary(opts = {}) {
      const at = opts.at ?? now();
      const [records, sessions] = await Promise.all([listProgress(), listSessions()]);
      const boxes = Object.fromEntries(Array.from({ length: MAX_BOX }, (_, i) => [i + 1, 0]));
      let correctTotal = 0; let wrongTotal = 0; let due = 0; let lastPracticedAt = null;
      for (const r of records) {
        correctTotal += r.correctCount; wrongTotal += r.wrongCount;
        boxes[r.box] += 1;
        if (isDue(r, at)) due += 1;
        if (r.lastPracticedAt !== null && (lastPracticedAt === null || r.lastPracticedAt > lastPracticedAt)) lastPracticedAt = r.lastPracticedAt;
      }
      const answered = correctTotal + wrongTotal;
      return {
        profileId,
        itemsPracticed: records.length,
        correctTotal,
        wrongTotal,
        accuracy: answered ? correctTotal / answered : null,
        dueCount: due,
        boxes,
        sessionsCount: sessions.length,
        lastPracticedAt,
      };
    }

    return Object.freeze({
      profileId,
      getProgress, listProgress, putProgress, recordAnswer, resetProgress, listDueItemIds,
      startSession, saveSession, listSessions, replaceAll, getSummary,
      getSettings, saveSettings,
    });
  }

  /** Handle für das gerade aktive Profil (wirft, wenn keins aktiv ist). */
  async function active() {
    const id = await getActiveProfileId();
    if (!id) throw new ProfileNotFoundError('(kein aktives Profil)');
    await requireProfile(id);
    return progress(id);
  }

  async function close() {
    if (closed) return;
    await Promise.allSettled([...queues.values()]);
    closed = true;
    for (const pending of profileDbs.values()) {
      try { (await pending).close(); } catch { /* ignorieren */ }
    }
    profileDbs.clear();
    core.close();
  }

  return Object.freeze({
    codecName: codec.name,
    listProfiles, getProfile, createProfile, renameProfile, switchProfile,
    getActiveProfileId, getActiveProfile, deleteProfile,
    progress, active, close,
  });
}

async function initCoreMeta(core, targetVersion, t) {
  const meta = await readTx(core, 'meta', (tx) => requestToPromise(tx.objectStore('meta').get(META_SCHEMA_KEY)));
  if (!meta) {
    await writeTx(core, 'meta', (tx) => tx.objectStore('meta').put({ key: META_SCHEMA_KEY, schemaVersion: targetVersion, createdAt: t }));
  } else if (meta.schemaVersion > targetVersion) {
    core.close();
    throw new SchemaVersionError(meta.schemaVersion, targetVersion);
  } else if (meta.schemaVersion < targetVersion) {
    // Registry-Einträge haben (noch) keine inhaltlichen Migrationen → nur Version anheben.
    await writeTx(core, 'meta', (tx) => tx.objectStore('meta').put({ ...meta, schemaVersion: targetVersion, migratedAt: t }));
  }
}

const isCount = (v) => Number.isInteger(v) && v >= 0;

export function validateSession(s) {
  const fail = (f) => { throw new StorageValidationError(`Ungültige Sitzung: Feld ${f}.`); };
  if (typeof s.eid !== 'string' || !s.eid) fail('eid');
  if (typeof s.exerciseType !== 'string' || !EXERCISE_TYPE_RE.test(s.exerciseType)) fail('exerciseType');
  if (!Number.isFinite(s.startedAt) || !Number.isFinite(s.endedAt) || s.endedAt < s.startedAt) fail('startedAt/endedAt');
  for (const f of ['answered', 'correct', 'wrong']) if (!isCount(s[f])) fail(f);
  if (s.correct + s.wrong !== s.answered) fail('answered');
  if (!Array.isArray(s.itemIds)) fail('itemIds');
  s.itemIds.forEach(assertItemId);
  return {
    schemaVersion: s.schemaVersion, type: 'session', eid: s.eid, exerciseType: s.exerciseType,
    startedAt: s.startedAt, endedAt: s.endedAt, answered: s.answered, correct: s.correct, wrong: s.wrong,
    itemIds: [...s.itemIds],
  };
}
