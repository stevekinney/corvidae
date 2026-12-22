/**
 * The home's sealed credentials over an in-memory home, for the tests of the ChatGPT plan and its
 * routes (COR-3248): the same wiring the host uses, so a test starts from the real store.
 */
import type { AnswerEncryptionKeys } from '@lostgradient/bureau';

import { createHomeCredentials } from './home-credentials.ts';
import type { memoryHome } from './tool-source-memory-home.test-support.ts';

/** The owner every test home's records are bound to. */
export const TEST_OWNER = 'host-owner';

/** The sealed credentials of `home`, sealed with `keys`. */
export function homeCredentialsOver(
  home: ReturnType<typeof memoryHome>,
  keys: AnswerEncryptionKeys,
  now?: () => number,
) {
  return createHomeCredentials({
    bungalow: home.bungalow,
    keys,
    ownerId: TEST_OWNER,
    audience: 'deployment-1',
    ...(now === undefined ? {} : { now }),
  });
}
