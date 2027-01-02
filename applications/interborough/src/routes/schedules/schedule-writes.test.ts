/**
 * Which service writes each kind of schedule, and what each can be asked to do
 * (`schedule-writes.ts`). The component tests drive the writes themselves; this pins the table and
 * the refusals that no screen reaches, because a schedule is never written through the wrong service
 * for want of knowing which owns it.
 */
import { rejectionOf, throwingRejectionOf } from '@lostgradient/testing';
import { HttpClient, HttpClientError } from '@lostgradient/weft';
import { afterEach, describe, expect, test } from 'bun:test';

import { installBureauStub, type BureauStub } from '~/src/lib/bureau-stub.test-support.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import type { ScheduleKind } from '~/src/lib/schedule-kinds.ts';
import type { WorkflowFileListing } from '~/src/lib/workflow-files.ts';
import { workflowFaults } from '~/src/lib/workflow-world.test-support.ts';
import {
  actionsOf,
  cancelTarget,
  missedOf,
  pauseTarget,
  resumeTarget,
  runNowTarget,
  skipNextTarget,
  StaleScheduleError,
  unskipTarget,
  type ScheduleTarget,
} from './schedule-writes.ts';

const FILE: WorkflowFileListing = {
  id: 'digest',
  state: 'ready',
  owner: 'anonymous:local',
  hash: 'hash-1',
  description: null,
  agent: 'assistant',
  paused: false,
  inputSchema: null,
  outputSchema: null,
  version: 'v1',
  trigger: { kind: 'schedule', spec: '1h' },
  runs: { active: 0, current: null, last: null, last24Hours: 0, lastRunAt: null, total: 0 },
  problem: null,
};

const target = (
  kind: ScheduleKind,
  status: 'active' | 'paused' | 'cancelled' = 'active',
): ScheduleTarget => ({ schedule: { id: 's-1', revision: 3, status }, kind });

/** The schedule as read while `OCCURRENCE` is skipped, and another run after it. */
const skippedAs = (read: ScheduleTarget): ScheduleTarget => ({
  ...read,
  schedule: {
    ...read.schedule,
    skipIdentities: [
      { occurrence: OCCURRENCE, identity: 'skip-1' },
      { occurrence: OCCURRENCE + 1, identity: 'skip-2' },
    ],
  },
});

const client = new HttpClient({ baseUrl: 'http://localhost/api' });

/** The run the person saw, in milliseconds since the epoch. */
const OCCURRENCE = Date.parse('2030-01-01T09:00:00.000Z');

describe('what a schedule can be asked to do', () => {
  test('an agent run and a code-defined schedule can be paused or resumed by status, edited, and cancelled', () => {
    for (const kind of [{ kind: 'agent-run', agentName: 'assistant' }, { kind: 'code' }] as const) {
      expect(actionsOf(target(kind, 'active'))).toEqual({
        pause: true,
        resume: false,
        cancel: true,
        skip: true,
        runNow: true,
        edit: true,
        editInWorkflow: false,
      });
      // A paused schedule lists no runs, but its skips can be changed, and it can still be run.
      expect(actionsOf(target(kind, 'paused'))).toMatchObject({
        pause: false,
        resume: true,
        skip: true,
        runNow: true,
      });
    }
  });

  test('a workflow file’s schedule can be paused and resumed while its file can be written, and is edited in the workflow', () => {
    const file = { kind: 'workflow-file', file: FILE } as const;
    expect(actionsOf(target(file, 'active'))).toEqual({
      pause: true,
      resume: false,
      cancel: false,
      skip: true,
      runNow: true,
      edit: false,
      editInWorkflow: true,
    });
    // The Bureau holds a file's schedule paused while its file cannot load; its runs can be skipped.
    expect(actionsOf(target(file, 'paused'))).toMatchObject({
      pause: false,
      resume: true,
      skip: true,
    });
    for (const unwritable of [
      { ...FILE, state: 'invalid' as const },
      { ...FILE, hash: null },
    ]) {
      const kind = { kind: 'workflow-file', file: unwritable } as const;
      expect(actionsOf(target(kind, 'active'))).toMatchObject({
        pause: false,
        resume: false,
        editInWorkflow: true,
      });
    }
  });

  test('a cancelled schedule, and one of no known kind, offer nothing', () => {
    const none = {
      pause: false,
      resume: false,
      cancel: false,
      skip: false,
      runNow: false,
      edit: false,
      editInWorkflow: false,
    };
    expect(actionsOf(target({ kind: 'code' }, 'cancelled'))).toEqual(none);
    expect(actionsOf(target({ kind: 'unknown' }))).toEqual(none);
  });
});

