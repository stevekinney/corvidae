/**
 * COR-3286: one home under two builds of the command, each a process of its own, against a real
 * engine, a throwaway controller and a counting fake provider. A second build is the same source
 * with another build identifier, which is what the engine tells builds apart by.
 */
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';

import manifest from '../package.json' with { type: 'json' };
import {
  changeDatabase,
  interruptedOperation,
  writeFrozenHome,
} from './home-fixture.test-support.ts';
import { scopeId } from './pairing-controller.test-support.ts';
import {
  ANSWER,
  answered,
  createWorld,
  readyWorld,
  scenario,
  stop,
  type World,
} from './worker-run.test-support.ts';

const completed = { status: 'completed', dispatched: true, output: { text: ANSWER } };
const ambiguous = { status: 'ambiguous', dispatched: true };

/** Has every command started from here on load `source` first. `undefined` ends that. */
function preload(world: World, name: string, source: string | undefined): void {
  delete world.environment['BUN_OPTIONS'];
  if (source === undefined) return;
  const path = join(world.root, `${name}.ts`);
  writeFileSync(path, source);
  world.environment['BUN_OPTIONS'] = `--preload=${path}`;
}

/** Has every command started from here on be the build `version`. */
function useBuild(world: World, version: string): void {
  const path = JSON.stringify(join(import.meta.dir, '..', 'package.json'));
  preload(
    world,
    `build-${version}`,
    version === manifest.version
      ? undefined
      : `import manifest from ${path} with { type: 'json' };\nmanifest.version = '${version}';\n`,
  );
}

/** Holds the provider's next answer open. `entered` settles when its request arrives. */
function holdNextAnswer(world: World): Promise<void> {
  const entered = Promise.withResolvers<void>();
  world.state.answer = () => {
    entered.resolve();
    // Only the Worker's death ends this one.
    return new Promise<Response>(() => undefined);
  };
  return entered.promise;
}

/** A world whose home is the frozen one, and whose controller holds its pairing. */
async function frozenWorld() {
  const world = await createWorld();
  const pairing = writeFrozenHome(world.home, world.address);
  world.controller.adopt(pairing);
  return { world, pairing };
}

// AC2.
const resumed = await scenario(async () => {
  const { world, pairing } = await frozenWorld();
  const { installationId, generation, binding } = pairing.enrollment;
  expect(await world.command(['status', '--json'])).toMatchObject({ code: 2 });
  const before = await world.pairing();
  expect(before).toMatchObject({ state: 'active', installationId, generation });

  const worker = await world.ready('openai');
  const header = worker.seen.output;
  for (const line of [
    `Installation: ${installationId}`,
    `Owner: ${'principalId' in binding ? binding.principalId : ''}`,
    `Generation: ${generation}`,
    `Connection: ${scopeId}/openai`,
    'Revision: 1',
  ])
    expect(header.split('\n')).toContain(line);

  const claim = world.claimOf(header);
  // The first workflow of this engine has the name of the call the frozen home saw answered.
  await world.engine.ask('other', {}, claim);
  const cut = await world.ask('openai', claim);
  expect(cut.operationId).toBe(interruptedOperation);
  expect(await cut.result).toEqual(ambiguous);
  expect(world.requests).toEqual([]);
  await worker.shows(`Receipt ${cut.operationId}: started, `);

  const next = await world.ask('openai', claim);
  expect(await next.result).toEqual(completed);
  expect(world.requests).toHaveLength(1);
  expect(await stop(worker)).toMatchObject({ code: 0, errors: '' });
  expect(world.receipts().map(({ observationId }) => observationId)).toEqual([
    'async-act:v1:question-1:0:1',
    cut.operationId,
    next.operationId,
  ]);

  const other = await world.ready('chatgpt');
  // The home records revision 2, and the plan's shared policy names the one after it.
  expect(other.seen.output).toContain(`Connection: ${scopeId}/chatgpt\nRevision: 3\n`);
  expect(await stop(other)).toMatchObject({ code: 0, errors: '' });
  expect(await world.pairing()).toEqual(before);
  expect(world.locked()).toBe(false);
});

test('a frozen home resumes as the same installation and never repeats its interrupted call', () => {
  rethrow(resumed);
});

