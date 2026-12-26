/**
 * COR-3276: `doctor` as the shipped executable, against a loopback controller: what a run leaves on
 * disk and prints, what a signal does to it mid-check, and reading a record a killed `pair` left.
 */
import { describe, expect, test } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { decodeEnrollmentRecord, ENROLLMENT_STORAGE_KEY } from '@lostgradient/worker-host';

import { createPairingController, ownerId, scopeId } from './pairing-controller.test-support.ts';
import {
  expectUntouched,
  picture,
  reportSchema,
  type Report,
} from './worker-doctor.test-support.ts';
import { freshDirectory, removeFreshDirectories } from './worker.test-support.ts';

const main = join(import.meta.dir, 'main.ts');
const apiKey = 'sk-CANARY-api-key-0000000000';
const controllerText = 'CANARY-controller-text';
const servers: { stop: (force?: boolean) => unknown }[] = [];

function cleanUp(): void {
  for (const server of servers.splice(0)) server.stop(true);
  removeFreshDirectories();
}

/** One controller and one installation, with everything `doctor` printed kept for the scan. */
function createWorld() {
  const controller = createPairingController();
  const state = { silent: undefined as (() => void) | undefined };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      // A server that takes the request and never answers it.
      if (state.silent !== undefined && request.url.endsWith('/observe')) {
        state.silent();
        return new Promise<never>(() => undefined);
      }
      const response = await controller.handle(request);
      response.headers.set('x-note', controllerText);
      return response;
    },
  });
  servers.push(server);
  const origin = server.url.origin;
  controller.identity.origin = origin;

  const root = freshDirectory('doctor-process');
  const work = freshDirectory('doctor-work');
  const home = join(root, 'CANARY-home-segment');
  const outputs: string[] = [];
  const environment = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: freshDirectory('CANARY-user'),
    TMPDIR: work,
  };

  function start(argumentList: readonly string[], input?: string) {
    const child = spawnWithHangGuard([main, ...argumentList], {
      cwd: work,
      env: environment,
      stdin: input === undefined ? 'ignore' : new Blob([input]),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const finished = Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).then(([code, output, errors]) => ({ code, output, errors }));
    return { child, finished };
  }

  const run = (argumentList: readonly string[], input?: string) =>
    start([...argumentList, '--home', home], input).finished;

  /** Both formats of one `doctor` run, holding the disk and both streams to what every run is. */
  async function doctor(...flags: string[]) {
    const before = [picture(root), picture(environment.HOME)] as const;
    const json = await run(['doctor', ...flags, '--json']);
    const text = await run(['doctor', ...flags]);
    expectUntouched(before[0], picture(root));
    expect(picture(environment.HOME)).toEqual(before[1]);
    for (const { output, errors } of [json, text]) {
      expect(errors).toBe('');
      outputs.push(output);
    }
    expect(text.code).toBe(json.code);
    const report: Report = reportSchema.parse(JSON.parse(json.output));
    return { report, code: json.code };
  }

  const pairArguments = ['pair', '--origin', origin, '--scope', scopeId, '--code-stdin', '--yes'];

  return { controller, state, origin, root, home, outputs, start, run, doctor, pairArguments };
}

type World = ReturnType<typeof createWorld>;

async function pairedAndConnected(world: World): Promise<void> {
  const steps = [
    await world.run(['init']),
    await world.run(world.pairArguments, `${world.controller.issue('pair')}\n`),
    await world.run(['connect', '--provider', 'openai', '--key-stdin'], `${apiKey}\n`),
  ];
  expect(steps.map(({ code }) => code)).toEqual([0, 0, 0]);
}

/** A copy of the record, so that reading it moves nothing in the home's own write-ahead log. */
async function recordOf(world: World): Promise<Uint8Array> {
  const copy = freshDirectory('doctor-copy');
  for (const name of readdirSync(world.home))
    if (name.startsWith('enrollment.sqlite'))
      copyFileSync(join(world.home, name), join(copy, name));
  using storage = new BunSQLiteStorage(join(copy, 'enrollment.sqlite'));
  return (await storage.get(ENROLLMENT_STORAGE_KEY))!;
}

