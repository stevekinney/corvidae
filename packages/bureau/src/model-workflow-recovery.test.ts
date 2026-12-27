/**
 * COR-3668: `createBureau({ modelWorkflow })` gives the engine the `model` workflow, whose
 * Activities wait on the task ledger for a Worker. A restarted Bureau resumes its runs, which carry
 * a model request and not an agent run's input, and leaves every other run to the rules it had.
 */
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAgent } from '@lostgradient/operative';
import type { Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { activity, decode, Engine, workflow, type WorkflowState } from '@lostgradient/weft';

import type { AgentDefinitions } from './agent-catalog';
import { UnknownScheduleWorkflowError } from './bureau-errors';
import type { Bureau } from './bureau-types/facade';
import type { BureauDiagnostic, BureauOptions } from './bureau-types/options';
import { createBureau } from './create-bureau';
import { createSqliteStorageFixture } from './test/storage-fixtures';
import { startWorkflowBureau } from './testing/workflow-bureau.test-support';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

interface ModelRequest {
  readonly prompt: string;
  /** Wait for the signal `go` before the call, so the run is parked with no task. */
  readonly wait: boolean;
}

/** A `model` workflow, with a note of each call its interceptor saw and each one run on this host. */
function createModelWorkflow() {
  const intercepted: string[] = [];
  const ranOnHost: string[] = [];
  const call = activity({
    name: 'call',
    execute: async (prompt: string) => {
      ranOnHost.push(prompt);
      return `host:${prompt}`;
    },
  });
  return {
    intercepted,
    ranOnHost,
    modelWorkflow: {
      definition: workflow({ name: 'model' })
        .activities({ call })
        .execute(async function* (context, input: ModelRequest) {
          if (input.wait) yield* context.waitForSignal('go');
          return yield* context.run(call, input.prompt);
        }),
      interceptor: {
        *activity(interception, next) {
          intercepted.push(interception.workflowId);
          return yield* next(interception);
        },
      },
    } satisfies NonNullable<BureauOptions<AgentDefinitions>['modelWorkflow']>,
  };
}

async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), 'bureau-model-recovery-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const database = createSqliteStorageFixture({ path: join(directory, 'bureau.sqlite') });
  cleanups.push(() => database.dispose());
  return database;
}

const diagnosticsOf = new WeakMap<Bureau<AgentDefinitions>, BureauDiagnostic[]>();

async function openBureau(
  storage: Storage,
  overrides: Partial<BureauOptions<AgentDefinitions>> = {},
): Promise<Bureau<AgentDefinitions>> {
  const diagnostics: BureauDiagnostic[] = [];
  const bureau = await createBureau<AgentDefinitions>({
    agents: {
      default: createAgent({ generate: async () => ({ content: 'done', toolCalls: [] }) }),
    },
    storage,
    durable: true,
    durableOwnership: { ownership: 'none' },
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    ...overrides,
  });
  diagnosticsOf.set(bureau, diagnostics);
  cleanups.push(() => bureau.dispose());
  return bureau;
}

interface QueuedTask {
  readonly operationId: string;
  readonly workflowId: string;
  readonly state: string;
}

async function tasksIn(storage: Storage): Promise<QueuedTask[]> {
  const tasks: QueuedTask[] = [];
  for await (const [, value] of storage.scan('task-ledger:'))
    tasks.push(decode(value) as QueuedTask);
  return tasks;
}

/**
 * Waits for a run's task. `ranOnHost` lists the Activities that ran here instead: with one there
 * the task never comes, so the wait fails and says why.
 */
async function taskOf(
  storage: Storage,
  workflowId: string,
  ranOnHost: readonly string[],
): Promise<QueuedTask> {
  let task: QueuedTask | undefined;
  await waitUntil(
    async () => {
      const tasks = await tasksIn(storage);
      task = tasks.find((candidate) => candidate.workflowId === workflowId);
      if (task === undefined && ranOnHost.length > 0) {
        throw new Error(`"${ranOnHost.join('", "')}" ran on this host instead of on a Worker`);
      }
      return task !== undefined;
    },
    { message: `a task of "${workflowId}" on the ledger` },
  );
  return task!;
}

