// The stateful PushTo client: the only stateful module. Holds the apiKey, the
// SW registration, and a `ready` promise. (PLAN §2.6 / §3.)
//
// W2-2 implements init() + readiness + feature detection + scope enforcement.
// subscribe() and identify() are added in W2-3.

import { DEFAULT_SW_PATH } from './constants';
import {
  NotInitializedError,
  PermissionDeniedError,
  PushToError,
  RegistrationScopeError,
  UnsupportedBrowserError,
} from './errors';
import { createInitMessage } from './protocol';
import { getOrCreateAnonymousId } from './storage';
import { postSubscription, resolveUser } from './subscribe';
import type { IdentifyOptions, InitOptions, SubscribeOptions } from './types';
import { fetchApplicationServerKey } from './vapid';

/**
 * Feature-detect the Web Push APIs the SDK depends on. Split out so init() reads
 * cleanly and it can be unit-tested against mocked globals.
 */
export function isSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export class PushTo {
  private apiKey: string | null = null;
  private registration: ServiceWorkerRegistration | null = null;
  private readyPromise: Promise<void> | null = null;
  /** Cached VAPID application server key (fetched lazily on first subscribe). */
  private applicationServerKey: Uint8Array<ArrayBuffer> | null = null;
  /** Cached device id, so subscribe() and identify() share one identity. */
  private anonymousId: string | null = null;
  /** The current device's push subscription, once subscribe() has succeeded. */
  private subscription: PushSubscription | null = null;

  /**
   * Initialize the SDK: feature-detect, register the drop-in service worker at
   * origin-root scope, and expose a `ready` promise. Cheap by design — it does
   * NOT fetch the VAPID key (that happens lazily in subscribe(), PLAN §3.3).
   *
   * @throws {UnsupportedBrowserError} if the Web Push APIs are unavailable.
   * @throws {RegistrationScopeError} if the SW does not control the origin root.
   * @throws {PushToError} if SW registration otherwise fails.
   */
  init(options: InitOptions): Promise<void> {
    this.apiKey = options.apiKey;
    this.readyPromise = this.doInit(options);
    return this.readyPromise;
  }

  /**
   * Resolves once init() has completed successfully. Rejects with
   * NotInitializedError if init() was never called. subscribe()/identify()
   * await this internally.
   */
  get ready(): Promise<void> {
    if (!this.readyPromise) {
      return Promise.reject(new NotInitializedError());
    }
    return this.readyPromise;
  }

  /**
   * Opt the current device in to push. **Must be called from a user-gesture
   * handler** (browsers throttle permission prompts otherwise). Both fields are
   * optional; omitting both subscribes anonymously (Contract §2.1).
   *
   * @throws {NotInitializedError} if init() was never called (or is pending/failed).
   * @throws {PermissionDeniedError} if notification permission is not granted.
   * @throws {InvalidApiKeyError} on 401 from /vapid-keys or /subscriptions.
   * @throws {ValidationError} on 422 from /subscriptions.
   * @throws {PushToError} on network/other failures.
   */
  async subscribe(options: SubscribeOptions = {}): Promise<void> {
    await this.ready;
    const apiKey = this.requireApiKey();
    const registration = this.requireRegistration();

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      throw new PermissionDeniedError();
    }

    // Lazy VAPID fetch, cached on the instance for subsequent subscribes.
    if (!this.applicationServerKey) {
      this.applicationServerKey = await fetchApplicationServerKey(apiKey);
    }

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: this.applicationServerKey,
    });
    this.subscription = subscription;

    const anonymousId = await this.getAnonymousId();

    await postSubscription({
      apiKey,
      subscription: subscription.toJSON(),
      anonymousId,
      browserLanguage: navigator.language,
      contextUrl: location.origin,
      user: resolveUser({ userId: options.userId, email: options.email }),
    });

    // Hand the apiKey to the SW so it can call /notifications/track with no page
    // round-trip. Idempotent — safe to re-send on every subscribe() (PLAN §3.6).
    registration.active?.postMessage(createInitMessage(apiKey));
  }

  /**
   * Attach/upgrade the current device's subscription to a now-known user (e.g.
   * after login). Re-POSTs /subscriptions with the SAME subscription +
   * anonymousId, now carrying `user.id` — core upserts on the subscription, so
   * this re-associates without creating a duplicate row (no new endpoint).
   *
   * @throws {NotInitializedError} if subscribe() has not succeeded first.
   */
  async identify(options: IdentifyOptions): Promise<void> {
    await this.ready;
    if (!this.subscription) {
      throw new NotInitializedError('Call subscribe() before identify().');
    }
    const apiKey = this.requireApiKey();
    const anonymousId = await this.getAnonymousId();

    await postSubscription({
      apiKey,
      subscription: this.subscription.toJSON(),
      anonymousId,
      browserLanguage: navigator.language,
      contextUrl: location.origin,
      user: resolveUser({ userId: options.userId, name: options.name }),
    });
  }

  /** The apiKey captured at init(). */
  private requireApiKey(): string {
    if (!this.apiKey) {
      throw new NotInitializedError();
    }
    return this.apiKey;
  }

  /** The service worker registration, available once init() resolves. */
  private requireRegistration(): ServiceWorkerRegistration {
    if (!this.registration) {
      throw new NotInitializedError();
    }
    return this.registration;
  }

  /** Resolve (and cache) the persisted device id so both flows share one identity. */
  private async getAnonymousId(): Promise<string> {
    if (!this.anonymousId) {
      this.anonymousId = await getOrCreateAnonymousId();
    }
    return this.anonymousId;
  }

  private async doInit(options: InitOptions): Promise<void> {
    if (!isSupported()) {
      throw new UnsupportedBrowserError();
    }

    const swPath = options.swPath ?? DEFAULT_SW_PATH;

    let registration: ServiceWorkerRegistration;
    try {
      registration = await navigator.serviceWorker.register(swPath, { scope: '/' });
    } catch (error) {
      // A too-narrow scope (SW served off-root without Service-Worker-Allowed: /)
      // rejects registration with a SecurityError — surface the actionable hint.
      if (error instanceof Error && error.name === 'SecurityError') {
        throw new RegistrationScopeError(undefined, { cause: error });
      }
      throw new PushToError(
        `Failed to register the PushTo service worker at ${swPath}.`,
        { cause: error },
      );
    }

    // The SW must control the whole origin, or broadcasts to root clients are missed.
    const rootScope = new URL('/', location.href).href;
    if (registration.scope !== rootScope) {
      throw new RegistrationScopeError();
    }

    this.registration = registration;
  }
}
