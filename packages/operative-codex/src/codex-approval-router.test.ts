import type { CodexApprovalHandlers } from '@lostgradient/codex-app-server';
import { describe, expect, it } from 'bun:test';

import { createCodexApprovalRouter } from './codex-approval-router.ts';

const command = (threadId: string, turnId: string) =>
  ({ threadId, turnId, itemId: 'i', startedAtMs: 0 }) as never;

describe('the approval router', () => {
  it('declines a request that names no registered thread, and asks nobody', async () => {
    const router = createCodexApprovalRouter();
    let asked = 0;
    router.register('thread-1', {
      commandExecution: async () => {
        asked += 1;
        return 'accept' as const;
      },
    });
    expect(
      await router.handlers.commandExecution?.(command('thread-2', 'turn-1'), { requestId: 1 }),
    ).toBe('decline');
    expect(asked).toBe(0);
  });

  it('holds a request that arrives before its turn is bound, then answers only that turn', async () => {
    const router = createCodexApprovalRouter();
    const route = router.register('thread-1', {
      commandExecution: async () => 'accept' as const,
    });
    const early = router.handlers.commandExecution?.(command('thread-1', 'turn-1'), {
      requestId: 5,
    });
    const other = router.handlers.commandExecution?.(command('thread-1', 'turn-2'), {
      requestId: 6,
    });
    route?.bindTurn('turn-1');
    expect(await early).toBe('accept');
    expect(await other).toBe('decline');
  });

  it('declines the answer to a request whose route ended while it waited', async () => {
    const router = createCodexApprovalRouter();
    const pending = Promise.withResolvers<'accept'>();
    const asked = Promise.withResolvers<void>();
    const route = router.register('thread-1', {
      commandExecution: () => {
        asked.resolve();
        return pending.promise;
      },
    });
    route?.bindTurn('turn-1');
    const answer = router.handlers.commandExecution?.(command('thread-1', 'turn-1'), {
      requestId: 1,
    });
    // The route ends after its handler was asked, so only the answer's own check can decline it.
    await asked.promise;
    route?.release();
    pending.resolve('accept');
    expect(await answer).toBe('decline');
  });

  it('declines the answer to a file change whose route ended while it waited', async () => {
    const router = createCodexApprovalRouter();
    const pending = Promise.withResolvers<'accept'>();
    const asked = Promise.withResolvers<void>();
    const route = router.register('thread-1', {
      fileChange: () => {
        asked.resolve();
        return pending.promise;
      },
    });
    route?.bindTurn('turn-1');
    const answer = router.handlers.fileChange?.(command('thread-1', 'turn-1'), { requestId: 1 });
    await asked.promise;
    route?.release();
    pending.resolve('accept');
    expect(await answer).toBe('decline');
  });

  it('declines a request that arrives after its route ended, and asks nobody', async () => {
    const router = createCodexApprovalRouter();
    let asked = 0;
    const route = router.register('thread-1', {
      commandExecution: async () => {
        asked += 1;
        return 'accept' as const;
      },
    });
    route?.bindTurn('turn-1');
    route?.release();
    expect(
      await router.handlers.commandExecution?.(command('thread-1', 'turn-1'), { requestId: 2 }),
    ).toBe('decline');
    expect(asked).toBe(0);
  });

  it('keeps a parked route answerable and lets a new route for the thread take its place', async () => {
    const router = createCodexApprovalRouter();
    const pending = Promise.withResolvers<'accept'>();
    const parked = router.register('thread-1', { commandExecution: () => pending.promise });
    parked?.bindTurn('turn-1');
    const waiting = router.handlers.commandExecution?.(command('thread-1', 'turn-1'), {
      requestId: 1,
    });
    // A thread has one live route: a second is refused until the first is parked.
    expect(router.register('thread-1', {})).toBeUndefined();
    parked?.park();
    const next = router.register('thread-1', {
      commandExecution: async () => 'decline' as const,
    });
    expect(next).toBeDefined();
    pending.resolve('accept');
    // The request the parked route already held is still answered by it.
    expect(await waiting).toBe('accept');
  });

  it('sends a resolved notification only to the route that took the request', async () => {
    const router = createCodexApprovalRouter();
    const heard: string[] = [];
    const handlers = (name: string): CodexApprovalHandlers => ({
      commandExecution: async () => 'accept' as const,
      resolved: () => void heard.push(name),
    });
    const first = router.register('thread-1', handlers('one'));
    const second = router.register('thread-2', handlers('two'));
    first?.bindTurn('turn-1');
    second?.bindTurn('turn-2');
    await router.handlers.commandExecution?.(command('thread-1', 'turn-1'), { requestId: 3 });
    router.handlers.resolved?.(3);
    // Another route's request that shares the id is not announced to the first.
    router.handlers.resolved?.(4);
    expect(heard).toEqual(['one']);
  });
});
