/**
 * A `LongPollWorker` whose server no longer has its session: it stops reporting ready, registers
 * again, and each result produced under the old session is applied once or refused outright.
 *
 * | Row | Session lost          | Attempt lease       | Result sent             | Outcome                       |
 * | --- | --------------------- | ------------------- | ----------------------- | ----------------------------- |
 * | 1   | before the activity   | granted afterwards  | after registering again | applied once                  |
 * | 2   | during the activity   | still held          | after registering again | applied once                  |
 * | 3   | during the activity   | still held          | before and after        | retried, then applied once    |
 * | 4   | after the activity    | still held          | before and after        | retried, then applied once    |
 * | 5   | during the activity   | lapsed, taken over  | after registering again | refused, dropped, never applied |
 * | 6   | never: worker is full | renewed             | when the activity ends  | the session is kept           |
 * | 7   | while the worker full | still held          | after registering again | registers without a free slot |
 * | 8   | lapsed by silence     | still held          | after registering again | applied once                  |
 * | 9   | lapsed by silence     | lapsed, taken over  | after registering again | refused, dropped, never applied |
 *
 * Rows 1 to 3, 5, 8 and 9, and row 6 once over the whole lease, run against a real server. Rows
 * 4, 6 and 7 script the answers to see which session each request names.
 */
import { sleepForTesting, waitForCondition } from '@lostgradient/testing/fake-timers';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { bunServerHost } from '../bun-host.ts';
import { activity, Engine, workflow } from '../index.ts';
import { serve } from '../server/index.ts';
import type { InternalLongPollWorkerOptions } from './long-poll-options.ts';
import { LongPollRun } from './long-poll-session.ts';
import { LongPollWorker } from './long-poll.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A worker with short timers, whose one activity runs whatever the test says. */
function createWorker(
  url: string,
  run: (input: string) => unknown,
  extra: Partial<InternalLongPollWorkerOptions> = {},
): LongPollWorker {
  const options: InternalLongPollWorkerOptions = {
    serverUrl: url,
    deploymentName: 'loss',
    buildId: '1',
    concurrency: 1,
    pollTimeout: 100,
    heartbeatIntervalMs: 20,
    sessionKeepAliveIntervalMs: 10,
    resultRetryBaseDelayMs: 5,
    resultRetryMaxDelayMs: 20,
    sleep: () => sleepForTesting(5),
    workflows: {
      greeting: {
        name: 'greeting',
        activities: { greet: async (input) => run(input as string) },
      },
    },
    ...extra,
  };
  const worker = new LongPollWorker(options);
  const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
  cleanups.push(async () => {
    await worker.stop();
    warnSpy.mockRestore();
  });
  return worker;
}

const greet = activity({ name: 'greet', execute: async (input: string) => input });
const greeting = workflow({ name: 'greeting' })
  .activities({ greet })
  .execute(async function* (context, input: string) {
    return yield* context.run(greet, input);
  });

/** A real server that can be taken away and brought back without its sessions. */
/** Move the clock every lease in this process is measured against. */
function clock() {
  const now = Date.now.bind(Date);
  let ahead = 0;
  const spy = spyOn(Date, 'now').mockImplementation(() => now() + ahead);
  cleanups.push(() => spy.mockRestore());
  return { advance: (milliseconds: number) => (ahead += milliseconds) };
}

/**
 * Count the server's answers to heartbeats, apart for the session's own and an activity's, so a
 * test can move the clock knowing the worker renews what it should before moving it again.
 */
function heartbeats() {
  const send = globalThis.fetch;
  const answered = { session: 0, activity: 0 };
  const spy = spyOn(globalThis, 'fetch').mockImplementation((async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const response = await send(input, init);
    if (new URL(input instanceof Request ? input.url : input).pathname.endsWith('/heartbeat')) {
      answered[init?.body === '{}' ? 'session' : 'activity'] += 1;
    }
    return response;
  }) as typeof fetch);
  cleanups.push(() => spy.mockRestore());
  return {
    /** Resolves once two more of this kind have been answered. */
    async twice(kind: keyof typeof answered): Promise<void> {
      const target = answered[kind] + 2;
      await waitForCondition(() => answered[kind] >= target, { label: `${kind} heartbeats` });
    },
  };
}

