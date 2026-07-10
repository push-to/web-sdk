/**
 * subscribe() + identify() unit tests — W2-3 (PLAN §3 / §4 / §6.1 page coverage).
 *
 * Run: PUSHTO_CORE_URL=https://core.test bun test
 *
 * Tests the subscribe.ts orchestration directly (resolveUser, postSubscription)
 * and the full PushTo.subscribe/identify flow against mocked browser globals —
 * including a hand-rolled in-memory IndexedDB so the real storage.ts runs.
 */

import { beforeEach, afterEach, describe, expect, test } from 'bun:test';
import { PushTo } from '../pushto';
import { resolveUser, postSubscription } from '../subscribe';
import {
  InvalidApiKeyError,
  NotInitializedError,
  PermissionDeniedError,
  PushToError,
  ValidationError,
} from '../errors';

const ORIGIN = 'https://example.com';

let fetchCalls: { url: string; init: any }[];
let postMessages: any[];
let pushSubscribeCalls: PushSubscriptionOptionsInit[];
let originalDescriptors: Record<string, PropertyDescriptor | undefined>;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function makeSubscription(): PushSubscription {
  return {
    endpoint: 'https://push.example/ep-1',
    toJSON: () => ({
      endpoint: 'https://push.example/ep-1',
      keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
    }),
  } as unknown as PushSubscription;
}

function makeRegistration(scope = `${ORIGIN}/`): ServiceWorkerRegistration {
  return {
    scope,
    active: { postMessage: (msg: any) => postMessages.push(msg) },
    pushManager: {
      subscribe: async (opts: PushSubscriptionOptionsInit) => {
        pushSubscribeCalls.push(opts);
        return makeSubscription();
      },
    },
  } as unknown as ServiceWorkerRegistration;
}

/** Minimal in-memory IndexedDB matching storage.ts's open/get/put usage. */
function installIndexedDBMock() {
  const stores = new Map<string, Map<any, any>>();
  const mock = {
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
  };
  setGlobal('indexedDB', mock);
}

interface EnvOptions {
  permission?: NotificationPermission;
  /** Route /subscriptions responses (default 200). */
  subscriptionStatus?: number;
  /** Route /vapid-keys responses (default 200 with a valid key). */
  vapidStatus?: number;
}

function installEnv(opts: EnvOptions = {}) {
  fetchCalls = [];
  postMessages = [];
  pushSubscribeCalls = [];

  setGlobal('navigator', {
    language: 'en-US',
    serviceWorker: {
      register: async () => makeRegistration(),
    },
  });
  setGlobal('window', { PushManager: class {}, Notification: class {} });
  setGlobal('Notification', {
    requestPermission: async () => opts.permission ?? 'granted',
  });
  setGlobal('location', { href: `${ORIGIN}/app`, origin: ORIGIN });
  installIndexedDBMock();

  setGlobal('fetch', async (url: string, init: any) => {
    fetchCalls.push({ url, init });
    if (url.endsWith('/vapid-keys')) {
      const status = opts.vapidStatus ?? 200;
      return {
        ok: status < 400,
        status,
        json: async () => ({ publicVapidKey: 'SGVsbG8' }),
        text: async () => '',
      } as unknown as Response;
    }
    // /subscriptions
    const status = opts.subscriptionStatus ?? 200;
    return {
      ok: status < 400,
      status,
      json: async () => ({}),
      text: async () => '',
    } as unknown as Response;
  });
}

beforeEach(() => {
  originalDescriptors = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    Notification: Object.getOwnPropertyDescriptor(globalThis, 'Notification'),
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
    indexedDB: Object.getOwnPropertyDescriptor(globalThis, 'indexedDB'),
  };
  installEnv();
});

afterEach(() => {
  for (const [name, desc] of Object.entries(originalDescriptors)) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as any)[name];
  }
});

