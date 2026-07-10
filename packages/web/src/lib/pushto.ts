// The stateful PushTo client: the only stateful module. Holds the apiKey, the
// SW registration, and a `ready` promise. (PLAN §2.6 / §3.)
//
// W2-2 implements init() + readiness + feature detection + scope enforcement.
// subscribe() and identify() are added in W2-3.

import { DEFAULT_SW_PATH } from './constants';
import {
  NotInitializedError,
  PushToError,
  RegistrationScopeError,
  UnsupportedBrowserError,
} from './errors';
import type { InitOptions } from './types';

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
   * The apiKey captured at init(). Internal accessor for subscribe()/identify()
   * (W2-3), which need it for the VAPID + subscribe requests and the SW handoff.
   */
  protected requireApiKey(): string {
    if (!this.apiKey) {
      throw new NotInitializedError();
    }
    return this.apiKey;
  }

  /**
   * The service worker registration, available once init() resolves. Internal
   * accessor for subscribe() (W2-3), which subscribes push against it.
   */
  protected requireRegistration(): ServiceWorkerRegistration {
    if (!this.registration) {
      throw new NotInitializedError();
    }
    return this.registration;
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
