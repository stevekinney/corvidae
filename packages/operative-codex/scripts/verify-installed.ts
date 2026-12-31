import { $ } from 'bun';
import { join } from 'node:path';
import { catalog } from '../../../package.json';

/**
 * Runs the installed delegation tool on Node and Bun with no Codex on the machine: a supplied client
 * completes one turn, and the default client is the installed Codex App Server's own. Neither needs
 * the A2A SDK, which a type imported as a value would load.
 */
export async function verifyInstalledCodex(consumer: string): Promise<void> {
  const runtime = join(consumer, 'verify-codex.mjs');
  await Bun.write(
    runtime,
    `
    import assert from 'node:assert/strict';
    import { join } from 'node:path';
    import { CodexBinaryNotFoundError } from '@lostgradient/codex-app-server';
    import { createChildRunRegistry } from '@lostgradient/operative';
    import { createCodexDelegationTool } from '@lostgradient/operative-codex';

    const directory = import.meta.dirname;
    const approvals = { request: () => assert.fail('Nothing here asks for an approval.') };
    const journal = { read: async () => undefined, write: async () => {} };
    const run = (tool, input) => {
      const childRegistry = createChildRunRegistry();
      return tool.rawExecute(input, {
        signal: new AbortController().signal,
        progress() {},
        executionContext: { childRegistry, childEventEmitter: new EventTarget(), parentRunId: 'run' },
      });
    };

    const calls = [];
    const turn = { id: 'turn-1', status: 'completed', error: null, items: [] };
    const supplied = createCodexDelegationTool({
      name: 'codex',
      directories: { app: directory },
      approvals,
      journal,
      start: async () => ({
        startThread: async ({ cwd }) => ({
          id: 'thread-1',
          startTurn: async (task) => {
            calls.push({ cwd, task });
            return {
              id: turn.id,
              result: Promise.resolve({ status: 'completed', turn }),
              interrupt: async () => {},
              async *[Symbol.asyncIterator]() {
                const item = { type: 'agentMessage', id: 'message-1', text: 'Done.' };
                yield { method: 'item/completed', params: { item, threadId: 'thread-1', turnId: turn.id } };
                yield { method: 'turn/completed', params: { threadId: 'thread-1', turn } };
              },
            };
          },
        }),
        close: async () => void calls.push('close'),
      }),
    });
    const result = await run(supplied, { task: 'Check the tests', directory: 'app' });
    assert.equal(result.message, 'Done.');
    assert.equal(result.threadId, 'thread-1');
    assert.deepEqual(calls, [{ cwd: directory, task: 'Check the tests' }, 'close']);
    // A directory the host did not name starts nothing.
    assert.deepEqual(await run(supplied, { task: 'Check', directory: 'other' }), { status: 'refused' });
    assert.equal(calls.length, 2);

    const own = createCodexDelegationTool({
      name: 'codex',
      directories: { app: directory },
      approvals,
      journal,
      client: { executable: join(directory, 'no-such-codex') },
    });
    await assert.rejects(run(own, { task: 'Check', directory: 'app' }), CodexBinaryNotFoundError);
  `,
  );
  await $`node ${runtime}`.cwd(consumer);
  await $`bun ${runtime}`.cwd(consumer);

  // Last, for the type check that follows: the journal's type is in Operative's `./a2a`, whose
  // declarations name an SDK only Weft lists as an optional peer. The runs above went without it.
  const sdk = '@a2a-js/sdk@' + catalog['@a2a-js/sdk'];
  await $`npm install --ignore-scripts --no-audit --no-fund ${sdk}`.cwd(consumer);
}