function restartable() {
  const engine = new Engine({ activityExecution: { mode: 'remote', queue: 'default' } });
  engine.register(greeting);
  const start = (port: number) =>
    serve({ host: bunServerHost, engine, port, visibilityPollIntervalMs: 20 });
  let server: ReturnType<typeof start> | undefined = start(0);
  const port = server.port;
  cleanups.push(async () => {
    await server?.[Symbol.asyncDispose]();
    await engine[Symbol.asyncDispose]();
  });
  return {
    engine,
    url: `http://localhost:${port}`,
    async down() {
      await server?.[Symbol.asyncDispose]();
      server = undefined;
    },
    up() {
      server = start(port);
    },
  };
}

describe('LongPollWorker against a restarted server', () => {
  it('row 1: registers again and runs work that arrives afterwards', async () => {
    const host = restartable();
    const ran: string[] = [];
    const worker = createWorker(host.url, (input) => ran.push(input));
    await worker.connect();

    await host.down();
    host.up();
    const handle = await host.engine.start('greeting', 'after');

    expect(await handle.result()).toBe(1);
    expect(ran).toEqual(['after']);
    expect(worker.ready).toBe(true);
  });

  it('row 2: delivers a result finished after registering again, once', async () => {
    const host = restartable();
    const gate = Promise.withResolvers<void>();
    const ran: string[] = [];
    const worker = createWorker(
      host.url,
      async (input) => {
        ran.push(input);
        await gate.promise;
        return `done ${input}`;
      },
      { concurrency: 2 },
    );
    await worker.connect();
    const handle = await host.engine.start('greeting', 'long');
    await waitForCondition(() => ran.length === 1, { label: 'activity started' });

    await host.down();
    host.up();
    await worker.connect();
    gate.resolve();

    expect(await handle.result()).toBe('done long');
    await waitForCondition(() => worker.unacknowledgedResultCount === 0, { label: 'acknowledged' });
    expect(ran).toEqual(['long']);
  });

  it('row 3: keeps a result finished while the server is away and delivers it once', async () => {
    const host = restartable();
    const gate = Promise.withResolvers<void>();
    const ran: string[] = [];
    const worker = createWorker(host.url, async (input) => {
      ran.push(input);
      await gate.promise;
      return `done ${input}`;
    });
    await worker.connect();
    const handle = await host.engine.start('greeting', 'long');
    await waitForCondition(() => ran.length === 1, { label: 'activity started' });

    await host.down();
    gate.resolve();
    await waitForCondition(() => worker.unacknowledgedResultCount === 1, { label: 'buffered' });
    host.up();

    expect(await handle.result()).toBe('done long');
    await waitForCondition(() => worker.unacknowledgedResultCount === 0, { label: 'acknowledged' });
    expect(ran).toEqual(['long']);
  });
});

describe('LongPollWorker whose attempt lease lapsed with its session', () => {
  // The new session cannot renew the old session's attempt, so its lease runs out.
  it('row 5: has its late result refused once another worker has the task', async () => {
    const time = clock();
    const host = restartable();
    const first = held();
    const workerA = createWorker(host.url, first.run);
    cleanups.push(first.release);
    await workerA.connect();
    const handle = await host.engine.start('greeting', 'long');
    await waitForCondition(() => first.ran.length === 1, { label: 'first attempt' });

    await host.down();
    host.up();
    await workerA.connect();
    time.advance(31_000);
    const second: string[] = [];
    const workerB = createWorker(host.url, (input) => {
      second.push(input);
      return 'from the second worker';
    });
    await workerB.connect();

    expect(await handle.result()).toBe('from the second worker');
    first.release();
    await waitForCondition(() => workerA.inFlight === 0, { label: 'first attempt finished' });
    await waitForCondition(() => workerA.unacknowledgedResultCount === 0, { label: 'dropped' });

    expect(await handle.result()).toBe('from the second worker');
    expect([first.ran, second]).toEqual([['long'], ['long']]);
    expect(workerA.ready).toBe(true);
  });
});

describe('LongPollWorker silent past both leases while the server stays up', () => {
  it('row 9: has its late result refused once another worker has the task', async () => {
    const time = clock();
    const host = restartable();
    const first = held();
    const workerA = createWorker(host.url, first.run);
    cleanups.push(first.release);
    await workerA.connect();
    const handle = await host.engine.start('greeting', 'long');
    await waitForCondition(() => first.ran.length === 1, { label: 'first attempt' });

    time.advance(61_000);
    await workerA.connect();
    const second: string[] = [];
    const workerB = createWorker(host.url, (input) => {
      second.push(input);
      return 'from the second worker';
    });
    await workerB.connect();

    expect(await handle.result()).toBe('from the second worker');
    first.release();
    await waitForCondition(() => workerA.inFlight === 0, { label: 'first attempt finished' });
    await waitForCondition(() => workerA.unacknowledgedResultCount === 0, { label: 'dropped' });

    expect(await handle.result()).toBe('from the second worker');
    expect([first.ran, second]).toEqual([['long'], ['long']]);
  });
});

