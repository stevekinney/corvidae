/**
 * The two examples the README shows, as a standalone host writes them: no Bureau, no Interborough,
 * no plugin. Each builds one connection binding from the host's own records, hands the existing
 * runner its `start` functions, and runs. A test runs them against the fake daemon and reads the
 * import graph of this file to prove nothing reaches an application.
 */
import type { ExternalTurnEvent, ExternalTurnInput, JSONValue } from '@lostgradient/operative';
import { createChildRunRegistry } from '@lostgradient/operative';
import { Conversation } from 'conversationalist';

import {
  createCodexConnectionBinding,
  type CodexConnectionBindingOptions,
} from './codex-connection-binding.ts';
import { createCodexBoundStarts } from './create-codex-bound-starts.ts';
import { createCodexDelegationTool } from './create-codex-delegation-tool.ts';
import { createCodexSessionRunner } from './create-codex-session-runner.ts';
import { createFakeApprovals, memoryJournal } from './fake-codex-client.test-support.ts';

/** Example one: a direct session. Two messages, the second reopening the first one's thread. */
export async function runDirectSessionExample(
  connection: CodexConnectionBindingOptions,
  directory: string,
  approvals: ExternalTurnInput['approvals'],
  messages: readonly string[],
): Promise<ExternalTurnEvent[]> {
  const bound = createCodexBoundStarts({ binding: createCodexConnectionBinding(connection) });
  const runner = createCodexSessionRunner({
    directory,
    model: 'model-1',
    client: { codexHome: '/srv/codex-home' },
    start: bound.start,
    connectTurn: bound.start,
    reconnectTurn: bound.reconnect,
  });
  const events: ExternalTurnEvent[] = [];
  let state: JSONValue | undefined;
  for (const message of messages) {
    for await (const event of runner.runTurn({
      runId: 'example-run',
      sessionId: 'example-session',
      message,
      history: new Conversation().current,
      state,
      approvals,
      claimInput: async () => [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
      if (event.type === 'state') state = event.state;
    }
  }
  return events;
}

/** Example two: a delegated child in a named directory, stoppable by an abort signal. */
export function runDelegatedChildExample(
  connection: CodexConnectionBindingOptions,
  directories: Readonly<Record<string, string>>,
  task: { readonly directory: string; readonly task: string },
  signal: AbortSignal,
) {
  const bound = createCodexBoundStarts({ binding: createCodexConnectionBinding(connection) });
  const approvals = createFakeApprovals();
  const tool = createCodexDelegationTool({
    name: 'codex',
    directories,
    approvals,
    journal: memoryJournal(),
    start: bound.start,
  });
  const registry = createChildRunRegistry();
  const result = (
    tool as unknown as { rawExecute: (p: unknown, c: unknown) => Promise<unknown> }
  ).rawExecute(task, {
    signal,
    progress: () => undefined,
    executionContext: {
      childRegistry: registry,
      childEventEmitter: new EventTarget(),
      parentRunId: 'example-run',
    },
  });
  return { result, approvals };
}
