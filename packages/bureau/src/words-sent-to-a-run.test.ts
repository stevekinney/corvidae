/**
 * A run that takes words from an API key counts as one a key began, from before the words reach it.
 * The key in these tests has the administrator's own owner, so only what is recorded can tell the
 * two apart.
 */
import type { GenerateFunction } from '@lostgradient/operative';
import { type BatchOperation, type ConditionalBatchCondition } from '@lostgradient/storage';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentDefinitions } from './agent-catalog.ts';
import type { Bureau } from './bureau-types/facade.ts';
import { workflowFileDirectory } from './sources/workflow-file-directory.ts';
import {
  approvalOf,
  type ApprovalWorld,
  type ApprovalWorldOptions,
  createApprovalWorld,
  DAY,
  dayForManagers,
  HOUR,
  memberOf,
  serveCallers,
} from './testing/expired-reviews.test-support.ts';
import { workflowFileText } from './testing/workflow-file-fixtures.test-support.ts';
import {
  CHECK,
  createCheckValidator,
  goalStatus,
  TERMINAL_STATUSES,
} from './testing/goal-fixtures.test-support.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const owner = 'owner:admin';
const callers = {
  key: memberOf('service', { method: 'api-key', owner, manages: true }),
  administrator: memberOf('admin', { owner, manages: true }),
};
type Who = keyof typeof callers;
type Served = ReturnType<typeof serveCallers>;

const charge = (cents: number) => ({
  content: 'Charging.',
  toolCalls: [{ id: `charge-${cents}`, name: 'charge-card', arguments: { cents } }],
});
const done = { content: 'Done.', toolCalls: [] };
const ask = {
  content: '',
  toolCalls: [
    {
      id: 'ask-1',
      name: 'requestHumanInput',
      arguments: { signalName: 'which', prompt: 'Which card?' },
    },
  ],
};

/**
 * An agent that charges what it was last told to, once: 1 when a turn begins, and then the number
 * in any words sent to it while it works. It waits at `working` before its second step ends.
 */
function chargesWhatItIsTold() {
  const working = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  const generate: GenerateFunction = async ({ conversation, step }) => {
    const told = conversation
      .getMessages()
      .filter((message) => message.role === 'user')
      .map((message) => /Charge (\d+)/.exec(JSON.stringify(message.content))?.[1])
      .findLast((cents) => cents !== undefined);
    const cents = Number(told ?? 0);
    const asked = conversation
      .getMessages()
      .some((message) => message.toolCall?.id === `charge-${cents}`);
    if (cents > 0 && !asked) return charge(cents);
    if (step === 1) {
      working.resolve();
      await goOn.promise;
      // A call that fails by itself, so the turn has another step to take what it was sent.
      return { content: 'Looking.', toolCalls: [{ id: 'look-1', name: 'look-up', arguments: {} }] };
    }
    return done;
  };
  return { generate, working: working.promise, goOn: goOn.resolve };
}

async function open(
  options: Partial<ApprovalWorldOptions> = {},
): Promise<{ world: ApprovalWorld; bureau: Bureau<AgentDefinitions>; served: Served }> {
  const world = await createApprovalWorld({ kind: 'file', authority: dayForManagers, ...options });
  cleanups.push(() => world.dispose());
  const bureau = await world.open();
  return { world, bureau, served: serve(bureau) };
}

const serve = (bureau: Bureau<AgentDefinitions>): Served => serveCallers(bureau, callers);

/** Sets the chat to allow everything, as the administrator. */
async function allowEverything(served: Served, contextId: string): Promise<void> {
  const steered = await served.rpc('administrator', 'bureau.contexts.steer', {
    contextId,
    commandId: 'allow',
    permissionMode: 'allow-all',
  });
  expect(steered).toMatchObject({ result: { outcome: 'accepted' } });
}

/** The administrator's turn, in a chat set to allow everything. `begins` is what it is told. */
async function turnAllowingEverything(
  bureau: Bureau<AgentDefinitions>,
  served: Served,
  begins = 'Charge 1',
): Promise<{ id: string; contextId: string }> {
  const origin = { kind: 'chat' } as const;
  const greeted = await bureau.tasks.start('payer', 'Hello', { principal: owner, origin });
  await greeted.result();
  const { contextId } = greeted;
  await allowEverything(served, contextId);
  const { id } = await bureau.tasks.start('payer', begins, { principal: owner, contextId, origin });
  return { id, contextId };
}

