/**
 * The accounting entries as an outside consumer gets them: the release packer builds Backchannel,
 * the tarball is unpacked into a directory outside the workspace beside `zod` and nothing else, and
 * every packaged vector replays on Node and Bun.
 */
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { afterAll, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repository = join(import.meta.dir, '../../..');
const version = '0.0.0-local.0';
const work = await realpath(await mkdtemp(join(tmpdir(), 'accounting-consumer-')));
afterAll(() => rm(work, { recursive: true, force: true }));

async function succeed(command: string[], cwd: string): Promise<string> {
  const child = spawnWithHangGuard(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`${command.join(' ')} exited ${exitCode}\n${stderr}`);
  return stdout;
}

const consumer = join(work, 'consumer');
const installed = join(consumer, 'node_modules/@lostgradient/backchannel');
const packing = [
  'bun',
  'scripts/pack-agent-library-release.ts',
  '--package',
  'backchannel',
  '--version',
  version,
  '--credentials-version',
  version,
  '--outdir',
  work,
];
await succeed(packing, repository);
await mkdir(installed, { recursive: true });
const tarball = join(work, `lostgradient-backchannel-${version}.tgz`);
await succeed(['tar', '-xzf', tarball, '--strip-components=1', '-C', installed], work);
const zod = dirname(Bun.resolveSync('zod/package.json', join(import.meta.dir, '..')));
await cp(zod, join(consumer, 'node_modules/zod'), { recursive: true, dereference: true });
await Bun.write(join(consumer, 'package.json'), '{"private":true,"type":"module"}\n');
await Bun.write(
  join(consumer, 'consume.mjs'),
  `
  import {
    accountingVectors,
    expectedAccountingSteps,
    replayAccountingVector,
  } from '@lostgradient/backchannel/accounting-testing';

  console.log(JSON.stringify(accountingVectors.map((vector) => ({
    id: vector.id,
    observed: replayAccountingVector(vector),
    expected: expectedAccountingSteps(vector),
  }))));
`,
);

type Replay = { id: string; observed: unknown; expected: unknown };

const runtimes = { node: ['node', 'consume.mjs'], bun: ['bun', '--no-install', 'consume.mjs'] };
const replays = new Map<string, Replay[]>();
for (const [runtime, command] of Object.entries(runtimes)) {
  replays.set(runtime, JSON.parse(await succeed(command, consumer)) as Replay[]);
}

test.each(Object.keys(runtimes))('%s replays every packaged vector', (runtime) => {
  const replayed = replays.get(runtime)!;
  expect(replayed.some(({ id }) => id === 'reserve-holds-capacity')).toBe(true);
  expect(replayed.some(({ id }) => id === 'late-usage-after-release-is-charged-once')).toBe(true);
  for (const { id, observed, expected } of replayed) {
    expect({ id, observed }).toEqual({ id, observed: expected });
  }
});
