/**
 * COR-3134 — an agent whose turns come from a runner Operative does not drive: the symbol an agent
 * carries its runner under, `createExternalAgent`'s standalone `run()`, and `createExternalActiveRun`,
 * which records each `message` as a step and ends the run as the runner's iterator ends.
 */
import { describe, expect, it } from 'bun:test';

import { waitUntil } from '@lostgradient/testing/wait-until';
import { Conversation } from 'conversationalist';

import type { ChildApprovalGate, ChildApprovalRequest } from './child-approvals';
import type { ActiveRun } from './create-run';
import type { CheckpointStore, SessionInputPromotionWrite } from './durable/checkpoint-store';
import { RunAbortedEvent, RunCompletedEvent, RunErrorEvent } from './events';
import {
  OPERATIVE_EXTERNAL_RUNNER,
  createExternalActiveRun,
  createExternalAgent,
  type ExternalRunner,
  type ExternalTurnEvent,
  type ExternalTurnInput,
} from './external-runner';
import { assistantMessageIdentifier } from './message-identifiers';

/** A runner that yields what it is told to and ends. */
function scriptedRunner(
  events: readonly ExternalTurnEvent[],
  seen: ExternalTurnInput[] = [],
): ExternalRunner {
  return {
    name: 'scripted',
    async *runTurn(input) {
      seen.push(input);
      for (const event of events) yield event;
    },
  };
}

function conversationWithUserTurn(text: string): Conversation {
  const conversation = new Conversation();
  conversation.appendUserMessage(text);
  return conversation;
}

/** The names of the events a run dispatches, in order. */
function recordEvents(run: ActiveRun): string[] {
  const names: string[] = [];
  const subscription = run.toObservable().subscribe({ next: (event) => names.push(event.type) });
  void run.result.finally(() => subscription.unsubscribe());
  return names;
}

describe('createExternalAgent', () => {
  it('carries its runner under the symbol and names itself', () => {
    const runner = scriptedRunner([]);
    const agent = createExternalAgent({ name: 'codex', description: 'Runs Codex', runner });
    expect(agent[OPERATIVE_EXTERNAL_RUNNER]).toBe(runner);
    expect(agent.name).toBe('codex');
    expect(agent.description).toBe('Runs Codex');
    expect(agent.hasOutput).toBe(false);
  });

  it('run() drives one turn standalone and settles with the answer', async () => {
    const seen: ExternalTurnInput[] = [];
    const agent = createExternalAgent({
      name: 'codex',
      runner: scriptedRunner(
        [
          { type: 'text-delta', delta: 'hel' },
          { type: 'message', text: 'hello' },
        ],
        seen,
      ),
    });
    const result = await agent.run('hi').result();
    expect(result.finishReason).toBe('stop-condition');
    expect(result.content).toBe('hello');
    expect(seen[0]?.message).toBe('hi');
    expect(seen[0]?.state).toBeUndefined();
  });

  it('run() leaves a runner that asks for approval a denial, since nobody can answer', async () => {
    let answer: string | undefined;
    const agent = createExternalAgent({
      name: 'codex',
      runner: {
        name: 'asking',
        async *runTurn(input) {
          answer = await input.approvals.request({
            requestId: '1',
            protocol: 'test',
            action: 'command',
            prompt: 'Run it?',
            signal: input.signal,
          });
          yield { type: 'message', text: 'done' };
        },
      },
    });
    await agent.run('go').result();
    expect(answer).toBe('deny');
  });
});