type Script = {
  register?: (attempt: number) => Response | Promise<Response>;
  result?: (session: string, body: Record<string, unknown>) => Response | undefined;
};

/** A server whose sessions the test can drop, handing out one task. */
function scripted(script: Script = {}) {
  const live = new Set<string>();
  const registrations: string[] = [];
  const polls: string[] = [];
  const results: Array<{ session: string; workerId: unknown; status: number }> = [];
  let attempts = 0;
  let offered = false;
  let open = 0;
  let mostOpen = 0;
  const holding = new Set<Promise<void>>();
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const [, , , , session = '', verb] = pathname.split('/');
      if (request.method === 'POST' && session === '') {
        attempts += 1;
        const refused = await script.register?.(attempts);
        if (refused !== undefined && !refused.ok) return refused;
        const id = `session-${String(attempts)}`;
        live.add(id);
        registrations.push(id);
        return Response.json({ sessionId: id, sessionToken: 'token' });
      }
      if (request.method === 'DELETE') return Response.json({ ok: true });
      const gone = () => Response.json({ error: 'Unknown worker session' }, { status: 404 });
      if (verb === 'results') {
        const body = (await request.json()) as Record<string, unknown>;
        const answer = live.has(session)
          ? (script.result?.(session, body) ?? Response.json({ disposition: 'applied' }))
          : gone();
        results.push({ session, workerId: body['workerId'], status: answer.status });
        return answer;
      }
      if (verb === 'heartbeat') {
        return live.has(session) ? Response.json({ ok: true }) : gone();
      }
      polls.push(session);
      if (!live.has(session)) return gone();
      if (!offered) {
        offered = true;
        return Response.json({
          operationId: 'operation',
          attemptToken: 'attempt',
          activityName: 'greeting.greet',
          input: 'offered',
          workerId: session,
        });
      }
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      // Holds the poll open, so that two loops would be seen polling at once.
      const hold = quietFor(20);
      holding.add(hold);
      await hold;
      holding.delete(hold);
      open -= 1;
      return new Response(null, { status: 204 });
    },
  });
  cleanups.push(async () => {
    await server.stop(true);
    await Promise.all(holding);
  });
  return {
    url: `http://localhost:${String(server.port)}`,
    live,
    registrations,
    polls,
    results,
    mostOpen: () => mostOpen,
    resetMostOpen: () => (mostOpen = 0),
  };
}

function held() {
  const gate = Promise.withResolvers<void>();
  const ran: string[] = [];
  return {
    ran,
    release: gate.resolve,
    run: async (input: string) => {
      ran.push(input);
      await gate.promise;
      return 'done';
    },
  };
}

describe('LongPollWorker on a real server past its session lease', () => {
  it('keeps the session of a full worker, so its long activity is applied', async () => {
    const time = clock();
    const renewed = heartbeats();
    const host = restartable();
    const activityRun = held();
    const worker = createWorker(host.url, activityRun.run, { heartbeatIntervalMs: 5 });
    cleanups.push(activityRun.release);
    await worker.connect();
    const handle = await host.engine.start('greeting', 'long');
    await waitForCondition(() => activityRun.ran.length === 1, { label: 'activity started' });

    // 65 seconds in all, past the 60 second lease, each step followed by renewals.
    for (const step of [20_000, 20_000, 25_000]) {
      time.advance(step);
      await renewed.twice('session');
    }
    expect(worker.ready).toBe(true);
    activityRun.release();

    expect(await handle.result()).toBe('done');
    expect(activityRun.ran).toEqual(['long']);
  });

  it('keeps the session of a worker whose long poll is as long as the lease', async () => {
    const time = clock();
    const renewed = heartbeats();
    const host = restartable();
    const worker = createWorker(host.url, () => 'done', { pollTimeout: 60_000 });
    await worker.connect();
    for (const step of [20_000, 20_000, 20_000, 20_000]) {
      time.advance(step);
      await renewed.twice('session');
    }

    const handle = await host.engine.start('greeting', 'late');

    expect(await handle.result()).toBe('done');
    await waitForCondition(() => worker.unacknowledgedResultCount === 0, { label: 'acknowledged' });
    expect(worker.ready).toBe(true);
  });

  it('applies a result once when the session lapsed but the attempt lease did not', async () => {
    const time = clock();
    const renewed = heartbeats();
    const host = restartable();
    const activityRun = held();
    // No renewal of the session: only the activity's heartbeats, which renew the attempt alone.
    const worker = createWorker(host.url, activityRun.run, {
      heartbeatIntervalMs: 5,
      sessionKeepAliveIntervalMs: 600_000,
    });
    cleanups.push(activityRun.release);
    await worker.connect();
    const handle = await host.engine.start('greeting', 'long');
    await waitForCondition(() => activityRun.ran.length === 1, { label: 'activity started' });

    // 65 seconds in all, past the session's 60, in steps inside the attempt's 30.
    for (const step of [25_000, 25_000]) {
      time.advance(step);
      await renewed.twice('activity');
    }
    // The session has lapsed by now, so no heartbeat answers this last step.
    time.advance(15_000);
    await worker.connect();
    activityRun.release();

    expect(await handle.result()).toBe('done');
    await waitForCondition(() => worker.unacknowledgedResultCount === 0, { label: 'acknowledged' });
    expect(activityRun.ran).toEqual(['long']);
  });
});

