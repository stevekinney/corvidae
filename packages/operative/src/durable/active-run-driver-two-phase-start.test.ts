/**
 * COR-297 — a fresh durable run starts in two phases: `prepare()` commits the run's
 * record and settles `durablyStarted`, the start lifecycle (`run.started`, then
 * `onRunStart`) runs, and only then does `launch()` begin execution. A failing
 * lifecycle abandons the prepared record instead of launching it.
 *
 * Follows `active-run-adapter-abort-manual-clock.test.ts`: a real engine over
 * `MemoryStorage`, a manual runtime, and no real timers or wall-clock waits.
 */
import { createManualRuntimeServices, HookRegistry } from '@lostgradient/lifecycle';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { WorkflowAlreadyExistsError } from '@lostgradient/weft';
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { createConversationHistory } from 'conversationalist';

import { stopWhen } from '../conditions/index';
import type { OperativeHookMap } from '../hooks';
import { spyEngine } from '../test/durable-engine';
import { createMockGenerate } from '../test/index';
import type { RunOptions } from '../types';
import type { DurableActiveRunOptions, DurableLaunchFailureOutcome } from './active-run-adapter';
import { isTerminalWorkflowStatus } from './active-run-constants';
import { createDurableActiveRun } from './active-run-create';
import { createCheckpointStore } from './checkpoint-store';
import { createRunEngine, type RegistryAgnosticEngine } from './create-run-engine';
import { createRunWorkflow } from './run-workflow';

async function buildContext() {
  const storage = new MemoryStorage();
  const checkpointStore = createCheckpointStore(
    textValueStore(storage, { disposeUnderlyingStorage: false }),
  );
  const runWorkflow = createRunWorkflow(checkpointStore);
  const { engine } = await createRunEngine({ storage, runWorkflow, recover: false });
  return { engine, checkpointStore, spy: spyEngine(engine) };
}

type Context = Awaited<ReturnType<typeof buildContext>>;

/** An `onRunStart` hook that waits for `release`, then succeeds or throws `failure`. */
function deferredStartHook(failure?: Error): {
  hooks: HookRegistry<OperativeHookMap>;
  reached: Promise<void>;
  release(): void;
  order: string[];
} {
  const hooks = new HookRegistry<OperativeHookMap>();
  const order: string[] = [];
  let resolveReached!: () => void;
  const reached = new Promise<void>((resolve) => {
    resolveReached = resolve;
  });
  let resolveRelease!: () => void;
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  hooks.on('onRunStart', async () => {
    order.push('onRunStart');
    resolveReached();
    await released;
    if (failure !== undefined) throw failure;
  });
  return { hooks, reached, release: () => resolveRelease(), order };
}

function startRun(
  context: Context,
  runId: string,
  hooks: HookRegistry<OperativeHookMap>,
  extra: Partial<DurableActiveRunOptions> = {},
) {
  const runtime = createManualRuntimeServices();
  const options: RunOptions = {
    generate: createMockGenerate([{ content: 'Done.', toolCalls: [] }]),
    toolbox: createToolbox([]),
    conversation: createConversationHistory(),
    stopWhen: stopWhen.noToolCalls(),
    hooks,
    runtime,
  };
  const activeRun = createDurableActiveRun(
    { engine: context.spy.engine, checkpointStore: context.checkpointStore },
    { runId, sessionId: runId, options, prompt: 'Hello', ...extra },
  );
  const events: string[] = [];
  activeRun.addEventListener('run.completed', () => events.push('run.completed'));
  activeRun.addEventListener('run.aborted', () => events.push('run.aborted'));
  return { activeRun, events };
}

async function statusOf(context: Context, runId: string): Promise<string | undefined> {
  const record = await context.engine.get(runId);
  return record?.status;
}