describe('a write that no service owns', () => {
  test('is refused for a schedule of no known kind', async () => {
    const unknown = target({ kind: 'unknown' });
    expect(await throwingRejectionOf(pauseTarget(client, unknown))).toThrow('cannot be paused');
    expect(await throwingRejectionOf(resumeTarget(client, unknown))).toThrow('cannot be resumed');
    expect(await throwingRejectionOf(cancelTarget(client, unknown))).toThrow('cannot be cancelled');
  });

  test('is refused for a workflow file’s schedule to be cancelled, which is the file’s to end', async () => {
    const refused = await throwingRejectionOf(
      cancelTarget(client, target({ kind: 'workflow-file', file: FILE })),
    );
    expect(refused).toThrow('cannot be cancelled');
  });

  test('is refused for a workflow file with no hash to name', async () => {
    const unnamed = target({ kind: 'workflow-file', file: { ...FILE, hash: null } });
    expect(await throwingRejectionOf(pauseTarget(client, unnamed))).toThrow('no hash');
    expect(await throwingRejectionOf(resumeTarget(client, unnamed))).toThrow('no hash');
  });
});

describe('the controls that skip and run', () => {
  test('skipping is refused for a schedule of no known kind', async () => {
    expect(
      await throwingRejectionOf(skipNextTarget(client, target({ kind: 'unknown' }), OCCURRENCE)),
    ).toThrow('cannot be skipped');
    expect(
      await throwingRejectionOf(unskipTarget(client, target({ kind: 'unknown' }), OCCURRENCE)),
    ).toThrow('cannot be unskipped');
  });

  test('run now is refused for a schedule of no known kind, and for a file that cannot load', async () => {
    expect(await throwingRejectionOf(runNowTarget(client, target({ kind: 'unknown' })))).toThrow(
      'cannot be run now',
    );
    const broken = { kind: 'workflow-file', file: { ...FILE, state: 'invalid' as const } } as const;
    expect(await throwingRejectionOf(runNowTarget(client, target(broken)))).toThrow('cannot load');
  });
});