describe('LongPollWorker whose session is gone', () => {
  // A resend after registering again can overlap a scheduled retry. Both name one attempt, which
  // a real server applies once and answers `duplicate` afterwards.
  it('row 4: retries a result refused for a lost session until the new one accepts it', async () => {
    let dropped = false;
    const server = scripted({
      result: (session) => {
        if (dropped) return undefined;
        dropped = true;
        server.live.delete(session);
        return Response.json({ error: 'Worker session lease expired' }, { status: 410 });
      },
    });
    const worker = createWorker(server.url, () => 'done');
    await worker.connect();

    await waitForCondition(() => server.results.some((result) => result.status === 200), {
      label: 'applied',
    });
    await quietFor(20);

    const accepted = server.results.filter((result) => result.status === 200);
    expect(
      new Set(accepted.map((result) => `${result.session} ${String(result.workerId)}`)),
    ).toEqual(new Set(['session-2 session-1']));
    expect(worker.unacknowledgedResultCount).toBe(0);
  });

  it('row 6: keeps a full worker in its session with session heartbeats', async () => {
    const activityRun = held();
    const renewed = heartbeats();
    const server = scripted();
    // No activity heartbeat within the test, so only the session's own can be counted.
    const worker = createWorker(server.url, activityRun.run, { heartbeatIntervalMs: 600_000 });
    await worker.connect();
    await waitForCondition(() => activityRun.ran.length === 1, { label: 'activity started' });

    await renewed.twice('session');
    activityRun.release();

    await waitForCondition(() => server.results.length === 1, { label: 'delivered' });
    expect(server.registrations).toEqual(['session-1']);
  });

  it('row 7: registers again while full, and is ready only after the new acceptance', async () => {
    const activityRun = held();
    const acceptance = Promise.withResolvers<Response>();
    const server = scripted({
      register: (attempt) => (attempt === 2 ? acceptance.promise : new Response()),
    });
    cleanups.push(() => acceptance.resolve(new Response()));
    const worker = createWorker(server.url, activityRun.run);
    await worker.connect();
    await waitForCondition(() => activityRun.ran.length === 1, { label: 'activity started' });

    server.live.delete('session-1');
    await waitForCondition(() => !worker.ready, { label: 'loss noticed' });
    const again = worker.connect();
    await quietFor(20);
    expect(worker.ready).toBe(false);
    acceptance.resolve(new Response());
    await again;

    expect(worker.ready).toBe(true);
    activityRun.release();
    await waitForCondition(() => server.results.length === 1, { label: 'delivered' });
    expect(server.results[0]).toEqual({ session: 'session-2', workerId: 'session-1', status: 200 });
  });

  it.each([400, 401, 403, 409])(
    'stops, and does not ask again, when registering again is refused with %i',
    async (status) => {
      let registrations = 0;
      const server = scripted({
        register: (attempt) => {
          registrations = attempt;
          return attempt === 1 ? new Response() : new Response('no', { status });
        },
      });
      const worker = createWorker(server.url, () => 'done');
      await worker.connect();

      server.live.clear();
      await waitForCondition(() => !worker.running, { label: 'stopped' });
      await quietFor(30);

      expect(registrations).toBe(2);
      expect(worker.ready).toBe(false);
    },
  );

  it('keeps trying while registering again fails for the moment', async () => {
    const server = scripted({
      register: (attempt) =>
        attempt === 2 || attempt === 3 ? new Response('no', { status: 503 }) : new Response(),
    });
    const worker = createWorker(server.url, () => 'done');
    await worker.connect();

    server.live.clear();
    await waitForCondition(() => server.registrations.length === 2 && worker.ready, {
      label: 'registered again',
    });

    expect(worker.running).toBe(true);
  });

  it('start() does not ask for ever with a refused key', async () => {
    let registrations = 0;
    const server = scripted({
      register: (attempt) => {
        registrations = attempt;
        return new Response('no', { status: 401 });
      },
    });
    const worker = createWorker(server.url, () => 'done');
    worker.start();
    const waiting = throwingRejectionOf(worker.connect());

    expect(await waiting).toThrow('HTTP 401');
    await quietFor(30);

    expect(registrations).toBe(1);
    expect(worker.running).toBe(false);
  });
});