/** Waits for an agent run to end, and fails at once when one of its Activities waits for a Worker. */
async function finished(bureau: Bureau<AgentDefinitions>, storage: Storage, runId: string) {
  let ended = false;
  const waiting = bureau.tasks.wait(runId).finally(() => {
    ended = true;
  });
  await waitUntil(
    async () => {
      const tasks = await tasksIn(storage);
      if (tasks.some((task) => task.workflowId === runId)) {
        throw new Error(`An Activity of agent run "${runId}" waits for a Worker`);
      }
      return ended;
    },
    { message: `agent run "${runId}" to end` },
  );
  return waiting;
}

/** Waits for a run's stored status, and returns its record. */
async function runWith(
  engine: Pick<Engine, 'get'>,
  runId: string,
  status: WorkflowState['status'],
): Promise<WorkflowState> {
  let record: WorkflowState | null = null;
  await waitUntil(
    async () => {
      record = await engine.get(runId);
      return record?.status === status;
    },
    { message: `"${runId}" to be ${status}` },
  );
  return record!;
}

/** What `promise` rejected with, or `undefined` when it resolved. */
const rejectionOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

/** Makes every engine's read of one run fail, until the returned spy is restored. */
function failReadsOf(unreadable: string) {
  const read = Engine.prototype.get;
  return spyOn(Engine.prototype, 'get').mockImplementation(function (this: Engine, runId: string) {
    return runId === unreadable
      ? Promise.reject(new Error('the read failed'))
      : read.call(this, runId);
  });
}

const statusOf = async (bureau: Bureau<AgentDefinitions>, runId: string) => {
  const record = await bureau.durableEngine()!.get(runId);
  return record?.status;
};

