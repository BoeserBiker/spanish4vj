/** Build-/Laufzeitkonfiguration. Enthält KEINE Geheimnisse. */

/* global __APP_BUILD_ID__ */
export const APP_BUILD_ID = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';

/** Unterstützte contentSchemaVersion [min, max] (Konzept §3.5, Regel 5). */
export const SUPPORTED_CONTENT_SCHEMA = Object.freeze([1, 1]);

/**
 * D-06 (offen): Re-Freischaltung auch bei reinem App-Update.
 * Empfehlung im Konzept: ja, als Build-Schalter.
 */
export const REQUIRE_UNLOCK_ON_APP_UPDATE = true;

/** Ablage der verschlüsselten Pakete relativ zur App-Basis (Konzept §4.1). */
export const DATA_PATH = 'data/';