describe('LongPollWorker losing its session to a poll while connect() is confirming it', () => {
  it('resolves once it has registered again', async () => {
    const server = scripted();
    const worker = createWorker(server.url, () => 'done', { sessionKeepAliveIntervalMs: 600_000 });
    await worker.connect();
    const send = globalThis.fetch;
    const spy = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      // Hold the confirmation until a poll has reported the session gone, which abandons it.
      if (init?.body === '{}') {
        await waitForCondition(() => init.signal?.aborted === true, { label: 'session lost' });
      }
      return send(input, init);
    }) as typeof fetch);
    cleanups.push(() => spy.mockRestore());
    server.live.clear();

    await worker.connect();

    expect(worker.ready).toBe(true);
  });
});

describe('LongPollWorker stopped while connect() is confirming its session', () => {
  const stopped = 'stopped before registration completed';

  it('rejects when stop() lands between the server’s answer and the confirmation', async () => {
    const server = scripted();
    const worker = createWorker(server.url, () => 'done', { sessionKeepAliveIntervalMs: 600_000 });
    await worker.connect();
    const send = globalThis.fetch;
    const spy = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      const response = await send(input, init);
      if (init?.body === '{}') {
        // Reading the answer is the last thing done before the confirmation resumes.
        Object.defineProperty(response, 'ok', { get: () => (void worker.stop(), true) });
      }
      return response;
    }) as typeof fetch);
    cleanups.push(() => spy.mockRestore());

    expect(await throwingRejectionOf(worker.connect())).toThrow(stopped);
    expect(worker.running).toBe(false);
  });

  it('rejects a first connect() when stop() lands as the server accepts', async () => {
    const server = scripted();
    const worker = createWorker(server.url, () => 'done', { sessionKeepAliveIntervalMs: 600_000 });
    const accept = LongPollRun.prototype.accept;
    const spy = spyOn(LongPollRun.prototype, 'accept').mockImplementation(function (
      this: LongPollRun,
      session,
    ) {
      accept.call(this, session);
      void worker.stop();
    });
    cleanups.push(() => spy.mockRestore());

    expect(await throwingRejectionOf(worker.connect())).toThrow(stopped);
    expect(worker.running).toBe(false);
  });

  it('rejects when stop() lands between a new acceptance and the confirmation', async () => {
    const server = scripted();
    const worker = createWorker(server.url, () => 'done', { sessionKeepAliveIntervalMs: 600_000 });
    await worker.connect();
    const accept = LongPollRun.prototype.accept;
    const spy = spyOn(LongPollRun.prototype, 'accept').mockImplementation(function (
      this: LongPollRun,
      session,
    ) {
      accept.call(this, session);
      void worker.stop();
    });
    cleanups.push(() => spy.mockRestore());
    server.live.clear();

    expect(await throwingRejectionOf(worker.connect())).toThrow(stopped);
    expect(worker.running).toBe(false);
  });
});

describe('LongPollWorker restarted without awaiting stop()', () => {
  it('runs one loop, on one new session', async () => {
    const server = scripted();
    const worker = createWorker(server.url, () => 'done');
    await worker.connect();

    void worker.stop();
    worker.start();
    void worker.stop();
    await worker.connect();
    server.resetMostOpen();
    const polled = server.polls.length;
    await waitForCondition(() => server.polls.length > polled + 5, { label: 'polling' });

    expect(server.mostOpen()).toBe(1);
    expect(new Set(server.polls.slice(polled))).toEqual(new Set([server.registrations.at(-1)!]));
    expect(worker.ready).toBe(true);
  });
});
