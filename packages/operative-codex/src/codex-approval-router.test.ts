import { describe, expect, it } from 'bun:test';

import { createCodexApprovalRouter, type CodexRoutedApproval } from './codex-approval-router.ts';

const command = { kind: 'command', itemId: 'item-1', startedAtMs: 0 } as const;

describe('the approval router', () => {
  it('routes a request to the one run that owns its thread and turn', async () => {
    const router = createCodexApprovalRouter();
    const asked: CodexRoutedApproval[] = [];
    const route = router.register('thread-1', async (request) => {
      asked.push(request);
      return 'accept';
    });
    route?.bindTurn('turn-1');
    const answer = await router.handlers.commandExecution?.(
      { ...command, threadId: 'thread-1', turnId: 'turn-1', command: 'ls', cwd: '/work' } as never,
      { requestId: 3 },
    );
    expect(answer).toBe('accept');
    expect(asked).toEqual([
      {
        threadId: 'thread-1',
        turnId: 'turn-1',
        requestId: '3',
        action: 'command',
        command: 'ls',
        cwd: '/work',
      },
    ]);
  });

  it('declines an unknown thread, another turn, and a request that names neither', async () => {
    const router = createCodexApprovalRouter();
    let asked = 0;
    const route = router.register('thread-1', async () => {
      asked += 1;
      return 'accept';
    });
    route?.bindTurn('turn-1');
    const ask = (params: object) =>
      router.handlers.commandExecution?.({ ...command, ...params } as never, { requestId: 1 });
    expect(await ask({ threadId: 'thread-2', turnId: 'turn-1' })).toBe('decline');
    expect(await ask({ threadId: 'thread-1', turnId: 'turn-2' })).toBe('decline');
    expect(await ask({ threadId: 'thread-1' })).toBe('decline');
    expect(await ask({ turnId: 'turn-1' })).toBe('decline');
    expect(asked).toBe(0);
  });

  it('waits for the turn a request arrived before, then declines when the route ends first', async () => {
    const router = createCodexApprovalRouter();
    const route = router.register('thread-1', async () => 'accept');
    const early = router.handlers.fileChange?.(
      { threadId: 'thread-1', turnId: 'turn-1', itemId: 'i', startedAtMs: 0 },
      { requestId: 5 },
    );
    route?.release();
    expect(await early).toBe('decline');
    expect(route?.released).toBe(true);
  });

  it('declines an answer that arrives after the route was released', async () => {
    const router = createCodexApprovalRouter();
    const answer = Promise.withResolvers<'accept'>();
    const route = router.register('thread-1', () => answer.promise);
    route?.bindTurn('turn-1');
    const asked = router.handlers.commandExecution?.(
      { ...command, threadId: 'thread-1', turnId: 'turn-1' } as never,
      { requestId: 1 },
    );
    route?.release();
    answer.resolve('accept');
    expect(await asked).toBe('decline');
  });

  it('refuses a second route on a thread, and a stale release leaves a newer route alone', async () => {
    const router = createCodexApprovalRouter();
    const first = router.register('thread-1', async () => 'accept');
    expect(router.register('thread-1', async () => 'decline')).toBeUndefined();
    first?.release();
    const second = router.register('thread-1', async () => 'cancel');
    expect(second).toBeDefined();
    second?.bindTurn('turn-9');
    // The first route is released again: it must not take the second one's place.
    first?.release();
    const answer = await router.handlers.commandExecution?.(
      { ...command, threadId: 'thread-1', turnId: 'turn-9' } as never,
      { requestId: 2 },
    );
    expect(answer).toBe('cancel');
  });

  it('carries a file change preview and no more than its path and diff', async () => {
    const router = createCodexApprovalRouter();
    const seen: CodexRoutedApproval[] = [];
    const route = router.register('thread-1', async (request) => {
      seen.push(request);
      return 'accept';
    });
    route?.bindTurn('turn-1');
    await router.handlers.fileChange?.(
      {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'i',
        startedAtMs: 0,
        grantRoot: '/w',
      },
      {
        requestId: 4,
        fileChange: { fileCount: 1, changes: [{ path: 'a.ts', diff: '+x', extra: 'dropped' }] },
      } as never,
    );
    expect(seen).toEqual([
      {
        threadId: 'thread-1',
        turnId: 'turn-1',
        requestId: '4',
        action: 'file-change',
        cwd: '/w',
        fileCount: 1,
        files: [{ path: 'a.ts', diff: '+x' }],
      },
    ]);
  });
});
