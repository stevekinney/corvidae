/**
 * COR-3669: what of a model step on a paired Worker takes real time. A host that is gone for longer
 * than the 30 seconds a Worker's client waits, Weft's own `shutdown` during a call that outlasts
 * them, and two hosts on one Postgres database, where a task waits for the other host's real sweep.
 *
 * The last needs a live PostgreSQL (`@lostgradient/testing/postgres-server`) and skips without one.
 */
import { modelWorkflowId } from '@lostgradient/bureau';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { openPostgresTestDatabase } from '@lostgradient/testing/postgres-server';
import { createS3TestServer, type S3TestServer } from '@lostgradient/testing/s3-server';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { createFreshDatabaseUrl, remoteEnvironment } from './remote-backends.test-support.ts';
import { openComputers } from './worker-computer.test-support.ts';
import { barrier } from './worker-enrollment.test-support.ts';
import {
  modelWorker,
  modelWorld,
  taskIn,
  type ModelWorld,
} from './worker-model-step.test-support.ts';
import { pairedPeer } from './worker-presence.test-support.ts';

/** Longer than Weft gives a Worker's client to finish what it holds. */
const PAST_THE_LIMIT = 35_000;
const LOST =
  'The provider may have answered this, but the answer was lost. Trying again may be charged again.';

/** One step whose call the provider holds, and what `meanwhile` does until it ends. */
const during = (
  meanwhile: (opened: {
    world: ModelWorld;
    installationId: string;
    answer: ReturnType<typeof barrier>;
  }) => Promise<void>,
  ends: { content: string } | { error: string },
) =>
  outcomeOf(async () => {
    await using computers = await openComputers();
    await using world = await modelWorld();
    const { asked, gate } = computers;
    const first = await computers.computer(world, 'first', 'sk-planted-key-of-the-first-worker');
    first.chosen();
    await first.run();
    const answer = barrier();
    gate.wait = answer.pause;
    const run = await world.ask();
    await answer.entered;
    await meanwhile({ world, installationId: first.installationId, answer });
    expect(await world.ending(run)).toEqual({ status: 'completed', ...ends });
    expect(await world.host().engine.get(modelWorkflowId(run, 0))).toMatchObject({
      status: 'completed',
    });
    expect(asked).toHaveLength(1);
  });

// The scenarios start processes, so they run at module scope, where no per-test timeout applies.
const goneBefore = await during(
  async ({ world, answer }) => {
    await world.restart(undefined, () => quietFor(PAST_THE_LIMIT));
    answer.release();
  },
  { content: 'The answer of the Worker.' },
);
const goneAfter = await during(
  ({ world, answer }) =>
    world.restart(undefined, async () => {
      answer.release();
      await quietFor(PAST_THE_LIMIT);
    }),
  { content: 'The answer of the Worker.' },
);
const shutDown = await during(
  async ({ world, installationId, answer }) => {
    expect(await world.host().server.shutdownWorker(installationId)).toBe(true);
    await quietFor(PAST_THE_LIMIT);
    answer.release();
  },
  { error: LOST },
);

describe('a call that outlasts 30 seconds', () => {
  test('of a host that is gone, and is back before the provider answers, is made once', () => {
    rethrow(goneBefore);
  });
  test('of a host that is gone, and is back after the provider answered, is made once', () => {
    rethrow(goneAfter);
  });
  test('after Weft told the Worker to shut down is made once, and its outcome isn’t known', () => {
    rethrow(shutDown);
  });
});

const database = await openPostgresTestDatabase();
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});

describe.skipIf(database === null)('two hosts on one database, the Worker at A', () => {
  let server: S3TestServer;
  let a: ModelWorld;
  let b: ModelWorld;
  beforeAll(async () => {
    server = createS3TestServer();
    const environment = remoteEnvironment(
      await createFreshDatabaseUrl(database),
      server,
      `worker-model-step/${crypto.randomUUID()}`,
    );
    a = await modelWorld({ environment });
    b = await modelWorld({ environment });
  });
  afterAll(async () => {
    await a?.close();
    await b?.close();
    await server?.stop();
  });

  test('a run at B waits for it, and is answered at A’s next sweep after one call', async () => {
    const own = await pairedPeer(a, 'local');
    b.choose(own);
    const run = await b.ask();
    await waitUntil(async () => {
      const task = await b.host().bureau.tasks.get(run);
      return task?.status === 'working';
    });
    await quietFor(1_000);
    expect(await b.host().engine.get(modelWorkflowId(run, 0))).toBeNull();

    const { worker, calls } = await modelWorker(a, own);
    try {
      expect(await b.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
      expect(calls).toHaveLength(1);
    } finally {
      worker[Symbol.dispose]();
    }
  });

  test('access removed at B while the Worker holds the task ends the step at once', async () => {
    const own = await pairedPeer(a, 'local');
    b.choose(own);
    const answer = barrier();
    const { worker, calls } = await modelWorker(a, own, async () => {
      await answer.pause();
      return undefined;
    });
    try {
      const run = await b.ask();
      await taskIn(b, run, 'leased');
      await b.revoke(own.installationId, 'local');
      expect(await b.ending(run)).toEqual({ status: 'completed', error: LOST });
      expect(calls).toHaveLength(1);
    } finally {
      answer.release();
      worker[Symbol.dispose]();
    }
  });
});
