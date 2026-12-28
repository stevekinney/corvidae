/**
 * COR-3663: a home restored from an older copy is refused before it repeats a paid call, and a
 * healthy one never is. Each command is a process of its own, against a real engine, a throwaway
 * controller that judges by the shared rule, and a counting fake provider. No test reaches a real
 * account or the network.
 */
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { rethrow } from '@lostgradient/testing/module-scope-scenario';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { WORKER_POSITION_STORAGE_KEY } from '@lostgradient/worker-host';
import { expect, test } from 'bun:test';

import { controllerPaths } from './controller-client.ts';
import { changeDatabase, putRow, rewriteJson } from './home-fixture.test-support.ts';
import { expectUntouched, picture, reportSchema } from './worker-doctor.test-support.ts';
import {
  ANSWER,
  answered,
  createEngine,
  createWorld,
  modelOf,
  prepared,
  PROMPT,
  readyWorld,
  runHere,
  scenario,
  stop,
  type World,
} from './worker-run.test-support.ts';
import { invoke } from './worker.test-support.ts';

const OLD_COPY =
  "This home is an older copy: the same Worker has run since it was made, and starting it could pay for a call twice. In Interborough, remove this Worker's access. Then run `unpair`, and `pair` with a new code.";
const DAMAGED =
  "This home's record of its position is damaged. In Interborough, remove this Worker's access. Then run `unpair`, and `pair` with a new code.";
const TOO_OLD =
  'Interborough is too old to check this Worker. Update Interborough; this Worker will keep trying.\n';
const REVOKED =
  'The Worker stopped. The controller revoked this installation. Run unpair, then pair again.';

const completed = { status: 'completed', dispatched: true, output: { text: ANSWER } };
const ambiguous = { status: 'ambiguous', dispatched: true };
const disconnected = { status: 'disconnected', dispatched: false };
const denied = { status: 'denied', dispatched: false };

/** A copy of the home as it is now, and how to put it back in place of what is there. */
function copyOf(world: World, name: string) {
  const copy = join(world.root, `copy-${name}`);
  cpSync(world.home, copy, { recursive: true, preserveTimestamps: true });
  return {
    restore(): void {
      rmSync(world.home, { recursive: true, force: true });
      cpSync(copy, world.home, { recursive: true, preserveTimestamps: true });
    },
    /**
     * The copy as it would be on another computer: its home is where it is, and the process that
     * held the original isn't running there.
     */
    elsewhere(): string {
      rmSync(join(copy, 'instance.lock'), { force: true });
      rewriteJson(join(copy, 'installation.json'), (value) => ({ ...value, home: copy }));
      return copy;
    },
  };
}

const isPosition = (request: Request) => new URL(request.url).pathname === controllerPaths.position;

/** Answers each position with `respond`, and everything else as the controller does. */
function onPosition(world: World, respond: (request: Request) => Response | Promise<Response>) {
  world.state.controller = (request) =>
    isPosition(request) ? respond(request) : world.controller.handle(request);
}

/** Positions presented so far, as the controller was asked. */
const presented = (world: World) =>
  world.controller.requests
    .filter(({ path }) => path === controllerPaths.position)
    .map(({ body }) => JSON.parse(body) as { count: number; marker: string; mode: string });

const gone = (world: World) =>
  waitUntil(() => world.engine.workers().length === 0, { message: 'the Worker to be gone' });

/** One more task completes with one more request. */
async function completesNext(world: World, claim: unknown): Promise<void> {
  const before = world.requests.length;
  const next = await world.ask('openai', claim);
  expect(await next.result).toEqual(completed);
  expect(world.requests).toHaveLength(before + 1);
}

/** Holds the next provider request open for good. Only the Worker's death ends it. */
function holdProvider(world: World): Promise<void> {
  const entered = Promise.withResolvers<void>();
  world.state.answer = () => {
    entered.resolve();
    return new Promise<Response>(() => undefined);
  };
  return entered.promise;
}

