/**
 * Page SDK core unit tests — W2-2 (PLAN §6.1).
 *
 * Run: PUSHTO_CORE_URL=https://core.test bun test
 * (run from packages/web)
 *
 * Excluded from the package's typecheck gate via tsconfig.json's `**\/*.test.ts`
 * exclude — bun resolves `bun:test` and the mocked globals natively at runtime.
 *
 * Fakes navigator.serviceWorker / window / Notification / PushManager / location
 * / fetch and imports the real source modules directly, resetting the mock
 * environment before every test (mirrors the extension SDK's mv3-durability
 * pattern).
 */

import { beforeEach, afterEach, describe, expect, test } from 'bun:test';
import { PushTo, isSupported } from '../pushto';
import { fetchApplicationServerKey, urlBase64ToUint8Array } from '../vapid';
import { createInitMessage, PROTOCOL_VERSION } from '../protocol';
import {
  PushToError,
  UnsupportedBrowserError,
  PermissionDeniedError,
  NotInitializedError,
  RegistrationScopeError,
  InvalidApiKeyError,
  ValidationError,
} from '../errors';

// ---- global mock plumbing -------------------------------------------------

const ORIGIN = 'https://example.com';

let registerCalls: { swPath: string; options: RegistrationOptions | undefined }[];
let fetchCalls: { url: string; init: any }[];
let originalDescriptors: Record<string, PropertyDescriptor | undefined>;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

type RegisterImpl = (
  swPath: string,
  options?: RegistrationOptions,
) => Promise<ServiceWorkerRegistration>;

interface MockOptions {
  /** Omit `serviceWorker` from navigator to simulate an unsupported browser. */
  serviceWorker?: boolean;
  /** Omit PushManager from window. */
  pushManager?: boolean;
  /** Omit Notification. */
  notification?: boolean;
  /** Custom register() implementation (default: resolves a root-scoped registration). */
  register?: RegisterImpl;
  /** Default fetch response (vapid tests override per-call). */
  fetchImpl?: (url: string, init: any) => Promise<Response>;
}

function makeRegistration(scope: string): ServiceWorkerRegistration {
  return { scope, active: { postMessage: () => {} } } as unknown as ServiceWorkerRegistration;
}

function installMocks(opts: MockOptions = {}) {
  registerCalls = [];
  fetchCalls = [];

  const register: RegisterImpl =
    opts.register ?? (async () => makeRegistration(`${ORIGIN}/`));

  // Only the wrapper records, so registerCalls has exactly one entry per call.
  const wrappedRegister: RegisterImpl = async (swPath, options) => {
    registerCalls.push({ swPath, options });
    return register(swPath, options);
  };

  const navigatorMock: any = { language: 'en-US' };
  if (opts.serviceWorker !== false) {
    navigatorMock.serviceWorker = { register: wrappedRegister };
  }
  setGlobal('navigator', navigatorMock);

  const windowMock: any = {};
  if (opts.pushManager !== false) windowMock.PushManager = class {};
  if (opts.notification !== false) windowMock.Notification = class {};
  setGlobal('window', windowMock);

  if (opts.notification !== false) {
    setGlobal('Notification', class {});
  }

  setGlobal('location', { href: `${ORIGIN}/`, origin: ORIGIN });

  const fetchImpl =
    opts.fetchImpl ??
    (async (url: string, init: any) => {
      fetchCalls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => '',
      } as unknown as Response;
    });
  setGlobal('fetch', async (url: string, init: any) => {
    fetchCalls.push({ url, init });
    return fetchImpl(url, init);
  });
}

beforeEach(() => {
  originalDescriptors = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    Notification: Object.getOwnPropertyDescriptor(globalThis, 'Notification'),
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
  };
  installMocks();
});

afterEach(() => {
  for (const [name, desc] of Object.entries(originalDescriptors)) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as any)[name];
  }
});

// ---- init() ---------------------------------------------------------------

