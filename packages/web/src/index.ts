// Public barrel for @push-to/web.

import { PushTo } from './lib/pushto';

export { PushTo } from './lib/pushto';

export type { InitOptions, SubscribeOptions, IdentifyOptions, User } from './lib/types';

export {
  PushToError,
  UnsupportedBrowserError,
  PermissionDeniedError,
  NotInitializedError,
  InvalidApiKeyError,
  ValidationError,
  RegistrationScopeError,
} from './lib/errors';
export type { PushToErrorCode } from './lib/errors';

/**
 * Ergonomic default singleton so docs can show `import pushTo from '@push-to/web'`.
 * The named `PushTo` export supports multiple instances / testing. This
 * instance is a pure construction (no side effects), so `sideEffects: false`
 * lets bundlers tree-shake it away for consumers who only use the class.
 */
const pushTo = new PushTo();
export default pushTo;