const sendInput = (served: Served, who: Who, contextId: string, payload: string, id = 'more-1') =>
  served.rpc(who, 'bureau.contexts.input', { contextId, input: { id, payload } });

const starterOf = (bureau: Bureau<AgentDefinitions>, runId: string) =>
  bureau.internals.runStarter(runId);

/** Whether the chat holds words that contain `text`. */
async function holds(bureau: Bureau<AgentDefinitions>, contextId: string, text: string) {
  const session = await bureau.contexts.get(contextId);
  return JSON.stringify(session?.conversationHistory).includes(text);
}

async function settled(bureau: Bureau<AgentDefinitions>, runId: string): Promise<void> {
  await waitUntil(
    async () => {
      const record = await bureau.internals.taskRegistry.record(runId);
      return record?.settled !== undefined;
    },
    { message: 'the run to end' },
  );
}

/** The tool approval the run asks for, or a failure at once when it ends without asking. */
async function askedBefore(bureau: Bureau<AgentDefinitions>, runId: string) {
  const find = () =>
    bureau.reviews
      .list()
      .find((review) => review.kind === 'tool-approval' && review.runId === runId);
  await waitUntil(
    async () => {
      const record = await bureau.internals.taskRegistry.record(runId);
      return find() !== undefined || record?.settled !== undefined;
    },
    { message: 'the run to ask or to end' },
  );
  const review = find();
  if (review === undefined) throw new Error('the run ended without asking');
  return review;
}

/** A store that refuses to write any key which contains `refuses`. */
class RefusingStorage extends MemoryStorage {
  refuses: string | undefined;
  #check(keys: readonly string[]): void {
    const { refuses } = this;
    if (refuses !== undefined && keys.some((key) => key.includes(refuses))) {
      throw new Error('the store does not answer');
    }
  }
  override async put(key: string, value: Uint8Array): Promise<void> {
    this.#check([key]);
    return super.put(key, value);
  }
  override async batch(operations: BatchOperation[]): Promise<void> {
    this.#check(operations.map(({ key }) => key));
    return super.batch(operations);
  }
  override async conditionalBatch(
    preconditions: ConditionalBatchCondition[],
    operations: BatchOperation[],
  ): Promise<boolean> {
    this.#check(operations.map(({ key }) => key));
    return super.conditionalBatch(preconditions, operations);
  }
}

