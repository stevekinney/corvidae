/**
 * Which remote Worker APIs an installed consumer can use, under Node and Bun, from two artifacts: the
 * version pinned in the fixture's lockfile, fetched from the npm registry, and a source tarball packed
 * from this checkout. The expected matrix is the table in `documentation/guides/remote-workers.md`,
 * so a gap that opens or closes fails here until the guide says so.
 *
 * The candidate also carries the acceptance consumer, `candidate.ts`, which is type-checked against
 * the installed sources and run over both transports of `@lostgradient/weft/worker`.
 *
 * Consumers are built under the system's temporary directory, where nothing resolves the workspace.
 */
import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { afterAll, describe, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

type Manifest = Record<string, unknown> & {
  name: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};
/** A registry entry in `bun.lock`: `[name@version, registry, metadata, integrity]`. */
type LockEntry = [string, string?, unknown?, string?];
type Loaded = {
  resolved: Record<string, string>;
  loadError?: string;
  exported?: Record<'RemoteWorker' | 'LongPollWorker', boolean>;
};
type Run = Loaded & { completed?: string; exitCode: number };
type Transport = {
  ready: boolean;
  readyAfter: boolean;
  completed: string;
  drained: { unacknowledgedResults: number };
};
type Acceptance = { websocket: Transport; longPoll: Transport; intercepted: number };
type Report = {
  wireVersion: number;
  workers: Record<'node' | 'bun', Record<'websocket' | 'long-poll', Run>>;
  credentials: Record<'missing' | 'wrong' | 'withoutScope', number>;
  storageRefusal?: string;
};

const repository = resolve(import.meta.dir, '../../../..');
const fixture = join(import.meta.dir, '__fixtures__/installed-consumer');
const guide = await Bun.file(
  join(import.meta.dir, '../../documentation/guides/remote-workers.md'),
).text();
const temporary = await realpath(await mkdtemp(join(tmpdir(), 'weft-installed-consumer-')));
afterAll(() => rm(temporary, { recursive: true, force: true }));
if (!relative(repository, temporary).startsWith('..')) {
  throw new Error(`The consumer directory ${temporary} sits inside the repository`);
}

async function run(command: string[], cwd: string): Promise<string> {
  const result = await runWithHangGuard(command, { cwd });
  if (result.exitCode !== 0) {
    throw new Error(
      `${command.join(' ')} failed (${result.exitCode}):\n${result.stderr.toString()}\n${result.stdout.toString()}`,
    );
  }
  return result.stdout.toString();
}

const install = (cwd: string, ...flags: string[]) =>
  run(
    [
      process.execPath,
      'install',
      '--ignore-scripts',
      '--registry=https://registry.npmjs.org',
      // A cache of its own, so the artifact is fetched rather than replayed from this host.
      `--cache-dir=${join(temporary, 'cache')}`,
      ...flags,
    ],
    cwd,
  );

async function lockEntries(path: string): Promise<Record<string, LockEntry>> {
  const lock = Bun.JSONC.parse(await Bun.file(path).text()) as {
    packages: Record<string, LockEntry>;
  };
  return lock.packages;
}

async function consumerDirectory(name: string): Promise<string> {
  const directory = join(temporary, name);
  await mkdir(directory);
  for (const file of ['server.mjs', 'worker.mjs']) {
    await cp(join(fixture, file), join(directory, file));
  }
  return directory;
}

const runtimes = [
  { name: 'node', path: await resolveNativeNode() },
  { name: 'bun', path: process.execPath },
] as const;
const nodeVersion = await run([runtimes[0].path, '--version'], temporary);
const runtimeVersions = {
  node: nodeVersion.trim(),
  bun: `v${Bun.version}`,
};

/** What each runtime reports when it only tries to load the package. */
async function probe(consumer: string): Promise<Loaded[]> {
  return Promise.all(
    runtimes.map(async ({ name, path }) => {
      const flags = name === 'bun' ? ['--no-install'] : [];
      return JSON.parse(await run([path, ...flags, 'worker.mjs'], consumer)) as Loaded;
    }),
  );
}

async function exercise(consumer: string): Promise<Report> {
  const output = await run(
    [process.execPath, '--no-install', 'server.mjs', JSON.stringify(runtimes)],
    consumer,
  );
  const line = output.split('\n').find((candidate) => candidate.startsWith('{"report"'));
  if (!line) throw new Error(`The consumer wrote no report:\n${output}`);
  return (JSON.parse(line) as { report: Report }).report;
}

// The pinned registry artifact: one exact version and integrity for every package, from the lockfile.
const publishedLockPath = join(fixture, 'bun.lock');
const publishedLock = await lockEntries(publishedLockPath);
const [publishedName, , , publishedIntegrity] = publishedLock['@lostgradient/weft'] ?? [''];
const publishedVersion = publishedName.slice(publishedName.lastIndexOf('@') + 1);

const published = await consumerDirectory('published');
for (const file of ['package.json', 'bun.lock']) {
  await cp(join(fixture, file), join(published, file));
}
const beforeInstall = await probe(published);
await install(published, '--frozen-lockfile');
const installedPackage = join(published, 'node_modules/@lostgradient/weft');
await rename(installedPackage, `${installedPackage}-removed`);
const afterRemoval = await probe(published);
await rename(`${installedPackage}-removed`, installedPackage);
const publishedReport = await exercise(published);

/**
 * Packs `packages/weft` and every workspace package it depends on from a copy whose manifests carry a
 * fixture version, then installs those tarballs, with each registry dependency held to a version one
 * of the two lockfiles records.
 */
async function packCandidate(): Promise<string> {
  const root = join(temporary, 'staged');
  const tarballs = join(temporary, 'tarballs');
  await mkdir(tarballs);
  const rootManifest = (await Bun.file(join(repository, 'package.json')).json()) as Manifest & {
    workspaces: string[];
    catalog: Record<string, string>;
  };
  const locations = new Map<string, string>();
  for (const pattern of rootManifest.workspaces) {
    for await (const file of new Bun.Glob(`${pattern}/package.json`).scan(repository)) {
      const manifest = (await Bun.file(join(repository, file)).json()) as Manifest;
      locations.set(manifest.name, dirname(file));
    }
  }
  const selected = new Map<string, Manifest>();
  const pending = ['@lostgradient/weft'];
  for (let name = pending.pop(); name; name = pending.pop()) {
    const directory = locations.get(name);
    if (!directory) throw new Error(`Missing workspace ${name}`);
    if (selected.has(name)) continue;
    await cp(join(repository, directory), join(root, directory), {
      recursive: true,
      filter: (path) =>
        !path.split('/').some((part) => ['node_modules', '.types', 'coverage'].includes(part)),
    });
    const manifest = (await Bun.file(
      join(repository, directory, 'package.json'),
    ).json()) as Manifest;
    delete manifest['devDependencies'];
    selected.set(name, manifest);
    await Bun.write(
      join(root, directory, 'package.json'),
      JSON.stringify({ ...manifest, version: '0.0.0' }),
    );
    for (const [dependency, range] of Object.entries({
      ...manifest.dependencies,
      ...manifest.peerDependencies,
    })) {
      if (range.startsWith('workspace:')) pending.push(dependency);
    }
  }
  await Bun.write(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'weft-candidate',
      private: true,
      workspaces: [...selected.keys()].map((name) => locations.get(name)),
      catalog: rootManifest.catalog,
    }),
  );
  const packed: Record<string, string> = {};
  for (const name of selected.keys()) {
    const tarball = join(tarballs, `${name.replace('@lostgradient/', '')}.tgz`);
    await run(
      [process.execPath, 'pm', 'pack', '--ignore-scripts', '--filename', tarball],
      join(root, locations.get(name) ?? name),
    );
    packed[name] = `file:${tarball}`;
  }

  const rootLock = await lockEntries(join(repository, 'bun.lock'));
  // Every top-level version of either lockfile, so nothing transitive floats. The checkout's lockfile
  // is read last: the candidate is this checkout, so its versions win.
  const overrides: Record<string, string> = {};
  for (const lock of [publishedLock, rootLock]) {
    for (const [name, [specifier, , , integrity]] of Object.entries(lock)) {
      // Nested keys (`parent/child`) are second versions of a name; workspaces have no integrity.
      if (integrity && specifier.startsWith(`${name}@`)) {
        overrides[name] = specifier.slice(name.length + 1);
      }
    }
  }
  const consumer = await consumerDirectory('candidate');
  for (const file of ['candidate.ts', 'tsconfig.candidate.json']) {
    await cp(join(fixture, file), join(consumer, file));
  }
  await Bun.write(
    join(consumer, 'package.json'),
    JSON.stringify({
      name: 'weft-candidate-consumer',
      private: true,
      type: 'module',
      dependencies: { '@lostgradient/weft': packed['@lostgradient/weft'] },
      devDependencies: {
        '@types/bun': overrides['@types/bun'],
        typescript: overrides['typescript'],
      },
      overrides: { ...overrides, ...packed },
    }),
  );
  await install(consumer);

  const recorded = new Set(
    [...Object.values(rootLock), ...Object.values(publishedLock)].map(
      (entry) => `${entry[0]} ${entry[3]}`,
    ),
  );
  // A registry package no override names would be resolved from whatever npm serves today.
  const unrecorded = Object.values(await lockEntries(join(consumer, 'bun.lock'))).filter(
    ([specifier, , , integrity]) =>
      integrity &&
      !(
        Object.hasOwn(overrides, specifier.slice(0, specifier.lastIndexOf('@'))) &&
        recorded.has(`${specifier} ${integrity}`)
      ),
  );
  if (unrecorded.length > 0) {
    throw new Error(
      `The candidate installed versions no lockfile records: ${unrecorded.map((entry) => entry[0]).join(', ')}`,
    );
  }
  return consumer;
}

