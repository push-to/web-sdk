# Implementation Plan — `@push-to/web` SDK + drop-in `pushto-sw.js`

**Phase 3 · Wave 2 (PRD items 3.1 / 3.2)**
**Author:** architect · **Status:** for lead review — DESIGN ONLY, no code written
**Repo:** `~/dev/push-to/web-sdk` (freshly `git init`ed, empty)
**Contract:** [core] `docs/Specs/Phase 3 - API Contract.md` v1 · **Proven toolchain:** `~/dev/push-to/browser-extension-sdk`

> [!abstract] What this delivers
> A minimal, tree-shakeable, typed **ESM** browser SDK (`@push-to/web`) plus a **drop-in service worker** (`pushto-sw.js`) that a website developer drops at their web root. Public API is exactly `init → subscribe → identify`; broadcast/notification tracking is **fully automatic** inside the SW using the Wave 0 opaque correlation token. Ships from its own OSS repo on the same semantic-release + OIDC trusted-publishing pipeline that `@push-to/chrome-extension` just proved out.

---

## 0. Assumptions, invariants & risks (read first)

### Ratified constraints I am building to (not relitigated)
- **Public API, exactly:** `init({ apiKey, swPath })` → `subscribe({ userId?, email? })` → `identify({ userId, name? })`. Tracking is automatic via the SW.
- **Package:** `@push-to/web`, ESM, tree-shakeable, typed. `pushto-sw.js` ships as a **static `dist/` asset** consumers copy to their web root.
- **`subscribe()` sends `channel: 'website'`** (core supports it since Wave 0). `user.id` optional (anonymous path valid).
- **VAPID key** comes from `GET /vapid-keys` **after** `init` (auth-required by design — D-1 ratified). Response field is bare top-level **`publicVapidKey`** (envelope carve-out, Contract §1).
- **SW storage:** apiKey persisted in **IndexedDB or Cache API**, explicitly **NOT `localStorage`** (unavailable in SW). SW is dumb: it **echoes `data.correlationId` opaquely, never parses it**.
- **Track calls best-effort:** never retry-loop on 404, never parse the response body (Contract §3, §3.4).

### Architecture invariants I must not break
- **Tenant isolation** is enforced server-side by `customer_id` (Unkey `externalId`); the SDK never sends a `customer_id`. Nothing in this plan adds a cross-tenant path.
- **Proxy 1:1 contract:** the SDK consumes only the three **already-existing** SDK-facing paths (`GET /vapid-keys`, `POST /subscriptions`, `POST /notifications/track`). **This plan introduces no new core endpoint and requires no core change.** (Contract §0.1, §4.)
- **Two-stage auth:** SDK sends `Authorization: Bearer <apiKey>`; verification is Unkey in the edge. SDK keys are non-admin — no admin surface here.