/** The refusal as the command prints every one. */
const refusal = (says: string) => ({ code: 3, errors: `corvidae-worker: ${says}\n` });

/** `run` is refused for good: exit 3 with exactly `says`, never having been ready. */
async function expectRefused(world: World, says: string): Promise<void> {
  const ended = await world.run('openai').finished;
  expect(ended).toMatchObject(refusal(says));
  expect(ended.output).not.toMatch(/^Ready\.$/m);
}

const setPosition = (world: World, text: string) =>
  changeDatabase(world.home, (database) => putRow(database, WORKER_POSITION_STORAGE_KEY, text));

// AC6: a crash on each side of the controller's write.
const crashed = await scenario(async () => {
  const world = await readyWorld('openai');
  let claim: unknown;
  for (const taken of [false, true]) {
    const worker = await world.ready('openai');
    claim ??= world.claimOf(worker.seen.output);
    const before = world.requests.length;
    const entered = Promise.withResolvers<void>();
    onPosition(world, async (request) => {
      if (taken) await world.controller.handle(request);
      entered.resolve();
      return new Promise<Response>(() => undefined);
    });
    const cut = await world.ask('openai', claim);
    await entered.promise;
    worker.child.kill('SIGKILL');
    await worker.finished;
    world.state.controller = undefined;
    await gone(world);

    const next = await world.ready('openai');
    expect(await cut.result).toEqual(ambiguous);
    expect(world.requests).toHaveLength(before);
    await completesNext(world, claim);
    expect(await stop(next)).toMatchObject({ code: 0, errors: '' });
    await gone(world);
  }
});

test('a crash before or after Interborough takes the position never locks the home out', () => {
  rethrow(crashed);
});

// AC6: a lost answer, and Interborough unreachable or answering 503.
const unanswered = await scenario(async () => {
  const world = await readyWorld('openai');
  let failures = 0;
  const failing = () => {
    failures += 1;
    return new Response(null, { status: 503 });
  };
  onPosition(world, failing);
  const worker = world.run('openai');
  await waitUntil(() => failures >= 2, { message: 'the start to ask again' });
  expect(worker.seen.output).toMatch(/\nNot ready\.\n$/);
  expect(world.engine.workers()).toEqual([]);
  world.state.controller = undefined;
  await worker.shows('\nReady.\n');
  const claim = world.claimOf(worker.seen.output);

  for (const taken of [false, true]) {
    onPosition(world, async (request) => {
      if (taken) await world.controller.handle(request);
      return failing();
    });
    const lost = await world.ask('openai', claim);
    expect(await lost.result).toEqual(disconnected);
    expect(world.requests).toHaveLength(taken ? 1 : 0);
    expect(world.receipts()).toHaveLength(taken ? 1 : 0);

    // The next call presents that same position before its own.
    world.state.controller = undefined;
    const asked = presented(world).length;
    await completesNext(world, claim);
    const [first, second] = presented(world).slice(asked);
    expect(second!.count).toBe(first!.count + 1);
  }

  // So does the next start.
  onPosition(world, failing);
  const lost = await world.ask('openai', claim);
  expect(await lost.result).toEqual(disconnected);
  expect(await stop(worker)).toMatchObject({ code: 0, errors: '' });
  await gone(world);
  world.state.controller = undefined;
  const again = await world.ready('openai');
  await completesNext(world, claim);
  expect(await stop(again)).toMatchObject({ code: 0, errors: '' });
});

test('a call without an answer is not sent, and the next one or the next start goes on', () => {
  rethrow(unanswered);
});

