// VAPID key fetch + base64url decoding.
//
// Isolated from subscribe.ts so it is unit-testable on its own. The
// urlBase64ToUint8Array implementation is copied verbatim from the proven
// extension SDK (register-subscription.ts).

import { CORE_URL } from './constants';
import { InvalidApiKeyError, PushToError } from './errors';

/**
 * Fetch the platform public VAPID key and decode it to an application server key.
 *
 * Reads the **bare top-level `publicVapidKey`** — `/vapid-keys` is a documented
 * non-envelope carve-out (Contract §1); it does NOT return `{ data: … }`.
 *
 * @throws {InvalidApiKeyError} on 401.
 * @throws {PushToError} on network failure, non-401 error status, or a malformed body.
 */
export async function fetchApplicationServerKey(
  apiKey: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const url = `${CORE_URL}/vapid-keys`;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
    });
  } catch (error) {
    throw new PushToError(`Failed to reach PushTo to fetch the VAPID key at ${url}.`, {
      cause: error,
    });
  }

  if (response.status === 401) {
    throw new InvalidApiKeyError(undefined, { status: 401 });
  }

  if (!response.ok) {
    throw new PushToError(
      `Unexpected HTTP ${response.status} fetching the VAPID key.`,
      { status: response.status },
    );
  }

  let data: { publicVapidKey?: string };
  try {
    data = await response.json();
  } catch (error) {
    throw new PushToError('The VAPID key response was not valid JSON.', { cause: error });
  }

  // Contract §1 carve-out: bare top-level field, NOT wrapped in { data }.
  const publicVapidKey = data.publicVapidKey;
  if (!publicVapidKey) {
    throw new PushToError('The VAPID key response did not include a publicVapidKey.');
  }

  return urlBase64ToUint8Array(publicVapidKey);
}

/**
 * Decode a base64url application server key to the Uint8Array that
 * `PushManager.subscribe({ applicationServerKey })` expects.
 * (Copied verbatim from the proven extension SDK.)
 */
export function urlBase64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (b64.length % 4)) % 4);
  const base64 = (b64 + padding).replace(/\-/g, '+').replace(/_/g, '/');

  const rawData = globalThis.atob(base64);
  const outputArray = new Uint8Array(new ArrayBuffer(rawData.length));

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }

  return outputArray;
}
