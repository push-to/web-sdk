// Typed error surface (PLAN §5). Every public method rejects with one of these —
// never a raw fetch/DOM exception. Each carries a stable, docs-friendly `code`.

export type PushToErrorCode =
  | 'unsupported_browser'
  | 'permission_denied'
  | 'not_initialized'
  | 'registration_scope'
  | 'invalid_api_key'
  | 'validation_error'
  | 'unknown';

export interface PushToErrorOptions {
  code?: PushToErrorCode;
  /** Underlying cause (a caught fetch/DOM error), preserved for debugging. */
  cause?: unknown;
  /** HTTP status, when the error originates from a core response. */
  status?: number;
}

/** Base class for every error the SDK throws. */
export class PushToError extends Error {
  readonly code: PushToErrorCode;
  readonly status?: number;

  constructor(message: string, options: PushToErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'PushToError';
    this.code = options.code ?? 'unknown';
    this.status = options.status;
    // Keep `instanceof` working across subclasses regardless of transpile target.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** No `serviceWorker` / `PushManager` / `Notification` in this environment. */
export class UnsupportedBrowserError extends PushToError {
  constructor(
    message = 'This browser does not support the Web Push APIs (serviceWorker, PushManager, Notification) required by PushTo.',
    options: PushToErrorOptions = {},
  ) {
    super(message, { ...options, code: 'unsupported_browser' });
    this.name = 'UnsupportedBrowserError';
  }
}

/** `Notification.requestPermission()` returned something other than `granted`. */
export class PermissionDeniedError extends PushToError {
  constructor(
    message = 'Notification permission was not granted. Call subscribe() from a user-gesture handler and allow notifications.',
    options: PushToErrorOptions = {},
  ) {
    super(message, { ...options, code: 'permission_denied' });
    this.name = 'PermissionDeniedError';
  }
}

/** `subscribe`/`identify` called before `init` (or `identify` before `subscribe`). */
export class NotInitializedError extends PushToError {
  constructor(
    message = 'PushTo is not initialized. Call init() (and, for identify(), a successful subscribe()) first.',
    options: PushToErrorOptions = {},
  ) {
    super(message, { ...options, code: 'not_initialized' });
    this.name = 'NotInitializedError';
  }
}

/** The SW registered but its scope is not the origin root. */
export class RegistrationScopeError extends PushToError {
  constructor(
    message = 'The PushTo service worker did not take control of the origin root. Serve pushto-sw.js from your web root and send the "Service-Worker-Allowed: /" response header for it.',
    options: PushToErrorOptions = {},
  ) {
    super(message, { ...options, code: 'registration_scope' });
    this.name = 'RegistrationScopeError';
  }
}

/** 401 `invalid_token` from `/vapid-keys` or `/subscriptions`. */
export class InvalidApiKeyError extends PushToError {
  constructor(
    message = 'The PushTo API key was rejected (401). Check that you passed a valid publishable key to init().',
    options: PushToErrorOptions = {},
  ) {
    super(message, { ...options, code: 'invalid_api_key', status: options.status ?? 401 });
    this.name = 'InvalidApiKeyError';
  }
}

/** 422 `validation_error` from `/subscriptions` (an SDK payload bug). */
export class ValidationError extends PushToError {
  constructor(
    message = 'PushTo rejected the subscription payload (422). This is likely a bug in the SDK request body.',
    options: PushToErrorOptions = {},
  ) {
    super(message, { ...options, code: 'validation_error', status: options.status ?? 422 });
    this.name = 'ValidationError';
  }
}