const bodyOf = (call: { init: any }) => JSON.parse(call.init.body);
const subscriptionCalls = () => fetchCalls.filter((c) => c.url.endsWith('/subscriptions'));

// ---- resolveUser ----------------------------------------------------------

describe('resolveUser()', () => {
  test('drops undefined fields', () => {
    expect(resolveUser({ userId: 'u1' })).toEqual({ id: 'u1' });
    expect(resolveUser({ email: 'a@b.co' })).toEqual({ email: 'a@b.co' });
    expect(resolveUser({ userId: 'u1', email: 'a@b.co', name: 'Ada' })).toEqual({
      id: 'u1',
      email: 'a@b.co',
      name: 'Ada',
    });
  });

  test('returns undefined for the fully-anonymous case', () => {
    expect(resolveUser({})).toBeUndefined();
  });
});

// ---- postSubscription (direct) --------------------------------------------

describe('postSubscription()', () => {
  const params = {
    apiKey: 'pk_test',
    subscription: { endpoint: 'https://push.example/ep', keys: { p256dh: 'p', auth: 'a' } },
    anonymousId: 'anon-1',
    browserLanguage: 'en-US',
    contextUrl: ORIGIN,
  };

  test('always sends channel:"website", Bearer auth, and the full body', async () => {
    await postSubscription({ ...params, user: { id: 'u1' } });
    const call = subscriptionCalls()[0];
    expect(call.url).toBe('https://core.test/subscriptions');
    expect(call.init.method).toBe('POST');
    expect(call.init.headers.Authorization).toBe('Bearer pk_test');
    const body = bodyOf(call);
    expect(body.channel).toBe('website');
    expect(body.anonymousId).toBe('anon-1');
    expect(body.browserLanguage).toBe('en-US');
    expect(body.context).toEqual({ url: ORIGIN });
    expect(body.user).toEqual({ id: 'u1' });
  });

  test('omits user entirely on the anonymous path', async () => {
    await postSubscription(params);
    expect(bodyOf(subscriptionCalls()[0]).user).toBeUndefined();
  });

  test('401 → InvalidApiKeyError', async () => {
    installEnv({ subscriptionStatus: 401 });
    await expect(postSubscription(params)).rejects.toBeInstanceOf(InvalidApiKeyError);
  });

  test('422 → ValidationError', async () => {
    installEnv({ subscriptionStatus: 422 });
    await expect(postSubscription(params)).rejects.toBeInstanceOf(ValidationError);
  });

  test('504 → single retry with backoff, then succeeds', async () => {
    installEnv();
    let calls = 0;
    setGlobal('fetch', async (url: string, init: any) => {
      fetchCalls.push({ url, init });
      calls += 1;
      const status = calls === 1 ? 504 : 200;
      return { ok: status < 400, status, json: async () => ({}), text: async () => '' } as unknown as Response;
    });
    await postSubscription(params, { sleep: async () => {} });
    expect(subscriptionCalls().length).toBe(2); // original + one retry
  });

  test('504 that persists → PushToError after the single retry', async () => {
    installEnv({ subscriptionStatus: 504 });
    const err = await postSubscription(params, { sleep: async () => {} }).catch((e) => e);
    expect(err).toBeInstanceOf(PushToError);
    expect(err.status).toBe(504);
    expect(subscriptionCalls().length).toBe(2);
  });

  test('network failure → PushToError with cause', async () => {
    const boom = new Error('offline');
    installEnv();
    setGlobal('fetch', async () => {
      throw boom;
    });
    const err = await postSubscription(params).catch((e) => e);
    expect(err).toBeInstanceOf(PushToError);
    expect(err.cause).toBe(boom);
  });
});

// ---- PushTo.subscribe() / identify() (integration) ------------------------

async function initialized(): Promise<PushTo> {
  const pushTo = new PushTo();
  await pushTo.init({ apiKey: 'pk_test', swPath: '/pushto-sw.js' });
  return pushTo;
}