describe('a write to an engine schedule that moved on after it was read', () => {
  /** An engine whose `getSchedule` answers with the schedule as it is now. */
  function engineAt(
    now: {
      revision: number;
      status: 'active' | 'paused' | 'cancelled';
      nextFireAt?: number | null;
    } | null,
  ) {
    const calls: string[] = [];
    const fake = {
      operations: {
        'weft.schedules.get': async () => {
          if (now === null) throw new HttpClientError(404, 'missing');
          return { nextFireAt: 1000, ...now };
        },
      },
      pauseSchedule: (id: string) => Promise.resolve(void calls.push(`pause ${id}`)),
      resumeSchedule: (id: string) => Promise.resolve(void calls.push(`resume ${id}`)),
      cancelSchedule: (id: string) => Promise.resolve(void calls.push(`cancel ${id}`)),
    };
    return { calls, client: fake as unknown as HttpClient };
  }

  test('is refused as stale for each write, and nothing is written', async () => {
    const moved = engineAt({ revision: 4, status: 'active' });
    for (const write of [pauseTarget, resumeTarget, cancelTarget]) {
      expect(await rejectionOf(write(moved.client, target({ kind: 'code' })))).toBeInstanceOf(
        StaleScheduleError,
      );
    }
    expect(
      await rejectionOf(skipNextTarget(moved.client, target({ kind: 'code' }), OCCURRENCE)),
    ).toBeInstanceOf(StaleScheduleError);
    expect(moved.calls).toEqual([]);
  });

  test('is refused when the status moved, or the schedule is gone', async () => {
    for (const now of [{ revision: 3, status: 'paused' as const }, null]) {
      const moved = engineAt(now);
      expect(await rejectionOf(pauseTarget(moved.client, target({ kind: 'code' })))).toBeInstanceOf(
        StaleScheduleError,
      );
      expect(moved.calls).toEqual([]);
    }
  });

  test('preserves a forbidden schedule read instead of treating it as stale', async () => {
    const restore = installFetchImplementation(() =>
      Promise.resolve(
        Response.json({
          jsonrpc: '2.0',
          id: 'weft.schedules.get',
          error: { code: -32000, message: 'forbidden', data: { httpStatus: 403 } },
        }),
      ),
    );
    try {
      const client = new HttpClient({ baseUrl: 'http://localhost:1' });
      expect(await rejectionOf(pauseTarget(client, target({ kind: 'code' })))).toMatchObject({
        status: 403,
      });
    } finally {
      restore();
    }
  });

  test('does not compare nextFireAt for a skip, which names its run and is fenced by the server', async () => {
    // A fire moves `nextFireAt` and leaves the revision. The skip names the run the person saw, so
    // the engine's own write refuses it when that run has passed; the page asks no second read.
    const fired = engineAt({ revision: 3, status: 'active', nextFireAt: 2000 });
    const seen: unknown[] = [];
    const restore = installFetchImplementation((_input, init) => {
      seen.push(init?.body);
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    try {
      await skipNextTarget(fired.client, target({ kind: 'code' }), OCCURRENCE);
    } finally {
      restore();
    }
    expect(seen).toEqual([JSON.stringify({ occurrence: OCCURRENCE })]);
  });

  test('skips a workflow file’s schedule through the engine, naming the run, as a schedule of code is', async () => {
    const current = engineAt({ revision: 3, status: 'active' });
    const seen: unknown[] = [];
    const restore = installFetchImplementation((_input, init) => {
      seen.push(init?.body);
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    try {
      await skipNextTarget(
        current.client,
        target({ kind: 'workflow-file', file: FILE }),
        OCCURRENCE,
      );
    } finally {
      restore();
    }
    expect(seen).toEqual([JSON.stringify({ occurrence: OCCURRENCE })]);
  });

  test('takes a skip back through the engine for a workflow file’s schedule, naming the run, at its unskip address', async () => {
    // The Bureau holds the schedule paused while its file cannot load, and its runs still come.
    const held = {
      operations: {
        'weft.schedules.get': async () => ({ revision: 3, status: 'paused', nextFireAt: 1000 }),
      },
      baseUrl: 'http://localhost/api',
      headers: {},
    } as unknown as HttpClient;
    const seen: Array<{ url: string; body: unknown }> = [];
    const restore = installFetchImplementation((input, init) => {
      seen.push({ url: input instanceof Request ? input.url : input.toString(), body: init?.body });
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    try {
      await unskipTarget(held, target({ kind: 'workflow-file', file: FILE }, 'paused'), OCCURRENCE);
    } finally {
      restore();
    }
    expect(seen).toEqual([
      {
        url: 'http://localhost/api/v1/schedules/s-1/unskip',
        body: JSON.stringify({ occurrence: OCCURRENCE }),
      },
    ]);
  });

  test('takes a skip back at once, unread, so that it arrives though the page is left', async () => {
    // Anything else about the schedule may have changed: the engine judges the run alone.
    const moved = {
      operations: engineAt({ revision: 4, status: 'active' }).client.operations,
      baseUrl: 'http://localhost/api',
      headers: {},
    } as unknown as HttpClient;
    const keptAlive: unknown[] = [];
    const restore = installFetchImplementation((_input, init) => {
      keptAlive.push(init?.keepalive);
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    try {
      const unskipped = unskipTarget(moved, target({ kind: 'code' }), OCCURRENCE);
      expect(keptAlive).toEqual([true]);
      await unskipped;
    } finally {
      restore();
    }
  });

  test('is written when the schedule is the one that was read', async () => {
    const same = engineAt({ revision: 3, status: 'active' });
    await pauseTarget(same.client, target({ kind: 'code' }));
    expect(same.calls).toEqual(['pause s-1']);
  });
});

describe('the missed fires of a schedule', () => {
  const rows = [{ occurrence: 10, reason: 'late' as const, count: 1, recordedAt: 11 }];
  const engine = {
    operations: { 'weft.schedules.missed': () => Promise.resolve({ missed: rows }) },
  } as unknown as Parameters<typeof missedOf>[0];

  test('are read from the engine for a schedule that runs a workflow', async () => {
    expect(await missedOf(engine, { id: 's-1', workflowType: 'order-processing' })).toEqual(rows);
  });
});

describe('a skip the server refuses because the run it named is no longer the next one', () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  test('is raised as stale for an engine schedule, from the REST body’s weftCode', async () => {
    restore = installFetchImplementation(() =>
      Promise.resolve(
        Response.json(
          {
            error: 'Schedule "s-1" has its next run later.',
            weftCode: 'ScheduleOccurrenceNotNextError',
          },
          { status: 409 },
        ),
      ),
    );
    const engine = {
      operations: { 'weft.schedules.get': async () => ({ revision: 3, status: 'active' }) },
    };

    expect(
      await rejectionOf(
        skipNextTarget(
          { ...engine, baseUrl: 'http://localhost/api', headers: {} } as unknown as HttpClient,
          target({ kind: 'code' }),
          OCCURRENCE,
        ),
      ),
    ).toBeInstanceOf(StaleScheduleError);
  });

  test('is raised as stale for an unskip of a run that has passed', async () => {
    restore = installFetchImplementation(() =>
      Promise.resolve(
        Response.json(
          {
            error: 'Schedule "s-1" has no upcoming run.',
            weftCode: 'ScheduleOccurrenceNotNextError',
          },
          { status: 409 },
        ),
      ),
    );
    const engine = {
      operations: { 'weft.schedules.get': async () => ({ revision: 3, status: 'active' }) },
    };

    expect(
      await rejectionOf(
        unskipTarget(
          { ...engine, baseUrl: 'http://localhost/api', headers: {} } as unknown as HttpClient,
          target({ kind: 'code' }),
          OCCURRENCE,
        ),
      ),
    ).toBeInstanceOf(StaleScheduleError);
  });

  test('is raised as stale for an unskip that names a skip the run no longer has', async () => {
    const bodies: unknown[] = [];
    restore = installFetchImplementation((_input, init) => {
      bodies.push(init?.body);
      return Promise.resolve(
        Response.json(
          { error: 'Another skip has the run.', weftCode: 'ScheduleSkipChangedError' },
          { status: 409 },
        ),
      );
    });
    const engine = { baseUrl: 'http://localhost/api', headers: {} } as unknown as HttpClient;

    expect(
      await rejectionOf(unskipTarget(engine, skippedAs(target({ kind: 'code' })), OCCURRENCE)),
    ).toBeInstanceOf(StaleScheduleError);
    expect(bodies).toEqual([JSON.stringify({ occurrence: OCCURRENCE, skipIdentity: 'skip-1' })]);
  });

  test('stays the refusal it was for a skip the engine refuses for another reason', async () => {
    restore = installFetchImplementation(() =>
      Promise.resolve(
        Response.json({ error: 'Schedule is paused', weftCode: 'Conflict' }, { status: 409 }),
      ),
    );
    const engine = {
      operations: { 'weft.schedules.get': async () => ({ revision: 3, status: 'active' }) },
    };

    const refused = await rejectionOf(
      skipNextTarget(
        { ...engine, baseUrl: 'http://localhost/api', headers: {} } as unknown as HttpClient,
        target({ kind: 'code' }),
        OCCURRENCE,
      ),
    );

    expect(refused).not.toBeInstanceOf(StaleScheduleError);
    expect(refused).toMatchObject({ status: 409, message: 'Schedule is paused' });
  });
});

describe('taking a skip back for an agent run', () => {
  let stubbed: BureauStub | undefined;
  afterEach(() => {
    stubbed?.restore();
    stubbed = undefined;
  });

  const agentRun = (): ScheduleTarget => target({ kind: 'agent-run', agentName: 'assistant' });

  test('is sent so that it arrives though the page is left before the answer', async () => {
    stubbed = installBureauStub({ 'bureau.schedules.unskip': () => ({}) });
    await unskipTarget(client, agentRun(), OCCURRENCE);
    expect(stubbed.keptAlive('bureau.schedules.unskip')).toEqual([true]);
  });

  test('is raised as stale when the run is no longer the schedule’s next', async () => {
    stubbed = installBureauStub({
      'bureau.schedules.unskip': () => {
        throw workflowFaults.occurrenceNotNext();
      },
    });
    expect(await rejectionOf(unskipTarget(client, agentRun(), OCCURRENCE))).toBeInstanceOf(
      StaleScheduleError,
    );
  });

  test('names the skip the person saw, and none when that skip has no identity', async () => {
    stubbed = installBureauStub({ 'bureau.schedules.unskip': () => ({}) });
    const occurrence = new Date(OCCURRENCE).toISOString();
    await unskipTarget(client, skippedAs(agentRun()), OCCURRENCE);
    await unskipTarget(client, agentRun(), OCCURRENCE);
    expect(stubbed.callsTo('bureau.schedules.unskip').map(({ params }) => params)).toEqual([
      { scheduleId: 's-1', occurrence, skipIdentity: 'skip-1', expectedRevision: 3 },
      { scheduleId: 's-1', occurrence, expectedRevision: 3 },
    ]);
  });

  test('is raised as stale when another skip has the run', async () => {
    stubbed = installBureauStub({
      'bureau.schedules.unskip': () => {
        throw workflowFaults.skipChanged();
      },
    });
    expect(
      await rejectionOf(unskipTarget(client, skippedAs(agentRun()), OCCURRENCE)),
    ).toBeInstanceOf(StaleScheduleError);
  });

  test('stays the refusal it was for any other fault', async () => {
    stubbed = installBureauStub({
      'bureau.schedules.unskip': () => {
        throw workflowFaults.unavailable();
      },
    });
    const refused = await rejectionOf(unskipTarget(client, agentRun(), OCCURRENCE));
    expect(refused).not.toBeInstanceOf(StaleScheduleError);
    expect(refused).toMatchObject({ status: 503 });
  });
});

describe('taking a skip back for a code schedule the engine refuses for another reason', () => {
  test('stays that refusal', async () => {
    const restore = installFetchImplementation(() =>
      Promise.resolve(
        Response.json({ error: 'Schedule is paused', weftCode: 'Conflict' }, { status: 409 }),
      ),
    );
    try {
      const engine = {
        operations: { 'weft.schedules.get': async () => ({ revision: 3, status: 'active' }) },
      };
      const refused = await rejectionOf(
        unskipTarget(
          { ...engine, baseUrl: 'http://localhost/api', headers: {} } as unknown as HttpClient,
          target({ kind: 'code' }),
          OCCURRENCE,
        ),
      );
      expect(refused).not.toBeInstanceOf(StaleScheduleError);
      expect(refused).toMatchObject({ status: 409 });
    } finally {
      restore();
    }
  });
});
