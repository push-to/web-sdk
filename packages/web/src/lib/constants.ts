// Build-time + protocol constants for the page SDK.
//
// CORE_URL is inlined by tsup from PUSHTO_CORE_URL at build (see tsup.config.ts).
// The drop-in service worker cannot import this module at runtime — it inlines
// its own copy of CORE_URL and re-declares the storage names in sw-storage.ts
// (W2-4). Keep the names here and there in sync.

/** The customer-api proxy base URL, baked in at build time. */
export const CORE_URL = process.env.PUSHTO_CORE_URL as string;

/**
 * Version of the page↔SW postMessage protocol. Embedded in every PUSHTO_INIT
 * message; the SW warns (non-fatally) on mismatch. Additive changes stay at v1;
 * a breaking message-shape change bumps this. (PLAN §2.3 / RW4.)
 */
export const PROTOCOL_VERSION = 1;

/** Default path the drop-in service worker is served from (origin root). */
export const DEFAULT_SW_PATH = '/pushto-sw.js';

/**
 * Shared IndexedDB store used by both the page (device `anonymousId`) and the
 * SW (`apiKey`). Same origin DB + object store, distinct keys. The SW re-states
 * these literals in sw-storage.ts (W2-4) since it can't import this module.
 */
export const SW_DB = {
  name: 'pushto',
  store: 'kv',
  version: 1,
} as const;

/** IndexedDB keys within `SW_DB.store`. */
export const STORAGE_KEY_API_KEY = 'apiKey';
export const STORAGE_KEY_PROTOCOL_VERSION = 'protocolVersion';
export const STORAGE_KEY_ANONYMOUS_ID = 'anonymousId';
