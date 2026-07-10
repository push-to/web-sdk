// Public types for @push-to/web. Zero runtime cost — kept in their own module so
// the client class stays thin and consumers get precise IntelliSense.

/**
 * A known end-user. All fields optional: identity resolution is server-side with
 * precedence `id → email → anonymousId` (Contract §2.1). A fully empty object is
 * valid and resolves to the anonymous device.
 */
export interface User {
  id?: string;
  name?: string;
  email?: string;
}

/** Options for {@link PushTo.init}. */
export interface InitOptions {
  /** The publishable (non-admin) PushTo API key. Safe to ship in client JS. */
  apiKey: string;
  /**
   * Path the drop-in service worker is served from. Must resolve to origin root
   * so the SW controls the whole site. Defaults to `/pushto-sw.js`.
   */
  swPath?: string;
}

/**
 * Options for {@link PushTo.subscribe} — the first identity association at
 * opt-in time. Both fields optional; omitting both subscribes anonymously.
 */
export interface SubscribeOptions {
  userId?: string;
  email?: string;
}

/**
 * Options for {@link PushTo.identify} — attach/upgrade the current device's
 * subscription to a now-known user (e.g. after login). Requires a prior
 * successful {@link PushTo.subscribe}.
 */
export interface IdentifyOptions {
  userId: string;
  name?: string;
}
