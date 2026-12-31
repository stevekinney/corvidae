/**
 * COR-3680: an approval a run has asked for outlives the host it was asked on.
 *
 * A run that asks makes a series of writes: the approval in its session, the step, the workflow's
 * end, the task's settlement, the session's end. A host can close or be killed before and after
 * each. Whichever it was, the next host lists the approval once, the task waits on it, and an
 * answer goes on with the run and charges the card once.
 *
 * The approval is recorded once the session holds it (`persistPendingApprovalOverride`; a schedule
 * fire's own session write). Stopped before that, the next host runs the step again, which asks
 * again, so the task never reads as completed with nobody asked.
 *
 * The remote cases need a live PostgreSQL (`@lostgradient/testing/postgres-server`) and skip
 * without one.
 */
import { principalFromUnauthenticatedLocal } from '@lostgradient/backchannel';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { openPostgresTestDatabase } from '@lostgradient/testing/postgres-server';
import { createS3TestServer, type S3TestServer } from '@lostgradient/testing/s3-server';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  requestCharge,
  startApprovalHost,
  type ApprovalHostOptions,
  type RunKind,
  type Stop,
} from './approval-close.test-support.ts';
import type { Host } from './host.ts';
import { createFreshDatabaseUrl, remoteEnvironment } from './remote-backends.test-support.ts';

const database = await openPostgresTestDatabase();
let server: S3TestServer;

const hosts = new Set<Host>();
const homes: string[] = [];

const KINDS: readonly RunKind[] = ['chat run', 'A2A task', 'schedule fire'];
const ENDINGS = ['closes', 'is killed'] as const;
const MODES = ['remote', 'local'] as const;

type StopName = `${Stop['moment']} ${Stop['point']}`;

const STEP_TO_END = [
  'before step',
  'after step',
  'before workflow end',
  'after workflow end',
] as const;
const LOCAL_CLOSED = [
  'before step',
  'after step',
  'after workflow end',
  'before next model call',
] as const;
const REMOTE_KILLED = [
  'after approval',
  ...STEP_TO_END,
  'before settlement',
  'before session end',
  'before next model call',
] as const;
const LOCAL_KILLED = [...LOCAL_CLOSED, 'after settlement'] as const;

/**
 * The stops tested, by where a host keeps its data and how it stops. At each one after the approval
 * the next host lists nothing, or one approval too many, unless it does one of four things: read
 * the run's end from the engine, keep the steps saved before it, drop an approval no step asks for,
 * or look again when a fire settles. `before approval` is there once per store and way to stop: the
 * step runs again.
 */
const STOPS: Record<
  (typeof MODES)[number],
  Record<(typeof ENDINGS)[number], Record<RunKind, readonly StopName[]>>
> = {
  remote: {
    closes: {
      'chat run': [...STEP_TO_END, 'before next model call'],
      'A2A task': [...STEP_TO_END, 'before session end', 'before next model call'],
      'schedule fire': ['before approval'],
    },
    'is killed': {
      'chat run': REMOTE_KILLED,
      'A2A task': ['before approval', ...REMOTE_KILLED],
      'schedule fire': ['before step'],
    },
  },
  local: {
    closes: {
      'chat run': ['before approval', ...LOCAL_CLOSED],
      'A2A task': LOCAL_CLOSED,
      'schedule fire': [],
    },
    'is killed': {
      'chat run': LOCAL_KILLED,
      'A2A task': LOCAL_KILLED,
      'schedule fire': ['before approval', 'before step'],
    },
  },
};

/** The stops at which a run of `kind` is tested. */
function stopsOf(mode: (typeof MODES)[number], ending: (typeof ENDINGS)[number], kind: RunKind) {
  return STOPS[mode][ending][kind].map((name): Stop => {
    const moment = name.startsWith('before ') ? 'before' : 'after';
    return { kind, moment, point: name.slice(moment.length + 1) as Stop['point'] };
  });
}

beforeAll(() => {
  server = createS3TestServer();
});

