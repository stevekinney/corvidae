/** The statements a list of 500 API keys takes, for the stores that answer a bulk read. */
import { MemoryStorage, storageBatch, type Storage } from '@lostgradient/storage';
import { expect } from 'bun:test';

import { createApiKeys } from '../api-keys.ts';

const target = { workspaceId: 'A', subject: 'warehouse' };
const policy = {
  authorizeManagement: async () => true,
  resolveAuthority: async (identity: typeof target) => ({ ...identity, scopes: ['read'] }),
};

/**
 * Fill the empty `storage` with 500 keys, some used and some revoked, list them, and check the
 * answer against single reads of the same bytes. `statements` holds the number of parameters of
 * each statement the store has sent, and the list must send fewer than 50.
 */
export async function expectListInBlocks(storage: Storage, statements: number[]): Promise<void> {
  using memory = new MemoryStorage();
  const single = createApiKeys({ storage: memory, ...policy, now: () => 1_000 });
  for (let index = 0; index < 500; index++) {
    const key = await single.issue('manager', { ...target, label: `${index}`, scopes: ['read'] });
    if (index % 2 === 0) await single.verify(key.secret);
    if (index % 5 === 0) await single.revoke('manager', { ...target, id: key.id });
  }
  const entries = await Array.fromAsync(memory.scan(''));
  await storageBatch(
    storage,
    entries.map(([key, value]) => ({ type: 'put', key, value })),
  );
  const expected = await single.list('manager', target);

  statements.length = 0;
  const listed = await createApiKeys({ storage, ...policy }).list('manager', target);

  expect(listed).toEqual(expected);
  expect(listed).toHaveLength(500);
  // The index, then five blocks of 100 records and five of 100 last uses.
  expect(statements).toHaveLength(11);
  expect(statements.length).toBeLessThan(50);
  expect(Math.max(...statements)).toBeLessThanOrEqual(100);
}
