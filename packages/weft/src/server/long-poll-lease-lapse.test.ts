/**
 * A long-polling worker goes quiet while the server stays up: the attempt lease lapses, and the
 * task is offered to another worker under the same operation id. Time is moved, never waited for.
 */
import { waitForCondition } from '@lostgradient/testing/fake-timers';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { bunServerHost } from '../bun-host.ts';
import { decodeRemoteTaskRecord } from '../core/task-ledger/task-ledger.ts';
import { activity, Engine, workflow } from '../index.ts';
import { buildWorkerManifest } from '../worker/options.ts';
import { serve } from './index.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** Move the clock every lease in this process is measured against. */
function clock() {
  const now = Date.now.bind(Date);
  let ahead = 0;
  const spy = spyOn(Date, 'now').mockImplementation(() => now() + ahead);
  cleanups.push(() => spy.mockRestore());
  return { advance: (milliseconds: number) => (ahead += milliseconds) };
}

type Task = { operationId: string; attemptToken: string; attempt?: number; workerId?: string };

function host(maxAttempts: number) {
  const engine = new Engine({
    activityExecution: {
      mode: 'remote',
      queue: 'default',
      retryPolicy: { maxAttempts, initialBackoff: 1, backoffMultiplier: 1, maxBackoff: 1 },
    },
  });
  const greet = activity({ name: 'greet', execute: async (input: string) => input });
  engine.register(
    workflow({ name: 'greeting' })
      .activities({ greet })
      .execute(async function* (context, input: string) {
        return yield* context.run(greet, input);
      }),
  );
  const server = serve({
    host: bunServerHost,
    engine,
    port: 0,
    visibilityPollIntervalMs: 20,
  });
  cleanups.push(async () => {
    await server[Symbol.asyncDispose]();
    await engine[Symbol.asyncDispose]();
  });
  const base = `http://localhost:${String(server.port)}/api/v1/worker-sessions`;

  /** A worker speaking the raw protocol, so that the test decides when it goes quiet. */
  async function register() {
    const response = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        manifest: buildWorkerManifest({
          serverUrl: base,
          deploymentName: 'lapse',
          buildId: '1',
          workflows: {
            greeting: { name: 'greeting', activities: { greet: async (input) => input } },
          },
        }),
        concurrency: 1,
        queue: 'default',
      }),
    });
    const { sessionId, sessionToken } = (await response.json()) as {
      sessionId: string;
      sessionToken: string;
    };
    const headers = {
      'Weft-Worker-Session-Token': sessionToken,
      'Content-Type': 'application/json',
    };
    return {
      id: sessionId,
      async poll(): Promise<Task | null> {
        const answer = await fetch(`${base}/${sessionId}/tasks?timeout=50`, { headers });
        return answer.status === 200 ? ((await answer.json()) as Task) : null;
      },
      /** Poll until the server offers a task. */
      async take(): Promise<Task> {
        let task: Task | null = null;
        await waitForCondition(
          async () => {
            task = await this.poll();
            return task !== null;
          },
          { label: 'a task is offered' },
        );
        return task!;
      },
      /** Post a result for an attempt, naming the session that claimed it. */
      async complete(task: Task, value: string, claimedBy = sessionId): Promise<number> {
        const answer = await fetch(`${base}/${sessionId}/results`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            operationId: task.operationId,
            attemptToken: task.attemptToken,
            workerId: claimedBy,
            status: 'completed',
            value,
          }),
        });
        return answer.status;
      },
    };
  }

  /** Where the one task stands in the durable ledger. */
  async function attemptState(): Promise<string | undefined> {
    for await (const [, value] of engine.storage.scan('task-ledger:')) {
      return decodeRemoteTaskRecord(value)?.state;
    }
    return undefined;
  }

  return { engine, register, attemptState, server };
}

/** One worker takes the task, goes quiet past both leases, and comes back with a new session. */
async function lapse() {
  const time = clock();
  const server = host(3);
  const quiet = await server.register();
  const handle = await server.engine.start('greeting', 'long');
  const first = await quiet.take();
  time.advance(61_000);
  const returned = await server.register();
  const late = () => returned.complete(first, 'late', quiet.id);
  return { server, handle, first, late };
}

describe('a long-polling attempt whose lease lapses while the server stays up', () => {
  it('is offered to another worker, whose result is applied', async () => {
    const { server, handle, first } = await lapse();
    const second = await server.register();

    const retried = await second.take();

    expect(retried.operationId).toBe(first.operationId);
    expect(retried.attemptToken).not.toBe(first.attemptToken);
    expect(await second.complete(retried, 'second')).toBe(200);
    expect(await handle.result()).toBe('second');
  });

  it('refuses the old result that arrives before the next attempt is claimed', async () => {
    const { server, handle, late } = await lapse();
    const second = await server.register();
    // Until the expiry sweep has run, the old attempt is still the current one.
    await waitForCondition(async () => (await server.attemptState()) === 'queued', {
      label: 'the lapsed attempt is retired',
    });

    expect(await late()).toBe(403);
    const retried = await second.take();

    expect(await second.complete(retried, 'second')).toBe(200);
    expect(await handle.result()).toBe('second');
  });

  it('refuses the old result that arrives during the next attempt, and offers it once', async () => {
    const { server, handle, late } = await lapse();
    const second = await server.register();
    const retried = await second.take();

    expect(await late()).toBe(403);

    const third = await server.register();
    expect(await third.poll()).toBeNull();
    expect(await second.complete(retried, 'second')).toBe(200);
    expect(await handle.result()).toBe('second');
  });

  it('refuses the old result that arrives after the next attempt has finished', async () => {
    const { server, handle, late } = await lapse();
    const second = await server.register();
    expect(await second.complete(await second.take(), 'second')).toBe(200);
    expect(await handle.result()).toBe('second');

    expect(await late()).toBe(403);

    expect(await handle.result()).toBe('second');
  });

  it('fails the workflow when a cancelled attempt is never answered', async () => {
    const time = clock();
    const server = host(3);
    const quiet = await server.register();
    const handle = await server.engine.start('greeting', 'long');
    const task = await quiet.take();
    const failure = throwingRejectionOf(handle.result());

    await server.server.cancelTask(task.operationId, 'operator');
    time.advance(600_000);

    expect(await failure).toThrow('operator');
  });

  it('fails the workflow when the lapsed attempt was the last one', async () => {
    const time = clock();
    const server = host(1);
    const quiet = await server.register();
    const handle = await server.engine.start('greeting', 'long');
    await quiet.take();
    const failure = throwingRejectionOf(handle.result());

    time.advance(61_000);

    expect(await failure).toThrow('exhausted all 1 retry attempts');
    const next = await server.register();
    expect(await next.poll()).toBeNull();
  });
});