// AC3, and the steps under "Moving between versions" in the README.
const moved = await scenario(async () => {
  const world = await readyWorld('openai');
  const older = manifest.version;
  const later = '99.0.0';
  const builds = () => world.engine.workers().map(({ buildId }) => buildId);
  const pairing = await world.pairing();

  let current = await world.ready('openai');
  const claim = world.claimOf(current.seen.output);
  for (const [from, to] of [
    [older, later],
    [later, older],
  ] as const) {
    expect(builds()).toEqual([from]);
    const before = world.requests.length;
    const sent = holdNextAnswer(world);
    const cut = await world.ask('openai', claim);
    await sent;
    const queued = await world.ask('openai', claim);

    // One home serves one Worker, whichever build asks.
    useBuild(world, to);
    const refused = await world.run('openai').finished;
    expect(refused).toMatchObject({ code: 3, output: '' });
    expect(refused.errors).toContain(`is held by running process ${current.child.pid}.`);

    current.child.kill('SIGKILL');
    await current.finished;
    world.state.answer = answered;
    await waitUntil(() => builds().length === 0, { message: `build ${from} to be gone` });
    current = await world.ready('openai');
    expect(builds()).toEqual([to]);
    expect(world.claimOf(current.seen.output)).toEqual(claim);

    expect(await cut.result).toEqual(ambiguous);
    expect(await queued.result).toEqual(completed);
    // One for the interrupted call and one for the queued task.
    expect(world.requests).toHaveLength(before + 2);
  }

  // Stopped cleanly, as the README says to.
  for (const to of [later, older]) {
    expect(await stop(current)).toMatchObject({ code: 0, errors: '' });
    await waitUntil(() => builds().length === 0, { message: 'the stopped build to be gone' });
    useBuild(world, to);
    current = await world.ready('openai');
    expect(builds()).toEqual([to]);
    const before = world.requests.length;
    const task = await world.ask('openai', claim);
    expect(await task.result).toEqual(completed);
    expect(world.requests).toHaveLength(before + 1);
  }
  expect(await stop(current)).toMatchObject({ code: 0, errors: '' });
  expect(await world.pairing()).toEqual(pairing);
  expect(world.leaked()).toEqual([]);
});

test('an upgrade and the return from it repeat no call, and serve what was queued', () => {
  rethrow(moved);
});

const databaseOf = (home: string) => join(home, 'enrollment.sqlite');

/**
 * Everything the database holds. Read from a copy, so what the write-ahead log still holds stays
 * there for the program's own next open to move into the main file.
 */
function contents(home: string) {
  const copy = mkdtempSync(join(home, '..', 'database-'));
  for (const suffix of ['', '-wal'])
    if (existsSync(databaseOf(home) + suffix))
      copyFileSync(databaseOf(home) + suffix, databaseOf(copy) + suffix);
  const database = new Database(databaseOf(copy), { readwrite: true, create: false });
  try {
    return {
      columns: database
        .query<{ name: string }, []>('PRAGMA table_info(kv)')
        .all()
        .map(({ name }) => name),
      schema: database.query('SELECT type, name, sql FROM sqlite_master ORDER BY name').all(),
      rows: database
        .query<Record<string, unknown>, []>('SELECT *, hex(value) AS value FROM kv ORDER BY key')
        .all(),
    };
  } finally {
    database.close();
  }
}

// AC7.
const migrated = await scenario(async () => {
  const { world } = await frozenWorld();
  changeDatabase(world.home, (database) => database.run('ALTER TABLE kv DROP COLUMN updated_at'));
  const old = contents(world.home);
  expect(old.columns).toEqual(['key', 'value']);
  expect(old.rows.length).toBeGreaterThan(1);

  // Both processes have the database open, and neither has looked for the column, until `go`.
  const go = join(world.root, 'go');
  preload(
    world,
    'hold',
    `import { Database } from 'bun:sqlite';
import { existsSync, writeFileSync } from 'node:fs';
const { exec } = Database.prototype;
Database.prototype.exec = function (sql, ...rest) {
  if (sql.startsWith('CREATE TABLE')) {
    writeFileSync(${JSON.stringify(join(world.root, 'holding-'))} + process.pid, '');
    while (!existsSync(${JSON.stringify(go)})) Bun.sleepSync(1);
  }
  return exec.call(this, sql, ...rest);
};
`,
  );
  const both = [world.pairing(), world.pairing()];
  await waitUntil(
    () => readdirSync(world.root).filter((name) => name.startsWith('holding-')).length === 2,
    { message: 'both processes to have the database open' },
  );
  expect(existsSync(go)).toBe(false);
  writeFileSync(go, '');
  const [first, second] = await Promise.all(both);
  expect(first).toMatchObject({ state: 'active' });
  expect(second).toEqual(first);

  const added = contents(world.home);
  expect(added.columns).toEqual(['key', 'value', 'updated_at']);
  expect(added.rows).toEqual(old.rows.map((row) => ({ ...row, updated_at: null })));

  // When both processes end together, the new column can still be in the write-ahead log, and this
  // open moves it into the main file. So what the database holds is compared, and not its files.
  preload(world, 'hold', undefined);
  expect(await world.pairing()).toEqual(first!);
  expect(contents(world.home)).toEqual(added);
});

test('two processes that open an old database add its missing column once and keep every row', () => {
  rethrow(migrated);
});