// AC6: a home and its copy both running, and the original after its copy has made a call.
const both = await scenario(async () => {
  const world = await readyWorld('openai');
  const original = await world.ready('openai');
  const claim = world.claimOf(original.seen.output);
  await completesNext(world, claim);
  const elsewhere = copyOf(world, 'running').elsewhere();
  const engine = await createEngine();
  // The first names of a new engine are calls the home already knows, which are never sent again.
  for (let taken = 0; taken < 2; taken += 1) await engine.ask('other', {}, {});
  const copy = world.run('openai', { home: elsewhere, engine: engine.address });
  // They hold one position, so neither is behind the other yet.
  await copy.shows('\nReady.\n');

  const input = { model: modelOf.openai, tools: [], input: { prompt: PROMPT } };
  const first = await engine.ask('model', input, claim);
  expect(await first.result).toEqual(completed);
  expect(world.requests).toHaveLength(2);

  expect(original.child.exitCode).toBeNull();
  expect(original.seen.output).not.toMatch(/\nReady\.\n[^]*Not ready\./);
  const refused = await world.ask('openai', claim);
  expect(await refused.result).toEqual(denied);
  expect(await original.finished).toMatchObject(refusal(OLD_COPY));
  await expectRefused(world, OLD_COPY);
  expect(world.requests).toHaveLength(2);
  expect(world.receipts()).toHaveLength(1);

  // The one that moved first goes on.
  const second = await engine.ask('model', input, claim);
  expect(await second.result).toEqual(completed);
  expect(world.requests).toHaveLength(3);
  expect(await stop(copy)).toMatchObject({ code: 0, errors: '' });
});

test('of a home and its copy, whichever moves first goes on and the other is refused', () => {
  rethrow(both);
});

// AC6: Interborough restored from a backup, and a pairing from before positions were kept.
const behind = await scenario(async () => {
  const world = await readyWorld('openai');
  // Neither side of this pairing has a position, as neither side of an older one does.
  expect(world.controller.positions.size).toBe(0);
  const worker = await world.ready('openai');
  const claim = world.claimOf(worker.seen.output);
  expect(world.controller.positions.size).toBe(1);
  await completesNext(world, claim);

  const backup = structuredClone([...world.controller.positions]);
  const restoreController = (entries: typeof backup) => {
    world.controller.positions.clear();
    for (const [key, value] of entries) world.controller.positions.set(key, value);
  };
  await completesNext(world, claim);
  const newest = structuredClone([...world.controller.positions]);
  // Restored while the Worker runs: its next call is accepted, and the controller catches up.
  restoreController(backup);
  await completesNext(world, claim);
  const [caughtUp] = world.controller.positions.values();
  expect(caughtUp!.count).toBe(newest[0]![1].count + 1);
  expect(await stop(worker)).toMatchObject({ code: 0, errors: '' });
  await gone(world);

  // Restored while it is stopped, and from a backup older than any position.
  for (const entries of [backup, []]) {
    restoreController(entries);
    const again = await world.ready('openai');
    await completesNext(world, claim);
    expect(await stop(again)).toMatchObject({ code: 0, errors: '' });
    await gone(world);
  }
});

test('an Interborough restored alone, or one that never heard a position, accepts the home', () => {
  rethrow(behind);
});

// AC6: a clock moved both ways on either side, within the hour the pairing itself allows.
const clocks = await scenario(async () => {
  let controllerAhead = 0;
  let homeAhead = 0;
  const world = await prepared(
    await createWorld({ clock: () => Date.now() + controllerAhead }),
    'openai',
  );
  const minutes = 60_000;
  let claim: unknown;
  for (const [controllerTime, homeTime] of [
    [0, 0],
    [40 * minutes, 0],
    [-40 * minutes, 0],
    [0, 40 * minutes],
    [0, -24 * 60 * minutes],
  ] as const) {
    controllerAhead = controllerTime;
    homeAhead = homeTime;
    const worker = runHere(world, { now: () => Date.now() + homeAhead });
    await worker.ready();
    claim ??= world.claimOf(worker.seen.output);
    await completesNext(world, claim);
    worker.signal();
    expect(await worker.finished).toMatchObject({ code: 0, errors: '' });
    await gone(world);
  }
  expect(presented(world).at(-1)).toMatchObject({ count: 6 });
});

