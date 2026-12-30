/**
 * COR-3132: an Operative agent hands work to Codex as a child run. Every test runs the tool against
 * an in-process fake client and a fake approval gate; the Bureau side of the reviews is checked in
 * `packages/bureau/src/child-approvals.test.ts`.
 */
import { CodexClientClosedError, CodexProcessExitedError } from '@lostgradient/codex-app-server';
import {
  bureauInvariantsField,
  ChildWorkflowAbortedEvent,
  ChildWorkflowCompletedEvent,
  ChildWorkflowFailedEvent,
  ChildWorkflowStartedEvent,
  createChildRunRegistry,
  withChildBilling,
} from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, it } from 'bun:test';

import type { StartCodexClient } from './codex-ports.ts';
import { createCodexDelegationTool } from './create-codex-delegation-tool.ts';
import {
  CodexDelegationInterruptedError,
  CodexDelegationJournalError,
  CodexDelegationMismatchError,
  CodexTurnFailedError,
} from './errors.ts';
import {
  createFakeApprovals,
  createFakeCodex,
  items,
  memoryJournal,
  type FakeClient,
  type FakeCodexOptions,
} from './fake-codex-client.test-support.ts';

const DIRECTORIES = { app: '/work/app', docs: '/work/docs' };
const OPERATION_KEY = 'run-1:step-0:tool-0:codex';

/** One tool over fakes, and the way to call it as the run's step does. */
function harness(
  fakeOptions: FakeCodexOptions = {},
  startOverride?: (fakeStart: StartCodexClient) => StartCodexClient,
  directories: Readonly<Record<string, string>> = DIRECTORIES,
) {
  const fake = createFakeCodex(fakeOptions);
  const approvals = createFakeApprovals();
  const journal = memoryJournal();
  const registry = createChildRunRegistry();
  const emitter = new EventTarget();
  const events: Array<{ type: string; event: Event }> = [];
  for (const type of [
    ChildWorkflowStartedEvent.type,
    ChildWorkflowCompletedEvent.type,
    ChildWorkflowFailedEvent.type,
    ChildWorkflowAbortedEvent.type,
  ]) {
    emitter.addEventListener(type, (event) => events.push({ type, event }));
  }
  const progress: string[] = [];
  // The wait a cancel gives an interrupt, by hand: it ends when the test fires it, or when the
  // interrupt is answered first.
  const interruptWaits: Array<{ milliseconds: number; fire: () => void }> = [];
  const tool = createCodexDelegationTool({
    name: 'codex',
    directories,
    approvals,
    journal,
    start: startOverride === undefined ? fake.start : startOverride(fake.start),
    interruptTimer: (milliseconds, signal) =>
      new Promise<void>((resolve) => {
        interruptWaits.push({ milliseconds, fire: resolve });
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
  });
  const call = (
    params: { task: string; directory: string },
    context: { signal?: AbortSignal; durableOperationKey?: string } = {},
    extraExecutionContext: object = {},
  ): Promise<unknown> =>
    (tool as unknown as { rawExecute: (p: unknown, c: unknown) => Promise<unknown> }).rawExecute(
      params,
      {
        ...context,
        progress: (update: { message?: string }) => progress.push(update.message ?? ''),
        executionContext: {
          ...extraExecutionContext,
          childRegistry: registry,
          childEventEmitter: emitter,
          parentRunId: 'run-1',
        },
      },
    );
  return { fake, approvals, journal, registry, events, progress, interruptWaits, call, tool };
}

type Harness = ReturnType<typeof harness>;

/** Starts a call and waits until the tool has started Codex's turn. */
async function runningCall(
  h: Harness,
  params = { task: 'fix the bug', directory: 'app' },
  context: { signal?: AbortSignal; durableOperationKey?: string } = {},
  extraExecutionContext: object = {},
) {
  const position = h.fake.clients.length;
  const result = h.call(params, context, extraExecutionContext);
  const client = await h.fake.clientAt(position);
  const turn = await client.turnStarted;
  return { result, client, turn };
}

function child(h: Harness) {
  const [only] = h.registry.children();
  if (only === undefined) throw new Error('no child was registered');
  return only;
}

function eventTypes(h: Harness): string[] {
  return h.events.map((entry) => entry.type);
}

describe('createCodexDelegationTool: the call', () => {
  it('refuses a directory the host did not name, and starts no process', async () => {
    const h = harness();

    expect(await h.call({ task: 'x', directory: '/etc' })).toEqual({ status: 'refused' });
    expect(await h.call({ task: 'x', directory: 'toString' })).toEqual({ status: 'refused' });

    expect(h.fake.clients).toHaveLength(0);
    expect(h.registry.children()).toEqual([]);
  });

  it('starts one client, one thread and one turn, and returns the final message and changed files', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);

    turn.completeItem(items.agentMessage('m1', 'working'));
    turn.complete('completed');

    expect(await result).toEqual({
      untrusted: true,
      threadId: 'thread-1',
      turnId: 'turn-1',
      message: 'working',
      changedFiles: [],
      items: [{ id: 'm1', type: 'agentMessage' }],
    });
    expect(h.fake.clients).toHaveLength(1);
    expect(client.options.cwd).toBe('/work/app');
    expect(client.threadParameters).toEqual([{ cwd: '/work/app', approvalPolicy: 'untrusted' }]);
    expect(client.turnParameters).toEqual([
      {
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      },
    ]);
    expect(client.turnInputs).toEqual(['fix the bug']);
    expect(client.calls).toEqual(['thread/start', 'turn/start', 'close']);
  });
});