describe('PushTo.subscribe()', () => {
  test('happy path: permission → VAPID → pushManager.subscribe → POST + PUSHTO_INIT', async () => {
    const pushTo = await initialized();
    await pushTo.subscribe({ userId: 'u1', email: 'a@b.co' });

    // VAPID fetched, push subscribed with the decoded key.
    expect(fetchCalls.some((c) => c.url.endsWith('/vapid-keys'))).toBe(true);
    expect(pushSubscribeCalls[0].userVisibleOnly).toBe(true);
    expect(pushSubscribeCalls[0].applicationServerKey).toBeInstanceOf(Uint8Array);

    // POST /subscriptions body.
    const body = bodyOf(subscriptionCalls()[0]);
    expect(body.channel).toBe('website');
    expect(body.user).toEqual({ id: 'u1', email: 'a@b.co' });
    expect(body.context).toEqual({ url: ORIGIN });
    expect(body.browserLanguage).toBe('en-US');
    expect(typeof body.anonymousId).toBe('string');
    expect(body.subscription.endpoint).toBe('https://push.example/ep-1');
    expect(subscriptionCalls()[0].init.headers.Authorization).toBe('Bearer pk_test');

    // apiKey handed to the SW (idempotent PUSHTO_INIT).
    expect(postMessages).toEqual([
      { type: 'PUSHTO_INIT', protocolVersion: 1, apiKey: 'pk_test' },
    ]);
  });

  test('anonymous path: no args → user omitted, still succeeds', async () => {
    const pushTo = await initialized();
    await pushTo.subscribe();
    const body = bodyOf(subscriptionCalls()[0]);
    expect(body.user).toBeUndefined();
    expect(body.channel).toBe('website');
    expect(typeof body.anonymousId).toBe('string');
  });

  test('caches VAPID: a second subscribe() does not refetch the key', async () => {
    const pushTo = await initialized();
    await pushTo.subscribe();
    await pushTo.subscribe();
    expect(fetchCalls.filter((c) => c.url.endsWith('/vapid-keys')).length).toBe(1);
  });

  test('permission not granted → PermissionDeniedError', async () => {
    installEnv({ permission: 'denied' });
    const pushTo = await initialized();
    await expect(pushTo.subscribe()).rejects.toBeInstanceOf(PermissionDeniedError);
    expect(subscriptionCalls().length).toBe(0);
  });

  test('subscribe before init → NotInitializedError', async () => {
    const pushTo = new PushTo();
    await expect(pushTo.subscribe()).rejects.toBeInstanceOf(NotInitializedError);
  });

  test('401 from /vapid-keys → InvalidApiKeyError', async () => {
    installEnv({ vapidStatus: 401 });
    const pushTo = await initialized();
    await expect(pushTo.subscribe()).rejects.toBeInstanceOf(InvalidApiKeyError);
  });
});

describe('PushTo.identify()', () => {
  test('re-POSTs with the SAME subscription + anonymousId, now carrying user.id + name', async () => {
    const pushTo = await initialized();
    await pushTo.subscribe();
    const firstBody = bodyOf(subscriptionCalls()[0]);

    await pushTo.identify({ userId: 'u1', name: 'Ada' });
    const calls = subscriptionCalls();
    expect(calls.length).toBe(2);
    const identifyBody = bodyOf(calls[1]);

    expect(identifyBody.user).toEqual({ id: 'u1', name: 'Ada' });
    expect(identifyBody.anonymousId).toBe(firstBody.anonymousId); // same device id
    expect(identifyBody.subscription).toEqual(firstBody.subscription); // same subscription
    expect(identifyBody.channel).toBe('website');
  });

  test('identify before subscribe → NotInitializedError ("call subscribe() before identify()")', async () => {
    const pushTo = await initialized();
    const err = await pushTo.identify({ userId: 'u1' }).catch((e) => e);
    expect(err).toBeInstanceOf(NotInitializedError);
    expect(err.message).toContain('subscribe()');
  });
});