test('a clock moved either way on either side refuses nothing', () => {
  rethrow(clocks);
});

// AC6: a damaged position row.
const damaged = await scenario(async () => {
  const world = await readyWorld('openai');
  const worker = await world.ready('openai');
  expect(await stop(worker)).toMatchObject({ code: 0 });
  setPosition(world, '{"version":1,"count":0}');
  await expectRefused(world, DAMAGED);
  expect(world.requests).toEqual([]);
});

test('a damaged position ends run with exit 3 and the way back', () => {
  rethrow(damaged);
});

/** Pairs the restored home again as its refusal says, in that order. */
async function pairAgain(world: World): Promise<void> {
  const { installationId } = await world.pairing();
  await world.controller.ownerRevokes(installationId!);
  const removed = await world.command(['unpair']);
  expect(removed).toMatchObject({ code: 0 });
  expect(removed.output).toContain('The controller confirmed the revocation.');
  await world.pair();
}

// AC7, AC8, and `doctor` on an old copy (AC10).
const restored = await scenario(async () => {
  const world = await readyWorld('openai');
  const before = copyOf(world, 'before-the-run');
  const worker = await world.ready('openai');
  const claim = world.claimOf(worker.seen.output);
  const during = copyOf(world, 'during-the-run');
  const sent = holdProvider(world);
  const cut = await world.ask('openai', claim);
  await sent;
  worker.child.kill('SIGKILL');
  await worker.finished;
  world.state.answer = answered;
  await gone(world);
  const original = copyOf(world, 'original');

  for (const copy of [before, during]) {
    copy.restore();
    await expectRefused(world, OLD_COPY);
    expect(world.requests).toHaveLength(1);
  }

  const picked = picture(world.home);
  const stands = structuredClone([...world.controller.positions]);
  const asked = await world.command(['doctor', '--json', '--check-controller']);
  const report = reportSchema.parse(JSON.parse(asked.output));
  expect(asked.code).toBe(3);
  expect(report).toMatchObject({ version: 1, controller: 'old_copy' });
  expect(report.findings).toEqual(['controller_old_copy']);
  expect(presented(world).at(-1)).toMatchObject({ mode: 'compare' });
  const read = await world.command(['doctor', '--check-controller']);
  expect(read.output).toContain(`  controller_old_copy: ${OLD_COPY}\n`);
  expectUntouched(picked, picture(world.home));
  expect([...world.controller.positions]).toEqual(stands);

  await pairAgain(world);
  const next = await world.ready('openai');
  expect(await rejectionOf(cut.result)).toMatchObject({ message: 'generation_changed' });
  expect(world.requests).toHaveLength(1);
  const renewed = world.claimOf(next.seen.output);
  expect(renewed.expectedGeneration).toBe(claim.expectedGeneration + 1);
  await completesNext(world, renewed);
  expect(await stop(next)).toMatchObject({ code: 0, errors: '' });
  await gone(world);

  // The original's key is no longer known, so it stays up, unready, and calls nothing.
  original.restore();
  const observed = () =>
    world.controller.requests.filter(({ path }) => path === controllerPaths.observe).length;
  const start = observed();
  const older = world.run('openai');
  await older.shows('Not ready.\n');
  await waitUntil(() => observed() >= start + 2, { message: 'the original to ask again' });
  expect(await stop(older)).toMatchObject({ code: 0, errors: '' });
  expect(older.seen.output).not.toMatch(/^Ready\.$/m);
  expect(world.requests).toHaveLength(2);
  const checked = await world.command(['doctor', '--json', '--check-controller']);
  expect(reportSchema.parse(JSON.parse(checked.output)).findings).toEqual([
    'controller_not_recognized',
  ]);
});

test('a copy restored after a call was cut off never repeats it, and pairing again works', () => {
  rethrow(restored);
});

