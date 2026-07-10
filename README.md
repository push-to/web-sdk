# @pushto/web

The **PushTo** web-push SDK: a minimal, tree-shakeable, typed ESM browser SDK plus a
drop-in service worker (`pushto-sw.js`). Public API is exactly `init → subscribe → identify`;
broadcast/notification tracking is fully automatic inside the service worker.

> **Status:** Phase 3 · Wave 2 — under construction. The scaffold and release
> pipeline (W2-1) are in place; the page SDK (W2-2/W2-3) and drop-in service
> worker (W2-4) land next. Quickstart docs are written in **W2-6**.

## Quickstart (preview — finalized in W2-6)

```sh
npm i @pushto/web
```

1. Copy `node_modules/@pushto/web/dist/pushto-sw.js` to your web **root** (served at `/pushto-sw.js`).
2. Ensure your server sends `Service-Worker-Allowed: /` for that file (so the SW controls the whole origin).
3. In your page JS:

```ts
import { PushTo } from '@pushto/web';

const pushTo = new PushTo();
await pushTo.init({ apiKey: 'pk_...', swPath: '/pushto-sw.js' });

// Call from a user-gesture handler (e.g. a button click):
await pushTo.subscribe({ userId: 'user_123', email: 'a@b.com' });

// Later, when an anonymous/email-only visitor logs in:
await pushTo.identify({ userId: 'user_123', name: 'Ada' });
```

## Repository layout

- `packages/web` — the `@pushto/web` package (page SDK + drop-in SW source).
- `tools/web-demo` — local demo harness for the e2e smoke (added in W2-5).

## Build

```sh
bun install
bun run build      # → packages/web/dist/index.{js,cjs,d.ts} + dist/pushto-sw.js
```

`PUSHTO_CORE_URL` is a **build-time** constant (see `packages/web/.env.example`); it is
inlined into both the page bundle and `pushto-sw.js`. It is not a secret.

## Release / publishing

Releases run on `main` via semantic-release + npm **OIDC trusted publishing** (no `NPM_TOKEN`).

> ⚠️ **Human TODO before the first release:** register the npmjs.com **trusted publisher**
> for `@pushto/web`, pointing at `push-to/web-sdk` + `.github/workflows/release.yml`.
> This is a manual npm.com setting — the pipeline cannot self-provision it, and the first
> release will fail without it.

## License

MIT
