/**
 * Also takes `model-connections` as a local candidate (COR-3240): the documented `--pack` command
 * against a temporary repository that stands in for a clean tree, the installed consumers with its
 * optional Bungalow integration and the packed credential exports, and tampered copies of its
 * archive that verification must refuse by name.
 *
 * Packs the libraries the ChatGPT sign-in release needs through the release packer, as
 * `cinder-npm-release.yml` does, and reads each packed manifest. Packing `operative` fails when the
 * packer leaves a private workspace import (such as Backchannel's semantic events) uninlined, and
 * `chatgpt-sign-in` and `codex-app-server` fail without their `types` script. Workerd's pack reads
 * its declaration-only `.types` output and publishes both its host and in-isolate declarations.
 *
 * Tarballs are written under the repository's ignored `tmp/`. The packs are the behavior under
 * test, so they run once at module scope, off Bun's per-test clock; the tests assert on the results.
 */
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { assertPortableModuleGraph } from '../packages/model-connections/scripts/verify-installed.ts';
import { spawnWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { throwingRejectionOf } from '../testing/testing/src/helpers/promise-outcome.ts';
import { waitUntil } from '../testing/testing/src/wait-until.ts';
import {
  candidateReceiptSchema,
  checkCandidateArchive,
  integrityOf,
} from './agent-library-candidate.ts';
import { rootScriptEnvironment } from './environment-configuration.ts';

const repositoryRoot = join(import.meta.dir, '..');
const version = '0.0.0-local.0';
const parent = join(repositoryRoot, 'tmp');
mkdirSync(parent, { recursive: true });
const output = mkdtempSync(join(parent, 'agent-library-pack-'));
afterAll(() => rmSync(output, { recursive: true, force: true }));

const modelConnectionsTarball = `lostgradient-model-connections-${version}.tgz`;

const forbiddenDependencies = [
  '@lostgradient/testing',
  '@lostgradient/workerd-testing',
  '@lostgradient/typescript',
];

const packs = [
  { library: 'chatgpt-sign-in', tarball: `lostgradient-chatgpt-sign-in-${version}.tgz`, flags: [] },
  {
    library: 'codex-app-server',
    tarball: `lostgradient-codex-app-server-${version}.tgz`,
    flags: [],
  },
  {
    library: 'workerd-testing',
    tarball: `lostgradient-workerd-testing-${version}.tgz`,
    flags: [],
  },
  {
    library: 'operative',
    tarball: `lostgradient-operative-${version}.tgz`,
    flags: [
      '--armorer-version',
      version,
      '--conversationalist-version',
      version,
      '--weft-version',
      '0.30.1',
    ],
  },
  {
    library: 'operative-openai',
    tarball: `lostgradient-operative-openai-${version}.tgz`,
    flags: [
      '--operative-version',
      version,
      '--armorer-version',
      version,
      '--conversationalist-version',
      version,
    ],
  },
  { library: 'hoard', tarball: `lostgradient-hoard-${version}.tgz`, flags: [] },
  {
    library: 'bungalow',
    tarball: `lostgradient-bungalow-${version}.tgz`,
    flags: ['--hoard-version', version],
  },
  { library: 'storage', tarball: `lostgradient-storage-${version}.tgz`, flags: [] },
  {
    library: 'credentials',
    tarball: `lostgradient-credentials-${version}.tgz`,
    flags: ['--storage-version', version],
  },
  { library: 'model-connections', tarball: modelConnectionsTarball, flags: [] },
];

async function run(
  command: string[],
  environment?: Record<string, string>,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const child = spawnWithHangGuard(command, {
    cwd: repositoryRoot,
    stdout: 'pipe',
    stderr: 'pipe',
    ...(environment === undefined ? {} : { env: { ...rootScriptEnvironment(), ...environment } }),
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

const results = [];
for (const { library, tarball, flags } of packs) {
  const pack = await run([
    'bun',
    'scripts/pack-agent-library-release.ts',
    '--package',
    library,
    '--version',
    version,
    '--outdir',
    output,
    ...flags,
  ]);
  const manifest =
    pack.exitCode === 0
      ? await run(['tar', '-xOzf', join(output, tarball), 'package/package.json'])
      : undefined;
  const declarations =
    pack.exitCode === 0 && library === 'workerd-testing'
      ? await run([
          'tar',
          '-xOzf',
          join(output, tarball),
          'package/dist/index.d.ts',
          'package/dist/runtime.d.ts',
        ])
      : undefined;
  results.push({ library, pack, manifest, declarations });
}

for (const { library, pack, manifest, declarations } of results) {
  test(`packs ${library} with no workspace, catalog or private testing dependency`, () => {
    expect(pack.exitCode, pack.stderr).toBe(0);
    const text = manifest?.stdout ?? '';
    expect(text).not.toMatch(/"(workspace|catalog):/u);
    const parsed = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const name of Object.keys(parsed[field] ?? {})) {
        expect(forbiddenDependencies, `${field}.${name}`).not.toContain(name);
      }
    }
    if (library === 'workerd-testing') {
      expect(declarations?.exitCode, declarations?.stderr).toBe(0);
      expect(declarations?.stdout).toContain('withWorker');
      expect(declarations?.stdout).toContain('runInDurableObject');
    }
  });
}

// A repository of one commit stands in for the tree the candidate is packed from, so the result is
// the same whether this checkout is clean or not. Git reads it through these two variables alone.
const tree = mkdtempSync(join(output, 'tree-'));
const treeEnvironment = { GIT_DIR: join(tree, '.git'), GIT_WORK_TREE: tree };
const identity = ['-c', 'user.name=candidate', '-c', 'user.email=candidate@example.invalid'];

async function commit(): Promise<string> {
  await run(
    ['git', ...identity, 'commit', '--quiet', '--allow-empty', '-m', 'candidate'],
    treeEnvironment,
  );
  const head = await run(['git', 'rev-parse', 'HEAD'], treeEnvironment);
  return head.stdout.trim();
}

await run(['git', 'init', '--quiet'], treeEnvironment);
const head = await commit();

const verifier = ['bun', 'scripts/verify-agent-library-release.ts'];
// Every run writes its own directory, so the test never touches the documented default.
const packCommand = (directory: string) => [
  ...verifier,
  'model-connections',
  '--pack',
  version,
  '--outdir',
  directory,
];
const candidateDirectory = join(output, 'candidate');
const candidate = await run(packCommand(candidateDirectory), treeEnvironment);
const receiptPath = join(candidateDirectory, 'candidate.json');
const receipt = candidateReceiptSchema.parse(JSON.parse(readFileSync(receiptPath, 'utf8')));
const archive = join(candidateDirectory, modelConnectionsTarball);

const integration = await run(
  [
    ...verifier,
    'model-connections',
    archive,
    join(output, `lostgradient-bungalow-${version}.tgz`),
    join(output, `lostgradient-hoard-${version}.tgz`),
    '--receipt',
    receiptPath,
  ],
  treeEnvironment,
);
const credentials = await run([
  ...verifier,
  'credentials',
  join(output, `lostgradient-credentials-${version}.tgz`),
  join(output, `lostgradient-storage-${version}.tgz`),
]);

/** A copy of the candidate archive with one change made to its unpacked files. */
async function tampered(name: string, change: (root: string) => void): Promise<string> {
  const directory = mkdtempSync(join(output, `${name}-`));
  await run(['tar', '-xzf', archive, '-C', directory]);
  change(join(directory, 'package'));
  const tarball = join(output, `${name}.tgz`);
  await run(['tar', '-czf', tarball, '-C', directory, 'package']);
  return tarball;
}

function editManifest(root: string, edit: (manifest: Record<string, unknown>) => void): void {
  const path = join(root, 'package.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  edit(manifest);
  writeFileSync(path, JSON.stringify(manifest, undefined, 2));
}

function append(path: string, text: string): void {
  writeFileSync(path, readFileSync(path, 'utf8') + text);
}

const removedExport = await tampered('removed-export', (root) =>
  editManifest(root, (manifest) => {
    delete (manifest['exports'] as Record<string, unknown>)['./sign-in-store'];
  }),
);
const stale = await tampered('stale', (root) => append(join(root, 'dist/index.js'), '// later\n'));
const wrongVersion = await tampered('wrong-version', (root) =>
  editManifest(root, (manifest) => {
    manifest['version'] = '9.9.9';
  }),
);
const refused = [];
for (const [failure, tarball, message] of [
  ['a removed export', removedExport, 'Missing export: ./sign-in-store'],
  ['a stale archive', stale, 'Stale archive: its integrity is not the one the candidate recorded'],
  [
    'a wrong version',
    wrongVersion,
    `Wrong version: the archive is 9.9.9, the candidate is ${version}`,
  ],
] as const) {
  const result = await run(
    [...verifier, 'model-connections', tarball, '--receipt', receiptPath],
    treeEnvironment,
  );
  refused.push({ failure, message, result });
}

// The tree moves past the commit the receipt names: first between runs, then during one.
const laterHead = await commit();
const movedSince = await run(
  [...verifier, 'model-connections', archive, '--receipt', receiptPath],
  treeEnvironment,
);
// The command has read the commit by the time its archive appears in a fresh directory, and it
// still has two consumers to install before it reads it again.
const movingDirectory = join(output, 'moving');
const moving = run(packCommand(movingDirectory), treeEnvironment);
await waitUntil(() => existsSync(join(movingDirectory, modelConnectionsTarball)), {
  message: 'the second candidate archive',
});
await commit();
const movedDuring = await moving;
const movedReceiptWritten = existsSync(join(movingDirectory, 'candidate.json'));

writeFileSync(join(tree, 'untracked.txt'), 'not committed\n');
const dirtyDirectory = join(output, 'dirty');
const dirty = await run(packCommand(dirtyDirectory), treeEnvironment);
const dirtyArchiveWritten = existsSync(dirtyDirectory);
const misused = await run([...verifier, 'armorer', '--pack', version]);
const packedAndGiven = await run([...verifier, 'model-connections', archive, '--pack', version]);

const archiveOptions = {
  name: '@lostgradient/model-connections',
  exportKeys: ['.', './sign-in-store'],
};
const otherFailures: [string, (root: string) => void, string][] = [
  [
    'missing-target',
    (root) => rmSync(join(root, 'dist/sign-in-store.js')),
    'Missing export target: ./sign-in-store -> ./dist/sign-in-store.js',
  ],
  [
    'application-source',
    (root) => writeFileSync(join(root, 'dist/resolver.test.js'), ''),
    'Unexpected file in the archive: dist/resolver.test.js',
  ],
  [
    'workspace-link',
    (root) =>
      editManifest(root, (manifest) => {
        manifest['dependencies'] = { '@lostgradient/cryptography': 'workspace:*' };
      }),
    'The packed manifest names a workspace or catalog link',
  ],
  [
    'planted-secret',
    (root) => append(join(root, 'dist/index.js'), `// ${['sk', 'planted'.repeat(4)].join('-')}\n`),
    'Secret-shaped value in dist/index.js',
  ],
  [
    'unresolved-declaration',
    (root) => append(join(root, 'dist/index.d.ts'), "export type * from './absent.js';\n"),
    'Unresolved specifier "./absent.js" in dist/index.d.ts',
  ],
];
const otherResults = [];
for (const [name, change, message] of otherFailures) {
  const tarball = await tampered(name, change);
  const error = await checkCandidateArchive({ tarball, ...archiveOptions }).then(
    () => 'admitted',
    (thrown: unknown) => (thrown as Error).message,
  );
  otherResults.push({ name, message, error });
}
const untampered = await checkCandidateArchive({ tarball: archive, ...archiveOptions });

test('--pack builds, installs and reports an unpublished candidate', () => {
  expect(candidate.exitCode, candidate.stderr).toBe(0);
  expect(candidate.stdout).toContain(
    [
      'Local candidate, unpublished: nothing was published, tagged or uploaded.',
      'package: @lostgradient/model-connections',
      `version: ${version}`,
      `source SHA: ${head}`,
      `integrity: ${receipt.integrity}`,
    ].join('\n'),
  );
});

test('the same source packs to the same integrity', async () => {
  expect(await integrityOf(join(output, modelConnectionsTarball))).toBe(receipt.integrity);
});

test('the optional Bungalow integration runs once its packed libraries are installed', () => {
  expect(integration.exitCode, integration.stderr).toBe(0);
});

test('the packed credential exports load on Node and Bun', () => {
  expect(credentials.exitCode, credentials.stderr).toBe(0);
});

for (const { failure, message, result } of refused) {
  test(`verification refuses ${failure}`, () => {
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(message);
  });
}

test('verification refuses a candidate packed from an earlier commit', () => {
  expect(movedSince.exitCode).not.toBe(0);
  expect(movedSince.stderr).toContain(
    `Stale archive: it was packed from ${head}, and the tree is at ${laterHead}`,
  );
});

test('--pack refuses a tree that moved while the candidate was verified', () => {
  expect(movedDuring.exitCode).not.toBe(0);
  expect(movedDuring.stderr).toContain(
    'Stale archive: the tree moved while the candidate was being verified',
  );
  expect(movedDuring.stdout).not.toContain('source SHA:');
  expect(movedReceiptWritten).toBe(false);
});

test('--pack refuses a dirty tree and reports no commit', () => {
  expect(dirty.exitCode).not.toBe(0);
  expect(dirty.stderr).toContain('The tree is dirty');
  expect(dirty.stderr).toContain('untracked.txt');
  expect(dirty.stdout).not.toContain('source SHA:');
  expect(dirtyArchiveWritten).toBe(false);
});

test('--pack is refused for another library and beside an archive', () => {
  expect(misused.stderr).toContain('--pack and --receipt are only wired for model-connections');
  expect(packedAndGiven.stderr).toContain('--pack makes its own archive');
});

for (const { name, message, error } of otherResults) {
  test(`the archive check refuses ${name}`, () => {
    expect(error).toBe(message);
  });
}

test('the archive check admits the candidate it tampers with', () => {
  expect(untampered).toEqual({ version });
});

test('the portable module graph check refuses a host module and a host global', async () => {
  const directory = mkdtempSync(join(output, 'graph-'));
  writeFileSync(join(directory, 'entry.js'), "export * from './reached.js';\n");
  writeFileSync(join(directory, 'reached.js'), '// window.name in a comment is not a use\n');
  expect(await assertPortableModuleGraph(join(directory, 'entry.js'))).toHaveLength(2);
  writeFileSync(join(directory, 'reached.js'), "import 'node:fs';\n");
  expect(await throwingRejectionOf(assertPortableModuleGraph(join(directory, 'entry.js')))).toThrow(
    'The portable entry imports "node:fs"',
  );
  writeFileSync(join(directory, 'reached.js'), 'export const name = window.name;\n');
  expect(await throwingRejectionOf(assertPortableModuleGraph(join(directory, 'entry.js')))).toThrow(
    'The portable entry uses "window."',
  );
});
