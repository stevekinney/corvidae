/**
 * The stored bytes of `eligibility-state` version 1. Homes already hold this record, so its key,
 * its fields and their order do not change without a new version.
 */
import { describe, expect, test } from 'bun:test';

import { createCredentialEligibilityStore } from './host-eligibility.ts';

const GOLDEN =
  '{"version":1,"generation":3,"blocked":{"[\\"owner\\",\\"workspace\\"]":2},"selections":{"chatgpt-plan":{"selectionId":"chatgpt-plan:3","connectionId":"chatgpt-plan","mode":"plan","billing":"plan","accountId":"account-1","generation":3}}}';

describe('the eligibility-state version 1 record', () => {
  test('is read from, and written back as, the same bytes under the same key', async () => {
    const written: [string, string, string | undefined][] = [];
    const store = createCredentialEligibilityStore({
      read: async (key) =>
        key === 'eligibility-state'
          ? { value: JSON.parse(GOLDEN) as unknown, revision: 'r1' }
          : undefined,
      write: async (key, value, revision) => {
        written.push([key, JSON.stringify(value), revision]);
        return { ok: true, revision: 'r2' };
      },
    });

    const { state, revision } = await store.read();
    await store.write(state, revision);

    expect(written).toEqual([['eligibility-state', GOLDEN, 'r1']]);
  });
});