describe('PushTo.init()', () => {
  test('happy path: registers the SW at scope "/" and resolves ready', async () => {
    const pushTo = new PushTo();
    await pushTo.init({ apiKey: 'pk_test', swPath: '/pushto-sw.js' });

    expect(registerCalls.length).toBe(1);
    expect(registerCalls[0].swPath).toBe('/pushto-sw.js');
    expect(registerCalls[0].options).toEqual({ scope: '/' });

    // ready resolves without throwing.
    await expect(pushTo.ready).resolves.toBeUndefined();
  });

  test('defaults swPath to /pushto-sw.js when omitted', async () => {
    const pushTo = new PushTo();
    await pushTo.init({ apiKey: 'pk_test' });
    expect(registerCalls[0].swPath).toBe('/pushto-sw.js');
  });

  test('does NOT fetch VAPID during init (lazy — PLAN §3.3)', async () => {
    const pushTo = new PushTo();
    await pushTo.init({ apiKey: 'pk_test' });
    expect(fetchCalls.length).toBe(0);
  });

  test('rejects UnsupportedBrowserError when serviceWorker is absent', async () => {
    installMocks({ serviceWorker: false });
    const pushTo = new PushTo();
    await expect(pushTo.init({ apiKey: 'pk_test' })).rejects.toBeInstanceOf(
      UnsupportedBrowserError,
    );
  });

  test('rejects UnsupportedBrowserError when PushManager is absent', async () => {
    installMocks({ pushManager: false });
    const pushTo = new PushTo();
    await expect(pushTo.init({ apiKey: 'pk_test' })).rejects.toBeInstanceOf(
      UnsupportedBrowserError,
    );
  });

  test('rejects UnsupportedBrowserError when Notification is absent', async () => {
    installMocks({ notification: false });
    const pushTo = new PushTo();
    await expect(pushTo.init({ apiKey: 'pk_test' })).rejects.toBeInstanceOf(
      UnsupportedBrowserError,
    );
  });

  test('rejects RegistrationScopeError when the resolved scope is not origin-root', async () => {
    installMocks({
      register: async () => makeRegistration(`${ORIGIN}/sub/`),
    });
    const pushTo = new PushTo();
    const err = await pushTo.init({ apiKey: 'pk_test' }).catch((e) => e);
    expect(err).toBeInstanceOf(RegistrationScopeError);
    expect(err.code).toBe('registration_scope');
    expect(err.message).toContain('Service-Worker-Allowed');
  });

  test('rejects RegistrationScopeError when register() throws a SecurityError', async () => {
    installMocks({
      register: async () => {
        const e = new Error('scope not allowed');
        e.name = 'SecurityError';
        throw e;
      },
    });
    const pushTo = new PushTo();
    await expect(pushTo.init({ apiKey: 'pk_test' })).rejects.toBeInstanceOf(
      RegistrationScopeError,
    );
  });

  test('rejects PushToError (with cause) on a generic registration failure', async () => {
    const boom = new Error('network down');
    installMocks({
      register: async () => {
        throw boom;
      },
    });
    const pushTo = new PushTo();
    const err = await pushTo.init({ apiKey: 'pk_test' }).catch((e) => e);
    expect(err).toBeInstanceOf(PushToError);
    expect(err.code).toBe('unknown');
    expect(err.cause).toBe(boom);
  });
});

describe('PushTo.ready', () => {
  test('rejects NotInitializedError when init() was never called', async () => {
    const pushTo = new PushTo();
    await expect(pushTo.ready).rejects.toBeInstanceOf(NotInitializedError);
  });
});

describe('isSupported()', () => {
  test('true with all APIs present', () => {
    expect(isSupported()).toBe(true);
  });
  test('false when serviceWorker missing', () => {
    installMocks({ serviceWorker: false });
    expect(isSupported()).toBe(false);
  });
});

// ---- vapid ----------------------------------------------------------------