afterEach(async () => {
  for (const host of hosts) await host.close();
  hosts.clear();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

afterAll(async () => {
  await server.stop();
  await database?.[Symbol.asyncDispose]();
});

async function environmentOf(mode: (typeof MODES)[number]): Promise<Record<string, string>> {
  if (mode === 'remote') {
    const prefix = `approval-close/${crypto.randomUUID()}`;
    return remoteEnvironment(await createFreshDatabaseUrl(database), server, prefix);
  }
  const home = await mkdtemp(join(tmpdir(), 'interborough-approval-close-'));
  homes.push(home);
  return { INTERBOROUGH_HOME: home };
}

async function start(options: ApprovalHostOptions): Promise<Host> {
  const host = await startApprovalHost(options);
  hosts.add(host);
  return host;
}

async function close(host: Host): Promise<void> {
  hosts.delete(host);
  await host.close();
}

/** What the agent of a host does, and where the host keeps its data. */
type Scene = Pick<ApprovalHostOptions, 'environment' | 'goesOn' | 'questions'>;

/** Starts a host that asks for a charge, and resolves once it is held at `stop`. */
async function holdHost(stop: Stop, scene: Scene) {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const host = await start({
    ...scene,
    name: 'first',
    stop: {
      at: stop,
      reached: () => {
        reached.resolve();
        return released.promise;
      },
    },
  });
  const requested = requestCharge(host, stop.kind).catch(() => undefined);
  await reached.promise;
  return { host, released, requested };
}

/** Closes a host that has reached `stop`, and lets the held write go on as the host closes. */
async function closeAt(stop: Stop, scene: Scene): Promise<void> {
  const { host, released, requested } = await holdHost(stop, scene);
  // Closing waits for the save of a run that has ended. Every other write lands once the Bureau is
  // disposed, where a write still on its way to a remote store can.
  const closeWaits = stop.point === 'settlement' || stop.point === 'session end';
  if (!closeWaits) host.bureau.addEventListener('bureau.disposed', () => released.resolve());
  const closed = close(host);
  if (closeWaits) released.resolve();
  await closed;
  await requested;
}

/** Runs a host in a process of its own that is killed at `stop`. */
async function killAt(stop: Stop, scene: Scene): Promise<void> {
  const child = spawnWithHangGuard(
    [
      process.execPath,
      join(import.meta.dir, 'approval-close.test-support.ts'),
      JSON.stringify({ at: stop, ...scene }),
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  const [reported] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(child.signalCode ?? reported).toBe('SIGKILL');
}

/** A runtime past the claims and leases a killed host still holds. */
function runtimeAfterLeases() {
  const runtime = createDefaultRuntimeServices();
  const now = () => runtime.clock.now() + 60_000;
  return { ...runtime, clock: { now, nowISO: () => new Date(now()).toISOString() } };
}

/** What a host lists: its tasks' states and the approvals they wait on. */
async function listed(host: Host) {
  const { tasks } = await host.bureau.tasks.list({
    principal: 'anonymous:local',
    engineRuns: false,
    limit: 10,
  });
  const pending = await host.bureau.reviews.listPending();
  return {
    tasks: tasks.map((task) => task.status),
    approvals: pending.map((review) => review.id),
    chats: new Set(tasks.map((task) => task.contextId)),
  };
}

/** How each tool call of the chat a host lists came out, in the order of its rows. */
async function outcomes(host: Host) {
  const { chats } = await listed(host);
  const [chat] = chats;
  const session = await host.bureau.contexts.get(chat ?? '');
  const { ids, messages } = session!.conversationHistory;
  return ids.map((id) => [id, messages[id]?.toolResult?.outcome]);
}

/** What a host lists once it has taken up the run it found: nothing of it is still going on. */
async function settledList(host: Host) {
  await waitUntil(
    async () => {
      const { tasks, approvals } = await listed(host);
      return approvals.length > 0 || (tasks.length > 0 && !tasks.includes('working'));
    },
    { message: 'the host to take the run up' },
  );
  return listed(host);
}

async function decide(host: Host, id: string, decision: 'approve' | 'deny'): Promise<void> {
  await host.bureau.reviews.resolve({
    id,
    decision,
    principal: 'anonymous:local',
    reviewer: principalFromUnauthenticatedLocal(),
  });
}

async function approve(host: Host, ids: readonly string[]): Promise<void> {
  for (const id of ids) await decide(host, id, 'approve');
  await waitUntil(
    async () => {
      const { tasks, approvals } = await listed(host);
      return tasks.every((status) => status === 'completed') && approvals.length === 0;
    },
    { message: 'the approved run to complete' },
  );
}

for (const mode of MODES) {
  describe.skipIf(mode === 'remote' && database === null)(`a ${mode} host`, () => {
    for (const kind of KINDS) {
      for (const ending of ENDINGS) {
        for (const stop of stopsOf(mode, ending, kind)) {
          test(`${ending} ${stop.moment} the ${stop.point} of a ${kind}: the next host asks once and goes on`, async () => {
            const scene = {
              environment: await environmentOf(mode),
              goesOn: stop.point === 'next model call',
            };
            await (ending === 'closes' ? closeAt : killAt)(stop, scene);

            const charges: string[] = [];
            const next: ApprovalHostOptions = {
              ...scene,
              name: 'next',
              charge: () => charges.push(kind),
              ...(ending === 'closes' ? {} : { runtime: runtimeAfterLeases() }),
            };
            const second = await start(next);
            const waiting = await settledList(second);
            expect(waiting.tasks).toEqual(['input-required']);
            // The step that asked is saved, or it ran again and asked under a call of its own.
            const call = stop.point === 'approval' ? /:call-(first|next)-1$/ : /:call-first-1$/;
            expect(waiting.approvals).toEqual([expect.stringMatching(call)]);
            expect(charges).toEqual([]);

            await approve(second, waiting.approvals);
            expect(charges).toEqual([kind]);

            // Nothing of the question is left for a third host to ask again.
            await close(second);
            const left = await settledList(await start(next));
            expect(left.approvals).toEqual([]);
            expect(new Set(left.tasks)).toEqual(new Set(['completed']));
            expect(charges).toEqual([kind]);
          });
        }
      }

      // Where the close lands does not depend on the store, so one local run is enough.
      if (mode === 'local' && kind !== 'chat run') continue;
      test(`closes while the approval of a ${kind} is unanswered, and does not wait for the answer`, async () => {
        const environment = await environmentOf(mode);
        const first = await start({ environment, name: 'first', goesOn: false });
        await requestCharge(first, kind);
        await waitUntil(
          async () => {
            const { approvals } = await listed(first);
            return approvals.length === 1;
          },
          { message: 'the task to wait on its approval' },
        );

        await close(first);

        // No write is held, so the close lands wherever the run has got to.
        const next = await settledList(await start({ environment, name: 'next', goesOn: false }));
        expect(next.tasks).toEqual(['input-required']);
        expect(next.approvals).toHaveLength(1);
      });
    }

    for (const ending of ENDINGS) {
      for (const point of ['step', 'second step'] as const) {
        test(`${ending} before the ${point} of a schedule fire with two questions: the next host lists both`, async () => {
          const scene = { environment: await environmentOf(mode), goesOn: true, questions: 2 };
          const stop = { kind: 'schedule fire', point, moment: 'before' } as const;
          await (ending === 'closes' ? closeAt : killAt)(stop, scene);

          const charges: string[] = [];
          const next: ApprovalHostOptions = {
            ...scene,
            name: 'next',
            charge: () => charges.push(stop.kind),
            ...(ending === 'closes' ? {} : { runtime: runtimeAfterLeases() }),
          };
          const second = await start(next);
          await waitUntil(
            async () => {
              const { approvals } = await listed(second);
              return approvals.length === 2;
            },
            { message: 'the next host to list both questions' },
          );
          const waiting = await listed(second);
          expect(waiting.tasks).toEqual(['input-required']);

          await approve(second, waiting.approvals);
          expect(charges).toHaveLength(2);

          await close(second);
          const left = await settledList(await start(next));
          expect(left.approvals).toEqual([]);
          expect(new Set(left.tasks)).toEqual(new Set(['completed']));
          expect(charges).toHaveLength(2);
        });
      }
    }
  });
}

// A local host locks its folder, so only remote hosts run side by side. The Bureau's own case over
// SQLite is in `ended-run-crash-recovery.slow.test.ts`.
describe.skipIf(database === null)(
  'a remote host whose last save lands after the next host',
  () => {
    for (const kind of ['chat run', 'A2A task'] as const) {
      for (const decision of ['approve', 'deny'] as const) {
        test(`answers a ${kind} with ${decision}: the chat keeps what came of it`, async () => {
          const scene = { environment: await environmentOf('remote'), goesOn: false };
          const stop = { kind, point: 'session end', moment: 'before' } as const;
          const { host, released, requested } = await holdHost(stop, scene);
          const next = await start({ ...scene, name: 'next' });
          const { approvals } = await settledList(next);
          expect(approvals).toHaveLength(1);
          await decide(next, approvals[0] ?? '', decision);
          await waitUntil(
            async () => {
              const { tasks } = await listed(next);
              return !tasks.includes('working') && !tasks.includes('input-required');
            },
            { message: 'the answered run to end' },
          );
          const answered = await outcomes(next);
          expect(answered.some(([, outcome]) => outcome !== undefined)).toBe(true);
          expect(answered.map(([, outcome]) => outcome)).not.toContain('action_required');

          released.resolve();
          await close(host);
          await requested;

          expect(await outcomes(next)).toEqual(answered);
        });
      }
    }
  },
);
