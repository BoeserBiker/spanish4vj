/**
 * Gemeinsame Fehlertypen. Platzhalter-Module werfen NotImplementedError,
 * damit fehlende Implementierungen sofort auffallen statt still Falsches zu tun.
 */
export class NotImplementedError extends Error {
  /** @param {string} what */
  constructor(what) {
    super(`Noch nicht implementiert: ${what}`);
    this.name = 'NotImplementedError';
  }
}

/** Profil existiert nicht (mehr), z. B. nach dem Löschen. */
export class ProfileNotFoundError extends Error {
  /** @param {string} profileId */
  constructor(profileId) {
    super(`Profil nicht gefunden: ${profileId}`);
    this.name = 'ProfileNotFoundError';
    this.profileId = profileId;
  }
}

/** Eingabe für den Speicher ist ungültig (Name, Item-ID, Datensatz). */
export class StorageValidationError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'StorageValidationError';
  }
}

/**
 * Gespeicherte Daten stammen von einer NEUEREN App-Version (schemaVersion > App).
 * Es wird dann nichts geschrieben (Konzept §3.5, Regel 4: Vorwärtskompatibilität).
 */
export class SchemaVersionError extends Error {
  /** @param {number} found @param {number} supported */
  constructor(found, supported) {
    super(`Gespeicherter Lernstand hat schemaVersion ${found}, diese App unterstützt höchstens ${supported}. Bitte App aktualisieren.`);
    this.name = 'SchemaVersionError';
    this.found = found;
    this.supported = supported;
  }
}

/**
 * Export/Import des Lernstands ist fehlgeschlagen oder die Datei wurde abgelehnt.
 * `message` ist eine verständliche deutsche Meldung für die Anzeige; `code` ist maschinenlesbar.
 * Codes: zu-gross, leer, kein-json, falsches-format, version-ungueltig, version-neuer, pruefsumme,
 *        schema, konflikt, mehrdeutig, fehlgeschlagen, nicht-verfuegbar.
 */
export class TransferError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'TransferError';
    this.code = code;
  }
}