// AC9.
const revoked = await scenario(async () => {
  const world = await readyWorld('openai');
  const worker = await world.ready('openai');
  const claim = world.claimOf(worker.seen.output);
  expect(await stop(worker)).toMatchObject({ code: 0 });
  await gone(world);
  const copy = copyOf(world, 'before-the-revocation');
  const { installationId } = await world.pairing();
  await world.controller.ownerRevokes(installationId!);
  expect(await world.command(['unpair'])).toMatchObject({ code: 0 });
  copy.restore();
  expect(await world.pairing()).toMatchObject({ state: 'active' });
  const waiting = await world.ask('openai', claim);
  await expectRefused(world, REVOKED);
  expect(await world.engine.state(waiting.operationId)).toBe('queued');
  expect(world.requests).toEqual([]);
});

test('a copy from before a revocation does not bring the pairing back', () => {
  rethrow(revoked);
});

/** `doctor` in this process over `world`, with the position's answers in the test's hands. */
async function doctor(world: World, ...rest: string[]) {
  const before = picture(world.home);
  const result = await invoke(['doctor', '--json', ...rest, '--home', world.home], {
    transport: (request) => fetch(request),
  });
  const report = reportSchema.parse(JSON.parse(result.output));
  return { report, code: result.code, before };
}

// AC10.
const examined = await scenario(async () => {
  const world = await readyWorld('openai');
  const check = '--check-controller';

  // A home with no position is not asked about one, and gets none.
  const without = await doctor(world, check);
  expect(without).toMatchObject({ code: 0, report: { controller: 'current', findings: [] } });
  expect(presented(world)).toEqual([]);
  expectUntouched(without.before, picture(world.home));

  const worker = await world.ready('openai');
  await completesNext(world, world.claimOf(worker.seen.output));
  // The Worker is running, and stays so.
  expect(await doctor(world, check)).toMatchObject({
    code: 0,
    report: { controller: 'current', findings: [] },
  });
  expect(await stop(worker)).toMatchObject({ code: 0, errors: '' });

  // A running Worker moves the position between each question and its answer.
  const [installationId] = world.controller.positions.keys();
  for (const [moves, controller, findings] of [
    [1, 'current', []],
    [2, 'current', []],
    [3, 'inconclusive', ['controller_inconclusive']],
  ] as const) {
    let asked = 0;
    onPosition(world, (request) => {
      asked += 1;
      if (asked <= moves) {
        const held = world.controller.positions.get(installationId!)!;
        const moved = { ...held, count: held.count + 1, marker: crypto.randomUUID() };
        const { count, marker } = moved;
        setPosition(world, JSON.stringify({ version: 1, count, marker }));
        world.controller.positions.set(installationId!, moved);
      }
      return world.controller.handle(request);
    });
    const { report } = await doctor(world, check);
    expect(report).toMatchObject({ controller, findings });
    expect(asked).toBe(Math.min(moves + 1, 3));
  }

  for (const [status, controller] of [
    [404, 'inconclusive'],
    [503, 'unreachable'],
  ] as const) {
    onPosition(world, () => new Response(null, { status }));
    const { report, before } = await doctor(world, check);
    expect(report).toMatchObject({ controller, findings: [`controller_${controller}`] });
    expectUntouched(before, picture(world.home));
  }
  world.state.controller = undefined;

  for (const [text, finding] of [
    ['{"version":2}', 'pairing_newer'],
    ['{', 'position_unreadable'],
  ] as const) {
    setPosition(world, text);
    const asked = world.controller.requests.length;
    const local = await doctor(world);
    expect(local.report).toMatchObject({ controller: 'not_requested', findings: [finding] });
    const checked = await doctor(world, check);
    expect(checked.report).toMatchObject({ controller: 'not_checked', findings: [finding] });
    expect(checked.report.pairing.state).toBe('active');
    expect(world.controller.requests).toHaveLength(asked);
    expectUntouched(checked.before, picture(world.home));
  }
  const said = await world.command(['doctor']);
  expect(said.output).toContain(`  position_unreadable: ${DAMAGED}\n`);
});

