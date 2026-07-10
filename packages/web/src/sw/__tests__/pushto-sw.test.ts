/**
 * Drop-in service worker unit tests — W2-4 (PLAN §6.1 SW coverage).
 *
 * Run: PUSHTO_CORE_URL=https://core.test bun test
 *
 * Imports the real SW handlers and invokes them against mocked self / fetch /
 * indexedDB. self === globalThis in bun, so SW globals (skipWaiting,
 * registration, clients) are defined on globalThis and read by the handlers.
 */

import { beforeEach, afterEach, describe, expect, test } from 'bun:test';
import {
  handleInstall,
  handleActivate,
  handleMessage,
  handlePush,
  handleNotificationClick,
  handleNotificationClose,
} from '../pushto-sw';
import { getApiKey, setApiKey } from '../sw-storage';

const TRACK_URL = 'https://core.test/notifications/track';

let fetchCalls: { url: string; init: any }[];
let jsonReads: number;
let skipWaitingCalls: number;
let claimCalls: number;
let openWindowCalls: string[];
let showNotificationCalls: { title: string; options: any }[];
let warnings: string[];
let originalDescriptors: Record<string, PropertyDescriptor | undefined>;
const GLOBAL_KEYS = [
  'skipWaiting',
  'registration',
  'clients',
  'fetch',
  'indexedDB',
  'console',
] as const;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function installIndexedDBMock() {
  const stores = new Map<string, Map<any, any>>();
  setGlobal('indexedDB', {
    open(_name: string, _version?: number) {
      const request: any = { onupgradeneeded: null, onsuccess: null, onerror: null, result: null };
      queueMicrotask(() => {
        const db: any = {
          objectStoreNames: { contains: (s: string) => stores.has(s) },
          createObjectStore: (s: string) => {
            stores.set(s, new Map());
            return {};
          },
          transaction: (s: string) => {
            const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null };
            tx.objectStore = () => ({
              get: (key: any) => {
                const r: any = { onsuccess: null, onerror: null, result: undefined };
                queueMicrotask(() => {
                  r.result = stores.get(s)?.get(key);
                  r.onsuccess?.();
                });
                return r;
              },
              put: (value: any, key: any) => {
                stores.get(s)?.set(key, value);
                queueMicrotask(() => tx.oncomplete?.());
                return {};
              },
            });
            return tx;
          },
          close: () => {},
        };
        request.result = db;
        if (!stores.has('kv')) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  });
}

interface FetchOptions {
  status?: number;
  reject?: boolean;
}

function installFetch(opts: FetchOptions = {}) {
  setGlobal('fetch', async (url: string, init: any) => {
    fetchCalls.push({ url, init });
    if (opts.reject) throw new Error('network down');
    const status = opts.status ?? 200;
    return {
      ok: status < 400,
      status,
      // Reading the body is a bug — flag it if any handler does.
      json: async () => {
        jsonReads += 1;
        return {};
      },
      text: async () => {
        jsonReads += 1;
        return '';
      },
    } as unknown as Response;
  });
}

function installMocks() {
  fetchCalls = [];
  jsonReads = 0;
  skipWaitingCalls = 0;
  claimCalls = 0;
  openWindowCalls = [];
  showNotificationCalls = [];
  warnings = [];

  setGlobal('skipWaiting', () => {
    skipWaitingCalls += 1;
  });
  setGlobal('registration', {
    showNotification: async (title: string, options: any) => {
      showNotificationCalls.push({ title, options });
    },
  });
  setGlobal('clients', {
    claim: async () => {
      claimCalls += 1;
    },
    openWindow: async (url: string) => {
      openWindowCalls.push(url);
      return null;
    },
  });
  setGlobal('console', { warn: (m: string) => warnings.push(m), log: () => {}, error: () => {} });
  installIndexedDBMock();
  installFetch();
}

// Capture a fresh event whose waitUntil-ed promises can be awaited.
function makeEvent<T extends object>(extra: T) {
  const waited: Promise<unknown>[] = [];
  return {
    ...extra,
    waitUntil(p: Promise<unknown>) {
      waited.push(p);
    },
    _settle: () => Promise.all(waited),
  };
}

beforeEach(() => {
  originalDescriptors = {};
  for (const k of GLOBAL_KEYS) {
    originalDescriptors[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }
  installMocks();
});

afterEach(() => {
  for (const k of GLOBAL_KEYS) {
    const desc = originalDescriptors[k];
    if (desc) Object.defineProperty(globalThis, k, desc);
    else delete (globalThis as any)[k];
  }
});

// ---- lifecycle ------------------------------------------------------------

describe('install / activate', () => {
  test('install → skipWaiting()', () => {
    handleInstall();
    expect(skipWaitingCalls).toBe(1);
  });

  test('activate → waitUntil(clients.claim())', async () => {
    const event = makeEvent({});
    handleActivate(event as any);
    await event._settle();
    expect(claimCalls).toBe(1);
  });
});

// ---- PUSHTO_INIT message --------------------------------------------------

describe('message (PUSHTO_INIT)', () => {
  test('persists the apiKey to IndexedDB', async () => {
    const event = makeEvent({ data: { type: 'PUSHTO_INIT', protocolVersion: 1, apiKey: 'pk_1' } });
    handleMessage(event as any);
    await event._settle();
    expect(await getApiKey()).toBe('pk_1');
  });

  test('protocol mismatch → warns but still stores', async () => {
    const event = makeEvent({ data: { type: 'PUSHTO_INIT', protocolVersion: 99, apiKey: 'pk_2' } });
    handleMessage(event as any);
    await event._settle();
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain('protocol mismatch');
    expect(await getApiKey()).toBe('pk_2');
  });

  test('ignores non-PUSHTO_INIT and malformed messages', async () => {
    handleMessage(makeEvent({ data: { type: 'OTHER', apiKey: 'x' } }) as any);
    handleMessage(makeEvent({ data: { type: 'PUSHTO_INIT' } }) as any);
    handleMessage(makeEvent({ data: null }) as any);
    // Nothing stored.
    expect(await getApiKey()).toBeUndefined();
  });
});

// ---- push -----------------------------------------------------------------

describe('push', () => {
  const payload = {
    title: 'Hello',
    options: {
      body: 'World',
      icon: 'https://cdn.example/icon.png',
      data: { correlationId: 'pt:b:42:5678', link: 'https://example.com/deep' },
    },
  };

  function pushEvent(p: unknown) {
    return makeEvent({ data: { json: () => p } });
  }

  test('renders the notification, passing data.correlationId through untouched', async () => {
    await setApiKey('pk_1', 1);
    const event = pushEvent(payload);
    handlePush(event as any);
    await event._settle();

    expect(showNotificationCalls.length).toBe(1);
    const call = showNotificationCalls[0];
    expect(call.title).toBe('Hello');
    expect(call.options.body).toBe('World');
    expect(call.options.icon).toBe('https://cdn.example/icon.png');
    // The opaque token is passed through in data, byte-for-byte.
    expect(call.options.data.correlationId).toBe('pt:b:42:5678');
    expect(call.options.data.link).toBe('https://example.com/deep');
  });

  test('fires a best-effort "delivered" track with the verbatim token', async () => {
    await setApiKey('pk_1', 1);
    const event = pushEvent(payload);
    handlePush(event as any);
    await event._settle();

    const trackCall = fetchCalls.find((c) => c.url === TRACK_URL);
    expect(trackCall).toBeTruthy();
    expect(JSON.parse(trackCall!.init.body)).toEqual({
      correlationId: 'pt:b:42:5678',
      status: 'delivered',
    });
  });

  test('no data → returns without throwing', () => {
    expect(() => handlePush(makeEvent({ data: null }) as any)).not.toThrow();
  });
});

// ---- notificationclick / notificationclose --------------------------------

describe('notificationclick', () => {
  function clickEvent(data: unknown) {
    const closed = { count: 0 };
    const event = makeEvent({
      notification: {
        data,
        close: () => {
          closed.count += 1;
        },
      },
    });
    return { event, closed };
  }

  test('closes, opens the link, and tracks "clicked" with the verbatim token; single fetch, body never read', async () => {
    await setApiKey('pk_1', 1);
    const { event, closed } = clickEvent({ correlationId: 'pt:b:42:5678', link: 'https://example.com/deep' });
    handleNotificationClick(event as any);
    await event._settle();

    expect(closed.count).toBe(1);
    expect(openWindowCalls).toEqual(['https://example.com/deep']);

    const trackCalls = fetchCalls.filter((c) => c.url === TRACK_URL);
    expect(trackCalls.length).toBe(1); // no retry
    expect(trackCalls[0].init.keepalive).toBe(true);
    expect(trackCalls[0].init.headers.Authorization).toBe('Bearer pk_1');
    expect(JSON.parse(trackCalls[0].init.body)).toEqual({
      correlationId: 'pt:b:42:5678',
      status: 'clicked',
    });
    expect(jsonReads).toBe(0); // response body never read
  });

  test('opacity: a pt:b token is echoed byte-for-byte (never parsed)', async () => {
    await setApiKey('pk_1', 1);
    const token = 'pt:b:42:5678';
    const { event } = clickEvent({ correlationId: token });
    handleNotificationClick(event as any);
    await event._settle();
    const body = JSON.parse(fetchCalls.find((c) => c.url === TRACK_URL)!.init.body);
    expect(body.correlationId).toBe(token);
  });
});

describe('notificationclose', () => {
  test('tracks "closed" with the verbatim token', async () => {
    await setApiKey('pk_1', 1);
    const event = makeEvent({ notification: { data: { correlationId: 'pt:n:1:2' } } });
    handleNotificationClose(event as any);
    await event._settle();
    const body = JSON.parse(fetchCalls.find((c) => c.url === TRACK_URL)!.init.body);
    expect(body).toEqual({ correlationId: 'pt:n:1:2', status: 'closed' });
  });
});

// ---- best-effort track ----------------------------------------------------

describe('best-effort track', () => {
  test('404 → no throw, single fetch, no retry, body not read', async () => {
    await setApiKey('pk_1', 1);
    installFetch({ status: 404 });
    const event = makeEvent({ notification: { data: { correlationId: 'pt:b:1:2' }, close: () => {} } });
    expect(() => handleNotificationClick(event as any)).not.toThrow();
    await event._settle();
    expect(fetchCalls.filter((c) => c.url === TRACK_URL).length).toBe(1);
    expect(jsonReads).toBe(0);
  });

  test('fetch rejects → swallowed, no throw', async () => {
    await setApiKey('pk_1', 1);
    installFetch({ reject: true });
    const event = makeEvent({ notification: { data: { correlationId: 'pt:b:1:2' }, close: () => {} } });
    handleNotificationClick(event as any);
    await expect(event._settle()).resolves.toBeDefined();
  });

  test('no apiKey stored → no track fetch at all', async () => {
    const event = makeEvent({ notification: { data: { correlationId: 'pt:b:1:2' }, close: () => {} } });
    handleNotificationClick(event as any);
    await event._settle();
    expect(fetchCalls.filter((c) => c.url === TRACK_URL).length).toBe(0);
  });

  test('missing/empty correlationId → no track fetch', async () => {
    await setApiKey('pk_1', 1);
    const event = makeEvent({ notification: { data: {}, close: () => {} } });
    handleNotificationClick(event as any);
    await event._settle();
    expect(fetchCalls.filter((c) => c.url === TRACK_URL).length).toBe(0);
  });
});
