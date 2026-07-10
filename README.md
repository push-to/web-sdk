# @push-to/web

<div align="center"><strong>PushTo Web SDK</strong></div>
<div align="center">Web-push notifications for any website — a tiny, typed, tree-shakeable ESM SDK plus a drop-in service worker.<br />Public API is exactly <code>init → subscribe → identify</code>; delivery &amp; click tracking is fully automatic.</div>
<br />

## Introduction

`@push-to/web` handles the whole browser side of [PushTo](https://pushto.ai): it registers a
service worker, walks the user through the notification-permission + push-subscription flow, and
registers the device with PushTo. Once subscribed, the bundled **drop-in service worker**
(`pushto-sw.js`) renders every broadcast and reports delivery / click / close events on its own —
you never write service-worker code.

## Features

- 🌐 Works on any website — framework-agnostic vanilla TypeScript
- 📦 Tree-shakeable ESM (with a CJS build) and first-class type definitions
- 🧩 Drop-in service worker — copy one file to your web root, done
- 🕶️ Anonymous or identified subscribers (`subscribe` → `identify`)
- 🔒 Uses a **publishable** (non-admin) API key, safe to ship in client JS
- 💪 Promise-based API with a typed error surface (no raw `fetch`/DOM throws)

## Install

```sh
# With npm
npm install @push-to/web

# With pnpm
pnpm add @push-to/web

# With yarn
yarn add @push-to/web
```

## Getting started

### 1. Serve the drop-in service worker from your web root

Copy the bundled service worker to the **root** of your site so it can control the whole origin:

```sh
cp node_modules/@push-to/web/dist/pushto-sw.js ./public/pushto-sw.js
```

It must be served at `https://your-site.com/pushto-sw.js` **and** your server must send the
`Service-Worker-Allowed: /` response header for it. That header is what lets a worker served at the
root take control of every page on the origin — without it, `init()` throws a
`RegistrationScopeError`.

```
# Example: the response for /pushto-sw.js must include
Service-Worker-Allowed: /
```

> Most static hosts let you set a per-path header. If you serve `pushto-sw.js` from a build tool,
> make sure it lands at the origin root, not under `/assets/` or `/static/`.

### 2. Initialize

`init()` is cheap: it feature-detects the Web Push APIs and registers the service worker. It does
**not** hit the network (the VAPID key is fetched lazily on the first `subscribe()`).

```typescript
import { PushTo } from '@push-to/web';

const pushTo = new PushTo();

await pushTo.init({
  apiKey: 'pk_your_publishable_key',
  swPath: '/pushto-sw.js', // optional — this is the default
});
```

Prefer a ready-made instance? Import the default singleton:

```typescript
import pushTo from '@push-to/web';

await pushTo.init({ apiKey: 'pk_your_publishable_key' });
```

### 3. Subscribe — **from a user gesture**

> ⚠️ **`subscribe()` MUST be called from a user-gesture handler** (a click/tap). Browsers throttle
> or silently deny `Notification.requestPermission()` when it isn't triggered by a genuine user
> action — so wire it to a button, not to page load.

```typescript
document.getElementById('subscribe')!.addEventListener('click', async () => {
  try {
    await pushTo.subscribe({ userId: 'user_123', email: 'jane@example.com' });
  } catch (error) {
    console.error('Subscribe failed:', error);
  }
});
```

Both fields are optional. Omit them to subscribe the device anonymously:

```typescript
await pushTo.subscribe();
```

### 4. Identify (optional)

When an anonymous or email-only visitor later logs in and you know their stable id, call
`identify()` to attach the current device's subscription to that user. It requires a prior
successful `subscribe()`.

```typescript
await pushTo.identify({ userId: 'user_123', name: 'Jane Doe' });
```

That's it — broadcasts now render automatically, and clicks/closes are tracked by the service
worker with no further code.

## API reference

### `class PushTo`

| Method | Signature | Notes |
| --- | --- | --- |
| `init` | `init(options: InitOptions): Promise<void>` | Feature-detect + register the SW at origin-root scope. No network. |
| `subscribe` | `subscribe(options?: SubscribeOptions): Promise<void>` | **Call from a user gesture.** Permission → VAPID → push subscribe → register with PushTo. |
| `identify` | `identify(options: IdentifyOptions): Promise<void>` | Re-associate the current device's subscription to a known user. Requires a prior `subscribe()`. |
| `ready` | `get ready(): Promise<void>` | Resolves once `init()` completes; rejects `NotInitializedError` if `init()` was never called. |

A ready-made default instance is also the default export:
`import pushTo from '@push-to/web'`.

### Options & types

```typescript
interface InitOptions {
  apiKey: string;   // your publishable (non-admin) PushTo key
  swPath?: string;  // defaults to '/pushto-sw.js'
}

interface SubscribeOptions {
  userId?: string;  // omit both to subscribe anonymously
  email?: string;
}

interface IdentifyOptions {
  userId: string;
  name?: string;
}

interface User {
  id?: string;
  name?: string;
  email?: string;
}
```

### Errors

Every public method rejects with one of these typed errors (all extend `PushToError`, which carries
a machine-readable `.code` and, where relevant, an HTTP `.status`) — never a raw `fetch`/DOM
exception:

| Error class | `code` | Thrown when |
| --- | --- | --- |
| `UnsupportedBrowserError` | `unsupported_browser` | No `serviceWorker` / `PushManager` / `Notification` in this browser |
| `PermissionDeniedError` | `permission_denied` | `Notification.requestPermission()` returned something other than `granted` |
| `NotInitializedError` | `not_initialized` | `subscribe`/`identify` called before `init` (or `identify` before `subscribe`) |
| `RegistrationScopeError` | `registration_scope` | The SW didn't take control of the origin root (missing `Service-Worker-Allowed: /`) |
| `InvalidApiKeyError` | `invalid_api_key` | `401` from `/vapid-keys` or `/subscriptions` |
| `ValidationError` | `validation_error` | `422` from `/subscriptions` |
| `PushToError` (base) | `unknown` | Network failures, unexpected responses |

```typescript
import { PermissionDeniedError, InvalidApiKeyError } from '@push-to/web';

try {
  await pushTo.subscribe();
} catch (error) {
  if (error instanceof PermissionDeniedError) {
    // The user blocked notifications — show your own prompt/UI.
  } else if (error instanceof InvalidApiKeyError) {
    // Your publishable key was rejected — check init({ apiKey }).
  }
}
```

Notification **tracking** (delivery/click/close) is best-effort and handled entirely inside the
service worker — it never surfaces an error to your page.

## Security & privacy

- **The `apiKey` is publishable.** It is a **non-admin** key meant to live in client JS (like a
  Stripe publishable key). Its only capabilities are *register a subscription* and *best-effort
  track*, both scoped to your tenant server-side. Never ship an admin key in web JavaScript.
- **The service worker stores only the `apiKey`** (plus the protocol version it last saw) in
  IndexedDB — **no PII**. No email, user id, name, or subscription payload is persisted by the SW.
  Persisting the key is what lets a service worker woken by a push (after the tab closed) still
  report the event.
- **The SDK never sends a `customer_id`.** Tenant isolation is enforced entirely server-side.
- **No secrets in the bundle.** The only value baked in at build time is the PushTo core URL, which
  is public.

## Build

```sh
bun install
PUSHTO_CORE_URL="https://api.pushto.ai" bun run build
# → packages/web/dist/index.{js,cjs,d.ts} + dist/pushto-sw.js
```

`PUSHTO_CORE_URL` is a **build-time** constant inlined into both the page bundle and
`pushto-sw.js`; it is not a secret, and the build fails fast if it is missing.

## Release / publishing

Releases run on `main` via [semantic-release](https://github.com/semantic-release/semantic-release)
+ npm **OIDC trusted publishing** (no `NPM_TOKEN`). Commit with
[Conventional Commits](https://www.conventionalcommits.org/) (`feat:` → minor, `fix:` → patch,
`feat!:`/`BREAKING CHANGE:` → major).

> ⚠️ **Human TODO before the first release:** register the npmjs.com **trusted publisher** for
> `@push-to/web`, pointing at `push-to/web-sdk` + `.github/workflows/release.yml`. This is a manual
> npm.com setting — the pipeline cannot self-provision it, and the first release will fail without
> it.

## Browser support

Any browser with the Web Push APIs (`serviceWorker`, `PushManager`, `Notification`) — Chrome, Edge,
Firefox, and Safari 16.4+. Unsupported browsers get a typed `UnsupportedBrowserError` from `init()`.

## License

MIT