describe('fetchApplicationServerKey()', () => {
  function vapidMock(response: Partial<Response> & { _json?: unknown }) {
    installMocks({
      fetchImpl: async () =>
        ({
          ok: response.ok ?? true,
          status: response.status ?? 200,
          json: async () => response._json,
          text: async () => '',
        }) as unknown as Response,
    });
  }

  test('reads the BARE top-level publicVapidKey (Contract §1 carve-out) and decodes it', async () => {
    // "SGVsbG8" is base64url for "Hello" → bytes [72,101,108,108,111].
    vapidMock({ _json: { publicVapidKey: 'SGVsbG8' } });
    const key = await fetchApplicationServerKey('pk_test');
    expect(Array.from(key)).toEqual([72, 101, 108, 108, 111]);

    // Sent GET /vapid-keys with a Bearer header.
    expect(fetchCalls[0].url).toBe('https://core.test/vapid-keys');
    expect(fetchCalls[0].init.headers.Authorization).toBe('Bearer pk_test');
  });

  test('does NOT read an enveloped data.publicVapidKey', async () => {
    vapidMock({ _json: { data: { publicVapidKey: 'SGVsbG8' } } });
    await expect(fetchApplicationServerKey('pk_test')).rejects.toBeInstanceOf(PushToError);
  });

  test('401 → InvalidApiKeyError', async () => {
    vapidMock({ ok: false, status: 401 });
    const err = await fetchApplicationServerKey('pk_bad').catch((e) => e);
    expect(err).toBeInstanceOf(InvalidApiKeyError);
    expect(err.status).toBe(401);
  });

  test('non-401 error status → PushToError', async () => {
    vapidMock({ ok: false, status: 500 });
    const err = await fetchApplicationServerKey('pk_test').catch((e) => e);
    expect(err).toBeInstanceOf(PushToError);
    expect(err.status).toBe(500);
  });

  test('missing publicVapidKey → PushToError', async () => {
    vapidMock({ _json: {} });
    await expect(fetchApplicationServerKey('pk_test')).rejects.toBeInstanceOf(PushToError);
  });

  test('network failure → PushToError with cause', async () => {
    const boom = new Error('offline');
    installMocks({
      fetchImpl: async () => {
        throw boom;
      },
    });
    const err = await fetchApplicationServerKey('pk_test').catch((e) => e);
    expect(err).toBeInstanceOf(PushToError);
    expect(err.cause).toBe(boom);
  });
});

describe('urlBase64ToUint8Array()', () => {
  test('decodes base64url (with URL-safe chars and missing padding)', () => {
    expect(Array.from(urlBase64ToUint8Array('SGVsbG8'))).toEqual([72, 101, 108, 108, 111]);
  });
});

// ---- protocol -------------------------------------------------------------

describe('protocol', () => {
  test('createInitMessage produces a well-formed, version-stamped PUSHTO_INIT', () => {
    const msg = createInitMessage('pk_test');
    expect(msg).toEqual({
      type: 'PUSHTO_INIT',
      protocolVersion: PROTOCOL_VERSION,
      apiKey: 'pk_test',
    });
    expect(PROTOCOL_VERSION).toBe(1);
  });
});

// ---- errors ---------------------------------------------------------------

describe('error surface', () => {
  test('every error extends PushToError and carries its documented code', () => {
    const cases: [PushToError, string, string][] = [
      [new UnsupportedBrowserError(), 'UnsupportedBrowserError', 'unsupported_browser'],
      [new PermissionDeniedError(), 'PermissionDeniedError', 'permission_denied'],
      [new NotInitializedError(), 'NotInitializedError', 'not_initialized'],
      [new RegistrationScopeError(), 'RegistrationScopeError', 'registration_scope'],
      [new InvalidApiKeyError(), 'InvalidApiKeyError', 'invalid_api_key'],
      [new ValidationError(), 'ValidationError', 'validation_error'],
    ];
    for (const [err, name, code] of cases) {
      expect(err).toBeInstanceOf(PushToError);
      expect(err).toBeInstanceOf(Error);
      expect(err.name).toBe(name);
      expect(err.code).toBe(code);
    }
  });

  test('InvalidApiKeyError/ValidationError default their HTTP status', () => {
    expect(new InvalidApiKeyError().status).toBe(401);
    expect(new ValidationError().status).toBe(422);
  });

  test('base PushToError defaults code to "unknown" and preserves cause', () => {
    const cause = new Error('root');
    const err = new PushToError('boom', { cause });
    expect(err.code).toBe('unknown');
    expect(err.cause).toBe(cause);
  });
});
