// POST /subscriptions orchestration (PLAN §3 / §4). Kept as small pure-ish
// functions taking explicit params so they're unit-testable without a real
// browser: pushto.ts wires the browser-real collaborators.

import { CORE_URL } from './constants';
import { InvalidApiKeyError, PushToError, ValidationError } from './errors';
import type { User } from './types';

/**
 * Build the `user` object from the SDK inputs, dropping undefined fields so both
 * subscribe() and identify() produce contract-shaped bodies. Returns undefined
 * when nothing is known (the fully-anonymous path). Server-side precedence is
 * `id → email → anonymousId` (Contract §2.1).
 */
export function resolveUser(input: {
  userId?: string;
  email?: string;
  name?: string;
}): User | undefined {
  const user: User = {};
  if (input.userId !== undefined) user.id = input.userId;
  if (input.email !== undefined) user.email = input.email;
  if (input.name !== undefined) user.name = input.name;
  return Object.keys(user).length > 0 ? user : undefined;
}

export interface RegisterSubscriptionParams {
  apiKey: string;
  /** The `PushSubscription.toJSON()` value: { endpoint, keys:{p256dh,auth} }. */
  subscription: PushSubscriptionJSON;
  anonymousId: string;
  browserLanguage: string;
  /** The page origin — used by core as the default click link. */
  contextUrl: string;
  user?: User;
}

export interface PostSubscriptionOptions {
  /** Backoff before the single 504 retry (Contract §0.3, subscribe-only). */
  retryDelayMs?: number;
  /** Injectable delay (defaults to setTimeout) so tests stay fast/deterministic. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Register (or re-associate) the current device's subscription with core.
 * Always sends `channel: 'website'`. On 504 retries exactly once with backoff;
 * maps 401 → InvalidApiKeyError, 422 → ValidationError; never reads the body.
 */
export async function postSubscription(
  params: RegisterSubscriptionParams,
  options: PostSubscriptionOptions = {},
): Promise<void> {
  const url = `${CORE_URL}/subscriptions`;
  const body = JSON.stringify({
    subscription: params.subscription,
    anonymousId: params.anonymousId,
    browserLanguage: params.browserLanguage,
    context: { url: params.contextUrl },
    channel: 'website',
    ...(params.user ? { user: params.user } : {}),
  });

  const send = async (): Promise<Response> => {
    try {
      return await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body,
      });
    } catch (error) {
      throw new PushToError('Failed to reach PushTo to register the subscription.', {
        cause: error,
      });
    }
  };

  let response = await send();

  // 504 gateway_timeout: single retry with backoff (subscribe path only).
  if (response.status === 504) {
    const sleep = options.sleep ?? defaultSleep;
    await sleep(options.retryDelayMs ?? 500);
    response = await send();
  }

  if (response.status === 401) {
    throw new InvalidApiKeyError(undefined, { status: 401 });
  }
  if (response.status === 422) {
    throw new ValidationError(undefined, { status: 422 });
  }
  if (!response.ok) {
    throw new PushToError(
      `Unexpected HTTP ${response.status} registering the subscription.`,
      { status: response.status },
    );
  }
}
