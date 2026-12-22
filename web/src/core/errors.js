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