/** What no output may hold: what was planted, and what this installation was given. */
async function leaked(world: World): Promise<string[]> {
  const decoded = decodeEnrollmentRecord(await recordOf(world));
  if (!decoded.ok) throw new Error(decoded.code);
  const binding = decoded.record.binding;
  const secrets = join(world.home, 'secrets');
  const planted = [
    'CANARY',
    apiKey,
    ownerId,
    scopeId,
    world.origin,
    ...('keyId' in binding ? [binding.keyId, binding.secretReference.split('/')[1]!] : []),
    ...readdirSync(secrets).map((name) => readFileSync(join(secrets, name), 'utf8')),
  ];
  return planted.filter((value) => world.outputs.some((output) => output.includes(value)));
}

// The scenarios start processes, so they run at module scope, where no per-test timeout applies.
const diagnoses = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await pairedAndConnected(world);

    const offline = await world.doctor();
    expect(offline.code).toBe(0);
    expect(offline.report).toMatchObject({
      guard: 'free',
      pairing: { state: 'active', credential: 'present' },
      connections: { state: 'read', entries: [{ provider: 'openai', record: 'present' }] },
      controller: 'not_requested',
      findings: [],
    });
    const asked = world.controller.requests.length;
    await world.doctor();
    expect(world.controller.requests).toHaveLength(asked);

    // A secret nothing may read is judged by its existence, so it was not opened.
    const secrets = join(world.home, 'secrets');
    for (const name of readdirSync(secrets)) chmodSync(join(secrets, name), 0o000);
    const sealed = await world.doctor();
    expect(sealed.report.pairing.credential).toBe('present');
    expect(sealed.code).toBe(0);
    for (const name of readdirSync(secrets)) chmodSync(join(secrets, name), 0o600);

    const current = await world.doctor('--check-controller');
    expect(current.report.controller).toBe('current');
    expect(current.code).toBe(0);
    expect(world.controller.requests).toHaveLength(asked + 2);

    await world.controller.ownerRevokes(current.report.pairing.installationId);
    const revoked = await world.doctor('--check-controller');
    expect(revoked.report.controller).toBe('revoked');
    expect(revoked.report.findings).toEqual(['controller_revoked']);
    expect(revoked.code).toBe(3);

    expect(await leaked(world)).toEqual([]);

    // Files whose damage quotes them in the reader's own error.
    writeFileSync(join(world.home, 'installation.json'), 'CANARY {');
    writeFileSync(join(world.home, 'instance.lock'), 'CANARY {', { mode: 0o600 });
    const damaged = await world.doctor('--check-controller');
    expect(damaged.report.findings).toEqual([
      'installation_unreadable',
      'lock_unreadable',
      'controller_revoked',
    ]);
    expect(await leaked(world)).toEqual([]);
  } finally {
    cleanUp();
  }
});

/** A signal while the controller never answers ends the check by that signal. */
const signalled = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await pairedAndConnected(world);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const before = picture(world.root);
      const reached = Promise.withResolvers<void>();
      world.state.silent = reached.resolve;
      const check = world.start(['doctor', '--check-controller', '--home', world.home]);
      await reached.promise;
      check.child.kill(signal);
      const { output, errors } = await check.finished;
      expect(check.child.signalCode).toBe(signal);
      expect([output, errors]).toEqual(['', '']);
      expectUntouched(before, picture(world.root));
    }
  } finally {
    cleanUp();
  }
});

/** `pair` killed while the controller holds its claim leaves the record in the write-ahead log. */
const killed = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await world.run(['init']);
    const held = world.controller.hold('claim');
    const pairing = world.start(
      [...world.pairArguments, '--home', world.home],
      `${world.controller.issue('pair')}\n`,
    );
    await held.entered;
    pairing.child.kill('SIGKILL');
    await pairing.finished;
    held.release();

    const before = await recordOf(world);
    expect(statSync(join(world.home, 'enrollment.sqlite-wal')).size).toBeGreaterThan(0);
    const { report, code } = await world.doctor();
    expect(report.pairing.state).toBe('confirmed');
    // The killed process still holds the guard it took.
    expect(report.findings).toEqual(['stale_lock', 'pairing_unfinished', 'no_connection']);
    expect(code).toBe(3);
    expect(await recordOf(world)).toEqual(before);
  } finally {
    cleanUp();
  }
});

describe('the doctor executable', () => {
  test('reports, changes nothing and prints nothing planted', () => rethrow(diagnoses));
  test('dies by SIGINT and SIGTERM during a controller check', () => rethrow(signalled));
  test("reads a killed pair's record without changing it", () => rethrow(killed));
});