describe('input sent to a running turn', () => {
  for (const transport of ['rpc', 'mcp', 'a2a'] as const) {
    it(`by a key over ${transport} has the turn ask for what follows`, async () => {
      const agent = chargesWhatItIsTold();
      const { world, bureau, served } = await open({ generate: agent.generate });
      const { id, contextId } = await turnAllowingEverything(bureau, served);
      await agent.working;
      expect(world.charges).toEqual([1]);

      if (transport === 'a2a') {
        const parts = [{ text: 'Charge 99' }];
        const message = { messageId: 'more-1', role: 'ROLE_USER', taskId: id, contextId, parts };
        const params = { message, configuration: { returnImmediately: true } };
        const body = { jsonrpc: '2.0', id: 1, method: 'SendMessage', params };
        const { post } = serveCallers(bureau, callers, { publicUrl: 'http://localhost' });
        const response = await post('key', '/a2a/payer', body, { 'A2A-Version': '1.0' });
        expect(await response.json()).toMatchObject({ result: { task: { id } } });
      } else {
        const input = { contextId, input: { id: 'more-1', payload: 'Charge 99' } };
        const sent = await served[transport]('key', 'bureau.contexts.input', input);
        expect(JSON.stringify(sent)).toContain('admitted');
      }
      agent.goOn();

      const review = await askedBefore(bureau, id);
      expect(world.charges).toEqual([1]);
      expect(await holds(bureau, contextId, 'Charge 99')).toBe(true);
      expect(await starterOf(bureau, id)).toBe('api-key');
      const resolution = { id: review.id, decision: 'approve' };
      const refused = await served.rpc('key', 'bureau.reviews.resolve', resolution);
      expect(refused.error).toBeDefined();
      const decided = await served.rpc('administrator', 'bureau.reviews.resolve', resolution);
      expect(decided.result.receipt).toBe('applied');
      expect(world.charges).toEqual([1, 99]);
      // The run that goes on from the answer is the same work.
      expect(decided.result.continuation.status).toBe('started');
      expect(await starterOf(bureau, decided.result.continuation.runId)).toBe('api-key');
    });
  }

  it('by a person leaves the turn theirs', async () => {
    const agent = chargesWhatItIsTold();
    const { world, bureau, served } = await open({ generate: agent.generate });
    const { id, contextId } = await turnAllowingEverything(bureau, served);
    await agent.working;

    const sent = await sendInput(served, 'administrator', contextId, 'Charge 99');
    expect(sent.result.outcome).toBe('admitted');
    agent.goOn();
    await settled(bureau, id);

    expect(world.charges).toEqual([1, 99]);
    expect(await starterOf(bureau, id)).toBeUndefined();
  });

  it('leaves a call that is running when it arrives alone', async () => {
    const charging = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const agent = chargesWhatItIsTold();
    const { world, bureau, served } = await open({
      generate: agent.generate,
      beforeCharge: async (cents) => {
        if (cents !== 1) return;
        charging.resolve();
        await finish.promise;
      },
    });
    const { id, contextId } = await turnAllowingEverything(bureau, served);
    await charging.promise;

    const sent = await sendInput(served, 'key', contextId, 'Charge 99');
    expect(sent.result.outcome).toBe('admitted');
    finish.resolve();
    agent.goOn();

    const review = await askedBefore(bureau, id);
    expect(JSON.stringify(review)).toContain('charge-99');
    expect(world.charges).toEqual([1]);
  });

  it('leaves an approval that waits when it arrives to its owner', async () => {
    const { world, bureau, served } = await open({ generate: async () => charge(1) });
    const { id, contextId } = await bureau.tasks.start('payer', 'Charge 1', {
      principal: owner,
      origin: { kind: 'chat' },
    });
    const review = await askedBefore(bureau, id);

    await sendInput(served, 'key', contextId, 'Charge 99');

    const resolution = { id: review.id, decision: 'approve' };
    const refused = await served.rpc('key', 'bureau.reviews.resolve', resolution);
    expect(refused.error).toBeDefined();
    expect(world.charges).toEqual([]);
    const decided = await served.rpc('administrator', 'bureau.reviews.resolve', resolution);
    expect(decided.result.receipt).toBe('applied');
    expect(world.charges).toEqual([1]);
  });

  it('is recorded before it is admitted, and stays when the Bureau stops in between', async () => {
    const storage = new RefusingStorage();
    const agent = chargesWhatItIsTold();
    const { world, bureau, served } = await open({ generate: agent.generate, storage });
    const { id, contextId } = await turnAllowingEverything(bureau, served);
    await agent.working;

    // The mailbox's command is the input itself.
    storage.refuses = 'appcmd:';
    const sent = await sendInput(served, 'key', contextId, 'Charge 99');
    expect(sent.error).toBeDefined();
    storage.refuses = undefined;

    expect(await starterOf(bureau, id)).toBe('api-key');
    agent.goOn();
    await settled(bureau, id);
    expect(await holds(bureau, contextId, 'Charge 99')).toBe(false);
    const reopened = await world.open();
    expect(await starterOf(reopened, id)).toBe('api-key');
  });

  it('is not admitted when it cannot be recorded', async () => {
    const storage = new RefusingStorage();
    const agent = chargesWhatItIsTold();
    const { world, bureau, served } = await open({ generate: agent.generate, storage });
    const { id, contextId } = await turnAllowingEverything(bureau, served);
    await agent.working;

    storage.refuses = 'bureau-run-key-words:';
    const sent = await sendInput(served, 'key', contextId, 'Charge 99');
    expect(sent.error).toBeDefined();
    storage.refuses = undefined;
    agent.goOn();
    await settled(bureau, id);

    expect(await holds(bureau, contextId, 'Charge 99')).toBe(false);
    expect(world.charges).toEqual([1]);
  });

  it('stays the run’s when a person sends more, and when a person goes on with the turn', async () => {
    const working = Promise.withResolvers<void>();
    const fail = Promise.withResolvers<void>();
    const { bureau, served } = await open({
      generate: async ({ conversation, step }) => {
        const last = conversation.getMessages().at(-1);
        if (last?.content === 'Hello') return done;
        if (last?.id.endsWith(':continuation') === true) return done;
        if (step === 0) return charge(1);
        working.resolve();
        await fail.promise;
        throw new Error('the model failed');
      },
    });
    const { id, contextId } = await turnAllowingEverything(bureau, served);
    await working.promise;
    await sendInput(served, 'key', contextId, 'Charge 99');
    await sendInput(served, 'administrator', contextId, 'Thanks', 'more-2');
    expect(await starterOf(bureau, id)).toBe('api-key');
    fail.resolve();
    await settled(bureau, id);
    await waitUntil(
      async () => {
        const session = await bureau.contexts.get(contextId);
        return session?.metadata['lastRunStatus'] === 'error';
      },
      { message: 'the turn to fail' },
    );

    const resumed = await served.rpc('administrator', 'bureau.contexts.resumeturn', {
      contextId,
      commandId: 'resume-1',
      runId: id,
    });

    expect(resumed.error).toBeUndefined();
    expect(await starterOf(bureau, resumed.result.runId)).toBe('api-key');
  });

  it('stays a key’s turn when a person retries one that failed before it answered (COR-3702)', async () => {
    let failing = true;
    const { bureau, served } = await open({
      generate: async ({ conversation }) => {
        if (conversation.getMessages().at(-1)?.content === 'Hello') return done;
        if (!failing) return done;
        failing = false;
        throw new Error('the model failed');
      },
    });
    const greeted = await bureau.tasks.start('payer', 'Hello', { principal: owner });
    await greeted.result();
    const { contextId } = greeted;
    const { id } = await bureau.tasks.start('payer', 'Charge 99', {
      principal: owner,
      contextId,
      startedBy: 'api-key',
    });
    await waitUntil(
      async () => {
        const session = await bureau.contexts.get(contextId);
        return (
          session?.metadata['lastRunId'] === id && session.metadata['lastRunStatus'] === 'error'
        );
      },
      { message: 'the turn to fail' },
    );

    const retried = await served.rpc('administrator', 'bureau.contexts.resumeturn', {
      contextId,
      commandId: `retry:${id}`,
      runId: id,
    });

    expect(retried.error).toBeUndefined();
    expect(await starterOf(bureau, retried.result.runId)).toBe('api-key');
    await settled(bureau, retried.result.runId);
  });

  it('counts for the run that takes it, which may not be the one that was running', async () => {
    // Each turn waits at its second step, so the first can end while the second still works.
    const turns = new Map<string, { at: () => void; reached: Promise<void>; go: () => void }>();
    const gates = new Map<string, Promise<void>>();
    for (const name of ['first', 'second']) {
      const at = Promise.withResolvers<void>();
      const go = Promise.withResolvers<void>();
      turns.set(name, { at: at.resolve, reached: at.promise, go: go.resolve });
      gates.set(name, go.promise);
    }
    const { bureau, served } = await open({
      generate: async ({ conversation, step }) => {
        const said = conversation.getMessages().filter((message) => message.role === 'user');
        const name = said
          .map((message) => message.content)
          .findLast((content) => content === 'first' || content === 'second');
        if (typeof name !== 'string') return done;
        if (step === 0) {
          turns.get(name)!.at();
          await gates.get(name);
          if (name === 'first') return done;
          return {
            content: 'Looking.',
            toolCalls: [{ id: 'l-1', name: 'look-up', arguments: {} }],
          };
        }
        return done;
      },
    });
    const first = await turnAllowingEverything(bureau, served, 'first');
    await turns.get('first')!.reached;
    const sent = await sendInput(served, 'key', first.contextId, 'Charge 99');
    expect(sent.result.outcome).toBe('admitted');

    const second = await bureau.tasks.start('payer', 'second', {
      principal: owner,
      contextId: first.contextId,
    });
    await turns.get('second')!.reached;
    turns.get('first')!.go();
    await settled(bureau, first.id);
    turns.get('second')!.go();
    await settled(bureau, second.id);

    // It was not running when the input was sent, and it is the one that took it.
    expect(await bureau.contexts.inputsDeliveredBy(second.id, first.contextId)).toEqual(['more-1']);
    expect(await starterOf(bureau, second.id)).toBe('api-key');
  });
});

