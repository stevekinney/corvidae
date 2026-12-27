/**
 * COR-3641: what a serving `run` records of itself and what `doctor` says from it, against a real
 * Weft server on loopback, a throwaway controller and a counting fake provider. No test reaches a
 * real account or the network.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import { nothingLive, reportSchema, type Report } from './worker-doctor.test-support.ts';
import {
  ANSWER,
  answered,
  readyWorld,
  relayTo,
  runHere,
  scenario,
  stop,
  type World,
} from './worker-run.test-support.ts';
import { invoke } from './worker.test-support.ts';

const completed = { status: 'completed', dispatched: true, output: { text: ANSWER } };
const unwritable = 'Cannot write live.json; doctor cannot report this Worker.\n';

const livePath = (world: World) => join(world.home, 'live.json');
const recordOf = (world: World) =>
  JSON.parse(readFileSync(livePath(world), 'utf8')) as Record<string, unknown>;

/** `doctor` as a process of its own. */
async function doctor(world: World) {
  const { code, output } = await world.command(['doctor', '--json']);
  return { code, report: reportSchema.parse(JSON.parse(output)) };
}

async function liveOf(world: World) {
  const { report } = await doctor(world);
  return report.live;
}

const stoppedLive = (lastRegistration: unknown): Report['live'] => ({
  ...nothingLive,
  state: 'stopped',
  healthy: false,
  ready: false,
  capabilities: [],
  lastRegistration: lastRegistration as string,
});

/** Holds the next provider request until the test releases it. */
function holdNext(world: World) {
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  world.state.answer = async (body) => {
    entered.resolve();
    await released.promise;
    return answered(body);
  };
  return { entered: entered.promise, release: () => released.resolve() };
}

// AC1, AC7 and AC9.
const served = await scenario(async () => {
  const world = await readyWorld('openai');
  const worker = await world.ready('openai');
  const { token } = JSON.parse(readFileSync(join(world.home, 'instance.lock'), 'utf8')) as {
    token: string;
  };

  const record = recordOf(world);
  expect(statSync(livePath(world)).mode & 0o777).toBe(0o600);
  expect(record).toEqual({
    version: 1,
    holder: token,
    state: 'admitting',
    healthy: true,
    ready: true,
    capabilities: [],
    lastRegistration: expect.any(String),
    writtenAt: expect.any(String),
  });
  for (const time of [record['lastRegistration'], record['writtenAt']])
    expect(new Date(time as string).toISOString()).toBe(time as string);
  const serving = await doctor(world);
  expect(serving.code).toBe(0);
  expect(serving.report.live).toEqual({
    ...nothingLive,
    state: 'admitting',
    healthy: true,
    ready: true,
    capabilities: [],
    lastRegistration: record['lastRegistration'] as string,
  });

  const claim = world.claimOf(worker.seen.output);
  const task = await world.ask('openai', claim);
  expect(await task.result).toEqual(completed);
  // The scan reads the record, and after a call finds none of what must not be there in it.
  expect(world.placesOf([token])).toContain(livePath(world));
  expect(world.leaked()).toEqual([]);

  // A requested stop.
  expect(await stop(worker)).toMatchObject({ code: 0, errors: '' });
  expect(recordOf(world)).toMatchObject({ state: 'stopped', healthy: false, ready: false });
  expect(await liveOf(world)).toEqual(stoppedLive(record['lastRegistration']));

  // A second stop during a call.
  const second = await world.ready('openai');
  const held = holdNext(world);
  await world.ask('openai', claim);
  await held.entered;
  second.child.kill('SIGTERM');
  second.child.kill('SIGINT');
  expect(await second.finished).toMatchObject({ code: 0, errors: '' });
  held.release();
  expect(recordOf(world)).toMatchObject({ state: 'stopped' });
  expect(await liveOf(world)).toMatchObject({ state: 'stopped' });

  // A kill leaves the record as it last was, which nothing believes.
  world.state.answer = answered;
  const third = await world.ready('openai');
  const { lastRegistration } = recordOf(world);
  third.child.kill('SIGKILL');
  await third.finished;
  expect(recordOf(world)).toMatchObject({ state: 'admitting', ready: true });
  const killed = await doctor(world);
  expect(killed.code).toBe(3);
  expect(killed.report.findings).toContain('stale_lock');
  expect(killed.report.live).toEqual({
    ...nothingLive,
    lastRegistration: lastRegistration as string,
  });

  // A revocation.
  const fourth = await world.ready('openai');
  await world.controller.ownerRevokes(claim.installationId);
  const revoked = await fourth.finished;
  expect(revoked.code).toBe(3);
  expect(recordOf(world)).toMatchObject({ state: 'stopped' });
  expect(await liveOf(world)).toEqual(stoppedLive(recordOf(world)['lastRegistration']));

  expect(readFileSync(livePath(world), 'utf8')).not.toMatch(/MARKER|sk-synthetic/);
  expect(world.leaked()).toEqual([]);
});