describe('a fresh durable run started in two phases (COR-297)', () => {
  it('can retry the same reserved preparation after its admission fence rejects', async () => {
    const context = await buildContext();
    const runId = 'reserved-retry';
    const first = startRun(context, runId, new HookRegistry<OperativeHookMap>(), {
      adoptReserved: true,
      tags: ['weft:reserved-start'],
      beforeLaunch: async () => {
        throw new Error('reservation superseded');
      },
    });
    expect(await throwingRejectionOf(first.activeRun.durablyStarted)).toThrow(
      'reservation superseded',
    );
    await first.activeRun.result;
    expect(first.events).toEqual([]);
    expect(await statusOf(context, runId)).toBe('pending');
    const hook = deferredStartHook();
    const retry = startRun(context, runId, hook.hooks, {
      adoptReserved: true,
      tags: ['weft:reserved-start'],
    });
    await retry.activeRun.durablyStarted;
    hook.release();
    const result = await retry.activeRun.result;
    expect(result.finishReason).toBe('stop-condition');
    context.engine[Symbol.dispose]();
  });
  it('does not announce completion when a reserved workflow is already running', async () => {
    const context = await buildContext();
    context.spy.engine.prepare = async () => {
      throw new WorkflowAlreadyExistsError('reserved-existing');
    };
    context.spy.engine.adoptPrepared = async () => {
      throw new WorkflowAlreadyExistsError('reserved-existing');
    };
    const { activeRun, events } = startRun(
      context,
      'reserved-existing',
      new HookRegistry<OperativeHookMap>(),
      { adoptReserved: true },
    );
    expect(await throwingRejectionOf(activeRun.durablyStarted)).toThrow();
    await activeRun.result;
    expect(events).toEqual([]);
    context.engine[Symbol.dispose]();
  });
  it('does not cancel or settle a successor after a reserved launch loses its claim', async () => {
    const context = await buildContext();
    const realPrepare = context.spy.engine.prepare.bind(context.spy.engine);
    context.spy.engine.prepare = async (...args: Parameters<RegistryAgnosticEngine['prepare']>) => {
      const prepared = await realPrepare(...args);
      return {
        ...prepared,
        launch: async () => {
          throw Object.assign(new Error('Claim lost'), { code: 'EngineDeposedError' });
        },
      };
    };
    const hook = deferredStartHook();
    const { activeRun, events } = startRun(context, 'reserved-deposed', hook.hooks, {
      adoptReserved: true,
    });
    await activeRun.durablyStarted;
    hook.release();
    await activeRun.result;
    expect(events).toEqual([]);
    expect(context.spy.cancels).toEqual([]);
    expect(await statusOf(context, 'reserved-deposed')).toBe('pending');
    context.engine[Symbol.dispose]();
  });
  it('does not settle a successor when a failed start hook loses its abandonment fence', async () => {
    const context = await buildContext();
    const realPrepare = context.spy.engine.prepare.bind(context.spy.engine);
    context.spy.engine.prepare = async (...args: Parameters<RegistryAgnosticEngine['prepare']>) => {
      const prepared = await realPrepare(...args);
      return {
        ...prepared,
        abandon: async () => {
          throw Object.assign(new Error('Claim lost'), { code: 'EngineDeposedError' });
        },
      };
    };
    const hook = deferredStartHook(new Error('hook failure'));
    const { activeRun, events } = startRun(context, 'reserved-hook-deposed', hook.hooks, {
      adoptReserved: true,
    });
    await activeRun.durablyStarted;
    hook.release();
    await activeRun.result;
    expect(events).toEqual([]);
    expect(context.spy.cancels).toEqual([]);
    expect(await statusOf(context, 'reserved-hook-deposed')).toBe('pending');
    context.engine[Symbol.dispose]();
  });
  it('settles durablyStarted while onRunStart is still pending, with the record committed as pending', async () => {
    const context = await buildContext();
    const hook = deferredStartHook();
    const runId = 'two-phase-pending-hook';
    const { activeRun } = startRun(context, runId, hook.hooks);

    await activeRun.durablyStarted;
    await hook.reached;
    expect(await statusOf(context, runId)).toBe('pending');
    expect(context.spy.launches).toEqual([]);

    hook.release();
    const result = await activeRun.result;

    expect(result.finishReason).toBe('stop-condition');
    expect(context.spy.prepares).toEqual([runId]);
    expect(context.spy.launches).toEqual([runId]);
    expect(context.spy.abandons).toEqual([]);
    expect(context.spy.starts).toEqual([]);
    context.engine[Symbol.dispose]();
  });

  it('abandons the prepared record, never launching it, when onRunStart rejects', async () => {
    const context = await buildContext();
    const hook = deferredStartHook(new Error('start hook failed'));
    const runId = 'two-phase-hook-rejects';
    const { activeRun, events } = startRun(context, runId, hook.hooks);

    await activeRun.durablyStarted;
    hook.release();
    const result = await activeRun.result;

    expect(result.finishReason).toBe('error');
    expect((result.error as Error).message).toBe('start hook failed');
    expect(events).toEqual(['run.completed']);
    expect(activeRun.snapshot().result).toEqual({ finishReason: 'error', hasError: true });
    expect(context.spy.abandons).toEqual([runId]);
    expect(context.spy.launches).toEqual([]);
    expect(await statusOf(context, runId)).toBe('cancelled');
    context.engine[Symbol.dispose]();
  });

  it('abandons a prepared record without running start hooks when beforeLaunch rejects', async () => {
    const context = await buildContext();
    const hooks = new HookRegistry<OperativeHookMap>();
    const starts: string[] = [];
    hooks.on('onRunStart', async () => {
      starts.push('onRunStart');
    });
    const { activeRun, events } = startRun(context, 'two-phase-before-launch-rejects', hooks, {
      beforeLaunch: async () => {
        throw new Error('admission retired');
      },
    });

    const durablyStarted = activeRun.durablyStarted;
    if (durablyStarted === undefined) throw new Error('Expected a durable start receipt.');
    const rejected = await durablyStarted.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).message).toBe('admission retired');
    const result = await activeRun.result;

    expect(result.finishReason).toBe('error');
    expect((result.error as Error).message).toBe('admission retired');
    expect(starts).toEqual([]);
    expect(events).toEqual(['run.completed']);
    expect(context.spy.abandons).toEqual(['two-phase-before-launch-rejects']);
    expect(context.spy.launches).toEqual([]);
    context.engine[Symbol.dispose]();
  });

  it("keeps the hook's error when abandoning the prepared record also fails", async () => {
    const context = await buildContext();
    const realPrepare = context.spy.engine.prepare.bind(context.spy.engine);
    context.spy.engine.prepare = async (...args: Parameters<RegistryAgnosticEngine['prepare']>) => {
      const prepared = await realPrepare(...args);
      return {
        ...prepared,
        id: prepared.id,
        launch: () => prepared.launch(),
        abandon: async () => {
          throw new Error('abandon failed');
        },
      };
    };
    const hook = deferredStartHook(new Error('start hook failed'));
    const { activeRun, events } = startRun(context, 'two-phase-abandon-rejects', hook.hooks);

    hook.release();
    const result = await activeRun.result;

    expect(result.finishReason).toBe('error');
    expect((result.error as Error).message).toBe('start hook failed');
    expect(events).toEqual(['run.completed']);
    context.engine[Symbol.dispose]();
  });

  it('settles as aborted when the run is aborted while onRunStart is pending and the hook then succeeds', async () => {
    const context = await buildContext();
    const hook = deferredStartHook();
    const runId = 'two-phase-abort-hook-succeeds';
    const { activeRun, events } = startRun(context, runId, hook.hooks);

    await hook.reached;
    activeRun.abort('stopped while starting');
    hook.release();
    const result = await activeRun.result;

    expect(result.finishReason).toBe('aborted');
    expect(events).toEqual(['run.aborted']);
    expect(context.spy.launches).toEqual([runId]);
    expect(context.spy.abandons).toEqual([]);
    expect(await statusOf(context, runId)).toBe('cancelled');
    context.engine[Symbol.dispose]();
  });

  it("settles with the hook's error when the run is aborted while onRunStart is pending and the hook then rejects", async () => {
    const context = await buildContext();
    const hook = deferredStartHook(new Error('start hook failed'));
    const runId = 'two-phase-abort-hook-rejects';
    const { activeRun } = startRun(context, runId, hook.hooks);

    await hook.reached;
    activeRun.abort('stopped while starting');
    hook.release();
    const result = await activeRun.result;

    expect(result.finishReason).toBe('error');
    expect((result.error as Error).message).toBe('start hook failed');
    expect(context.spy.abandons).toEqual([runId]);
    expect(await statusOf(context, runId)).toBe('cancelled');
    context.engine[Symbol.dispose]();
  });

  for (const cancelRejects of [false, true]) {
    it(`settles as an error and cancels the record when launch() rejects on its own${cancelRejects ? ', even when that cancel fails' : ''}`, async () => {
      const context = await buildContext();
      const realPrepare = context.spy.engine.prepare.bind(context.spy.engine);
      context.spy.engine.prepare = async (
        ...args: Parameters<RegistryAgnosticEngine['prepare']>
      ) => {
        const prepared = await realPrepare(...args);
        return {
          id: prepared.id,
          release: () => prepared.release(),
          launch: async () => {
            throw new Error('launch failed');
          },
          abandon: () => prepared.abandon(),
        };
      };
      if (cancelRejects) {
        const realCancel = context.spy.engine.cancel;
        context.spy.engine.cancel = async (id: string) => {
          await realCancel(id);
          throw new Error('cancel failed');
        };
      }
      const runId = `two-phase-launch-rejects-${String(cancelRejects)}`;
      const { activeRun, events } = startRun(context, runId, new HookRegistry());

      const result = await activeRun.result;

      expect(result.finishReason).toBe('error');
      expect((result.error as Error).message).toBe('launch failed');
      expect(events).toEqual(['run.completed']);
      expect(context.spy.abandons).toEqual([]);
      expect(context.spy.cancels).toEqual([runId]);
      const status = await statusOf(context, runId);
      expect(status !== undefined && isTerminalWorkflowStatus(status)).toBe(true);
      expect(status).toBe('cancelled');
      context.engine[Symbol.dispose]();
    });
  }

  it.each([
    ['failed', { kind: 'failed', error: new Error('It did not start.') }, ['run.completed'], 0],
    ['aborted', { kind: 'aborted' }, ['run.aborted'], 1],
    ['elsewhere', { kind: 'elsewhere' }, [], 0],
  ] as const)(
    'ends as %s when its launch observer decides so, and not before',
    async (_kind, outcome, ended, cancels) => {
      const context = await buildContext();
      const realPrepare = context.spy.engine.prepare.bind(context.spy.engine);
      const refused = new Error('launch failed');
      context.spy.engine.prepare = async (
        ...args: Parameters<RegistryAgnosticEngine['prepare']>
      ) => {
        const prepared = await realPrepare(...args);
        return {
          id: prepared.id,
          release: () => prepared.release(),
          launch: async () => {
            throw refused;
          },
          abandon: () => prepared.abandon(),
        };
      };
      const asked = Promise.withResolvers<unknown>();
      const decided = Promise.withResolvers<DurableLaunchFailureOutcome>();
      const landed: string[] = [];
      const { activeRun, events } = startRun(
        context,
        `two-phase-observed-${outcome.kind}`,
        new HookRegistry(),
        {
          launchObserver: {
            landed: () => landed.push('landed'),
            failed: (error) => {
              asked.resolve(error);
              return decided.promise;
            },
          },
        },
      );

      expect(await asked.promise).toBe(refused);
      expect(events).toEqual([]);
      expect(context.spy.cancels).toEqual([]);
      decided.resolve(outcome);
      const result = await activeRun.result;

      expect(events).toEqual([...ended]);
      expect(context.spy.cancels).toHaveLength(cancels);
      expect(landed).toEqual([]);
      if (outcome.kind === 'failed') {
        expect((result.error as Error).message).toBe('It did not start.');
      }
      context.engine[Symbol.dispose]();
    },
  );

  it('tells its launch observer of a launch that landed, once', async () => {
    const context = await buildContext();
    const told: string[] = [];
    const { activeRun } = startRun(context, 'two-phase-observed-landed', new HookRegistry(), {
      launchObserver: {
        landed: () => told.push('landed'),
        failed: async () => {
          told.push('failed');
          return { kind: 'aborted' };
        },
      },
    });
    const result = await activeRun.result;
    expect(result.finishReason).toBe('stop-condition');
    expect(told).toEqual(['landed']);
    context.engine[Symbol.dispose]();
  });

  it('asks its launch observer about a launch that failed after the run was aborted', async () => {
    const context = await buildContext();
    const realPrepare = context.spy.engine.prepare.bind(context.spy.engine);
    const launching = Promise.withResolvers<void>();
    const refuse = Promise.withResolvers<never>();
    context.spy.engine.prepare = async (...args: Parameters<RegistryAgnosticEngine['prepare']>) => {
      const prepared = await realPrepare(...args);
      return {
        id: prepared.id,
        release: () => prepared.release(),
        launch: () => {
          launching.resolve();
          return refuse.promise;
        },
        abandon: () => prepared.abandon(),
      };
    };
    const asked: unknown[] = [];
    const { activeRun, events } = startRun(
      context,
      'two-phase-observed-abort',
      new HookRegistry(),
      {
        launchObserver: {
          landed: () => asked.push('landed'),
          failed: async (_error, signal) => {
            asked.push(signal.reason);
            return { kind: 'elsewhere' };
          },
        },
      },
    );
    await launching.promise;
    activeRun.abort('The host closes');
    const cancels = context.spy.cancels.length;
    refuse.reject(new Error('launch failed'));
    await activeRun.result;
    expect(asked).toEqual(['The host closes']);
    // Another host has the run: nothing is said of its end, and the driver cancels nothing.
    expect(events).toEqual([]);
    expect(context.spy.cancels).toHaveLength(cancels);
    context.engine[Symbol.dispose]();
  });

  it('never prepares a run aborted before its drive began', async () => {
    const context = await buildContext();
    const { activeRun } = startRun(context, 'two-phase-aborted-before-drive', new HookRegistry());
    activeRun.abort('never mind');

    const result = await activeRun.result;
    await activeRun.durablyStarted;

    expect(result.finishReason).toBe('aborted');
    expect(context.spy.prepares).toEqual([]);
    expect(context.spy.starts).toEqual([]);
    context.engine[Symbol.dispose]();
  });

  it('hands over the services before onRunStart runs, including when the hook then fails', async () => {
    for (const failure of [undefined, new Error('start hook failed')]) {
      const context = await buildContext();
      const hook = deferredStartHook(failure);
      const { activeRun } = startRun(context, `two-phase-services-${String(failure)}`, hook.hooks, {
        onServices: () => hook.order.push('onServices'),
      });

      hook.release();
      await activeRun.result;

      expect(hook.order).toEqual(['onServices', 'onRunStart']);
      context.engine[Symbol.dispose]();
    }
  });

  it('prepares and launches nothing when onServices throws', async () => {
    const context = await buildContext();
    const { activeRun } = startRun(context, 'two-phase-services-throws', new HookRegistry(), {
      onServices: () => {
        throw new Error('onServices exploded');
      },
    });

    const result = await activeRun.result;

    expect(result.finishReason).toBe('error');
    expect(context.spy.prepares).toEqual([]);
    expect(context.spy.launches).toEqual([]);
    context.engine[Symbol.dispose]();
  });
});