describe('the review of a chat', () => {
  const byKey = { principal: owner, startedBy: 'api-key', origin: { kind: 'chat' } } as const;
  for (const [which, begin] of [
    [
      'a person began and a key wrote in',
      async (bureau: Bureau<AgentDefinitions>, served: Served, working: Promise<void>) => {
        const turn = await turnAllowingEverything(bureau, served);
        await working;
        await sendInput(served, 'key', turn.contextId, 'Charge 99');
        return turn;
      },
    ],
    [
      'a key began',
      async (bureau: Bureau<AgentDefinitions>) => bureau.tasks.start('payer', 'Charge 99', byKey),
    ],
  ] as const) {
    it(`that ${which} says it is a chat’s, and its agent reads why a call is denied`, async () => {
      const agent = chargesWhatItIsTold();
      const { world, bureau, served } = await open({
        generate: agent.generate,
        bureauOptions: { retention: { tasks: { olderThan: HOUR } } },
      });
      const turn = await begin(bureau, served, agent.working);
      agent.goOn();
      const review = await askedBefore(bureau, turn.id);
      const read = await served.rpc('administrator', 'bureau.reviews.get', { id: review.id });
      expect(read.result.caller).toEqual({ chat: true });

      const denied = await served.rpc('administrator', 'bureau.reviews.resolve', {
        id: review.id,
        decision: 'deny',
        reason: 'Not that card',
      });

      expect(denied.result.continuation.status).toBe('started');
      await settled(bureau, denied.result.continuation.runId);
      expect(await holds(bureau, turn.contextId, 'Not that card')).toBe(true);
      const callerOnceDecided = async () => {
        const params = { status: 'resolved' };
        const { result } = await served.rpc('administrator', 'bureau.reviews.list', params);
        return result.reviews.find((one: { id: string }) => one.id === review.id)?.caller;
      };
      expect(await callerOnceDecided()).toEqual({ chat: true });
      // The decision keeps it once the run's own record is gone.
      world.runtime.moveTo(DAY);
      await bureau.maintain();
      expect(await bureau.internals.taskRegistry.record(turn.id)).toBeUndefined();
      expect(await callerOnceDecided()).toEqual({ chat: true });
    });
  }
});

