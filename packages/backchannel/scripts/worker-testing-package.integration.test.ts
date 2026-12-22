/**
 * The conformance kit as an outside consumer gets it: the release packer builds Backchannel, the
 * tarball is unpacked into a directory outside the workspace beside `zod` and nothing else, and the
 * in-memory adapter runs against it on Node and Bun. Without the unpacked package the same consumer
 * fails to resolve it.
 *
 * The pack and the runs are the behavior under test, so they happen once at module scope, off
 * Bun's per-test clock; the tests assert on the results.
 */
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { afterAll, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repository = join(import.meta.dir, '../../..');
const version = '0.0.0-local.0';
const work = await realpath(await mkdtemp(join(tmpdir(), 'worker-conformance-consumer-')));
afterAll(() => rm(work, { recursive: true, force: true }));

async function run(command: string[], cwd: string) {
  const child = spawnWithHangGuard(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

async function succeed(command: string[], cwd: string): Promise<string> {
  const result = await run(command, cwd);
  if (result.exitCode !== 0) {
    throw new Error(`${command.join(' ')} exited ${result.exitCode}\n${result.stderr}`);
  }
  return result.stdout;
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

// The consumer's own implementation, which names only the two public entries.
const adapter = await Bun.file(
  join(import.meta.dir, '../src/worker-testing-adapter.test-support.ts'),
).text();
await Bun.write(
  join(consumer, 'adapter.mjs'),
  new Bun.Transpiler({ loader: 'ts' }).transformSync(adapter),
);
await Bun.write(join(consumer, 'package.json'), '{"private":true,"type":"module"}\n');
await Bun.write(
  join(consumer, 'consume.mjs'),
  `
  import { runWorkerConformance } from '@lostgradient/backchannel/worker-testing';
  import { createMemorySubject } from './adapter.mjs';

  const report = {};
  for (const defect of [undefined, 'accepts-old-generation', 'executes-after-revocation']) {
    report[defect ?? 'conforming'] = await runWorkerConformance((environment) =>
      createMemorySubject(environment, defect),
    );
  }
  report.resolved = [
    '@lostgradient/backchannel/worker-testing',
    '@lostgradient/backchannel/worker-contracts',
    'zod',
  ].map((specifier) => import.meta.resolve(specifier));
  console.log(JSON.stringify(report));
`,
);

const runtimes = { node: ['node', 'consume.mjs'], bun: ['bun', '--no-install', 'consume.mjs'] };
type Result = { scenario: string; passed: boolean; step?: string };
type Report = Record<
  'conforming' | 'accepts-old-generation' | 'executes-after-revocation',
  Result[]
> & {
  resolved: string[];
};

const reports = new Map<string, Report>();
for (const [runtime, command] of Object.entries(runtimes)) {
  reports.set(runtime, JSON.parse(await succeed(command, consumer)) as Report);
}

// The negative control: the same consumer with the unpacked package removed.
await rm(installed, { recursive: true });
const absent = new Map<string, Awaited<ReturnType<typeof run>>>();
for (const [runtime, command] of Object.entries(runtimes)) {
  absent.set(runtime, await run(command, consumer));
}

const failed = (results: Result[]) =>
  results.flatMap(({ scenario, passed, step }) => (passed ? [] : [`${scenario}: ${step}`]));

test('the consumer can reach no module outside its own directory', () => {
  const ancestors: string[] = [];
  for (let path = work; path !== dirname(path); path = dirname(path)) ancestors.push(path);
  expect(ancestors.filter((path) => existsSync(join(path, 'node_modules')))).toEqual([]);
});

test.each(Object.keys(runtimes))('%s runs the packed kit', (runtime) => {
  const report = reports.get(runtime)!;
  expect(report.conforming.length).toBeGreaterThan(0);
  expect(failed(report.conforming)).toEqual([]);
  expect(failed(report['accepts-old-generation'])).toEqual([
    'session-replacement: old-generation-dispatch-refused',
    'exact-reconnection-identity: replaced-generation-dispatch-refused',
  ]);
  expect(failed(report['executes-after-revocation'])).toEqual([
    'revocation-during-admission: revoked-during-admission-refused',
  ]);
  const own = `file://${consumer}/node_modules/`;
  expect(report.resolved.filter((url) => !url.startsWith(own))).toEqual([]);
});

test.each(Object.keys(runtimes))('%s fails without the packed package', (runtime) => {
  const { exitCode, stderr } = absent.get(runtime)!;
  expect(exitCode).not.toBe(0);
  expect(stderr).toMatch(/Cannot find (package|module) '@lostgradient\/backchannel/);
});