describe('createCodexDelegationTool: what Codex does becomes what Bureau holds', () => {
  it('registers the call as a child of the run and announces it when the tool call starts', async () => {
    const h = harness();
    const { result, turn } = await runningCall(h);

    expect(h.registry.children()).toMatchObject([
      { parentId: 'run-1', agentName: 'codex', durable: false, status: 'running' },
    ]);
    expect(child(h).id).toMatch(/^codex-[0-9a-f-]{36}$/);
    expect(child(h).remote).toBeUndefined();
    expect(h.events).toHaveLength(1);
    expect(h.events[0]?.event).toMatchObject({
      parentAgentName: '',
      parentRunId: 'run-1',
      childAgentName: 'codex',
      childRunId: child(h).id,
      input: 'fix the bug',
      durable: false,
    });
    expect(eventTypes(h)).toEqual([ChildWorkflowStartedEvent.type]);

    turn.complete('completed');
    await result;
  });

  describe('COR-3643: who the call bills', () => {
    /** The tool over a client that bills `billing`, and what the parent run's host is told. */
    function billed(billing?: 'plan-token' | 'api-key') {
      const told: unknown[] = [];
      const h = harness(
        {},
        (start) => async (options) =>
          Object.assign(await start(options), billing === undefined ? {} : { billing }),
      );
      const observer = {
        started: (parent: string) => told.push([parent, 'running']),
        settled: (parent: string, _child: string, sources: readonly string[]) =>
          told.push([parent, ...sources]),
      };
      const context = bureauInvariantsField(withChildBilling(() => ({}) as never, observer));
      return { h, told, context };
    }

    it.each([
      ['plan-token', 'plan'],
      ['api-key', 'api-key'],
      [undefined, 'unknown'],
    ] as const)('a %s client’s turn bills %s', async (billing, expected) => {
      const { h, told, context } = billed(billing);
      const { result, turn } = await runningCall(h, undefined, {}, context);
      expect(told).toEqual([['run-1', 'running']]);
      turn.complete('completed');
      await result;
      expect(told[1]).toEqual(['run-1', expected]);
      expect(child(h).result?.accounting).toEqual({
        costIncomplete: true,
        billing: [expected],
        tokensUnstated: true,
      });
    });

    it('a call canceled before its turn was sent bills nobody, and one replayed bills unknown', async () => {
      const canceled = billed('plan-token');
      const signal = AbortSignal.abort('stop');
      await canceled.h
        .call({ task: 'fix', directory: 'app' }, { signal }, canceled.context)
        .catch(() => undefined);
      expect(canceled.told[1]).toEqual(['run-1']);

      const replayed = billed('plan-token');
      const first = await runningCall(
        replayed.h,
        undefined,
        { durableOperationKey: OPERATION_KEY },
        replayed.context,
      );
      first.turn.complete('completed');
      await first.result;
      await replayed.h
        .call(
          { task: 'fix the bug', directory: 'app' },
          { durableOperationKey: OPERATION_KEY },
          replayed.context,
        )
        .catch(() => undefined);
      expect(replayed.told.at(-1)).toEqual(['run-1', 'unknown']);
    });
  });

  it('records the thread in the journal before it starts the turn', async () => {
    const h = harness();
    let callsAtWrite: string[] = [];
    h.journal.beforeWrite = () => {
      callsAtWrite = [...(h.fake.clients[0]?.calls ?? [])];
    };
    const { result, turn } = await runningCall(h, undefined, {
      durableOperationKey: OPERATION_KEY,
    });

    expect(callsAtWrite).toEqual(['thread/start']);
    expect(h.journal.writes).toHaveLength(1);
    expect(h.journal.writes[0]).toMatchObject({
      key: { parentRunId: 'run-1', operationKey: OPERATION_KEY },
      entry: { taskId: 'thread-1', contextId: '' },
    });
    expect(h.journal.writes[0]?.entry.requestDigest).toMatch(/^[0-9a-f]{64}$/);

    turn.complete('completed');
    await result;
  });

  it('writes no journal entry for a call with no operation key', async () => {
    const h = harness();
    const { result, turn } = await runningCall(h);

    turn.complete('completed');
    await result;

    expect(h.journal.writes).toEqual([]);
  });

  it('sends one progress message and one item per completed item, and never a delta, a start or command output', async () => {
    const h = harness();
    const { result, turn } = await runningCall(h);
    const longCommand = `echo ${'x'.repeat(900)}`;

    turn.sendNoise();
    turn.completeItem(items.command('c1', 'bun test', 1, 'failed'));
    turn.completeItem(items.command('c2', longCommand));
    turn.completeItem(items.fileChange('f1', ['a.ts', 'b.ts']));
    turn.completeItem(items.reasoning('r1'));
    turn.complete('completed');
    const outcome = (await result) as { items: unknown[] };

    expect(outcome.items).toEqual([
      { id: 'c1', type: 'commandExecution', command: 'bun test', exitCode: 1, status: 'failed' },
      {
        id: 'c2',
        type: 'commandExecution',
        command: longCommand,
        exitCode: 0,
        status: 'completed',
      },
      { id: 'f1', type: 'fileChange', paths: ['a.ts', 'b.ts'], status: 'completed' },
      { id: 'r1', type: 'reasoning' },
    ]);
    expect(h.progress).toHaveLength(4);
    expect(h.progress.every((message) => message.length <= 500)).toBe(true);
    expect(h.progress[0]).toContain('bun test');
    expect(JSON.stringify([outcome, h.progress])).not.toContain('SECRET');
  });

  it('keeps at most 200 items and counts the rest in truncatedItems', async () => {
    const h = harness();
    const { result, turn } = await runningCall(h);

    for (let index = 0; index < 205; index += 1) {
      turn.completeItem(items.reasoning(`r${index}`));
    }
    turn.complete('completed');
    const outcome = (await result) as { items: unknown[]; truncatedItems?: number };

    expect(outcome.items).toHaveLength(200);
    expect(outcome.truncatedItems).toBe(5);
    expect(h.progress).toHaveLength(205);
  });

  it('opens a pending review for a command approval request', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);

    const decision = client.askCommand(7, {
      command: 'rm -rf build',
      cwd: '/work/app',
      reason: 'clean the output',
    });
    const request = await h.approvals.requestAt(0);

    expect(request).toMatchObject({
      parentRunId: 'run-1',
      childRunId: child(h).id,
      requestId: '7',
      protocol: 'codex',
      action: 'command',
      command: 'rm -rf build',
      cwd: '/work/app',
      reason: 'clean the output',
    });
    expect(request.prompt).toContain('rm -rf build');
    expect(request.signal.aborted).toBe(false);

    h.approvals.answer(0, 'approve');
    expect(await decision).toBe('accept');
    turn.complete('completed');
    await result;
  });

  it('opens a pending review for a file change approval request', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);

    const decision = client.askFileChange('req-1', { reason: 'write the fix' });
    const request = await h.approvals.requestAt(0);

    expect(request).toMatchObject({
      requestId: 'req-1',
      protocol: 'codex',
      action: 'file-change',
      reason: 'write the fix',
    });
    expect(request.command).toBeUndefined();

    h.approvals.answer(0, 'deny');
    expect(await decision).toBe('decline');
    turn.complete('completed');
    await result;
  });

  it('asks about a change inside its folder, and names both ends of a move', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);
    const changes = [
      { path: 'notes.md', diff: '+new' },
      { path: 'draft.md', diff: '+new', movePath: 'final.md' },
    ];

    const decision = client.askFileChange('req-1', {}, { fileCount: 2, complete: true, changes });
    const request = await h.approvals.requestAt(0);

    expect(request).toMatchObject({ action: 'file-change', fileCount: 2, changes });
    expect(request.rememberScope).toBeUndefined();

    h.approvals.answer(0, 'approve');
    expect(await decision).toBe('accept');
    turn.complete('completed');
    await result;
  });

  it('says that the files are in its folder only when they are', async () => {
    const h = harness({}, undefined, { ...DIRECTORIES, app: import.meta.dir });
    const { result, client, turn } = await runningCall(h);
    for (const [index, [path, inside, extra]] of (
      [
        ['new.md', true, {}],
        ['../new.md', undefined, {}],
        ['../new.md', undefined, { grantRoot: '/elsewhere' }],
      ] as const
    ).entries()) {
      const changes = [{ path, diff: '+new' }];
      const preview = { fileCount: 1, complete: true, changes };
      const decision = client.askFileChange(`req-${index}`, extra, preview);
      const request = await h.approvals.requestAt(index);
      expect(request.insideFolder).toBe(inside);
      expect(request.cwd).toBe(import.meta.dir);
      expect(request.grantRoot).toBe('grantRoot' in extra ? extra.grantRoot : undefined);
      h.approvals.answer(index, 'approve');
      expect(await decision).toBe('accept');
    }
    turn.complete('completed');
    await result;
  });

  it('answers accept when a person approves', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);

    const decision = client.askCommand(1, { command: 'bun test' });
    await h.approvals.requestAt(0);
    h.approvals.answer(0, 'approve');

    expect(await decision).toBe('accept');
    turn.complete('completed');
    await result;
  });

  it('answers decline when a person denies or rejects', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);

    const decision = client.askCommand(1, { command: 'bun test' });
    await h.approvals.requestAt(0);
    h.approvals.answer(0, 'deny');

    expect(await decision).toBe('decline');
    turn.complete('completed');
    await result;
  });

  it('answers cancel when the review is closed by the turn ending', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);

    const decision = client.askCommand(1, { command: 'bun test' });
    await h.approvals.requestAt(0);
    turn.complete('completed');
    await result;

    expect(await decision).toBe('cancel');
  });

  it('completes with the last agent message and the unique changed files in first-seen order', async () => {
    const h = harness();
    const { result, turn } = await runningCall(h);

    turn.completeItem(items.agentMessage('m1', 'first thought'));
    turn.completeItem(items.fileChange('f1', ['b.ts', 'a.ts']));
    turn.completeItem(items.fileChange('f2', ['a.ts', 'c.ts']));
    turn.completeItem(items.fileChange('f3', ['d.ts'], 'declined'));
    turn.completeItem(items.agentMessage('m2', 'all done'));
    turn.complete('completed');
    const outcome = (await result) as { message: string; changedFiles: string[] };

    expect(outcome.message).toBe('all done');
    // A declined change is not a change that was made.
    expect(outcome.changedFiles).toEqual(['b.ts', 'a.ts', 'c.ts']);
    expect(child(h).status).toBe('completed');
    // Codex states no usage, so every count of the child's result is a placeholder.
    expect(child(h).result?.usage).toEqual({
      prompt: 0,
      completion: 0,
      total: 0,
      unstated: ['prompt', 'completion', 'total'],
    });
    expect(eventTypes(h)).toEqual([
      ChildWorkflowStartedEvent.type,
      ChildWorkflowCompletedEvent.type,
    ]);
  });

  it('answers an empty message when Codex said none', async () => {
    const h = harness();
    const { result, turn } = await runningCall(h);

    turn.complete('completed');

    expect((await result) as { message: string }).toMatchObject({ message: '' });
  });

  it.each(['failed', 'interrupted'] as const)(
    'fails the child and throws CodexTurnFailedError when the turn ends %s unasked',
    async (status) => {
      const h = harness();
      const { result, turn } = await runningCall(h);

      turn.complete(status, 'the model refused');
      const error = await rejectionOf(result);

      expect(error).toBeInstanceOf(CodexTurnFailedError);
      expect(error).toMatchObject({ status, turnMessage: 'the model refused' });
      expect(child(h).status).toBe('failed');
      expect(eventTypes(h)).toEqual([
        ChildWorkflowStartedEvent.type,
        ChildWorkflowFailedEvent.type,
      ]);
    },
  );

  it.each(['completed', 'failed', 'interrupted', 'process exit'] as const)(
    'closes each review still open when the turn ends: %s',
    async (ending) => {
      const h = harness();
      const { result, client, turn } = await runningCall(h);

      const first = client.askCommand(1, { command: 'a' });
      const second = client.askFileChange(2);
      await h.approvals.requestAt(1);
      if (ending === 'process exit') turn.fail(new CodexProcessExitedError(1, null, ''));
      else turn.complete(ending);
      await result.catch(() => undefined);

      expect(h.approvals.closed.map((request) => request.requestId)).toEqual(['1', '2']);
      expect(await Promise.all([first, second])).toEqual(['cancel', 'cancel']);
    },
  );
});

