import type { CodexTurnEvent, CodexTurnResult, ThreadItem } from '@lostgradient/codex-app-server';
import { createAgent, stopWhen } from '@lostgradient/operative';
import { createCodexDelegationTool } from '@lostgradient/operative-codex';

import type { Host } from '~/src/host/host.ts';

export const CODEX_DELEGATION_AGENT = 'e2e:codex-delegator';
export const CODEX_REVIEW_COMMAND = 'bun test';

const TOOL = 'codex:delegate';
const FINISHED: CodexTurnResult = {
  status: 'completed',
  turn: {
    id: 'codex-proof-turn',
    rootTurnId: null,
    status: 'completed',
    error: null,
    items: [],
    itemsView: 'full',
    startedAt: null,
    completedAt: null,
    durationMs: null,
  },
};

/** `now` is the clock the child's start is recorded on: the host's `displayClock` in a capture. */
export function codexDelegationAgent(
  bureau: () => Host['bureau'],
  workspace: string,
  now?: () => number,
) {
  const delegate = createCodexDelegationTool({
    now,
    name: TOOL,
    childName: 'Codex',
    directories: { workspace },
    approvals: { request: (input) => bureau().childApprovals.request(input) },
    journal: {
      read: (key) => bureau().peerCalls.read(key),
      write: (key, result) => bureau().peerCalls.write(key, result),
    },
    async start(options) {
      const closing = Promise.withResolvers<void>();
      const threadId = crypto.randomUUID();
      const turnId = FINISHED.turn.id;
      function finished(item: ThreadItem): CodexTurnEvent {
        return {
          method: 'item/completed',
          params: { item, threadId, turnId, completedAtMs: Date.now() },
        };
      }

      async function* events(): AsyncGenerator<CodexTurnEvent> {
        yield finished({
          type: 'commandExecution',
          id: 'read-notes',
          command: 'cat notes.txt',
          cwd: workspace,
          pluginId: null,
          scriptPath: null,
          processId: null,
          source: 'agent',
          status: 'completed',
          commandActions: [],
          aggregatedOutput: 'The fixture contains two notes.',
          exitCode: 0,
          durationMs: 175,
        });
        yield finished({
          type: 'fileChange',
          id: 'edit-notes',
          changes: [
            { path: 'notes.txt', kind: { type: 'update', move_path: null }, diff: '-old\n+new' },
          ],
          status: 'completed',
        });
        await Promise.race([
          options.approvals?.commandExecution?.(
            {
              kind: 'command',
              threadId,
              turnId,
              itemId: 'test-notes',
              startedAtMs: Date.now(),
              environmentId: null,
              command: CODEX_REVIEW_COMMAND,
              cwd: workspace,
              reason: 'Validate the notes.',
            },
            { requestId: 'codex-proof-approval' },
          ),
          closing.promise,
        ]);
        const write = {
          type: 'fileChange',
          id: 'draft-update',
          changes: [
            {
              path: 'draft.txt',
              kind: { type: 'update', move_path: null },
              diff: '@@ -1 +1 @@\n-unreviewed draft\n+reviewed draft',
            },
          ],
          status: 'inProgress',
        } satisfies ThreadItem;
        yield {
          method: 'item/started',
          params: { item: write, threadId, turnId, startedAtMs: Date.now() },
        };
        await Promise.race([
          options.approvals?.fileChange?.(
            {
              threadId,
              turnId,
              itemId: write.id,
              startedAtMs: Date.now(),
              reason: 'Save the revised draft.',
            },
            {
              requestId: 'codex-proof-file-approval',
              fileChange: { fileCount: write.changes.length, changes: write.changes },
            },
          ),
          closing.promise,
        ]);
      }

      return {
        billing: 'plan-token',
        close: async () => closing.resolve(),
        startThread: async () => ({
          id: threadId,
          startTurn: async () => ({
            id: turnId,
            result: Promise.resolve(FINISHED),
            interrupt: async () => closing.resolve(),
            [Symbol.asyncIterator]: events,
          }),
        }),
      };
    },
  });

  return createAgent({
    name: CODEX_DELEGATION_AGENT,
    description:
      'Exercises the Codex delegation transcript and approval with a scripted App Server.',
    tools: { [TOOL]: delegate },
    stopWhen: stopWhen.noToolCalls(),
    generate: async ({ step }) =>
      step === 0
        ? {
            content: 'I’ll delegate the notes to Codex.',
            toolCalls: [
              {
                id: 'delegate-fixture',
                name: TOOL,
                arguments: { task: 'Review the notes.', directory: 'workspace' },
              },
            ],
          }
        : { content: 'Codex finished reviewing the notes.', toolCalls: [] },
  });
}