test('doctor reports each position and changes nothing', () => {
  rethrow(examined);
});

// AC10: an Interborough from before the path.
const tooOld = await scenario(async () => {
  const world = await readyWorld('openai');
  let asked = 0;
  onPosition(world, () => {
    asked += 1;
    return new Response(null, { status: 404 });
  });
  const worker = world.run('openai');
  await worker.shows(TOO_OLD, 'errors');
  await worker.shows('Not ready.\n');
  await waitUntil(() => asked >= 3, { message: 'the Worker to keep trying' });
  expect(worker.child.exitCode).toBeNull();
  expect(worker.seen.output).toMatch(/\nNot ready\.\n$/);

  // Updated, it serves without another start.
  world.state.controller = undefined;
  await worker.shows('\nReady.\n');
  await completesNext(world, world.claimOf(worker.seen.output));
  expect(await stop(worker)).toMatchObject({ code: 0, errors: TOO_OLD });
});

test('an Interborough without the path leaves run up and unready, and is named once', () => {
  rethrow(tooOld);
});

// AC10: two 404s with another answer between them are not two in a row.
const interrupted = await scenario(async () => {
  const world = await readyWorld('openai');
  const statuses = [404, 503, 404];
  const answers: number[] = [];
  onPosition(world, async (request) => {
    const status = statuses[answers.length];
    const answer =
      status === undefined
        ? await world.controller.handle(request)
        : new Response(null, { status });
    answers.push(answer.status);
    return answer;
  });
  const worker = await world.ready('openai');
  expect(answers).toEqual([...statuses, 200]);
  await completesNext(world, world.claimOf(worker.seen.output));
  expect(await stop(worker)).toMatchObject({ code: 0, errors: '' });
});

test('a start that gets 404, then 503, then 404 does not call Interborough too old', () => {
  rethrow(interrupted);
});

/** How often the controller was asked whether the pairing still stands. */
const observations = (world: World): number =>
  world.controller.requests.filter(({ path }) => path === controllerPaths.observe).length;

// AC10: an Interborough that was updated back under a running Worker.
const downgraded = await scenario(async () => {
  const world = await readyWorld('openai');
  const worker = runHere(world, { brisk: true });
  await worker.ready();
  const claim = world.claimOf(worker.seen.output);
  onPosition(world, () => new Response(null, { status: 404 }));
  for (let calls = 0; calls < 2; calls += 1) {
    const unsent = await world.ask('openai', claim);
    expect(await unsent.result).toEqual(disconnected);
    const heard = observations(world);
    await waitUntil(() => observations(world) >= heard + 2, { message: 'a heartbeat to end' });
  }
  expect(world.requests).toEqual([]);
  world.state.controller = undefined;
  await completesNext(world, claim);
  worker.signal();
  expect(await worker.finished).toMatchObject({ code: 0, errors: TOO_OLD });
});

test('an Interborough that loses the path under a running Worker is named once', () => {
  rethrow(downgraded);
});

// A pairing that has just ended answers 404 as well, and says nothing of Interborough's age.
const endedBetween = await scenario(async () => {
  for (const running of [false, true]) {
    const world = await readyWorld('openai');
    const { installationId } = await world.pairing();
    const worker = running ? await world.ready('openai') : undefined;
    onPosition(world, async (request) => {
      await world.controller.ownerRevokes(installationId!);
      const answer = await world.controller.handle(request);
      expect(answer.status).toBe(404);
      return answer;
    });
    if (worker === undefined) await expectRefused(world, REVOKED);
    else {
      const unsent = await world.ask('openai', world.claimOf(worker.seen.output));
      expect(await unsent.result).toEqual(disconnected);
      expect(await worker.finished).toMatchObject(refusal(REVOKED));
    }
    expect(world.requests).toEqual([]);
  }
});

test('access removed between the two checks is told as a revocation, at start and in a call', () => {
  rethrow(endedBetween);
});
