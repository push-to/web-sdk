// Proof that the README quickstart snippets compile against the SHIPPED public
// types — packages/web/dist/index.d.ts, resolved via this dir's tsconfig
// `paths` map. If the README drifts from the real API, this fails to typecheck.
//
// Run (after `PUSHTO_CORE_URL=… bun run build`):
//   bunx tsc --noEmit -p tools/readme-check/tsconfig.json
//
// NOT part of the package build (it lives under tools/, outside packages/web/src).

import { PushTo } from '@push-to/web';
import pushToDefault from '@push-to/web';
import {
  PermissionDeniedError,
  InvalidApiKeyError,
  type InitOptions,
  type SubscribeOptions,
  type IdentifyOptions,
  type User,
} from '@push-to/web';

// README §2 — Initialize (named class)
async function initExample(): Promise<PushTo> {
  const pushTo = new PushTo();
  await pushTo.init({
    apiKey: 'pk_your_publishable_key',
    swPath: '/pushto-sw.js', // optional — this is the default
  });
  return pushTo;
}

// README §2 — default singleton
async function initDefault(): Promise<void> {
  await pushToDefault.init({ apiKey: 'pk_your_publishable_key' });
}

// README §3 — subscribe from a user gesture
function subscribeFromGesture(pushTo: PushTo): void {
  document.getElementById('subscribe')!.addEventListener('click', async () => {
    try {
      await pushTo.subscribe({ userId: 'user_123', email: 'jane@example.com' });
    } catch (error) {
      console.error('Subscribe failed:', error);
    }
  });
}

// README §3 — anonymous subscribe
async function subscribeAnonymous(pushTo: PushTo): Promise<void> {
  await pushTo.subscribe();
}

// README §4 — identify
async function identifyExample(pushTo: PushTo): Promise<void> {
  await pushTo.identify({ userId: 'user_123', name: 'Jane Doe' });
}

// README "Errors" — typed error handling
async function errorHandling(pushTo: PushTo): Promise<void> {
  try {
    await pushTo.subscribe();
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      // The user blocked notifications — show your own prompt/UI.
    } else if (error instanceof InvalidApiKeyError) {
      // Your publishable key was rejected — check init({ apiKey }).
    }
  }
}

// README "Options & types" — the documented shapes are the real ones
const initOptions: InitOptions = { apiKey: 'pk', swPath: '/pushto-sw.js' };
const subscribeOptions: SubscribeOptions = { userId: 'u', email: 'e@x.co' };
const identifyOptions: IdentifyOptions = { userId: 'u', name: 'n' };
const user: User = { id: 'u', name: 'n', email: 'e@x.co' };

// Mark everything used (noUnusedLocals) — this file is a compile-only proof.
void [
  initExample,
  initDefault,
  subscribeFromGesture,
  subscribeAnonymous,
  identifyExample,
  errorHandling,
  initOptions,
  subscribeOptions,
  identifyOptions,
  user,
];
