// Drop-in PushTo service worker (source → dist/pushto-sw.js).
//
// Built to a single self-contained IIFE the consumer copies verbatim to their
// web root. It cannot import page modules at runtime, so CORE_URL is inlined
// from PUSHTO_CORE_URL at build (tsup) and PROTOCOL_VERSION is a literal here.
// sw-storage.ts is bundled in at build time.
//
// The SW is deliberately DUMB and best-effort (PLAN §2.5, Contract §3.5):
// it echoes `data.correlationId` verbatim — never parses the `pt:<kind>:…`
// token — and its track calls never retry, never read the response body, and
// swallow every error (a 404 ownership miss is expected, Contract §3.3).

declare const self: ServiceWorkerGlobalScope;

import { getApiKey, setApiKey } from './sw-storage';

const CORE_URL = process.env.PUSHTO_CORE_URL as string;
const TRACK_URL = `${CORE_URL}/notifications/track`;
/** Must match the page SDK's constants.ts PROTOCOL_VERSION (inlined; can't import). */
const PROTOCOL_VERSION = 1;
const INIT_MESSAGE_TYPE = 'PUSHTO_INIT';

interface NotificationData {
  correlationId?: string;
  link?: string;
}

/**
 * Best-effort engagement track. Fire-and-forget: keepalive so it flushes even
 * as the SW is torn down, NO retry, NEVER reads the body, swallows all errors
 * (network failure AND the deliberate 404 ownership miss). The correlationId is
 * echoed byte-for-byte — the SW never inspects the opaque token (PLAN §2.5 / RW5).
 */
export async function track(correlationId: unknown, status: string): Promise<void> {
  if (typeof correlationId !== 'string' || correlationId.length === 0) {
    return;
  }
  try {
    const apiKey = await getApiKey();
    if (!apiKey) {
      return;
    }
    await fetch(TRACK_URL, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ correlationId, status }),
    });
  } catch {
    // Best-effort: swallow. No retry, no logging of the token.
  }
}

export function handleInstall(): void {
  self.skipWaiting();
}

export function handleActivate(event: ExtendableEvent): void {
  event.waitUntil(self.clients.claim());
}

/** PUSHTO_INIT: version-check (warn, non-fatal), then persist the apiKey. */
export function handleMessage(event: ExtendableMessageEvent): void {
  const message = event.data;
  if (
    !message ||
    message.type !== INIT_MESSAGE_TYPE ||
    typeof message.apiKey !== 'string'
  ) {
    return;
  }
  if (message.protocolVersion !== PROTOCOL_VERSION) {
    // Non-fatal: the shape is understood, so still store the apiKey. A drop-in
    // pushto-sw.js updated on the consumer's cadence can legitimately differ.
    console.warn(
      `[pushto] page/service-worker protocol mismatch (page=${message.protocolVersion}, sw=${PROTOCOL_VERSION}). ` +
        'Copy the latest pushto-sw.js to your web root.',
    );
  }
  const protocolVersion =
    typeof message.protocolVersion === 'number' ? message.protocolVersion : PROTOCOL_VERSION;
  event.waitUntil(setApiKey(message.apiKey, protocolVersion));
}

/** push: render the notification and fire a best-effort `delivered` track. */
export function handlePush(event: PushEvent): void {
  if (!event.data) {
    return;
  }

  let payload: any;
  try {
    payload = event.data.json();
  } catch {
    return;
  }

  const options = payload?.options ?? {};
  // `data` carries the OPAQUE correlationId + link; passed through untouched.
  const data: NotificationData = options.data ?? payload?.data ?? {};
  const title: string = payload?.title ?? '';

  const notificationOptions: NotificationOptions = { data };
  if (options.body != null) notificationOptions.body = options.body;
  if (options.icon != null) notificationOptions.icon = options.icon;
  if (options.badge != null) notificationOptions.badge = options.badge;
  if (options.tag != null) notificationOptions.tag = options.tag;
  if (options.requireInteraction != null) {
    notificationOptions.requireInteraction = options.requireInteraction;
  }

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, notificationOptions),
      track(data.correlationId, 'delivered'),
    ]).then(() => undefined),
  );
}

/** notificationclick: close, open the deep link, best-effort `clicked` track. */
export function handleNotificationClick(event: NotificationEvent): void {
  event.notification.close();
  const data = (event.notification.data ?? {}) as NotificationData;

  const tasks: Promise<unknown>[] = [track(data.correlationId, 'clicked')];
  if (data.link) {
    tasks.push(Promise.resolve(self.clients.openWindow(data.link)));
  }
  event.waitUntil(Promise.all(tasks).then(() => undefined));
}

/** notificationclose: best-effort `closed` track. */
export function handleNotificationClose(event: NotificationEvent): void {
  const data = (event.notification.data ?? {}) as NotificationData;
  event.waitUntil(track(data.correlationId, 'closed'));
}

// Register at top-level so a cold SW woken purely by a push/click/close event
// has its listeners in place at dispatch time.
self.addEventListener('install', handleInstall);
self.addEventListener('activate', handleActivate);
self.addEventListener('message', handleMessage);
self.addEventListener('push', handlePush);
self.addEventListener('notificationclick', handleNotificationClick);
self.addEventListener('notificationclose', handleNotificationClose);