describe('a Bureau given a model workflow', () => {
  it('registers it as `model`, with its interceptor, and sends only its Activities to Workers', async () => {
    const database = await createStore();
    const model = createModelWorkflow();
    const bureau = await openBureau(database.storage, { modelWorkflow: model.modelWorkflow });
    const engine = bureau.durableEngine()!;
    expect(engine.getWorkflowDefinition('model')).toBeDefined();

    const handle = await engine.start(
      'model',
      { prompt: 'hello', wait: false },
      { id: 'model-run' },
    );
    const task = await taskOf(database.storage, 'model-run', model.ranOnHost);
    expect(task.state).toBe('queued');
    expect(model.intercepted).toContain('model-run');
    expect(model.ranOnHost).toEqual([]);

    // An agent run's Activities save its transcript, and still run on this host.
    const agentRun = await bureau.tasks.start('default', 'Say done');
    expect(await finished(bureau, database.storage, agentRun.id)).toMatchObject({
      status: 'completed',
    });
    expect(await tasksIn(database.storage)).toMatchObject([{ workflowId: 'model-run' }]);

    await engine.completeAsyncActivity(task.operationId, 'worker answer');
    expect(await handle.result()).toBe('worker answer');
  });

  it('leaves the type reserved and unregistered when it is given none', async () => {
    const database = await createStore();
    const bureau = await openBureau(database.storage);
    expect(bureau.durableEngine()!.getWorkflowDefinition('model')).toBeUndefined();
  });

  it('makes no task record for its runs', async () => {
    const database = await createStore();
    const model = createModelWorkflow();
    const bureau = await openBureau(database.storage, { modelWorkflow: model.modelWorkflow });
    await bureau
      .durableEngine()!
      .start('model', { prompt: 'hello', wait: false }, { id: 'model-run' });
    await taskOf(database.storage, 'model-run', model.ranOnHost);
    const agentRun = await bureau.tasks.start('default', 'Say done');
    await finished(bureau, database.storage, agentRun.id);

    expect(await bureau.tasks.get(agentRun.id)).toBeDefined();
    expect(await bureau.tasks.get('model-run')).toBeUndefined();
    const listed = await bureau.tasks.list({ principal: 'test', limit: 10 });
    expect(listed.tasks.map((task) => task.id)).toEqual([agentRun.id]);
  });

  it('does not count its runs toward maxConcurrentRuns', async () => {
    const database = await createStore();
    const model = createModelWorkflow();
    const harness = await startWorkflowBureau({
      overrides: {
        storage: database.storage,
        durableGuardrails: { maxConcurrentRuns: 1 },
        modelWorkflow: model.modelWorkflow,
      },
    });
    cleanups.push(() => harness.dispose());
    await harness.putWorkflow('digest', {
      steps: [{ kind: 'await-signal', signal: 'go' }],
    });
    const engine = harness.bureau.durableEngine()!;
    await engine.start('model', { prompt: 'one', wait: false }, { id: 'model-one' });
    await engine.start('model', { prompt: 'two', wait: false }, { id: 'model-two' });
    await engine.start('digest', null, { id: 'digest-one' });
    await engine.start('digest', null, { id: 'digest-two' });

    expect(engine.runConcurrency()).toEqual({
      max: 1,
      running: ['digest-one'],
      waiting: ['digest-two'],
    });
    // Both model runs reach their task beside the one run the cap allows.
    await taskOf(database.storage, 'model-one', model.ranOnHost);
    await taskOf(database.storage, 'model-two', model.ranOnHost);
  });

  it('cannot be started or scheduled through Bureau', async () => {
    const model = createModelWorkflow();
    const harness = await startWorkflowBureau({
      overrides: { modelWorkflow: model.modelWorkflow },
    });
    cleanups.push(() => harness.dispose());
    const { bureau } = harness;
    const started = bureau.workflows!.start('model', { owner: 'alice' });
    expect(await rejectionOf(started)).toMatchObject({ code: 'NOT_FOUND' });
    const scheduled = bureau.schedules.createWorkflow({
      workflowType: 'model',
      workflowInput: { prompt: 'hourly', wait: false },
      spec: '1h',
    });
    expect(await rejectionOf(scheduled)).toBeInstanceOf(UnknownScheduleWorkflowError);
  });
});

describe('the reserved name `model`', () => {
  it('is refused to a workflow file, whether or not the host gives the workflow', async () => {
    for (const modelWorkflow of [undefined, createModelWorkflow().modelWorkflow]) {
      const harness = await startWorkflowBureau({
        overrides: modelWorkflow === undefined ? {} : { modelWorkflow },
      });
      cleanups.push(() => harness.dispose());
      await harness.putWorkflow('model');
      expect(harness.bureau.workflows!.list()).toMatchObject([
        { id: 'model', state: 'invalid', problem: { code: 'shadows-code-workflow' } },
      ]);
      const started = harness.bureau.workflows!.start('model', { owner: 'alice' });
      expect(await rejectionOf(started)).toBeInstanceOf(Error);
      expect(harness.bureau.durableEngine()!.getWorkflowDefinition('model') === undefined).toBe(
        modelWorkflow === undefined,
      );
    }
  });
});

