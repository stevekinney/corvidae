import type { CodexTurnEvent, CodexTurnResult } from '@lostgradient/codex-app-server';
import type { ExternalTurnInput } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';

import {
  createCodexSessionRunner,
  type CodexSessionRunnerOptions,
} from './create-codex-session-runner.ts';

const agentReply: CodexTurnEvent = {
  method: 'item/completed',
  params: {
    threadId: 'thread-1',
    turnId: 'turn-1',
    completedAtMs: 1,
    item: {
      type: 'agentMessage',
      id: 'reply-1',
      text: 'Ready.',
      phase: null,
      memoryCitation: null,
      moderation: null,
      delivery: null,
      questions: null,
    },
  },
};

function completed(): CodexTurnResult {
  return {
    status: 'completed',
    turn: {
      id: 'turn-1',
      rootTurnId: null,
      items: [],
      itemsView: 'full',
      status: 'completed',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
    },
  };
}

function input(overrides: Partial<ExternalTurnInput> = {}): ExternalTurnInput {
  return {
    runId: 'run',
    sessionId: 'context',
    message: 'Check the changelog.',
    history: new Conversation().current,
    state: undefined,
    approvals: { request: async () => 'deny' },
    claimInput: async () => [],
    signal: new AbortController().signal,
    ...overrides,
  };
}

function harness(
  result: CodexTurnResult | Error = completed(),
  notifications: readonly CodexTurnEvent[] = [agentReply],
) {
  const calls: string[][] = [];
  const steerReceived = Promise.withResolvers<void>();
  const start: NonNullable<CodexSessionRunnerOptions['start']> = async (options) => {
    calls.push(['client', options.codexHome ?? 'missing']);
    const done = Promise.withResolvers<CodexTurnResult>();
    const thread = {
      id: 'thread-1',
      async startTurn(message: unknown) {
        calls.push(['turn', String(message)]);
        return {
          id: 'turn-1',
          result: done.promise,
          async steer(message: unknown) {
            calls.push(['steer', String(message)]);
            steerReceived.resolve();
          },
          async interrupt() {
            calls.push(['interrupt']);
            steerReceived.resolve();
          },
          async *[Symbol.asyncIterator]() {
            await steerReceived.promise;
            yield* notifications;
            if (result instanceof Error) {
              done.reject(result);
              throw result;
            }
            done.resolve(result);
          },
        };
      },
    };
    return {
      startThread: async () => {
        calls.push(['start']);
        return thread;
      },
      resumeThread: async (id: string) => {
        calls.push(['resume', id]);
        return thread;
      },
      forkThread: async (id, parameters) => {
        calls.push(['fork', id, parameters?.lastTurnId ?? 'missing']);
        return { id: 'forked-thread' };
      },
      close: async () => {
        calls.push(['close']);
      },
    };
  };
  const runner = () =>
    createCodexSessionRunner({
      directory: '/workspace',
      model: 'gpt-5',
      client: { codexHome: '/codex-home' },
      start,
    });
  return { calls, runner };
}

