// Writes the upgrade fixture store with the PUBLISHED Weft release installed beside this file.
//
// `generate.ts` copies this file and `story.json` into a scratch directory that has
// `@lostgradient/weft` installed from npm at the pinned version, then runs it there. It must stay
// plain JavaScript that imports only the published package: it never reads this repository's
// source, which is the point of the fixture (the store comes from the previous release, not from
// the code under test).
//
// Usage: bun write-store.mjs <database path>

import { Engine, activity, workflow } from '@lostgradient/weft';
import { BunSQLiteStorage } from '@lostgradient/weft/storage/bun-sqlite';

// The story: the engine clock at the start and each run's id and offset from it. The test reads
// the same file, so the two cannot disagree about which run is which.
const story = JSON.parse(await Bun.file(new URL('./story.json', import.meta.url)).text());
const START = story.startedAt;
const RUNS = story.runs;

const [databasePath] = process.argv.slice(2);
if (databasePath === undefined) throw new Error('Usage: bun write-store.mjs <database path>');

const clock = { now: START };
const storage = new BunSQLiteStorage(databasePath);

const reserveStock = activity({ name: 'reserve-stock', execute: async () => 'reserved' });

const order = workflow({ name: 'order', version: '1' })
  .activities({ 'reserve-stock': reserveStock })
  .execute(async function* (ctx, input) {
    const reservation = yield* ctx.run(reserveStock);
    return { input, reservation };
  });
const failingOrder = workflow({ name: 'failing-order', version: '1' })
  .activities({ 'reserve-stock': reserveStock })
  .execute(async function* (ctx) {
    yield* ctx.run(reserveStock);
    const failure = new Error('payment-declined');
    // Fixed so the store does not hold the path of the machine that wrote it.
    failure.stack = `${failure.name}: ${failure.message}`;
    throw failure;
  });
const timedOrder = workflow({ name: 'timed-order', version: '1' }).execute(async function* (ctx) {
  yield* ctx.sleep(RUNS.parkedOnTimer.sleepMilliseconds);
  return 'timer-fired';
});
const signalledOrder = workflow({ name: 'signalled-order', version: '1' }).execute(
  async function* (ctx) {
    const payload = yield* ctx.waitForSignal('approve');
    return { approved: payload };
  },
);

// `Engine.create` is what stamps `weft:schema-version`, so the fixture must be opened through it.
const engine = await Engine.create({
  storage,
  getNow: () => clock.now,
  backgroundTasks: 'manual',
  checkpointHistory: 5,
  recover: false,
  startScheduler: false,
  activities: { 'reserve-stock': reserveStock },
  workflows: {
    order,
    'failing-order': failingOrder,
    'timed-order': timedOrder,
    'signalled-order': signalledOrder,
  },
});

/** Poll until `probe` holds. The writer only ever reads storage; it advances no clock here. */
async function waitFor(description, probe) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (await probe()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function runToEnd(type, { id, offsetMilliseconds }, input) {
  clock.now = START + offsetMilliseconds;
  const handle = await engine.start(type, input, { id });
  await handle.result().catch(() => undefined);
}

async function runToPark(type, { id, offsetMilliseconds }) {
  clock.now = START + offsetMilliseconds;
  await engine.start(type, null, { id });
  await waitFor(`${id} to checkpoint`, async () => {
    const checkpoints = await engine.listCheckpoints(id);
    return checkpoints.length > 0;
  });
}

await runToEnd('order', RUNS.expiredCompleted, { order: 1 });
await runToEnd('order', RUNS.retainedCompleted, { order: 2 });
await runToEnd('failing-order', RUNS.failed, { order: 3 });
await runToPark('timed-order', RUNS.parkedOnTimer);
await runToPark('signalled-order', RUNS.parkedOnSignal);

// What the writing release itself reads back for every run, recorded beside the store. The
// upgrade test asserts the current code reads the same values from a copy of the store.
const recorded = {};
for (const { id } of Object.values(RUNS)) {
  recorded[id] = {
    state: await engine.get(id),
    timeline: await engine.getTimeline(id),
    events: await engine.getEvents(id),
  };
}
await Bun.write(`${databasePath}.recorded.json`, `${JSON.stringify(recorded, null, 2)}\n`);

engine[Symbol.dispose]();
storage[Symbol.dispose]();
