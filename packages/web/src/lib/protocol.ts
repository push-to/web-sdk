// The single typed contract for page↔SW postMessage. Versioned so a drop-in
// pushto-sw.js (copied to the consumer's server, updated on their cadence) and
// the npm page SDK can drift safely. (PLAN §2.3 / RW4.)

import { PROTOCOL_VERSION } from './constants';

export { PROTOCOL_VERSION };

/** Namespaced message name so it never collides with the consumer's own SW messaging. */
export const INIT_MESSAGE_TYPE = 'PUSHTO_INIT';

/** Hands the apiKey (and the page SDK's protocol version) to the SW. */
export interface InitMessage {
  type: typeof INIT_MESSAGE_TYPE;
  /** PROTOCOL_VERSION baked into the PAGE sdk at build time. */
  protocolVersion: number;
  apiKey: string;
}

/** Room to grow (e.g. a future RESET) without breaking v1. */
export type PushToMessage = InitMessage;

/** Build a well-formed PUSHTO_INIT message stamped with the current protocol version. */
export function createInitMessage(apiKey: string): InitMessage {
  return { type: INIT_MESSAGE_TYPE, protocolVersion: PROTOCOL_VERSION, apiKey };
}
