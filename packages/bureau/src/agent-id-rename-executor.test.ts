import { describe, expect, it } from 'bun:test';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';

import { createAgentIdRenameExecutor } from './agent-id-rename-executor.ts';
import { createAgentIdRenameStore } from './agent-id-rename-store.ts';

const HASH = 'a'.repeat(64);
const TARGET = {
  hash: 'b'.repeat(64),
  inputHash: 'c'.repeat(64),
  text: 'target bytes',
  referenceDocuments: [],
} as const;

describe('saved-agent identifier executor', () => {
  it('publishes, rewrites, retires, and then replays the durable receipt', async () => {
    const calls: string[] = [];
    const executor = createAgentIdRenameExecutor(
      createAgentIdRenameStore(textValueStore(new MemoryStorage())),
      {
        capture: async () => void calls.push('capture'),
        validateTarget: async () => void calls.push('validate'),
        publishTarget: async () => void calls.push('publish'),
        rewriteDependents: async () => void calls.push('rewrite'),
        retireSource: async () => void calls.push('retire'),
      },
    );

    expect(await executor.rename('old-id', 'new-id', HASH)).toMatchObject({
      from: 'old-id',
      to: 'new-id',
      phase: 'cutover',
    });
    expect(calls).toEqual(['capture', 'validate', 'publish', 'rewrite', 'retire']);
    await executor.rename('old-id', 'new-id', HASH);
    expect(calls).toEqual(['capture', 'validate', 'publish', 'rewrite', 'retire']);
  });

  it('resumes after target publication without publishing it twice', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    const prepared = await store.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH });
    await store.advance(prepared, 'target-published');
    const calls: string[] = [];
    const executor = createAgentIdRenameExecutor(store, {
      capture: async () => void calls.push('capture'),
      validateTarget: async () => void calls.push('validate'),
      publishTarget: async () => void calls.push('publish'),
      rewriteDependents: async () => void calls.push('rewrite'),
      retireSource: async () => void calls.push('retire'),
    });

    await executor.rename('old-id', 'new-id', HASH);
    expect(calls).toEqual(['capture', 'rewrite', 'retire']);
  });

  it('refuses a retry that changes the journaled edited target', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    const executor = createAgentIdRenameExecutor(store, {
      capture: async () => undefined,
      validateTarget: async () => undefined,
      publishTarget: async () => undefined,
      rewriteDependents: async () => undefined,
      retireSource: async () => undefined,
    });

    await executor.rename('old-id', 'new-id', HASH, TARGET);
    expect(
      await throwingRejectionOf(
        executor.rename('old-id', 'new-id', HASH, { ...TARGET, text: 'other target bytes' }),
      ),
    ).toThrow('another target payload');
  });

  it('releases only a prepared receipt when target validation refuses before publication', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    const executor = createAgentIdRenameExecutor(store, {
      capture: async () => undefined,
      validateTarget: async () => {
        throw new Error('target has retained history');
      },
      publishTarget: async () => {
        throw new Error('must not publish');
      },
      rewriteDependents: async () => undefined,
      retireSource: async () => undefined,
    });

    expect(await throwingRejectionOf(executor.rename('old-id', 'new-id', HASH))).toThrow(
      'retained history',
    );
    expect(await store.get('old-id')).toBeUndefined();
    expect(await store.get('new-id')).toBeUndefined();
  });

  it('restarts from its cutover journal after the source has retired', async () => {
    const store = createAgentIdRenameStore(textValueStore(new MemoryStorage()));
    const prepared = await store.reserve({ from: 'old-id', to: 'new-id', sourceHash: HASH });
    const published = await store.advance(prepared, 'target-published');
    await store.advance(published, 'cutover');
    const calls: string[] = [];
    const executor = createAgentIdRenameExecutor(store, {
      capture: async () => void calls.push('capture'),
      validateTarget: async () => void calls.push('validate'),
      publishTarget: async () => void calls.push('publish'),
      rewriteDependents: async () => void calls.push('rewrite'),
      retireSource: async () => void calls.push('retire'),
    });

    await executor.rename('old-id', 'new-id', HASH);
    expect(calls).toEqual(['retire']);
  });
});