describe('createCodexDelegationTool: the outcome matrix', () => {
  it('approval approved: Codex receives accept', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);

    const decision = client.askCommand(1, { command: 'bun test' });
    await h.approvals.requestAt(0);
    h.approvals.answer(0, 'approve');
    turn.complete('completed');

    expect(await decision).toBe('accept');
    await result;
  });

  it('approval denied: Codex receives decline', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);

    const decision = client.askFileChange(1);
    await h.approvals.requestAt(0);
    h.approvals.answer(0, 'deny');
    turn.complete('completed');

    expect(await decision).toBe('decline');
    await result;
  });

  it('approval never answered: the review stays open and the call does not settle', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);
    let settled = false;
    void result.then(
      () => (settled = true),
      () => (settled = true),
    );

    client.askCommand(1, { command: 'bun test' }).catch(() => undefined);
    await h.approvals.requestAt(0);
    turn.sendNoise();
    turn.completeItem(items.agentMessage('m1', 'waiting on you'));
    await waitUntil(() => h.progress.length === 1, { message: 'the item to be reported' });
    // A negative assertion: nothing may settle the call while the review is open.
    await quietFor(25);

    expect(settled).toBe(false);
    expect(h.approvals.closed).toEqual([]);
    expect(child(h).status).toBe('running');

    turn.complete('completed');
    await result;
  });

  it('parent cancelled mid-turn: interrupts, then closes, and throws AbortError', async () => {
    const h = harness();
    const controller = new AbortController();
    const { result, client } = await runningCall(h, undefined, { signal: controller.signal });
    const decision = client.askCommand(1, { command: 'bun test' });
    await h.approvals.requestAt(0);

    controller.abort();
    const error = await rejectionOf(result);

    expect(error).toMatchObject({ name: 'AbortError' });
    expect(client.calls).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'close']);
    expect(child(h).status).toBe('aborted');
    expect(eventTypes(h)).toEqual([ChildWorkflowStartedEvent.type, ChildWorkflowAbortedEvent.type]);
    expect(await decision).toBe('cancel');
  });

  it('records parent cancellation while a failed child is still closing its client', async () => {
    const closeStarted = Promise.withResolvers<void>();
    const finishClose = Promise.withResolvers<void>();
    const controller = new AbortController();
    const h = harness({}, (start) => async (options) => {
      const client = await start(options);
      return {
        ...client,
        async close() {
          closeStarted.resolve();
          await finishClose.promise;
          await client.close();
        },
      };
    });
    const { result, turn } = await runningCall(h, undefined, { signal: controller.signal });
    turn.complete('failed');
    await closeStarted.promise;
    try {
      controller.abort();
      expect(eventTypes(h)).toEqual([
        ChildWorkflowStartedEvent.type,
        ChildWorkflowAbortedEvent.type,
      ]);
      expect(child(h).status).toBe('running');
    } finally {
      finishClose.resolve();
    }
    expect(await rejectionOf(result)).toMatchObject({ name: 'AbortError' });
    expect(child(h).status).toBe('aborted');
    expect(eventTypes(h)).toEqual([ChildWorkflowStartedEvent.type, ChildWorkflowAbortedEvent.type]);
  });

  describe('an interrupt Codex never answers', () => {
    async function cancelledWhileInterruptHangs(withReview: boolean) {
      const h = harness({ interruptBehavior: 'hang' });
      const controller = new AbortController();
      const { result, client } = await runningCall(h, undefined, { signal: controller.signal });
      const decision = withReview ? client.askCommand(1, { command: 'bun test' }) : undefined;
      if (withReview) await h.approvals.requestAt(0);

      controller.abort();
      // The interrupt is sent and never answered: nothing closes the client until the wait ends.
      await waitUntil(() => h.interruptWaits.length === 1, { message: 'the wait to start' });
      expect(client.calls).toEqual(['thread/start', 'turn/start', 'turn/interrupt']);
      expect(eventTypes(h)).toEqual([
        ChildWorkflowStartedEvent.type,
        ChildWorkflowAbortedEvent.type,
      ]);
      expect(child(h).status).toBe('running');
      h.interruptWaits[0]?.fire();
      const error = await rejectionOf(result);
      return { h, client, error, decision };
    }

    it('with no review open: closes the client, aborts the child and frees the directory', async () => {
      const { h, client, error } = await cancelledWhileInterruptHangs(false);

      expect(error).toMatchObject({ name: 'AbortError' });
      expect(h.interruptWaits[0]?.milliseconds).toBe(5000);
      expect(client.calls).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'close']);
      expect(child(h).status).toBe('aborted');
      expect(child(h).result).toMatchObject({ finishReason: 'aborted' });
      expect(eventTypes(h)).toEqual([
        ChildWorkflowStartedEvent.type,
        ChildWorkflowAbortedEvent.type,
      ]);

      // The directory is free: a new call into it starts a client of its own.
      const next = await runningCall(h);
      expect(h.fake.clients).toHaveLength(2);
      next.turn.complete('completed');
      await next.result;
    });

    it('with a review open: also closes the review as canceled and tells Codex to cancel', async () => {
      const { h, client, error, decision } = await cancelledWhileInterruptHangs(true);

      expect(error).toMatchObject({ name: 'AbortError' });
      expect(client.calls).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'close']);
      expect(h.approvals.closed).toHaveLength(1);
      expect(await decision).toBe('cancel');
      expect(child(h).status).toBe('aborted');

      const next = await runningCall(h);
      expect(h.fake.clients).toHaveLength(2);
      next.turn.complete('completed');
      await next.result;
    });
  });

  it('abortChild: interrupts, then closes whatever the interrupt answers, and throws AbortError', async () => {
    const h = harness({ interruptBehavior: 'reject' });
    const { result, client } = await runningCall(h);

    h.registry.abortChild(child(h).id, 'the person stopped it');
    const error = await rejectionOf(result);

    expect(error).toMatchObject({ name: 'AbortError', message: 'the person stopped it' });
    expect(client.calls).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'close']);
    expect(child(h).status).toBe('aborted');
    expect(h.events.at(-1)?.event).toMatchObject({ reason: 'the person stopped it' });
  });

  it('parent cancelled before the turn starts: closes the client and throws AbortError', async () => {
    const h = harness();
    const controller = new AbortController();
    const result = h.call({ task: 'x', directory: 'app' }, { signal: controller.signal });
    const client = await h.fake.clientAt(0);
    await client.threadStarted;

    controller.abort();
    const error = await rejectionOf(result);

    expect(error).toMatchObject({ name: 'AbortError' });
    expect(client.calls).not.toContain('turn/interrupt');
    expect(client.calls).toContain('close');
    expect(child(h).status).toBe('aborted');
  });

  it('parent cancelled while the turn start is still on its way: interrupts it, then closes', async () => {
    // A host that reads its authorization again returns the turn late, after Codex has it and can
    // already be asking a person about it.
    const returning = Promise.withResolvers<void>();
    const h = harness({}, (fakeStart) => async (clientOptions) => {
      const client = await fakeStart(clientOptions);
      return {
        ...client,
        async startThread(...parameters) {
          const thread = await client.startThread(...parameters);
          return {
            id: thread.id,
            async startTurn(input, parameters) {
              const turn = await thread.startTurn(input, parameters);
              await returning.promise;
              return turn;
            },
          };
        },
      };
    });
    const controller = new AbortController();
    const result = h.call({ task: 'x', directory: 'app' }, { signal: controller.signal });
    const client = await h.fake.clientAt(0);
    await client.turnStarted;

    controller.abort();
    returning.resolve();
    const error = await rejectionOf(result);

    expect(error).toMatchObject({ name: 'AbortError' });
    expect(client.calls).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'close']);
    expect(child(h).status).toBe('aborted');
  });

  it('parent cancelled while the process starts: the client that arrives is closed once', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let starting = false;
    const h = harness({}, (fakeStart) => async (clientOptions) => {
      starting = true;
      await held;
      return fakeStart(clientOptions);
    });
    const controller = new AbortController();
    const result = h.call({ task: 'x', directory: 'app' }, { signal: controller.signal });
    await waitUntil(() => starting, { message: 'the client to be starting' });

    controller.abort();
    release?.();
    const error = await rejectionOf(result);

    expect(error).toMatchObject({ name: 'AbortError' });
    const client = await h.fake.clientAt(0);
    expect(client.calls).toEqual(['close']);
    expect(child(h).status).toBe('aborted');
    expect(child(h).result).toMatchObject({ finishReason: 'aborted' });
  });

  it('parent already cancelled: starts no process', async () => {
    const h = harness();
    const controller = new AbortController();
    controller.abort();

    const error = await rejectionOf(
      h.call({ task: 'x', directory: 'app' }, { signal: controller.signal }),
    );

    expect(error).toMatchObject({ name: 'AbortError' });
    expect(h.fake.clients).toHaveLength(0);
  });

  it('process exits mid-turn: the child fails and the tool throws CodexProcessExitedError', async () => {
    const h = harness();
    const { result, turn } = await runningCall(h);
    const exit = new CodexProcessExitedError(137, null, 'killed');

    turn.fail(exit);
    const error = await rejectionOf(result);

    expect(error).toBe(exit);
    expect(child(h).status).toBe('failed');
    expect(eventTypes(h)).toEqual([ChildWorkflowStartedEvent.type, ChildWorkflowFailedEvent.type]);
  });

  it('the process restarts mid-turn: a replay finds the thread, starts no client and fails', async () => {
    const first = harness();
    const { result: firstResult, turn: firstTurn } = await runningCall(first, undefined, {
      durableOperationKey: OPERATION_KEY,
    });
    expect(first.journal.entries.size).toBe(1);

    // The process is gone; a new one has the journal and nothing else.
    const restarted = harness();
    for (const [key, entry] of first.journal.entries) restarted.journal.entries.set(key, entry);
    const error = await rejectionOf(
      restarted.call(
        { task: 'fix the bug', directory: 'app' },
        { durableOperationKey: OPERATION_KEY },
      ),
    );

    expect(error).toBeInstanceOf(CodexDelegationInterruptedError);
    expect(error).toMatchObject({ code: 'CODEX_DELEGATION_INTERRUPTED', threadId: 'thread-1' });
    expect((error as Error).message).toContain('thread-1');
    expect(restarted.fake.clients).toHaveLength(0);
    expect(restarted.journal.writes).toEqual([]);
    expect(child(restarted).status).toBe('failed');
    expect(eventTypes(restarted)).toEqual([
      ChildWorkflowStartedEvent.type,
      ChildWorkflowFailedEvent.type,
    ]);

    // Let the first call, which the test left standing, end.
    firstTurn.complete('completed');
    await firstResult;
  });

  it('a replay of another request at the same operation key throws a mismatch and starts nothing', async () => {
    const first = harness();
    const { result, turn } = await runningCall(first, undefined, {
      durableOperationKey: OPERATION_KEY,
    });
    turn.complete('completed');
    await result;

    const error = await rejectionOf(
      first.call(
        { task: 'something else', directory: 'app' },
        { durableOperationKey: OPERATION_KEY },
      ),
    );

    expect(error).toBeInstanceOf(CodexDelegationMismatchError);
    expect(first.fake.clients).toHaveLength(1);
  });

  it('a second call into the same directory is refused while one runs; another directory runs on its own', async () => {
    const h = harness();
    const { result: appResult, turn: appTurn } = await runningCall(h);

    const refused = await h.call({ task: 'second', directory: 'app' });
    expect(refused).toEqual({ status: 'refused' });
    expect(h.fake.clients).toHaveLength(1);

    const docs = await runningCall(h, { task: 'write docs', directory: 'docs' });
    expect(h.fake.clients).toHaveLength(2);
    expect(docs.client.options.cwd).toBe('/work/docs');
    expect(h.registry.children().map((entry) => entry.parentId)).toEqual(['run-1', 'run-1']);
    expect(new Set(h.registry.children().map((entry) => entry.id)).size).toBe(2);

    const appClient = h.fake.clients[0] as FakeClient;
    const appDecision = appClient.askCommand(1, { command: 'a' });
    const docsDecision = docs.client.askCommand(1, { command: 'b' });
    await h.approvals.requestAt(1);
    expect(h.approvals.requests.map((request) => request.childRunId)).toEqual(
      h.registry.children().map((entry) => entry.id),
    );

    h.approvals.answer(0, 'approve');
    h.approvals.answer(1, 'deny');
    expect(await appDecision).toBe('accept');
    expect(await docsDecision).toBe('decline');
    appTurn.complete('completed');
    docs.turn.complete('completed');
    await appResult;
    await docs.result;

    // The directory is free again once its call ends.
    const again = await runningCall(h);
    again.turn.complete('completed');
    await again.result;
  });

  it('the directory is free again after a call fails', async () => {
    const h = harness();
    const { result, turn } = await runningCall(h);
    turn.fail(new CodexProcessExitedError(1, null, ''));
    await rejectionOf(result);

    const again = await runningCall(h);
    again.turn.complete('completed');

    expect(await again.result).toMatchObject({ untrusted: true });
  });

  it('an approval answer after the turn ended reaches nothing', async () => {
    const h = harness();
    const { result, client, turn } = await runningCall(h);
    const decision = client.askCommand(1, { command: 'bun test' });
    await h.approvals.requestAt(0);
    turn.complete('completed');
    await result;
    const callsAtEnd = [...client.calls];

    expect(await decision).toBe('cancel');
    // The gate holds nothing open, and Codex was sent nothing more.
    expect(() => h.approvals.answer(0, 'approve')).toThrow('not open');
    expect(client.calls).toEqual(callsAtEnd);
  });

  it('the journal write fails: no turn starts, the client closes and the child fails', async () => {
    const h = harness();
    h.journal.failWrites = true;
    const result = h.call({ task: 'x', directory: 'app' }, { durableOperationKey: OPERATION_KEY });
    const error = await rejectionOf(result);

    expect(error).toBeInstanceOf(CodexDelegationJournalError);
    expect(error).toMatchObject({ threadId: 'thread-1' });
    const client = h.fake.clients[0] as FakeClient;
    expect(client.calls).toEqual(['thread/start', 'close']);
    expect(child(h).status).toBe('failed');
    expect(eventTypes(h)).toEqual([ChildWorkflowStartedEvent.type, ChildWorkflowFailedEvent.type]);
  });

  it('a client that cannot start fails the child and frees the directory', async () => {
    const h = harness();
    const failing = createCodexDelegationTool({
      name: 'codex',
      directories: DIRECTORIES,
      approvals: h.approvals,
      journal: h.journal,
      start: async () => {
        throw new CodexClientClosedError();
      },
    });
    const call = (tool: typeof failing) =>
      (tool as unknown as { rawExecute: (p: unknown, c: unknown) => Promise<unknown> }).rawExecute(
        { task: 'x', directory: 'app' },
        {
          progress: () => undefined,
          executionContext: { childRegistry: h.registry, parentRunId: 'run-1' },
        },
      );

    expect(await rejectionOf(call(failing))).toBeInstanceOf(CodexClientClosedError);
    expect(child(h).status).toBe('failed');
    expect(await rejectionOf(call(failing))).toBeInstanceOf(CodexClientClosedError);
  });
});