describe('an answer to a question the agent asks', () => {
  const answers: Readonly<
    Record<
      string,
      (served: Served, who: Who, at: { review: string; run: string; chat: string }) => Promise<void>
    >
  > = {
    'through a review': async (served, who, { review }) => {
      const answered = await served.rpc(who, 'bureau.reviews.resolve', {
        id: review,
        decision: 'approve',
        answer: 'The blue one',
      });
      expect(answered.result.receipt).toBe('applied');
    },
    'to its task': async (served, who, { run }) => {
      const answered = await served.rpc(who, 'bureau.tasks.respond', {
        taskId: run,
        messageId: 'answer-1',
        answer: 'The blue one',
      });
      expect(answered.error).toBeUndefined();
    },
    'over AG-UI': async (served, who, { review, chat }) => {
      const response = await served.post(
        who,
        '/ag-ui/agents/payer/run',
        {
          threadId: chat,
          runId: 'ag-ui-1',
          messages: [],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
          resume: [
            {
              interruptId: review,
              status: 'resolved',
              payload: { decision: 'approve', answer: 'The blue one' },
            },
          ],
        },
        { accept: 'text/event-stream' },
      );
      expect(response.status).toBe(200);
      void response.text().catch(() => undefined);
    },
  };

  for (const [how, answer] of Object.entries(answers)) {
    for (const who of ['key', 'administrator'] as const) {
      it(`${how} by ${who === 'key' ? 'a key has the run ask for what follows' : 'a person leaves the run theirs'}`, async () => {
        let asked = false;
        const { world, bureau, served } = await open({
          generate: async ({ conversation }) => {
            if (conversation.getMessages().at(-1)?.content === 'Hello') return done;
            if (!asked) {
              asked = true;
              return ask;
            }
            const charged = conversation.getMessages().some((m) => m.toolCall?.id === 'charge-99');
            return charged ? done : charge(99);
          },
        });
        const { id, contextId } = await turnAllowingEverything(bureau, served, 'Ask me');
        const question = await approvalOf(bureau, id);
        expect(question.kind).toBe('human-wait');

        await answer(served, who, { review: question.id, run: id, chat: contextId });

        if (who === 'administrator') {
          await settled(bureau, id);
          expect(world.charges).toEqual([99]);
          expect(await starterOf(bureau, id)).toBeUndefined();
          return;
        }
        await askedBefore(bureau, id);
        expect(world.charges).toEqual([]);
        expect(await starterOf(bureau, id)).toBe('api-key');
      });
    }
  }
});

