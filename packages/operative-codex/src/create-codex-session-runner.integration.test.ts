import { CodexAppServerClient } from '@lostgradient/codex-app-server';
import type { ExternalTurnInput } from '@lostgradient/operative';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCodexSessionRunner } from './create-codex-session-runner.ts';

const SCRIPTED_APP_SERVER = fileURLToPath(
  new URL('../../codex-app-server/src/fake-app-server.test-support.ts', import.meta.url),
);

const outcome = await outcomeOf(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'operative-codex-runner-'));
  try {
    const runner = createCodexSessionRunner({
      directory,
      model: 'gpt-5',
      client: {
        codexHome: directory,
        executable: process.execPath,
        prefixArguments: [SCRIPTED_APP_SERVER],
      },
      start: (options) => CodexAppServerClient.start(options),
    });
    const requests: string[] = [];
    const input: ExternalTurnInput = {
      runId: 'first-run',
      sessionId: 'context',
      message: 'approve-file',
      history: new Conversation().current,
      state: undefined,
      approvals: {
        request: async ({ action }) => {
          requests.push(action);
          return 'deny';
        },
      },
      claimInput: async () => [],
      signal: new AbortController().signal,
    };
    const first = await Array.fromAsync(runner.runTurn(input));
    expect(requests).toEqual(['file-change']);
    expect(first).toContainEqual({
      type: 'message',
      text: '{"decision":"decline"}',
      forkPoint: { threadId: 'thread-1', lastTurnId: 'turn-1' },
    });
    const note = await Array.fromAsync(
      runner.runTurn({
        ...input,
        runId: 'denial-note',
        approvals: {
          request: async () => 'deny',
          requestDecision: async () => ({ outcome: 'deny', reason: 'Keep the reviewed draft.' }),
        },
      }),
    );
    expect(note).toContainEqual({
      type: 'message',
      text: 'steered:Approval denied. The operator’s reason: Keep the reviewed draft.',
    });
    expect(note).toContainEqual({
      type: 'message',
      text: '{"decision":"decline"}',
      forkPoint: { threadId: 'thread-2', lastTurnId: 'turn-1' },
    });
    const checkpoint = first.at(-1);
    if (checkpoint?.type !== 'state') throw new Error('Missing the thread checkpoint.');

    const next = await Array.fromAsync(
      runner.runTurn({
        ...input,
        runId: 'second-run',
        message: 'hold',
        state: checkpoint.state,
        claimInput: async (deliver) =>
          (await deliver?.('Use the new notes.')) === true ? ['Use the new notes.'] : [],
      }),
    );
    expect(next[0]).toEqual({ type: 'state', state: { threadId: 'thread-1' } });
    expect(next).toContainEqual({
      type: 'message',
      text: 'steered:Use the new notes.',
      forkPoint: { threadId: 'thread-1', lastTurnId: 'turn-1' },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the runner answers a native approval, forwards a denial note and steers a resumed thread', () =>
  rethrow(outcome));
