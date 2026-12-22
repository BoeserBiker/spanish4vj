/** Build-/Laufzeitkonfiguration. Enthält KEINE Geheimnisse. */

/* global __APP_BUILD_ID__ */
export const APP_BUILD_ID = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';

/** Unterstützte contentSchemaVersion [min, max] (Konzept §3.5, Regel 5). */
export const SUPPORTED_CONTENT_SCHEMA = Object.freeze([1, 1]);

/**
 * Version der Inhalts-Datenzugriffsschicht dieser App. Pakete mit `minAppSchema` > diesem Wert
 * bleiben `downloaded`, das alte Paket bleibt aktiv (Konzept §3.5, Regel 5).
 */
export const APP_CONTENT_SCHEMA = 1;

/**
 * D-06: Re-Freischaltung auch bei reinem App-Update? Entschieden von Jörg am 2026-12-22 (Option 8b):
 * NEIN – die Freischaltung bleibt nach einem App-Update bestehen (bekanntes, dokumentiertes Risiko).
 * Bei `true` wird der Grant an `appBuildId` gebunden und nach jedem Deploy erneut die Passphrase verlangt.
 */
export const REQUIRE_UNLOCK_ON_APP_UPDATE = false;

/** Ablage der verschlüsselten Pakete relativ zur App-Basis (Konzept §4.1). */
export const DATA_PATH = 'data/';
