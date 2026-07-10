// Page-side IndexedDB persistence.
//
// Currently holds only the device `anonymousId` (a random UUID — not PII). Uses
// the same origin DB + object store the SW uses for the apiKey (SW_DB), keyed
// separately. The SW cannot import this module (it's a standalone bundle) and
// re-states these literals in sw-storage.ts (W2-4); keep them in sync.

import { SW_DB, STORAGE_KEY_ANONYMOUS_ID } from './constants';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SW_DB.name, SW_DB.version);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SW_DB.store)) {
        db.createObjectStore(SW_DB.store);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const request = db.transaction(SW_DB.store, 'readonly').objectStore(SW_DB.store).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SW_DB.store, 'readwrite');
      tx.objectStore(SW_DB.store).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/**
 * Return the persisted device `anonymousId`, generating and storing one on first
 * call. Stable across sessions — this is the device identity core resolves to
 * when no user id/email is supplied (Contract §2.1).
 */
export async function getOrCreateAnonymousId(): Promise<string> {
  const existing = await idbGet<string>(STORAGE_KEY_ANONYMOUS_ID);
  if (existing) {
    return existing;
  }
  const anonymousId = crypto.randomUUID();
  await idbSet(STORAGE_KEY_ANONYMOUS_ID, anonymousId);
  return anonymousId;
}
