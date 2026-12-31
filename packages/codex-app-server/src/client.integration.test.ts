/**
 * Every scenario starts the scripted fake App Server as a real child process, so each runs at
 * module scope (see `scenario.test-support.ts`) and reports from a test of the same name.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { CodexApprovalHandlers, CommandExecutionApprovalDecision } from './approvals.ts';
import { CodexAppServerClient } from './client.ts';
import {
  CodexBinaryNotFoundError,
  CodexClientClosedError,
  CodexLineLimitError,
  CodexProcessExitedError,
  CodexStartError,
  CodexVersionError,
} from './errors.ts';
import { FAKE_APP_SERVER, fakeEnvironment, startFakeClient } from './fake-client.test-support.ts';
import { reportScenarios, scenario, type ScenarioContext } from './scenario.test-support.ts';
import type { CodexThread } from './thread.ts';
import type { CodexTurn, CodexTurnEvent } from './turn.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

async function collect(turn: CodexTurn): Promise<CodexTurnEvent[]> {
  const events: CodexTurnEvent[] = [];
  for await (const event of turn) events.push(event);
  return events;
}

async function finalStatus(thread: CodexThread, text: string): Promise<string> {
  const turn = await thread.startTurn(text);
  const { status } = await turn.result;
  return status;
}

const methods = (events: readonly CodexTurnEvent[]): string[] =>
  events.map((event) => event.method);

function completedMessage(events: readonly CodexTurnEvent[]): string {
  const completed = events.find(
    (event) => event.method === 'item/completed' && event.params.item.type === 'agentMessage',
  );
  if (completed?.method !== 'item/completed' || completed.params.item.type !== 'agentMessage') {
    throw new Error('the turn completed no agent message');
  }
  return completed.params.item.text;
}

async function receivedMethods(logPath: string): Promise<string[]> {
  const log = await readFile(logPath, 'utf8');
  return log.trim().split('\n');
}

await scenario(
  'start completes initialize and initialized once, and reports the server identity',
  async ({ scratch, start }) => {
    const logPath = join(scratch, 'received.log');
    const { client } = await start({ logPath });
    const thread = await client.startThread();
    expect(await finalStatus(thread, 'hello')).toBe('completed');
    expect(client.server.version).toBe(PINNED_CODEX_VERSION);
    expect(client.server.userAgent).toContain(`/${PINNED_CODEX_VERSION} (`);
    expect(client.server.codexHome).toBe('/fake/codex-home');
    const received = await receivedMethods(logPath);
    expect(received.slice(0, 2)).toEqual(['initialize', 'initialized']);
    expect(received.filter((method) => method === 'initialize')).toHaveLength(1);
  },
);

await scenario('start never sends a second initialize on one connection', async (context) => {
  const logPath = join(context.scratch, 'received.log');
  const { client } = await context.start({ logPath });
  expect(await rejectionOf(client.request('initialize', {}))).toBeInstanceOf(CodexStartError);
  const received = await receivedMethods(logPath);
  expect(received.filter((method) => method === 'initialize')).toHaveLength(1);
});

await scenario(
  'start with a missing binary fails with a typed error naming the required version',
  async () => {
    const error = await rejectionOf(
      CodexAppServerClient.start({
        executable: 'codex-binary-that-does-not-exist',
        environment: fakeEnvironment(),
      }),
    );
    expect(error).toBeInstanceOf(CodexBinaryNotFoundError);
    expect((error as Error).message).toContain(PINNED_CODEX_VERSION);
  },
);

await scenario(
  'start with a binary older than the pinned release fails with a typed error naming the required version',
  async () => {
    const error = await rejectionOf(startFakeClient({ version: '0.173.9' }));
    expect(error).toBeInstanceOf(CodexVersionError);
    expect((error as CodexVersionError).requiredVersion).toBe(PINNED_CODEX_VERSION);
    expect((error as Error).message).toContain(PINNED_CODEX_VERSION);
  },
);

await scenario(
  'start with a newer binary starts and reports the mismatch through the diagnostics hook',
  async ({ start }) => {
    const { client, diagnostics } = await start({ version: '0.175.0' });
    expect(client.server.version).toBe('0.175.0');
    expect(diagnostics).toContainEqual({
      kind: 'newer-server',
      requiredVersion: PINNED_CODEX_VERSION,
      actualVersion: '0.175.0',
    });
  },
);

await scenario(
  'start gives the child exactly the environment the caller passes, and PATH and HOME by default',
  async ({ start, adopt }) => {
    process.env['CODEX_CLIENT_TEST_CANARY'] = 'leaked';
    try {
      const defaulted = adopt(
        await CodexAppServerClient.start({
          executable: process.execPath,
          prefixArguments: [FAKE_APP_SERVER],
        }),
      );
      const inherited = await defaulted.request<{ environment: Record<string, string> }>(
        'fake/environment',
      );
      expect(Object.keys(inherited.environment).toSorted()).toEqual(['HOME', 'PATH']);

      const explicit = await start({ environment: fakeEnvironment({ ONLY_THIS: '1' }) });
      const given = await explicit.client.request<{ environment: Record<string, string> }>(
        'fake/environment',
      );
      expect(Object.keys(given.environment).toSorted()).toEqual(['HOME', 'ONLY_THIS', 'PATH']);
    } finally {
      delete process.env['CODEX_CLIENT_TEST_CANARY'];
    }
  },
);

await scenario(
  'a turn yields its events in order and ends with turn/completed and its status',
  async ({ start }) => {
    const { client } = await start();
    const thread = await client.startThread();
    const turn = await thread.startTurn('hello');
    const events = await collect(turn);
    expect(methods(events)).toEqual([
      'turn/started',
      'item/started',
      'item/agentMessage/delta',
      'item/completed',
      'turn/completed',
    ]);
    expect(completedMessage(events)).toBe('ready');
    const { status } = await turn.result;
    expect(status).toBe('completed');
  },
);

await scenario(
  'a notification between the request and its response reaches the turn before startTurn settles',
  async ({ start }) => {
    const { client } = await start();
    const thread = await client.startThread();
    const turn = await thread.startTurn('early');
    const [first] = await collect(turn);
    expect(first?.method).toBe('item/started');
    expect(first?.method === 'item/started' && first.params.item.id).toBe('early-item');
  },
);

await scenario('interrupt ends the sequence with the interrupted status', async ({ start }) => {
  const { client } = await start();
  const thread = await client.startThread();
  const turn = await thread.startTurn('hold');
  await turn.interrupt();
  const events = await collect(turn);
  expect(events.at(-1)?.method).toBe('turn/completed');
  const { status } = await turn.result;
  expect(status).toBe('interrupted');
});

await scenario('steer delivers input to the running turn', async ({ start }) => {
  const { client } = await start();
  const thread = await client.startThread();
  const turn = await thread.startTurn('hold');
  await turn.steer('more');
  const events = await collect(turn);
  expect(completedMessage(events)).toBe('steered:more');
  const { status } = await turn.result;
  expect(status).toBe('completed');
});

await scenario(
  'resuming a thread the client already routes keeps its running turn streaming',
  async ({ start }) => {
    const { client } = await start();
    const thread = await client.startThread();
    const turn = await thread.startTurn('hold');
    const rejoined = await client.resumeThread(thread.id);
    // The same object owns the running turn; a second owner would starve its sequence.
    expect(rejoined).toBe(thread);
    await turn.interrupt();
    expect(methods(await collect(turn)).at(-1)).toBe('turn/completed');
    const { status } = await turn.result;
    expect(status).toBe('interrupted');
  },
);

await scenario(
  'a thread keeps its running turn when another thread starts one (COR-3519)',
  async ({ start }) => {
    const { client } = await start();
    const first = await client.startThread();
    const running = await first.startTurn('hold');
    const second = await client.startThread();
    const other = await second.startTurn('hold');
    const resumed = await client.request<{ thread: { turns: { id: string }[] } }>('thread/resume', {
      threadId: first.id,
    });
    expect(resumed.thread.turns.map(({ id }) => id)).toEqual([running.id]);
    await running.interrupt();
    await other.interrupt();
    const ended = await Promise.all([running.result, other.result]);
    expect(ended.map(({ status }) => status)).toEqual(['interrupted', 'interrupted']);
  },
);

await scenario(
  'resume and fork return usable threads on a fresh client process',
  async ({ start }) => {
    const { client } = await start();
    const resumed = await client.resumeThread('thread-42');
    expect(resumed.id).toBe('thread-42');
    expect(await finalStatus(resumed, 'hello')).toBe('completed');

    const forked = await client.forkThread('thread-42');
    expect(forked.id).toBe('fork-of-thread-42');
    expect(forked.thread.forkedFromId).toBe('thread-42');
    expect(await finalStatus(forked, 'hello')).toBe('completed');
  },
);

const commandDecisions: CommandExecutionApprovalDecision[] = [
  'accept',
  'acceptForSession',
  'decline',
  'cancel',
  { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['rm', '-rf', 'build'] } },
  {
    applyNetworkPolicyAmendment: {
      network_policy_amendment: { host: 'example.com', action: 'allow' },
    },
  },
];
const fileDecisions = ['accept', 'acceptForSession', 'decline', 'cancel'] as const;

async function decided(
  context: ScenarioContext,
  approvals: CodexApprovalHandlers | undefined,
  text: 'approve-command' | 'approve-file',
) {
  const { client, diagnostics } = await context.start(approvals === undefined ? {} : { approvals });
  const thread = await client.startThread();
  const turn = await thread.startTurn(text);
  const events = await collect(turn);
  return { diagnostics, answer: JSON.parse(completedMessage(events)) as unknown };
}

for (const decision of commandDecisions) {
  await scenario(
    `a command execution approval sends the handler decision ${JSON.stringify(decision)}`,
    async (context) => {
      let seen: unknown;
      const { answer } = await decided(
        context,
        {
          commandExecution: (params) => {
            seen = params;
            return decision;
          },
        },
        'approve-command',
      );
      expect(seen).toMatchObject({ command: 'rm -rf build', threadId: 'thread-1' });
      expect(answer).toEqual({ decision });
    },
  );
}

for (const decision of fileDecisions) {
  await scenario(
    `a file change approval sends the handler decision ${decision}`,
    async (context) => {
      let seen: unknown;
      let preview: unknown;
      const { answer } = await decided(
        context,
        {
          fileChange: (params, { fileChange }) => {
            seen = params;
            preview = fileChange;
            return decision;
          },
        },
        'approve-file',
      );
      expect(seen).toMatchObject({ reason: 'write outside the workspace' });
      expect(preview).toEqual({
        fileCount: 1,
        complete: true,
        changes: [{ path: 'notes.txt', diff: '@@ -1 +1 @@\n-old\n+new' }],
      });
      expect(answer).toEqual({ decision });
    },
  );
}

await scenario('with no approval handler, both kinds of approval are declined', async (context) => {
  const command = await decided(context, undefined, 'approve-command');
  const file = await decided(context, undefined, 'approve-file');
  expect(command.answer).toEqual({ decision: 'decline' });
  expect(file.answer).toEqual({ decision: 'decline' });
});

await scenario(
  'an approval handler that throws, or returns a decision the schema does not allow, is declined and reported',
  async (context) => {
    const thrown = await decided(
      context,
      {
        fileChange: () => {
          throw new Error('handler broke');
        },
      },
      'approve-file',
    );
    expect(thrown.answer).toEqual({ decision: 'decline' });
    expect(thrown.diagnostics.map((diagnostic) => diagnostic.kind)).toContain(
      'approval-handler-failed',
    );

    const invalid = await decided(
      context,
      { fileChange: () => 'acceptWithExecpolicyAmendment' as never },
      'approve-file',
    );
    expect(invalid.answer).toEqual({ decision: 'decline' });
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.kind)).toContain(
      'invalid-approval-decision',
    );

    // A container of the right shape with contents the pinned schema rejects is declined too.
    for (const nested of [
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: [42] } },
      { applyNetworkPolicyAmendment: { network_policy_amendment: {} } },
      { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'a', action: 'maybe' } } },
    ]) {
      const malformed = await decided(
        context,
        { commandExecution: () => nested as never },
        'approve-command',
      );
      expect(malformed.answer).toEqual({ decision: 'decline' });
      expect(malformed.diagnostics.map((diagnostic) => diagnostic.kind)).toContain(
        'invalid-approval-decision',
      );
    }
  },
);

await scenario(
  'the child exiting rejects the pending request and ends every open sequence with a typed error',
  async ({ start }) => {
    const { client } = await start();
    const thread = await client.startThread();
    const turn = await thread.startTurn('hold');
    const sequence = rejectionOf(collect(turn));
    const pending = rejectionOf(client.request('fake/never'));
    const exiting = rejectionOf(client.request('fake/exit'));
    for (const outcome of await Promise.all([pending, exiting, sequence])) {
      expect(outcome).toBeInstanceOf(CodexProcessExitedError);
      expect((outcome as CodexProcessExitedError).exitCode).toBe(3);
    }
    expect(await rejectionOf(turn.result)).toBeInstanceOf(CodexProcessExitedError);
    await client.closed;
  },
);

await scenario(
  'closing while a turn streams ends the sequence with a client-closed error, ends the child, and sends no interrupt',
  async ({ scratch, start }) => {
    const logPath = join(scratch, 'received.log');
    const { client } = await start({ logPath });
    const thread = await client.startThread();
    const turn = await thread.startTurn('hold');
    const sequence = rejectionOf(collect(turn));
    await client.close();
    expect(await sequence).toBeInstanceOf(CodexClientClosedError);
    await client.closed;
    expect(await receivedMethods(logPath)).not.toContain('turn/interrupt');
    expect(await rejectionOf(thread.startTurn('hello'))).toBeInstanceOf(CodexClientClosedError);
  },
);

await scenario(
  'a notification with an unknown method is reported and skipped',
  async ({ start }) => {
    const { client, diagnostics } = await start();
    await client.request('fake/emit', {
      messages: [
        { method: 'bogus/notification', params: { threadId: 'unknown-thread' } },
        { method: 'bare/notification' },
      ],
    });
    expect(diagnostics).toEqual([
      { kind: 'unhandled-notification', method: 'bogus/notification' },
      { kind: 'unhandled-notification', method: 'bare/notification' },
    ]);
  },
);

await scenario(
  'a notification of a known method that no thread claims is reported as unrouted',
  async ({ start }) => {
    const { client, diagnostics } = await start();
    await client.request('fake/emit', {
      messages: [{ method: 'thread/status/changed', params: { threadId: 'unknown-thread' } }],
    });
    expect(diagnostics).toEqual([
      { kind: 'unrouted-notification', method: 'thread/status/changed' },
    ]);
  },
);

await scenario(
  'an unknown method naming a live thread and turn is reported once and never yielded',
  async ({ start }) => {
    const { client, diagnostics } = await start();
    const thread = await client.startThread();
    const turn = await thread.startTurn('hold');
    await client.request('fake/emit', {
      messages: [
        {
          method: 'bogus/future',
          params: { threadId: thread.id, turnId: turn.id },
        },
      ],
    });
    await turn.interrupt();
    expect(methods(await collect(turn))).not.toContain('bogus/future');
    expect(
      diagnostics.filter((diagnostic) => diagnostic.kind === 'unhandled-notification'),
    ).toEqual([{ kind: 'unhandled-notification', method: 'bogus/future' }]);
  },
);

await scenario(
  'an early event that no starting turn claims is reported, not dropped silently',
  async ({ start }) => {
    const { client, diagnostics } = await start();
    const thread = await client.startThread();
    const starting = thread.startTurn('batched');
    await client.request('fake/emit', {
      messages: [
        {
          method: 'item/started',
          params: {
            threadId: thread.id,
            turnId: 'stray-turn',
            item: { type: 'agentMessage', id: 'stray-item', text: '' },
          },
        },
      ],
    });
    await starting;
    expect(diagnostics).toContainEqual({
      kind: 'unrouted-notification',
      method: 'item/started',
      turnId: 'stray-turn',
    });
  },
);

await scenario(
  'closing from the continuation of a response read ahead of turn/start settles the turn with the client-closed error',
  async ({ start }) => {
    const { client } = await start();
    const thread = await client.startThread();
    // The fake sends the `fake/emit` reply and the held `turn/start` response in one write, so the
    // client matches both in one read; the first continuation closes before `startTurn` resumes.
    const starting = thread.startTurn('batched');
    const closing = client.request('fake/emit', { messages: [] }).then(() => client.close());
    expect(await rejectionOf(starting)).toBeInstanceOf(CodexClientClosedError);
    await closing;
    await client.closed;
  },
);

await scenario(
  'two turn starts in flight on one thread each keep their own early events',
  async ({ start }) => {
    const { client } = await start();
    const thread = await client.startThread();
    // The fake sends both turns' events ahead of their responses and both responses in one write,
    // so the first start's continuation runs while the second turn's events are still buffered.
    const starting = Promise.all([thread.startTurn('batched'), thread.startTurn('batched')]);
    await client.request('fake/emit', { messages: [] });
    const [first, second] = await starting;
    // Everything sent has been read, so closing ends only a sequence that had not completed.
    await client.close();
    for (const turn of [first, second]) {
      const events = await collect(turn);
      expect(methods(events)).toContain('item/started');
      expect(methods(events).at(-1)).toBe('turn/completed');
    }
  },
);

await scenario(
  'a server request the client does not support is refused and reported',
  async ({ start }) => {
    const { client, diagnostics } = await start();
    const thread = await client.startThread();
    await client.request('fake/emit', {
      messages: [{ id: 7, method: 'item/tool/call', params: { threadId: thread.id } }],
    });
    expect(diagnostics).toContainEqual({
      kind: 'unsupported-server-request',
      method: 'item/tool/call',
    });
  },
);

await scenario(
  'a line longer than the limit closes the client with a typed error',
  async (context) => {
    const { client } = await context.start({ maxLineBytes: 2048 });
    const error = await rejectionOf(client.request('fake/flood', { length: 10_000 }));
    expect(error).toBeInstanceOf(CodexLineLimitError);
    await client.closed;
  },
);

reportScenarios();
