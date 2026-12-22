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
 * Inhaltspaket/Container nicht lesbar (Freischaltung, Download, `unlock.readContainer`).
 * `message` ist eine deutsche Meldung für die Anzeige und enthält NIE Inhalte, Passphrasen oder Schlüssel.
 * Codes (maschinenlesbar, Konzept §4.4/§4.5, DM F1–F20):
 *   nicht-freigeschaltet  kein aktives Paket oder kein gültiger Grant
 *   fehlt                 Container/Paket lokal oder auf dem Server nicht vorhanden
 *   format                Header/Manifest/Payload verletzt das Format (Magic, Version, Typ, Längen, Schema)
 *   kdf-grenzen           KDF-Parameter außerhalb der erlaubten Grenzen (vor der Ableitung geprüft)
 *   passphrase-falsch     Freischalt-Passphrase passt nicht zum Keyblock
 *   schluessel-falsch     Container passt nicht zum Inhaltsschlüssel des aktiven Pakets
 *   beschaedigt           Größe/SHA-256/GCM-Tag stimmt nicht (Übertragungs- oder Speicherfehler, Manipulation)
 *   veraltet              Container/Paket stammt aus einer älteren Paketversion (Mix/Rollback)
 *   inkonsistent          Manifest ≠ authentifizierte Liste im Keyblock
 *   app-zu-alt            Paket braucht eine neuere App (minAppSchema/contentSchemaVersion)
 *   offline               kein Netz (nur Download/Update-Prüfung)
 *   speicher              IndexedDB nicht verfügbar oder Schreibfehler
 */
export class ContentError extends Error {
  /** @param {string} code @param {string} message @param {{cause?: unknown}} [options] */
  constructor(code, message, options) {
    super(message, options);
    this.name = 'ContentError';
    this.code = code;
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