const candidate = await packCandidate();
const candidateReport = await exercise(candidate);
const typecheck = await runWithHangGuard(
  [
    process.execPath,
    '--no-install',
    'node_modules/typescript/bin/tsc',
    '-p',
    'tsconfig.candidate.json',
  ],
  { cwd: candidate },
);
const acceptanceOutput = await run([process.execPath, '--no-install', 'candidate.ts'], candidate);
const acceptanceLine = acceptanceOutput.split('\n').find((line) => line.startsWith('{"report"'));
if (!acceptanceLine) throw new Error(`The candidate wrote no report:\n${acceptanceOutput}`);
const acceptance = (JSON.parse(acceptanceLine) as { report: Acceptance }).report;

const sourcePack = await runWithHangGuard([process.execPath, 'pm', 'pack', '--dry-run'], {
  cwd: join(repository, 'packages/weft'),
});

const runtimeNames = { node: 'Node', bun: 'Bun' } as const;

/** One row of the guide's table for one artifact and runtime, from what that runtime did. */
function row(artifact: string, runtime: 'node' | 'bun', report: Report): string[] {
  const { websocket, 'long-poll': longPoll } = report.workers[runtime];
  const cell = (name: 'RemoteWorker' | 'LongPollWorker', result: Run) => {
    if (result.loadError) return `does not load: \`${result.loadError}\``;
    if (!result.exported?.[name]) return 'missing';
    return result.completed === 'remote fixture' && result.exitCode === 0
      ? 'completes a task'
      : 'fails a task';
  };
  return [
    artifact,
    runtimeNames[runtime],
    websocket.loadError ? 'not loaded' : `v${report.wireVersion}`,
    cell('RemoteWorker', websocket),
    cell('LongPollWorker', longPoll),
  ];
}