### Assumptions (flag if wrong before Ticket W2-1 starts)
1. **A1 — Core Wave 0 is deployed.** The correlation token now rides `data.correlationId` on broadcast payloads, and `POST /notifications/track` dispatches on token kind. The web SW is a pure consumer; if Wave 0 is not live, tracking is untestable end-to-end (unit tests still pass; the e2e smoke's click/close assertions would fail). **Gate the e2e smoke (W2-5) on Wave 0 being live.**
2. **A2 — `channel: 'website'` accepted.** `RegisterSubscriptionInputSchema` accepts `channel: 'website'` and persists it (Contract §2.2). SDK sends it unconditionally.
3. **A3 — `CORE_URL` is a build-time constant**, injected via `PUSHTO_CORE_URL` env at `tsup` build (mirrors extension SDK `constants.ts`). Both the page bundle **and** `pushto-sw.js` are built with the same baked-in `CORE_URL`. The SW cannot import page constants at runtime, so `CORE_URL` must be inlined into the SW bundle too (see §2.4).
4. **A4 — Publishable client key.** `apiKey` is a **non-admin publishable key** intended to live in client JS (like a Stripe publishable key / Resend token gate). Its blast radius is register-subscription + best-effort track, both tenant-scoped server-side. See §8.
5. **A5 — No framework.** SDK is framework-agnostic vanilla TS. No React/Vue wrappers in Wave 2 (deferred; note in §9).

### Risks
| # | Risk | Impact | Mitigation |
|---|---|---|---|
| RW1 | **SW scope**: `pushto-sw.js` must control the whole origin; requires the file served at web root **and** `Service-Worker-Allowed: /` if `swPath` is not already at root. | Subscribe silently scoped to a subdir; broadcasts to `/` clients not received. | Default `swPath: '/pushto-sw.js'`; register with `{ scope: '/' }`; **document the header requirement** and surface a typed error if registration scope ≠ `/`. |
| RW2 | **apiKey reaches SW before a push arrives.** If the user subscribes, closes the tab, and a push arrives on a cold SW, the `INIT` message may not have been re-sent. | Track call from SW has no apiKey → 401, dropped. | Persist apiKey in **IndexedDB** at `INIT` (survives SW restart); SW reads from storage, not memory. `subscribe()` always re-sends `INIT` (idempotent). See §2.2. |
| RW3 | **Permission UX**: calling `Notification.requestPermission()` without a user gesture is throttled/denied by browsers. | `subscribe()` denied. | `subscribe()` **must** be called from a user-gesture handler; document it; return a typed `PermissionDeniedError` (never throw raw). |
| RW4 | **Protocol drift** page↔SW as the SDK evolves. | Silent breakage across mismatched SDK/SW versions. | Version the postMessage protocol (`PROTOCOL_VERSION`), embed in `INIT`; SW warns on mismatch. See §2.3. |
| RW5 | **Best-effort track becomes a retry storm** on 404 (ownership miss is deliberate, Contract §3.3). | Battery/network waste, log noise. | Fire-and-forget `fetch`, `keepalive: true`, **no retry**, never read body. See §2.5. |
| RW6 | **VAPID fetch requires auth** (D-1). If a consumer calls `subscribe()` before `init()` completes, no apiKey → 401 on `/vapid-keys`. | Confusing failure. | `subscribe()` awaits `init()` completion (internal ready-promise); throw `NotInitializedError` if `init` never called. |

---

## 1. Repo scaffold — mirror the proven extension-sdk toolchain

**Principle: copy what's proven, deviate only with a reason.** The extension SDK repo just paid the tuition on four publish-pipeline lessons; we inherit them on day one.

### 1.1 Layout (Nx monorepo, single package — mirrors extension-sdk)
```
web-sdk/
├─ package.json                 # private root, workspaces:["packages/*"], bun@1.3.1
├─ nx.json                      # @nx/js/typescript plugin (typecheck+build targets)
├─ tsconfig.base.json           # copy verbatim (lib includes WebWorker + DOM)
├─ tsconfig.json                # solution stub
├─ bunfig.toml                  # workspace protocol; scope @pushto
├─ .npmrc                       # strict-peer-dependencies=false; auto-install-peers=true
├─ .releaserc.json              # semantic-release; repositoryUrl → web-sdk; publishCmd → packages/web
├─ .prettierrc / .prettierignore
├─ .gitignore                   # copy verbatim (adds .env, .nx/cache, dist)
├─ .github/workflows/
│  ├─ ci.yml                    # bunx nx affected -t lint test build
│  └─ release.yml               # semantic-release + OIDC (the four lessons baked in)
├─ README.md                    # quickstart (drop-in SW + init/subscribe/identify)
├─ CHANGELOG.md                 # managed by semantic-release
├─ tools/
│  └─ web-demo/                 # local demo page harness for the e2e smoke (W2-5)
└─ packages/
   └─ web/
      ├─ package.json           # name:"@push-to/web", type:module, exports map, files:["dist"]
      ├─ project.json           # nx library, build=tsup, dev=tsup --watch
      ├─ tsup.config.ts         # TWO entries: index (ESM+DTS) + sw (IIFE, no DTS)
      ├─ tsconfig.json / tsconfig.lib.json
      ├─ .env.example           # PUSHTO_CORE_URL=
      └─ src/
         ├─ index.ts                    # public barrel: PushTo, types, errors
         ├─ lib/
         │  ├─ constants.ts             # CORE_URL, PROTOCOL_VERSION, DEFAULT_SW_PATH, SW_DB
         │  ├─ pushto.ts                # the client class: init/subscribe/identify
         │  ├─ vapid.ts                 # GET /vapid-keys + urlBase64ToUint8Array
         │  ├─ subscribe.ts             # permission → register → pushManager.subscribe → POST /subscriptions
         │  ├─ protocol.ts              # page↔SW message types (INIT) + PROTOCOL_VERSION guard
         │  ├─ errors.ts                # typed error classes (§5)
         │  └─ types.ts                 # public User/Options types
         └─ sw/
            ├─ pushto-sw.ts             # the drop-in SW source (built → dist/pushto-sw.js)
            └─ sw-storage.ts            # IndexedDB apiKey persistence (importable by SW)
```

**Deviations from extension-sdk, justified:**
- **Two `tsup` entries in one package.** The extension SDK builds one entry (the SW *is* the library, imported by the extension's own background script). Here the **page SDK** and the **drop-in SW** are two different runtime artifacts with different globals (`window`/`ServiceWorkerGlobalScope`) and different module formats. → `index.ts` builds ESM+CJS+DTS (tree-shakeable library); `sw/pushto-sw.ts` builds a **single self-contained IIFE `dist/pushto-sw.js`** (no imports at runtime, `CORE_URL` inlined, no DTS). Justification: a drop-in SW must be a standalone file the consumer copies verbatim — it cannot be an ESM module with relative imports.
- **`tools/web-demo/`** replaces `tools/q5-smoke-extension/`. Same idea (a real-device/browser harness for the acceptance smoke), adapted to a webpage instead of an unpacked MV3 extension. See §6.2.
- Everything else — Nx + bun + tsup, `.releaserc.json` structure, `ci.yml`, `tsconfig.base.json` (already includes `WebWorker` + `DOM` libs, perfect for us) — is **copied**, only paths/names changed.

### 1.2 The four publish-pipeline lessons — baked in from commit 1
`release.yml` is carried over from the extension SDK with these **non-negotiable** properties (copy the proven file, change only the package path in the version-assert step):
1. **npm ≥ 11.5.1 comes from Node 24's bundle — never self-upgrade.** Use `actions/setup-node@v4` with `node-version: '24'`; do **NOT** `npm install -g npm@latest` (prunes sigstore mid-flight → breaks provenance). Keep the explicit `Assert npm supports trusted publishing (>= 11.5.1)` guard step.
2. **Explicit `--tag latest`** on publish (`npm publish --access public --tag latest`) in both the semantic-release `publishCmd` and the manual `publish-tag` recovery job.
3. **`repository` field REQUIRED in `packages/web/package.json`** (with `directory: "packages/web"`) — provenance/OIDC fails without it. This is a package-level field, easy to forget on a new repo.
4. **OIDC trusted publishing, no `NPM_TOKEN`.** `permissions: id-token: write` on the release job. **Action item for the human (not code):** register the npmjs.com **trusted publisher** for `@push-to/web` pointing at `push-to/web-sdk` + `.github/workflows/release.yml` **before the first release runs** — call this out to the lead; it's a manual npm setting, the pipeline can't self-provision it.
- Keep the **`workflow_dispatch` `publish-tag` recovery job** (semantic-release skips existing tags; this is the only way to re-publish a tagged-but-failed release).
- Keep the `PUSHTO_CORE_URL` secret wired into build steps (the SW/page need `CORE_URL` at build time).

### 1.3 `.releaserc.json` specifics
Copy verbatim, change:
- `repositoryUrl` → `https://github.com/push-to/web-sdk`
- `@semantic-release/exec` `prepareCmd`/`publishCmd` paths → `packages/web/...`
- `@semantic-release/git` assets → `["CHANGELOG.md", "packages/web/package.json"]`
- `@semantic-release/github` asset path → `packages/web/dist/**` (so `pushto-sw.js` is attached to every GitHub release — consumers who don't want npm can grab the SW from a release asset).

---

## 2. Module design — tree-shakeability + the page↔SW protocol

### 2.1 Public surface (the barrel, `src/index.ts`)
```ts
export { PushTo } from './lib/pushto';          // named class; also a default singleton (see below)
export type { InitOptions, SubscribeOptions, IdentifyOptions, User } from './lib/types';
export {
  PushToError, UnsupportedBrowserError, PermissionDeniedError,
  NotInitializedError, InvalidApiKeyError, ValidationError, RegistrationScopeError,
} from './lib/errors';
```
- **Tree-shakeability:** `sideEffects: false` in `packages/web/package.json`; pure ESM; no top-level side effects in any module; `tsup treeshake: true`; class methods lazily import nothing heavy. Consumers who only `import { PushTo }` don't pull error classes they don't reference (though in practice all are tiny).
- **Ergonomic default:** export both the `PushTo` class **and** a lazily-created default instance so the docs can show `import pushTo from '@push-to/web'; pushTo.init(...)` (matches the Research Brief §3.1 `pushTo.init(...)` sketch). Class export supports multiple instances / testing.

### 2.2 apiKey storage choice — **IndexedDB** (with rationale)
**Decision: IndexedDB in the SW, not Cache API, not localStorage.**
- `localStorage` — **excluded by constraint** (undefined in `ServiceWorkerGlobalScope`).
- **Cache API** — designed for `Request`/`Response` pairs; storing a bare string means faking a `Response`. Works, but semantically wrong and awkward to read back.
- **IndexedDB** — **chosen.** Available in SW global scope, async, durable across SW termination (solves RW2), a natural key/value store. One object store `kv` in DB `pushto`, key `apiKey`. Tiny wrapper in `sw-storage.ts` (open → put/get), no dependency.
- **What we store:** **only the apiKey** (a publishable key) and the `protocolVersion` seen. **No PII** — no email, no userId, no subscription object beyond what the browser already holds. (See §8.)

### 2.3 Page↔SW protocol (versioned)
`src/lib/protocol.ts` — the single typed contract for `postMessage`:
```ts
export const PROTOCOL_VERSION = 1;

export type InitMessage = {
  type: 'PUSHTO_INIT';
  protocolVersion: number;   // PROTOCOL_VERSION at build time of the PAGE sdk
  apiKey: string;
};
export type PushToMessage = InitMessage;   // room to grow (e.g. RESET) without breaking v1
```
- **Why version it (RW4):** the drop-in `pushto-sw.js` is copied to the consumer's server and updated on *their* cadence, independently of the npm page SDK. A page SDK and an SW file can drift by many versions. On `INIT`, the SW compares `msg.protocolVersion` to its own baked-in `PROTOCOL_VERSION`; on mismatch it `console.warn`s (best-effort, non-fatal) and still stores the apiKey if the message shape is understood. **Additive-only** changes within v1; a breaking message-shape change bumps to v2 and the SW handles both.
- **Message name namespaced** (`PUSHTO_INIT`) so it never collides with the consumer's own SW messaging.

### 2.4 CORE_URL in the SW bundle
The SW can't `import { CORE_URL }` at runtime (it's a standalone file). `tsup` inlines it: the `sw` entry is built with the same `env: { PUSHTO_CORE_URL }` injection, so `dist/pushto-sw.js` has the literal URL baked in. Consumers never configure a URL — they copy the file as-is. (Trade-off: a consumer on a self-hosted core would need to rebuild; acceptable for Phase 3, note in §9.)

### 2.5 SW responsibilities (`sw/pushto-sw.ts`) — dumb, best-effort
Standard Web Notification API, per Contract §3.5 (web SDK) + constraints:
- `install` → `self.skipWaiting()`
- `activate` → `event.waitUntil(self.clients.claim())`
- `message` → if `PUSHTO_INIT`: version-check, persist `apiKey` to IndexedDB.
- `push` → parse `event.data.json()`; `showNotification(title, { body, icon, badge, data })` where `data` carries the **opaque** `correlationId` + `link`. Optionally fire a best-effort `delivered` track (mirrors extension behavior; keep behind the same best-effort path).
- `notificationclick` → `notification.close()`; `clients.openWindow(data.link)`; **best-effort** `POST /notifications/track { correlationId, status:'clicked' }`.
- `notificationclose` → best-effort `POST /notifications/track { correlationId, status:'closed' }`.
- **Track call shape:** read `apiKey` from IndexedDB → `fetch(CORE_URL + '/notifications/track', { method:'POST', keepalive:true, headers:{ Authorization:'Bearer '+apiKey, 'Content-Type':'application/json' }, body: JSON.stringify({ correlationId, status }) })`. **No await-chain retry, no `.json()` on the response, swallow errors** (RW5). Wrap in `event.waitUntil(...)` so the SW isn't killed before the fetch flushes.
- **`correlationId` is opaque** — SW never parses `pt:<kind>:<id>:<sub>`; it echoes verbatim. (Kind-agnostic, exactly like the extension SW — Contract §3.5.)

### 2.6 Module boundaries (why each file exists)
- `vapid.ts` — isolates the `/vapid-keys` fetch + base64→Uint8Array (copied from proven extension code) so `subscribe.ts` stays readable and this is unit-testable in isolation.
- `subscribe.ts` — the orchestration (§3), pure functions taking a registration + apiKey, easy to mock.
- `protocol.ts` / `errors.ts` / `types.ts` — zero-runtime-cost type/const modules; keep the public class thin.
- `pushto.ts` — the stateful client (holds `apiKey`, `swRegistration`, a `ready` promise); the only stateful module.

---

## 3. `subscribe()` flow (the critical path)

`init({ apiKey, swPath })` (synchronous-ish, returns a `ready` promise):
1. Feature-detect: `('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window)` → else `UnsupportedBrowserError`.
2. Store `apiKey` in the instance. Register the SW: `navigator.serviceWorker.register(swPath ?? '/pushto-sw.js', { scope: '/' })`. If the resolved `registration.scope` isn't origin-root → `RegistrationScopeError` (with the `Service-Worker-Allowed: /` hint) (RW1).
3. **Do NOT fetch VAPID here.** D-1 makes `/vapid-keys` auth-required and we already have the apiKey, but fetching lazily in `subscribe()` keeps `init()` cheap and avoids a network call for pages that never subscribe. (State the trade-off: eager fetch would shave latency off the first `subscribe()`; lazy keeps init side-effect-light. **Choose lazy**, cache the key on the instance after first fetch.)
4. `init` resolves the `ready` promise once the SW is registered.

`subscribe({ userId?, email? })` — **must be called from a user gesture** (RW3):
1. `await this.ready` (throw `NotInitializedError` if `init` was never called) (RW6).
2. **Permission:** `await Notification.requestPermission()`; if `!== 'granted'` → `PermissionDeniedError`.
3. **VAPID:** lazily `GET /vapid-keys` with `Authorization: Bearer <apiKey>` → read **bare `publicVapidKey`** (Contract §1) → `urlBase64ToUint8Array`. 401 → `InvalidApiKeyError`.
4. **Push subscribe:** `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`.
5. **Register with core:** `POST /subscriptions` with body:
   ```jsonc
   {
     "subscription": <PushSubscription.toJSON()>,   // { endpoint, keys:{p256dh,auth} }
     "anonymousId": <persisted device uuid>,         // generated + stored client-side (IndexedDB), mirrors extension
     "browserLanguage": navigator.language,
     "context": { "url": location.origin },
     "channel": "website",                            // Wave 0
     "user": { "id": userId, "email": email }         // both optional; omit empties (see §4 precedence)
   }
   ```
   401 → `InvalidApiKeyError`; 422 → `ValidationError`; 504 → single retry w/ backoff (Contract §0.3, subscribe-only).
6. **Hand the apiKey to the SW:** `registration.active.postMessage({ type:'PUSHTO_INIT', protocolVersion: PROTOCOL_VERSION, apiKey })`. Idempotent — safe to re-send on every `subscribe()`. This is what lets the SW call `/notifications/track` with **no page round-trip** (Research Brief §3.1).
7. Resolve — the caller is now a subscriber; tracking is automatic thereafter.

**`anonymousId`:** generate a `crypto.randomUUID()` on first subscribe, persist in IndexedDB (page side), reuse — gives the anonymous/device identity the contract expects (Contract §2 body `anonymousId`).

---

## 4. `identify()` semantics vs `subscribe({ userId })`

**Contract §2 precedence: `user.id` → `user.email` → `anonymousId`.** The SDK exposes two entry points that both feed that same resolution:

- **`subscribe({ userId?, email? })`** — the *first* association at opt-in time. Sends `user:{ id?, email? }` in the `POST /subscriptions` body. If both omitted → fully anonymous (resolves to `anonymousId`); valid path.
- **`identify({ userId, name? })`** — called **later**, when an anonymous or email-only visitor logs in and you now know their stable id. Semantically: *"attach/upgrade the current device's subscription to this known user."*

**How `identify()` is implemented (no new endpoint):** re-`POST /subscriptions` with the **same** `subscription` + `anonymousId` for the current device, now carrying `user:{ id: userId, name }`. Because core upserts keyed on the subscription/device and `upsertUser` tolerates the id, this **re-associates** the existing subscription to the known user — precedence `id > email > anonymousId` means supplying `id` promotes the record. This reuses the existing subscribe machinery; **no `/identify` path** (honors the 1:1 proxy contract — there is no `identify` edge function).

**Precedence in one place:** a small `resolveUser({ userId, email, name })` helper builds the `user` object, dropping `undefined` fields, so both methods produce contract-shaped bodies. Edge resolves identity server-side; the SDK just forwards.

**Ordering guarantee:** `identify()` requires a prior successful `subscribe()` (there must be a device subscription to attach). If called before subscribe → `NotInitializedError`-style guard (`"call subscribe() before identify()"`). Document this.

> Open question for the lead: should `identify()` be callable *before* `subscribe()` and cache the identity to apply at the next subscribe? **Recommendation: no** for Wave 2 (keep it simple; identity-before-subscribe is a rare flow). Flagging as a deliberate simplification.

---

## 5. Error surface (typed, never raw throws)

`src/lib/errors.ts` — all extend a base `PushToError` (has `.name`, `.code`, optional `.cause`, `.status`):

| Error class | Thrown when | `code` |
|---|---|---|
| `UnsupportedBrowserError` | no `serviceWorker` / `PushManager` / `Notification` | `unsupported_browser` |
| `PermissionDeniedError` | `Notification.requestPermission()` ≠ `granted` (denied/default) | `permission_denied` |
| `NotInitializedError` | `subscribe`/`identify` before `init` (or `identify` before `subscribe`) | `not_initialized` |
| `RegistrationScopeError` | SW registered but scope ≠ origin-root (missing `Service-Worker-Allowed: /`) | `registration_scope` |
| `InvalidApiKeyError` | 401 `invalid_token` from `/vapid-keys` or `/subscriptions` | `invalid_api_key` |
| `ValidationError` | 422 `validation_error` from `/subscriptions` (SDK payload bug) | `validation_error` |
| `PushToError` (base) | network failures, 5xx after retry, unexpected | `unknown` |

- **All public methods reject with one of these** — never a raw `fetch`/DOM exception. Each carries a human message + a `docs`-friendly `code`.
- **Track errors are NOT surfaced** — the SW swallows them (best-effort). No error class crosses the SW boundary to the page.
- **404 on track is expected** (ownership miss is deliberate, Contract §3.3) → SW ignores, no retry, no error (RW5).

---

## 6. Test strategy

### 6.1 Unit tests — `bun test`, mocked SW/push APIs (mirrors extension SDK's `mv3-durability.test.ts`)
Follow the proven pattern: `installMocks()` that fakes `navigator.serviceWorker`, `Notification`, `PushManager`, `self` (`ServiceWorkerGlobalScope`), `indexedDB`, and `fetch` (records `{url, body}`), reset between tests. Excluded from `tsc` gate via `tsconfig.json` `**/*.test.ts` exclude (same as extension). Coverage:
- **`subscribe()` happy path:** permission granted → VAPID fetched (reads bare `publicVapidKey`) → `pushManager.subscribe` called → `POST /subscriptions` body asserts `channel:'website'`, correct `user`, `anonymousId` present, `Authorization: Bearer`.
- **Anonymous path:** `subscribe()` with no args → `user` omitted/empty, still succeeds.
- **`identify()`** re-POSTs with `user.id` + `name`, reuses same `anonymousId`/subscription.
- **Error mapping:** permission denied → `PermissionDeniedError`; 401 → `InvalidApiKeyError`; 422 → `ValidationError`; unsupported globals → `UnsupportedBrowserError`; non-root scope → `RegistrationScopeError`; subscribe-before-init → `NotInitializedError`.
- **Protocol:** `subscribe()` posts a well-formed `PUSHTO_INIT` with `PROTOCOL_VERSION` + apiKey.
- **SW unit tests** (import `sw/pushto-sw.ts` handlers directly against mocked `self`):
  - `INIT` message → apiKey persisted to (mock) IndexedDB.
  - `push` → `showNotification` called with `data.correlationId` passed through untouched.
  - `notificationclick` → `clients.openWindow(link)` + `fetch(/notifications/track)` with **verbatim** `correlationId` + `status:'clicked'`, `keepalive:true`, no `.json()` read.
  - `notificationclose` → track `status:'closed'`.
  - **Best-effort:** track `fetch` rejects / returns 404 → **no throw, no retry** (assert single fetch call).
  - **Opacity:** a `pt:b:42:5678` token is echoed byte-for-byte (SW never parses).

### 6.2 Local demo harness — e2e smoke against live core (`tools/web-demo/`)
A static page + the built `dist/pushto-sw.js` served at root (a tiny `bun`/`python -m http.server` with `Service-Worker-Allowed: /`), that:
- Loads the built SDK, calls `init({ apiKey, swPath:'/pushto-sw.js' })`, has a **"Subscribe" button** (satisfies the user-gesture requirement) and an **"Identify" button**.
- Manual/real-browser smoke steps in `tools/web-demo/STEPS.md` (mirrors `q5-smoke-extension/STEPS.md`): subscribe → confirm subscriber row in core → trigger a broadcast from core (admin/dashboard side) → confirm the notification renders → click it → **assert a `track_broadcasts` row with `status:'clicked'`** and close → `status:'closed'`. **Gated on Wave 0 being live (A1).**
- **Owner: test-engineer**, run on a real browser (Chrome + one non-Chromium if feasible) before the guide (Wave 3) ships. This is the Wave 2 AC evidence.

**No mocked network in the e2e** — it hits the real `customer-api` proxy so it exercises auth + `channel:'website'` + the Wave 0 token end-to-end.

---

## 7. Task breakdown (tickets)

T-numbered to match commit history. Owners: **sdk-eng** = an engineer owning this repo (spawn as `edge-functions-engineer`-class generalist or a dedicated web-sdk engineer; **flag to lead** — see note), **test** = test-engineer, **sec** = security-auditor (review-only).

> **Owner note for the lead:** the roster has no "web-sdk engineer." Recommend the lead spawn a dedicated **sdk engineer** teammate for `~/dev/push-to/web-sdk` (this repo is outside `core`; `edge-functions-engineer`/`customer-api-engineer` are scoped to core paths). I've written tickets to be engineer-agnostic.

| Ticket | Title | Owner | Depends on | Acceptance criteria |
|---|---|---|---|---|
| **W2-1** | **Repo scaffold + proven pipeline** | sdk-eng | — (lead approves this plan) | Nx+bun+tsup skeleton mirrors extension-sdk; `packages/web/package.json` has `repository` field, `sideEffects:false`, `exports` map; `release.yml` carries the four lessons (node24/no self-upgrade, `--tag latest`, repository field, OIDC + `publish-tag` recovery); `ci.yml` runs `nx affected -t lint test build`; `bun run build` produces `dist/index.{js,cjs,d.ts}` **and** `dist/pushto-sw.js`. **No secrets committed.** Human TODO documented: register npm trusted publisher for `@push-to/web`. |
| **W2-2** | **Page SDK core: `init` + errors + protocol + vapid** | sdk-eng | W2-1 | `init({apiKey,swPath})` feature-detects, registers SW at scope `/`, exposes `ready`; typed errors (§5) implemented; `protocol.ts` with `PROTOCOL_VERSION`; `vapid.ts` reads bare `publicVapidKey`. Unit tests for init/error mapping green. `deno`-equivalent `tsc --noEmit` (via nx typecheck) clean. |
| **W2-3** | **`subscribe()` + `identify()` flows** | sdk-eng | W2-2 | `subscribe({userId?,email?})` does permission→VAPID→`pushManager.subscribe`→`POST /subscriptions` with `channel:'website'` + precedence-correct `user`, then posts `PUSHTO_INIT` to SW; `identify({userId,name?})` re-associates via re-POST; anonymous path works; 401/422/504 mapped. Unit tests (§6.1 page) green. |
| **W2-4** | **Drop-in `pushto-sw.js` + IndexedDB storage** | sdk-eng | W2-2 (protocol/const) | `sw/pushto-sw.ts` builds to standalone `dist/pushto-sw.js` (IIFE, CORE_URL inlined); implements install/activate/message(INIT→IndexedDB)/push/notificationclick/notificationclose; track calls best-effort (`keepalive`, no retry, no body read), `correlationId` echoed opaquely. SW unit tests (§6.1 SW) green including opacity + no-retry-on-404. |
| **W2-5** | **Demo harness + live e2e smoke** | test | W2-3, W2-4, **Wave 0 live (A1)** | `tools/web-demo/` static page + STEPS.md; real-browser run: subscribe→subscriber row in core; broadcast→renders; click→`track_broadcasts` `clicked`; close→`closed`; **no NaN/FK/ownership errors in core logs**. Evidence (screenshots/log excerpts) recorded for Wave 2 PRD AC. |
| **W2-6** | **Security review + README quickstart** | sec + sdk-eng | W2-3, W2-4 | security-auditor confirms: apiKey is publishable/non-admin, SW stores **only** apiKey (no PII), no `customer_id` ever sent, track best-effort can't leak cross-tenant (404 ownership miss handled), no secrets in bundle/repo, deps clean. README documents `npm i`, copy `pushto-sw.js` to root + `Service-Worker-Allowed:/`, `init/subscribe/identify`, user-gesture requirement, error table. |

**Mapping to Wave 2 PRD ACs:**
- *"npm i @push-to/web, drop pushto-sw.js at root, init+subscribe, appear as subscriber"* → W2-1..W2-4 build it, **W2-5** proves it.
- *"broadcast renders, click/close write track_broadcasts via SW (Wave 0 token)"* → **W2-4** (SW) + **W2-5** (proof).
- *"published to npm as ESM, tree-shakeable, typed"* → **W2-1** (`sideEffects:false`, ESM exports, DTS) + the proven release pipeline.

**Parallelism:** W2-3 and W2-4 can run in parallel after W2-2 (different files: `lib/*` vs `sw/*`) — no file conflicts. W2-5 joins them; W2-6 reviews.

---

## 8. Security notes

- **apiKey exposure model (state the assumptions):** the `apiKey` is a **publishable, non-admin client key** by design — it lives in shipped client JS and in the SW's IndexedDB. This is the intended model (like a Stripe publishable key or Resend's token gate): its capability is **register a subscription** and **best-effort track**, both **tenant-scoped server-side by Unkey `externalId`** (the SDK never sends `customer_id`; Contract §0.1). **Assumptions that must hold** (flag to security-auditor):
  1. The SDK key carries **no `admin` permission** (admin endpoints are out of the SDK surface — Contract §0.1). If a customer ever ships an admin key in web JS, that's a customer misuse; docs must warn.
  2. Abuse ceiling of a leaked publishable key = spammy subscription rows / bogus track events **within that one tenant** — no cross-tenant reach. Rate-limiting/abuse controls are **core-side** (out of Wave 2 scope; note for Phase 4).
- **No PII in SW storage beyond what's needed:** IndexedDB holds **only the apiKey** (+ `protocolVersion`). **No email, no userId, no name** are persisted in the SW. User identity travels only in the `POST /subscriptions` request body from the page and is stored server-side; the SW never needs it (it only echoes the opaque `correlationId`). The page-side `anonymousId` is a random device UUID (not PII).
- **Opaque correlation token:** the SW treats `pt:<kind>:<id>:<sub>` as an opaque string — it never parses, logs-in-full, or derives tenant info from it. Resolution + tenant-ownership enforcement is entirely core-side (Contract §3.3). This keeps the client dumb and the isolation server-authoritative.
- **Best-effort track can't be weaponized:** no retry loop on 404 (RW5) prevents a leaked/hostile token from driving a request storm; `keepalive` fetches are fire-and-forget.
- **No secrets in the bundle:** only `CORE_URL` (public) is inlined at build. `PUSHTO_CORE_URL` is a build env, not a secret value. Verify no `.env` is committed (`.gitignore` covers it).
- **security-auditor sign-off (W2-6)** is required before Wave 2 ships — same gate the contract mandates for anything touching auth/tenancy/push delivery.

---

## 9. Deliberate simplifications & deferrals (call out the boring choice)
- **No framework wrappers** (React/Vue hooks) — vanilla TS only. Add later if demand appears.
- **No runtime-configurable `CORE_URL`** — baked at build (matches extension SDK). Self-hosted-core consumers rebuild. Revisit only if a self-host customer appears.
- **Lazy VAPID fetch** (in `subscribe`, not `init`) — one fewer network call for non-subscribing pages; small first-subscribe latency cost, accepted.
- **`identify()` requires prior `subscribe()`** — no identity-before-subscribe caching. Simpler; revisit if a real flow needs it.
- **No client-side rate-limiting / dedup of track events** beyond the SW's natural one-event-per-interaction — abuse controls are core-side (Phase 4).
- **Cache API not used** — IndexedDB is the single storage mechanism (simpler mental model than mixing two).

These are flagged so the lead can veto any that under-serve a real requirement — but each is the smaller, boring option that satisfies the Wave 2 ACs without speculative abstraction.

---

## 10. What I need from the lead before code starts
1. **Approve this plan** (plan-approval gate) — no code until then.
2. **Confirm A1 (Wave 0 live)** and the timing of the W2-5 e2e smoke.
3. **Spawn/assign a web-sdk engineer** (roster gap — see §7 owner note).
4. **Human TODO owner** for registering the npm **trusted publisher** for `@push-to/web` (manual npm setting; blocks first release, not development).
5. Ratify the §4 open question (identify-before-subscribe: recommend **no**).