describe('createExternalActiveRun', () => {
  it('records each message as step n with the three step events and an assistant row', async () => {
    const conversation = conversationWithUserTurn('go');
    const run = createExternalActiveRun(
      scriptedRunner([
        { type: 'message', text: 'one' },
        { type: 'message', text: 'two' },
      ]),
      { runId: 'run-a', message: 'go', conversation },
    );
    const names = recordEvents(run);
    const result = await run.result;

    expect(names).toEqual([
      'run.started',
      // The runner stated no call, so the first answer records one that bills someone unknown.
      'usage.accumulated',
      'step.started',
      'generate.completed',
      'step.completed',
      'step.started',
      'generate.completed',
      'step.completed',
      'run.completed',
    ]);
    expect(result.finishReason).toBe('stop-condition');
    expect(result.steps.map((step) => step.step)).toEqual([1, 2]);
    const rows = conversation.getMessages();
    expect(rows.map((row) => row.id).slice(-2)).toEqual(['run-a:step:1', 'run-a:step:2']);
    expect(assistantMessageIdentifier('run-a', 2)).toBe('run-a:step:2');
    expect(rows.at(-1)?.content).toBe('two');
  });

  describe('COR-3643: who its calls bill', () => {
    const accountingOf = async (events: readonly ExternalTurnEvent[]) => {
      const { accounting } = await createExternalActiveRun(scriptedRunner(events), {
        runId: 'run-billing',
        message: 'go',
        conversation: conversationWithUserTurn('go'),
      }).result;
      return accounting;
    };
    const call = { id: 'c', name: 'codex:command', arguments: {} };

    it.each([
      ['a stated call', [{ type: 'call', billing: 'plan' }], ['plan']],
      [
        'a stated call and its answers',
        [
          { type: 'call', billing: 'api-key' },
          { type: 'message', text: 'one' },
          { type: 'message', text: 'two' },
        ],
        ['api-key'],
      ],
      ['an answer with no stated call', [{ type: 'message', text: 'one' }], ['unknown']],
      [
        'a tool use with no stated call',
        [{ type: 'tool', call, outcome: 'success', output: 'ok' }],
        ['unknown'],
      ],
    ] as Array<[string, ExternalTurnEvent[], string[]]>)('%s', async (_name, events, billing) => {
      expect(await accountingOf(events)).toStrictEqual({
        costIncomplete: true,
        billing,
        tokensUnstated: true,
      } as never);
    });

    // A runner that states no call and only streams, as Copilot's does while a reply is written.
    describe.each([
      ['partial text', { type: 'text-delta', delta: 'hel' }],
      ['a tool that started', { type: 'tool-start', call }],
    ] as Array<[string, ExternalTurnEvent]>)('%s before the turn ends', (_name, partial) => {
      it.each(['fails', 'is canceled'])('records one unknown call when it %s', async (ending) => {
        const streamed = Promise.withResolvers<void>();
        const usages: unknown[] = [];
        const run = createExternalActiveRun(
          {
            name: 'partial',
            async *runTurn({ signal }) {
              yield partial;
              yield partial;
              if (ending === 'fails') throw new Error('The runtime went away.');
              streamed.resolve();
              await new Promise((resolve) => signal.addEventListener('abort', resolve));
            },
          },
          { runId: 'run-partial', message: 'go', conversation: conversationWithUserTurn('go') },
        );
        run.addEventListener('usage.accumulated', (event) => usages.push(event));
        if (ending === 'is canceled') {
          await streamed.promise;
          run.abort('stop');
        }
        const result = await run.result;
        expect(result.finishReason).toBe(ending === 'fails' ? 'error' : 'aborted');
        expect(result.accounting).toStrictEqual({
          costIncomplete: true,
          billing: ['unknown'],
          tokensUnstated: true,
        });
        expect(usages).toHaveLength(1);
      });
    });

    it('a call stated before its partial text is the only one recorded', async () => {
      const accounting = await accountingOf([
        { type: 'call', billing: 'plan' },
        { type: 'text-delta', delta: 'hel' },
        { type: 'tool-start', call },
      ]);
      expect(accounting?.billing).toEqual(['plan']);
    });

    it('a turn that sent nothing records no accounting', async () => {
      expect(await accountingOf([{ type: 'state', state: { threadId: 't' } }])).toBeUndefined();
    });

    it('an aborted turn says so on its event as on its result', async () => {
      const called = Promise.withResolvers<void>();
      const run = createExternalActiveRun(
        {
          name: 'held',
          async *runTurn({ signal }) {
            yield { type: 'call', billing: 'plan' };
            called.resolve();
            await new Promise((resolve) => signal.addEventListener('abort', resolve));
          },
        },
        { runId: 'run-held', message: 'go', conversation: conversationWithUserTurn('go') },
      );
      let aborted: RunAbortedEvent | undefined;
      run.addEventListener('run.aborted', (event) => (aborted = event));
      await called.promise;
      run.abort('stop');
      const result = await run.result;
      expect(result.accounting?.billing).toEqual(['plan']);
      expect(aborted?.accounting).toEqual(result.accounting);
    });
  });

  it('announces a running native tool before it finishes and saves one correlated result', async () => {
    const call = { id: 'native-command', name: 'codex:command', arguments: { command: 'pwd' } };
    const announced = Promise.withResolvers<number>();
    const finish = Promise.withResolvers<void>();
    const run = createExternalActiveRun(
      {
        name: 'native',
        async *runTurn() {
          yield { type: 'tool-start', call };
          await finish.promise;
          yield { type: 'message', text: 'Checking the workspace.' };
          yield { type: 'tool', call, outcome: 'success', output: '/workspace' };
        },
      },
      { runId: 'native-run', message: 'go', conversation: conversationWithUserTurn('go') },
    );
    const starts: number[] = [];
    const ends: number[] = [];
    run.addEventListener('tools.executing', (event) => {
      starts.push(event.step);
      announced.resolve(event.step);
    });
    run.addEventListener('tools.executed', (event) => ends.push(event.step));

    try {
      expect(await announced.promise).toBe(1);
      expect(ends).toEqual([]);
    } finally {
      finish.resolve();
    }
    const result = await run.result;
    expect(starts).toEqual([1]);
    expect(ends).toEqual([1]);
    expect(result.steps.find((step) => step.step === 1)?.results[0]).toMatchObject({
      callId: call.id,
      content: '/workspace',
    });
  });

  it('records the generate response as the message text with no tool calls', async () => {
    const run = createExternalActiveRun(scriptedRunner([{ type: 'message', text: 'answer' }]), {
      runId: 'run-b',
      message: 'go',
      conversation: conversationWithUserTurn('go'),
    });
    const responses: unknown[] = [];
    run.addEventListener('generate.completed', (event) => responses.push(event.response));
    await run.result;
    expect(responses).toEqual([{ content: 'answer', toolCalls: [] }]);
  });

  it('hands the runner the history, the saved state and the run identity', async () => {
    const seen: ExternalTurnInput[] = [];
    const run = createExternalActiveRun(scriptedRunner([], seen), {
      runId: 'run-c',
      sessionId: 'session-c',
      message: 'go',
      conversation: conversationWithUserTurn('go'),
      state: { thread: 't-1' },
    });
    await run.result;
    expect(seen[0]).toMatchObject({
      runId: 'run-c',
      sessionId: 'session-c',
      message: 'go',
      state: { thread: 't-1' },
    });
    const history = seen[0]?.history;
    expect(history?.ids).toHaveLength(1);
    expect(history?.messages[history.ids[0] ?? '']?.content).toBe('go');
  });

  it('reports each state event through onState, in order', async () => {
    const states: unknown[] = [];
    const run = createExternalActiveRun(
      scriptedRunner([
        { type: 'state', state: 1 },
        { type: 'message', text: 'x' },
        { type: 'state', state: 2 },
      ]),
      {
        runId: 'run-d',
        message: 'go',
        conversation: conversationWithUserTurn('go'),
        onState: (state) => states.push(state),
      },
    );
    await run.result;
    expect(states).toEqual([1, 2]);
  });

  it('records a throw as run.error and then run.completed, and never rejects', async () => {
    const run = createExternalActiveRun(
      {
        name: 'dying',
        async *runTurn() {
          yield { type: 'message', text: 'partial' };
          throw new Error('the process died');
        },
      },
      { runId: 'run-e', message: 'go', conversation: conversationWithUserTurn('go') },
    );
    const names = recordEvents(run);
    const errors: RunErrorEvent[] = [];
    run.addEventListener('run.error', (event) => errors.push(event));
    const completed: RunCompletedEvent[] = [];
    run.addEventListener('run.completed', (event) => completed.push(event));
    const result = await run.result;

    expect(errors.map((event) => event.error.message)).toEqual(['the process died']);
    expect(names.slice(-2)).toEqual(['run.error', 'run.completed']);
    expect(completed[0]?.finishReason).toBe('error');
    expect(result.finishReason).toBe('error');
    expect(result.steps).toHaveLength(1);
  });

  it('records an abort as run.aborted once the runner ends, handing it the signal', async () => {
    let release = (): void => undefined;
    const ended = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sawAbort = false;
    const run = createExternalActiveRun(
      {
        name: 'waiting',
        async *runTurn(input) {
          input.signal.addEventListener('abort', () => (sawAbort = true), { once: true });
          await ended;
          yield { type: 'message', text: 'late' };
        },
      },
      { runId: 'run-f', message: 'go', conversation: conversationWithUserTurn('go') },
    );
    const aborted: RunAbortedEvent[] = [];
    run.addEventListener('run.aborted', (event) => aborted.push(event));
    await waitUntil(() => run.snapshot().status === 'running');
    run.abort('stop it');
    await waitUntil(() => sawAbort);
    // The run settles when the runner's iterator ends, not before.
    expect(aborted).toHaveLength(0);
    release();
    const result = await run.result;
    expect(result.finishReason).toBe('aborted');
    expect(aborted.map((event) => event.reason)).toEqual(['stop it']);
  });

  it.each([true, false])('promotes claimed input only when accepted (%s)', async (accepted) => {
    const conversation = conversationWithUserTurn('go');
    const claimed: string[][] = [];
    const saved: unknown[] = [];
    const settled: unknown[] = [];
    let pending = [
      {
        id: 'input-1',
        commandId: 'command-1',
        deliveryMode: 'queue',
        payload: 'and this too',
      },
    ];
    const run = createExternalActiveRun(
      {
        name: 'claiming',
        async *runTurn(input) {
          claimed.push([...(await input.claimInput(async () => accepted))]);
          claimed.push([...(await input.claimInput())]);
          yield { type: 'message', text: 'ok' };
        },
      },
      {
        runId: 'run-g',
        sessionId: 'session-g',
        message: 'go',
        conversation,
        sessionInput: {
          claimPending: async () => {
            const now = pending;
            pending = [];
            return now as never;
          },
          settle: async (deliveries) => void settled.push(deliveries),
        },
        checkpointStore: {
          saveConversation: async (
            _runId: string,
            _snapshot: unknown,
            promotion: SessionInputPromotionWrite | undefined,
          ) => void saved.push(promotion),
        } as unknown as CheckpointStore,
      },
    );
    await run.result;
    expect(claimed).toEqual([accepted ? ['and this too'] : [], []]);
    const row = conversation.getMessages().find((message) => message.id === 'input-1');
    if (accepted) {
      expect(row).toMatchObject({ role: 'user', content: 'and this too' });
      expect(saved).toMatchObject([{ sessionId: 'session-g', deliveries: [{ id: 'input-1' }] }]);
      expect(settled).toHaveLength(1);
    } else {
      expect(row).toBeUndefined();
      expect(saved).toEqual([]);
      expect(settled).toEqual([]);
    }
  });

  it('returns no input when it has no gate to claim from', async () => {
    const claimed: string[][] = [];
    const run = createExternalActiveRun(
      {
        name: 'claiming',
        async *runTurn(input) {
          claimed.push([...(await input.claimInput())]);
        },
      },
      { runId: 'run-h', message: 'go', conversation: conversationWithUserTurn('go') },
    );
    await run.result;
    expect(claimed).toEqual([[]]);
  });

  it('binds an approval request to the run as both parent and child, and closes it when the turn ends', async () => {
    const requests: ChildApprovalRequest[] = [];
    const approvals: ChildApprovalGate = {
      request: async (request) => {
        requests.push(request);
        return 'approve';
      },
    };
    let outcome: string | undefined;
    let neverAnswered: AbortSignal | undefined;
    const run = createExternalActiveRun(
      {
        name: 'asking',
        async *runTurn(input) {
          outcome = await input.approvals.request({
            requestId: 'r-1',
            protocol: 'test',
            action: 'command',
            prompt: 'Run it?',
            signal: input.signal,
          });
          // A question the runner leaves open when it ends.
          void input.approvals.request({
            requestId: 'r-2',
            protocol: 'test',
            action: 'file-change',
            prompt: 'Change it?',
            signal: input.signal,
          });
          yield { type: 'message', text: 'done' };
        },
      },
      { runId: 'run-i', message: 'go', conversation: conversationWithUserTurn('go'), approvals },
    );
    await run.result;
    neverAnswered = requests[1]?.signal;
    expect(outcome).toBe('approve');
    expect(requests.map((request) => [request.parentRunId, request.childRunId])).toEqual([
      ['run-i', 'run-i'],
      ['run-i', 'run-i'],
    ]);
    expect(neverAnswered?.aborted).toBe(true);
  });

  it('closes an approval the runner scoped to its own signal when the run is cancelled', async () => {
    // A gate that answers `closed` once its request's signal aborts, as Bureau's does.
    const approvals: ChildApprovalGate = {
      request: (request) =>
        new Promise((resolve) => {
          request.signal.addEventListener('abort', () => resolve('closed'), { once: true });
        }),
    };
    let outcome: string | undefined;
    const run = createExternalActiveRun(
      {
        name: 'own-signal',
        async *runTurn(input) {
          // The runner ends only once its question is answered, and ties the question to a
          // signal of its own that nothing aborts.
          outcome = await input.approvals.request({
            requestId: 'r-own',
            protocol: 'test',
            action: 'command',
            prompt: 'Run it?',
            signal: new AbortController().signal,
          });
          yield { type: 'message', text: 'unreached' };
        },
      },
      { runId: 'run-k', message: 'go', conversation: conversationWithUserTurn('go'), approvals },
    );
    await waitUntil(() => run.snapshot().status === 'running');
    run.abort('stop it');
    const result = await run.result;
    expect(outcome).toBe('closed');
    expect(result.finishReason).toBe('aborted');
  });

  it('starts the turn on a later microtask, so a caller can subscribe first', async () => {
    let started = false;
    const run = createExternalActiveRun(
      {
        name: 'late',
        async *runTurn() {
          started = true;
          yield { type: 'message', text: 'x' };
        },
      },
      { runId: 'run-j', message: 'go', conversation: conversationWithUserTurn('go') },
    );
    expect(started).toBe(false);
    await run.result;
    expect(started).toBe(true);
  });
});