describe('Codex session runner', () => {
  test('reports a native command start and completion with the same tool call', async () => {
    const command = {
      type: 'commandExecution' as const,
      id: 'command-1',
      command: 'pwd',
      cwd: '/workspace',
      pluginId: null,
      scriptPath: null,
      processId: null,
      source: 'agent' as const,
      status: 'inProgress' as const,
      commandActions: [],
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
    };
    const scope = { threadId: 'thread-1', turnId: 'turn-1' };
    const { runner } = harness(completed(), [
      { method: 'item/started', params: { ...scope, item: command, startedAtMs: 0 } },
      {
        method: 'item/completed',
        params: {
          ...scope,
          completedAtMs: 1,
          item: { ...command, status: 'completed', aggregatedOutput: '/workspace', exitCode: 0 },
        },
      },
      agentReply,
    ]);
    const events = await Array.fromAsync(
      runner().runTurn(
        input({
          claimInput: async (deliver) => {
            await deliver?.('Proceed.');
            return [];
          },
        }),
      ),
    );
    const commandRows = events.filter(
      (event) => event.type === 'tool-start' || event.type === 'tool',
    );
    expect(commandRows.map((event) => [event.type, event.call.id])).toEqual([
      ['tool-start', 'command-1'],
      ['tool', 'command-1'],
    ]);
    expect(commandRows[1]).toMatchObject({ output: { output: '/workspace', exitCode: 0 } });
  });

  test('saves the thread, steers the live turn, and reopens it with a new client', async () => {
    const { calls, runner } = harness();
    const first = await Array.fromAsync(
      runner().runTurn(
        input({
          claimInput: async (deliver) => {
            const message = 'Read the current entry only.';
            return (await deliver?.(message)) === true ? [message] : [];
          },
        }),
      ),
    );
    expect(first).toEqual([
      { type: 'state', state: { threadId: 'thread-1' } },
      {
        type: 'message',
        text: 'Ready.',
        forkPoint: { threadId: 'thread-1', lastTurnId: 'turn-1' },
      },
      { type: 'state', state: { threadId: 'thread-1', lastTurnId: 'turn-1' } },
    ]);
    const finalState = first.at(-1);
    if (finalState?.type !== 'state') throw new Error('Missing Codex thread state');
    await Array.fromAsync(runner().runTurn(input({ state: finalState.state })));
    expect(calls).toEqual([
      ['client', '/codex-home'],
      ['start'],
      ['turn', 'Check the changelog.'],
      ['steer', 'Read the current entry only.'],
      ['close'],
      ['client', '/codex-home'],
      ['resume', 'thread-1'],
      ['turn', 'Check the changelog.'],
      ['close'],
    ]);
  });

  test('keeps a reply from a failed turn without recording a fork point', async () => {
    const turn = completed().turn;
    const { runner } = harness({ status: 'failed', turn: { ...turn, status: 'failed' } });
    const turnEvents = runner().runTurn(
      input({
        claimInput: async (deliver) => ((await deliver?.('Carry on.')) ? ['Carry on.'] : []),
      }),
    );
    const events = turnEvents[Symbol.asyncIterator]();
    const opening = await events.next();
    expect(opening.value).toEqual({
      type: 'state',
      state: { threadId: 'thread-1' },
    });
    const reply = await events.next();
    expect(reply.value).toEqual({ type: 'message', text: 'Ready.' });
    expect(await rejectionOf(events.next())).toEqual(
      new Error('Codex ended the turn with status failed.'),
    );
  });

  test('keeps a completed reply if the App Server disconnects before turn completion', async () => {
    const disconnect = new Error('App Server disconnected.');
    const { runner } = harness(disconnect);
    const turnEvents = runner().runTurn(
      input({
        claimInput: async (deliver) => ((await deliver?.('Carry on.')) ? ['Carry on.'] : []),
      }),
    );
    const events = turnEvents[Symbol.asyncIterator]();
    await events.next();
    const reply = await events.next();
    expect(reply.value).toEqual({ type: 'message', text: 'Ready.' });
    expect(await rejectionOf(events.next())).toBe(disconnect);
  });

  test('forks through the selected turn rather than the latest turn in the thread', async () => {
    const { calls, runner } = harness();
    expect(
      await runner().fork?.({ threadId: 'source-thread', lastTurnId: 'selected-turn' }),
    ).toEqual({
      threadId: 'forked-thread',
    });
    expect(calls).toEqual([
      ['client', '/codex-home'],
      ['fork', 'source-thread', 'selected-turn'],
      ['close'],
    ]);
  });

  test('cancels an admitted turn before closing the App Server', async () => {
    const { calls, runner } = harness();
    const abort = new AbortController();
    const entered = Promise.withResolvers<void>();
    const result = Array.fromAsync(
      runner().runTurn(
        input({
          signal: abort.signal,
          claimInput: async () => {
            entered.resolve();
            return [];
          },
        }),
      ),
    );
    await entered.promise;
    abort.abort();
    await result;
    expect(calls.slice(-2)).toEqual([['interrupt'], ['close']]);
  });
});