// AC8.
const unwritten = await scenario(async () => {
  const world = await readyWorld('openai');
  mkdirSync(livePath(world));
  const worker = await world.ready('openai');
  const task = await world.ask('openai', world.claimOf(worker.seen.output));
  expect(await task.result).toEqual(completed);
  await worker.shows(`Receipt ${task.operationId}: succeeded, `);
  expect(await stop(worker)).toMatchObject({ code: 0, errors: unwritable });
  expect(world.receipts()).toMatchObject([{ observationId: task.operationId }]);
  expect(existsSync(join(world.home, 'live.json.tmp'))).toBe(false);
  expect(await liveOf(world)).toEqual(nothingLive);
});

// AC2.
const unheard = await scenario(async () => {
  const world = await readyWorld('openai');
  const link = await relayTo(world.engine.address);
  let ahead = 0;
  const now = () => Date.now() + ahead;
  const worker = runHere(world, { now, brisk: true, engine: link.address });
  await worker.ready();
  const { lastRegistration, writtenAt } = recordOf(world);
  const asked = async () => {
    const result = await invoke(['doctor', '--json', '--home', world.home], { pairing: { now } });
    expect(result.code).toBe(0);
    return reportSchema.parse(JSON.parse(result.output)).live;
  };

  world.state.controller = () => new Response('<html>', { status: 503 });
  await waitUntil(() => recordOf(world)['ready'] === false, { message: 'the Worker to say so' });
  ahead += 31_000;
  await waitUntil(() => Date.parse(recordOf(world)['writtenAt'] as string) >= now() - 10_000, {
    message: 'the record to be written again',
  });
  expect(recordOf(world)['writtenAt']).not.toBe(writtenAt);
  const offline = await asked();
  expect(offline).toMatchObject({ ready: false, lastRegistration });
  expect(offline.state).toBe(recordOf(world)['state'] as 'registered');
  expect(worker.seen.output).toEndWith('Not ready.\n');

  // The controller answers again, on the same registration.
  world.state.controller = undefined;
  await waitUntil(() => recordOf(world)['ready'] === true, { message: 'readiness' });
  expect(recordOf(world)['lastRegistration']).toBe(lastRegistration as string);

  // Only a new registration moves the time.
  link.loseEngine();
  await waitUntil(() => recordOf(world)['lastRegistration'] !== lastRegistration, {
    message: 'the next registration',
  });
  expect(Date.parse(recordOf(world)['lastRegistration'] as string)).toBeGreaterThan(
    Date.parse(lastRegistration as string),
  );
  worker.signal();
  expect(await worker.finished).toMatchObject({ code: 0 });
});

describe('the record of a serving Worker', () => {
  test('is reported while it serves, says stopped after a stop and is disbelieved after a kill', () => {
    rethrow(served);
  });

  test('that cannot be written costs the Worker nothing and is said once', () => {
    rethrow(unwritten);
  });

  test('says it is not ready while the controller is silent, and keeps its registration time', () => {
    rethrow(unheard);
  });
});