describe('a Bureau restarted with model workflows in flight', () => {
  // A crash leaves the first Bureau undisposed, and a deploy shuts it down first.
  for (const stop of ['crashes', 'is shut down'] as const) {
    for (const withWorkflowFiles of [false, true]) {
      it(`resumes a waiting and a running one when the first ${stop}, ${withWorkflowFiles ? 'with' : 'without'} workflow files`, async () => {
        const database = await createStore();
        const before = createModelWorkflow();
        const first = await openBureau(database.storage, { modelWorkflow: before.modelWorkflow });
        const firstEngine = first.durableEngine()!;
        await firstEngine.start('model', { prompt: 'parked', wait: true }, { id: 'waiting' });
        await firstEngine.start('model', { prompt: 'sent', wait: false }, { id: 'running' });
        const sent = await taskOf(database.storage, 'running', before.ranOnHost);
        await runWith(firstEngine, 'waiting', 'running');
        if (stop === 'is shut down') await first.dispose();

        const after = createModelWorkflow();
        const storage = database.open();
        const overrides = { modelWorkflow: after.modelWorkflow };
        const diagnostics: BureauDiagnostic[] = [];
        const second = withWorkflowFiles
          ? await (async () => {
              const harness = await startWorkflowBureau({
                overrides: {
                  ...overrides,
                  storage,
                  durableOwnership: { ownership: 'none' },
                  onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
                },
              });
              cleanups.push(() => harness.dispose());
              return harness.bureau;
            })()
          : await openBureau(storage, {
              ...overrides,
              onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
            });

        expect(await second.recovery()).toEqual({
          outcome: 'clean',
          perRunFailures: [],
          skippedRuns: [],
        });
        expect(diagnostics.filter((diagnostic) => diagnostic.scope === 'recovery')).toEqual([]);

        // The interceptor is on the engine before it resumes a run, and the waiting run's Activity
        // goes to a Worker as it would have before the restart.
        const engine = second.durableEngine()!;
        await engine.signal('waiting', 'go', null);
        const parked = await taskOf(storage, 'waiting', after.ranOnHost);
        expect(after.intercepted).toEqual(expect.arrayContaining(['running', 'waiting']));
        expect(after.ranOnHost).toEqual([]);

        // The running run kept its one task, and its answer ends the run.
        const tasks = await tasksIn(storage);
        expect(tasks.toSorted(byWorkflow)).toMatchObject([
          { workflowId: 'running', operationId: sent.operationId },
          { workflowId: 'waiting' },
        ]);
        await engine.completeAsyncActivity(sent.operationId, 'first answer');
        await engine.completeAsyncActivity(parked.operationId, 'second answer');
        for (const [runId, answer] of [
          ['running', 'first answer'],
          ['waiting', 'second answer'],
        ] as const) {
          expect(await runWith(engine, runId, 'completed')).toMatchObject({ result: answer });
          expect(await second.tasks.get(runId)).toBeUndefined();
        }
      });
    }
  }

  it('leaves a run whose type it cannot read to resume, instead of cancelling it', async () => {
    const database = await createStore();
    const first = await openBureau(database.storage, {
      modelWorkflow: createModelWorkflow().modelWorkflow,
    });
    const firstEngine = first.durableEngine()!;
    await firstEngine.start('model', { prompt: 'parked', wait: true }, { id: 'waiting' });
    await runWith(firstEngine, 'waiting', 'running');

    const failing = failReadsOf('waiting');
    const second = await openBureau(database.open(), {
      modelWorkflow: createModelWorkflow().modelWorkflow,
    });
    const report = await second.recovery().finally(() => failing.mockRestore());

    expect(report?.perRunFailures).toEqual([]);
    expect(await statusOf(second, 'waiting')).toBe('running');
    expect(
      diagnosticsOf.get(second)!.filter((diagnostic) => diagnostic.scope === 'recovery'),
    ).toMatchObject([{ level: 'error', message: expect.stringContaining('leaving it to resume') }]);
  });

  for (const [kind, input] of [
    ['an agent run', { runId: 'unread', sessionId: 'gone', agentName: 'default' }],
    ['a scheduled agent run', { agentName: 'default', input: 'hourly' }],
  ] as const) {
    it(`still classifies ${kind} by its input when it cannot read its type`, async () => {
      const database = await createStore();
      // One recovered run whose session is gone, as the engine hands it over.
      const handle = { id: 'unread', getLaunchMetadata: async () => ({ input }) };
      const recovering = spyOn(Engine.prototype, 'recoverAll').mockResolvedValue([handle] as never);
      cleanups.push(() => Promise.resolve(recovering.mockRestore()));

      // What the same run gets from a Bureau without the option, which reads no type.
      const cancel = spyOn(Engine.prototype, 'cancel').mockResolvedValue(undefined as never);
      cleanups.push(() => Promise.resolve(cancel.mockRestore()));
      const without = await openBureau(database.open());
      const expected = await without.recovery();
      expect(expected).toMatchObject({ perRunFailures: [{ runId: 'unread' }], skippedRuns: [] });
      const cancelled = cancel.mock.calls.map(([runId]) => runId);
      expect(cancelled).toContain('unread');
      await without.dispose();
      cancel.mockClear();

      const failing = failReadsOf('unread');
      const bureau = await openBureau(database.open(), {
        modelWorkflow: createModelWorkflow().modelWorkflow,
      });
      const report = await bureau.recovery().finally(() => failing.mockRestore());
      expect(report?.perRunFailures).toEqual(expected!.perRunFailures);
      expect(cancel.mock.calls.map(([runId]) => runId)).toEqual(cancelled);
      expect(diagnosticsOf.get(bureau)!.map((diagnostic) => diagnostic.message)).toContainEqual(
        expect.stringContaining('classifying it by its input'),
      );
    });
  }

  it('runs one whose start was stored and whose first turn never came', async () => {
    const database = await createStore();
    const model = createModelWorkflow();
    const seed = await Engine.create({
      storage: database.storage,
      inlineLaunchScheduling: 'manual',
      workflows: { model: model.modelWorkflow.definition },
    });
    await seed.start('model', { prompt: 'unsent', wait: false }, { id: 'pending' });
    expect(await seed.get('pending')).toMatchObject({ status: 'pending' });
    seed[Symbol.dispose]();

    const bureau = await openBureau(database.open(), { modelWorkflow: model.modelWorkflow });
    expect(await bureau.recovery()).toMatchObject({ outcome: 'clean', perRunFailures: [] });
    const task = await taskOf(database.storage, 'pending', model.ranOnHost);
    const engine = bureau.durableEngine()!;
    await engine.completeAsyncActivity(task.operationId, 'late answer');
    expect(await runWith(engine, 'pending', 'completed')).toMatchObject({ result: 'late answer' });
  });

  it('leaves the rules for every other run as they were', async () => {
    const database = await createStore();
    // A run of a type the Bureau registers whose input is not one Bureau gives it, and a run of a
    // type nobody registers.
    const seed = await Engine.create({ storage: database.storage });
    const parked = (name: string) =>
      workflow({ name }).execute(async function* (context) {
        yield* context.waitForSignal('go');
      });
    seed.register(parked('durableHeartbeatTick'));
    seed.register(parked('mystery'));
    await seed.start('durableHeartbeatTick', { nobody: 'knows' }, { id: 'foreign' });
    await seed.start('mystery', null, { id: 'unregistered' });
    for (const runId of ['foreign', 'unregistered']) {
      await runWith(seed, runId, 'running');
    }
    seed[Symbol.dispose]();

    const cancel = spyOn(Engine.prototype, 'cancel');
    cleanups.push(() => Promise.resolve(cancel.mockRestore()));
    const bureau = await openBureau(database.open(), {
      modelWorkflow: createModelWorkflow().modelWorkflow,
    });
    const report = await bureau.recovery();
    expect(report?.perRunFailures).toEqual([{ runId: 'foreign', reason: 'foreign-input' }]);
    expect(report?.skippedRuns).toEqual([{ runId: 'unregistered', type: 'mystery' }]);
    expect(await statusOf(bureau, 'unregistered')).toBe('running');
    // Read from the call: the resumed tick refuses such an input and may end before the cancel does.
    expect(cancel.mock.calls.map(([runId]) => runId)).toEqual(['foreign']);
  });
});

const byWorkflow = (left: QueuedTask, right: QueuedTask): number =>
  left.workflowId.localeCompare(right.workflowId);
