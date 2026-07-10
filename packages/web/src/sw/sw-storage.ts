// Standalone IndexedDB wrapper for the drop-in service worker bundle.
//
// Stores ONLY the apiKey (a publishable key) + the protocolVersion seen — NO
// PII (no email, userId, name, or subscription object). Persisting the apiKey
// here (not in memory) is what lets a cold SW, woken by a push after the tab
// closed, still call /notifications/track (PLAN §2.2 / RW2).
//
// The SW is a self-contained artifact and cannot import the page's constants at
// runtime, so the DB literals are re-stated here. Keep them in sync with
// constants.ts `SW_DB` / storage-key names.

const DB_NAME = 'pushto';
const DB_VERSION = 1;
const STORE = 'kv';
const KEY_API_KEY = 'apiKey';
const KEY_PROTOCOL_VERSION = 'protocolVersion';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbGet<T>(key: string): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
        request.onsuccess = () => {
          resolve(request.result as T | undefined);
          db.close();
        };
        request.onerror = () => {
          reject(request.error);
          db.close();
        };
      }),
  );
}

function idbSet(key: string, value: unknown): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(value, key);
        tx.oncomplete = () => {
          resolve();
          db.close();
        };
        tx.onerror = () => {
          reject(tx.error);
          db.close();
        };
        tx.onabort = () => {
          reject(tx.error);
          db.close();
        };
      }),
  );
}

/** Persist the apiKey + the page SDK's protocol version (from PUSHTO_INIT). */
export async function setApiKey(apiKey: string, protocolVersion: number): Promise<void> {
  await idbSet(KEY_API_KEY, apiKey);
  await idbSet(KEY_PROTOCOL_VERSION, protocolVersion);
}

/** Read the persisted apiKey (undefined if the page never sent PUSHTO_INIT). */
export function getApiKey(): Promise<string | undefined> {
  return idbGet<string>(KEY_API_KEY);
}