const observed = [
  row(`npm \`${publishedVersion}\``, 'node', publishedReport),
  row(`npm \`${publishedVersion}\``, 'bun', publishedReport),
  row('source tarball', 'node', candidateReport),
  row('source tarball', 'bun', candidateReport),
];

const documented = guide
  .split('\n')
  .filter((line) => /^\| (npm `|source tarball)/u.test(line))
  .map((line) =>
    line
      .split('|')
      .slice(1, -1)
      .map((value) => value.trim()),
  );

process.stdout.write(
  `${JSON.stringify(
    {
      runtimeVersions,
      published: { publishedVersion, publishedIntegrity, ...publishedReport },
      candidate: candidateReport,
      matrix: observed,
    },
    null,
    2,
  )}\n`,
);

function resolvedUnder(consumer: string, report: Report, directory: string): void {
  const installed = join(consumer, 'node_modules/@lostgradient/weft', directory);
  const file = (path: string) =>
    expect.stringMatching(new RegExp(`^${installed}/${path}\\.[jt]s$`));
  for (const runtime of ['node', 'bun'] as const) {
    for (const result of Object.values(report.workers[runtime])) {
      expect(result.resolved).toEqual({
        '@lostgradient/weft': file('index'),
        '@lostgradient/weft/worker': file('worker/index'),
      });
    }
  }
}

describe('installed Weft remote Workers', () => {
  test('nothing resolves when the artifact is absent', () => {
    for (const result of [...beforeInstall, ...afterRemoval]) {
      expect(result.loadError).toBeDefined();
      expect(result.exported).toBeUndefined();
    }
  });

  test('both runtimes resolve the installed files of each artifact', () => {
    resolvedUnder(published, publishedReport, 'dist');
    resolvedUnder(candidate, candidateReport, 'src');
  });

  test('a candidate consumer type-checks against the worker entry', () => {
    expect({ exitCode: typecheck.exitCode, output: typecheck.stdout.toString() }).toEqual({
      exitCode: 0,
      output: '',
    });
  });

  test('both transports register, complete an Activity, drain and disconnect', () => {
    const completed = {
      ready: true,
      readyAfter: false,
      completed: 'remote candidate',
      drained: { unacknowledgedResults: 0 },
    };
    expect(acceptance).toEqual({ websocket: completed, longPoll: completed, intercepted: 2 });
  });

  test('the guide names the pinned artifact', () => {
    expect(guide).toContain(`\`${publishedVersion}\``);
    expect(guide).toContain(String(publishedIntegrity));
  });

  test("the guide's table is what both artifacts do under Node and Bun", () => {
    expect(documented).toEqual(observed);
  });

  test('a server refuses a missing or wrong key, and a key without workers:write', () => {
    for (const report of [publishedReport, candidateReport]) {
      expect(report.credentials).toEqual({ missing: 401, wrong: 401, withoutScope: 403 });
    }
  });

  test('a server refuses storage without conditionalBatch', () => {
    for (const report of [publishedReport, candidateReport]) {
      expect(report.storageRefusal).toContain('conditionalBatch');
    }
  });

  // The candidate is packed from a copy that was given a version. When this fails, the manifest has
  // one: update the guide's account of what can be packed.
  test('packages/weft cannot be packed as it stands, for want of a version', () => {
    expect(sourcePack.exitCode).not.toBe(0);
    // A version on this manifest alone changes the refusal to one about its dependencies.
    expect(sourcePack.stderr.toString()).toContain('package.json must have `name` and `version`');
  });
});