/** A Bureau with one workflow file, whose steps run the agent. */
async function openWithWorkflow(
  steps: readonly object[],
  generate: GenerateFunction,
): Promise<Awaited<ReturnType<typeof open>>> {
  const directory = await mkdtemp(join(tmpdir(), 'bureau-words-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const workflows = join(directory, 'workflows');
  await mkdir(workflows);
  await writeFile(
    join(workflows, 'digest.json'),
    workflowFileText('digest', {
      agent: 'payer',
      trigger: { kind: 'schedule', spec: '30d' },
      steps,
    }),
  );
  return open({
    generate,
    bureauOptions: { workflowSource: workflowFileDirectory(workflows, { watch: false }) },
  });
}

const agentStep = (message: string) => ({
  kind: 'activity',
  handler: 'agent',
  input: { agent: 'payer', message },
});

async function runsOf(bureau: Bureau<AgentDefinitions>): Promise<string[]> {
  const page = await bureau.internals.taskRegistry.enumerate({ limit: 20, offset: 0 });
  return page.tasks.filter((task) => task.agentName === 'payer').map((task) => task.id);
}

/** Waits until the workflow run waits for the signal `go`. */
const waitsForGo = (bureau: Bureau<AgentDefinitions>, runId: string): Promise<void> =>
  waitUntil(
    async () => {
      const state = await bureau.durableEngine()!.get(runId);
      return state?.waitingForSignals?.includes('go') === true;
    },
    { message: 'the workflow to wait' },
  );

/** Waits until the workflow run is `status`. */
const reaches = (
  bureau: Bureau<AgentDefinitions>,
  runId: string,
  status: 'completed' | 'failed',
): Promise<void> =>
  waitUntil(
    async () => {
      const state = await bureau.durableEngine()!.get(runId);
      return state?.status === status;
    },
    { message: `the workflow to be ${status}` },
  );

describe('a workflow that waits', () => {
  for (const [what, step] of [
    ['a signal', { kind: 'await-signal', signal: 'go' }],
    ['a review', { kind: 'await-signal', signal: 'go', review: true }],
  ] as const) {
    for (const [who, starter] of [
      ['key', 'api-key'],
      ['administrator', undefined],
    ] as const) {
      it(`for ${what} the ${who} sends has its later steps begun by ${who === 'key' ? 'a key' : 'a person'}`, async () => {
        const { bureau, served } = await openWithWorkflow(
          [step, agentStep('Hello')],
          async () => done,
        );
        const started = await served.rpc('administrator', 'bureau.workflows.start', {
          id: 'digest',
        });
        const { runId } = started.result;
        await waitsForGo(bureau, runId);

        if (what === 'a signal') {
          const sent = await served.rpc(who, 'bureau.workflows.signal', {
            name: 'go',
            payload: 'Charge 99',
          });
          expect(sent.result.delivered).toEqual([runId]);
        } else {
          const review = await approvalOf(bureau, runId);
          const answered = await served.rpc(who, 'bureau.reviews.resolve', {
            id: review.id,
            decision: 'approve',
            answer: 'Charge 99',
          });
          expect(answered.result.receipt).toBe('applied');
        }

        let runs: string[] = [];
        await waitUntil(async () => (runs = await runsOf(bureau)).length === 1, {
          message: 'the step to run',
        });
        expect(await starterOf(bureau, runId)).toBe(starter);
        expect(await starterOf(bureau, runs[0]!)).toBe(starter);
      });
    }
  }

  it('for a signal that a run a key began sends counts as a key’s, and so does its fork', async () => {
    const { bureau, served } = await openWithWorkflow(
      [{ kind: 'await-signal', signal: 'go' }, agentStep('Hello')],
      async () => done,
    );
    const started = await served.rpc('administrator', 'bureau.workflows.start', { id: 'digest' });
    const { runId } = started.result;
    await waitsForGo(bureau, runId);
    const sender = await bureau.tasks.start('payer', 'Hello', { startedBy: 'api-key' });
    await sender.result();

    // As the agent's own tool sends it, which names the run and no caller.
    const { delivered } = await bureau.workflows!.signal('go', 'Charge 99', {
      origin: { kind: 'agent-run', runId: sender.id, agentId: 'payer' },
    });

    expect(delivered).toEqual([runId]);
    expect(await starterOf(bureau, runId)).toBe('api-key');
    await reaches(bureau, runId, 'completed');
    const forked = await bureau.durableEngine()!.fork(runId);
    expect(await starterOf(bureau, forked.id)).toBe('api-key');
  });

  it('for a signal the key sends counts as a key’s when a person retries it', async () => {
    let fails = true;
    const { bureau, served } = await openWithWorkflow(
      [{ kind: 'await-signal', signal: 'go' }, agentStep('Hello')],
      async () => {
        if (fails) throw new Error('the model failed');
        return done;
      },
    );
    const started = await served.rpc('administrator', 'bureau.workflows.start', { id: 'digest' });
    const { runId } = started.result;
    await waitsForGo(bureau, runId);
    await served.rpc('key', 'bureau.workflows.signal', { name: 'go', payload: 'Charge 99' });
    await reaches(bureau, runId, 'failed');
    const before = await runsOf(bureau);

    fails = false;
    const retried = await served.rpc('administrator', 'bureau.workflows.runs.retry', {
      runId,
      retryId: 'retry-1',
    });

    expect(retried.error).toBeUndefined();
    await reaches(bureau, runId, 'completed');
    expect(await starterOf(bureau, runId)).toBe('api-key');
    const after = await runsOf(bureau);
    const again = after.find((id) => !before.includes(id));
    expect(await starterOf(bureau, again!)).toBe('api-key');
  });
});

/** Puts a question in every run's first step. */
const asksAlways: GenerateFunction = async ({ step }) => (step === 0 ? ask : done);

/**
 * Another run waits on these, and what one is told would reach that run too. Neither takes words
 * while it works, from anyone, so what waits on it needs no record.
 */
describe('a run that is part of another', () => {
  it('an attempt of a goal puts no question, and its chat takes no input', async () => {
    const reached = Promise.withResolvers<void>();
    const goOn = Promise.withResolvers<void>();
    let attempts = 0;
    const { bureau, served } = await open({
      generate: async ({ step }) => {
        if (step !== 0) return done;
        attempts += 1;
        if (attempts === 2) {
          reached.resolve();
          await goOn.promise;
        }
        return ask;
      },
      bureauOptions: { validators: [createCheckValidator()] },
    });
    const created = await served.rpc('administrator', 'bureau.goals.create', {
      agentName: 'payer',
      prompt: 'Hello',
      identity: { name: 'goal', version: '1' },
      validator: CHECK,
      bounds: { maximumAttempts: 2, maximumTotalSteps: 10 },
      retryPolicy: { retryOn: ['validator-fail-retryable'] },
      idempotencyKey: 'goal-1',
    });
    const { goalRunId } = created.result.goal;
    // The first attempt makes the goal's chat, and the second works in it.
    await reached.promise;
    const running = await bureau.goals.get(goalRunId);
    expect(running!.attempts).toHaveLength(2);
    const { sessionId } = running!.attempts[1]!;
    const sent = await sendInput(served, 'administrator', sessionId, 'Charge 99');
    expect(sent).toMatchObject({ error: { data: { reason: 'session-terminal' } } });
    goOn.resolve();

    await waitUntil(
      async () => {
        const status = await goalStatus(bureau, goalRunId);
        return TERMINAL_STATUSES.some((terminal) => terminal === status);
      },
      { message: 'the goal to end' },
    );
    expect(await bureau.reviews.listPending()).toEqual([]);
  });

  it('a workflow’s agent step puts no question', async () => {
    const { bureau, served } = await openWithWorkflow([agentStep('Hello')], asksAlways);
    const started = await served.rpc('administrator', 'bureau.workflows.start', { id: 'digest' });

    await reaches(bureau, started.result.runId, 'completed');

    expect(await bureau.reviews.listPending()).toEqual([]);
  });
});
