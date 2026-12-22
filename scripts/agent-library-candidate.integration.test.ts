/**
 * The local candidate of `model-connections` (COR-3240): the documented `--pack` command, the
 * installed consumers with their optional Bungalow integration, the packed credential exports, and
 * the archives verification must refuse by name.
 *
 * Everything runs from a clone of this repository, so a test can change, dirty and commit a tree
 * while the command packs it. The clone holds this checkout's `HEAD`, so uncommitted work is not
 * what runs. The commands are the behavior under test, so they run once at module scope, off Bun's
 * per-test clock; the tests assert on the results.
 */
import { afterAll, expect, test } from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assertPortableModuleGraph } from '../packages/model-connections/scripts/verify-installed.ts';
import { spawnWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { throwingRejectionOf } from '../testing/testing/src/helpers/promise-outcome.ts';
import { waitUntil } from '../testing/testing/src/wait-until.ts';
import { candidateReceiptSchema, checkCandidateArchive } from './agent-library-candidate.ts';
import { rootScriptEnvironment } from './environment-configuration.ts';

const repositoryRoot = join(import.meta.dir, '..');
const version = '0.0.0-local.0';
const output = mkdtempSync(join(tmpdir(), 'corvidae-candidate-test-'));
afterAll(() => rmSync(output, { recursive: true, force: true }));

type Result = { exitCode: number; stdout: string; stderr: string };

function start(command: string[], cwd: string, temporary?: string) {
  const child = spawnWithHangGuard(command, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...rootScriptEnvironment(),
      ...(temporary === undefined ? {} : { TMPDIR: temporary }),
    },
  });
  const finished: Promise<Result> = Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]).then(([stdout, stderr, exitCode]) => ({ exitCode, stdout, stderr }));
  return { child, finished };
}

async function run(command: string[], cwd = repositoryRoot, temporary?: string): Promise<Result> {
  return start(command, cwd, temporary).finished;
}

async function succeed(command: string[], cwd = repositoryRoot): Promise<string> {
  const result = await run(command, cwd);
  if (result.exitCode !== 0) throw new Error(`${command.join(' ')} failed:\n${result.stderr}`);
  return result.stdout;
}

async function headOf(cwd: string): Promise<string> {
  const printed = await succeed(['git', 'rev-parse', 'HEAD'], cwd);
  return printed.trim();
}

const head = await headOf(repositoryRoot);
const clone = join(output, 'repository');
await succeed(['git', 'clone', '--quiet', '--shared', '--no-checkout', repositoryRoot, clone]);
await succeed(['git', 'checkout', '--quiet', '--detach', head], clone);
await succeed(
  ['bun', 'install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline'],
  clone,
);

const archiveName = `lostgradient-model-connections-${version}.tgz`;
const verifier = ['bun', 'scripts/verify-agent-library-release.ts'];
const packCommand = (directory: string, candidateVersion = version) => [
  ...verifier,
  'model-connections',
  '--pack',
  candidateVersion,
  '--outdir',
  directory,
];
const packedFile = async (directory: string, file: string): Promise<string> =>
  succeed(['tar', '-xOzf', join(directory, archiveName), `package/${file}`]);
const checkoutsIn = (directory: string): string[] =>
  readdirSync(directory).filter((name) => name.startsWith('corvidae-candidate-source-'));
const worktreesBefore = await succeed(['git', 'worktree', 'list', '--porcelain'], clone);

// An ignored, generated declaration the incremental build keeps as it finds it. This run is also the
// documented command on a clean tree.
await succeed(['bun', 'run', '--cwd', 'packages/model-connections', 'types'], clone);
appendFileSync(
  join(clone, 'packages/model-connections/.types/src/resolver.d.ts'),
  'export declare const plantedDeclaration: 1;\n',
);
const candidateDirectory = join(output, 'candidate');
const candidate = await run(packCommand(candidateDirectory), clone);
const shippedDeclaration = await packedFile(candidateDirectory, 'dist/resolver.d.ts');
const receiptPath = join(candidateDirectory, 'candidate.json');
const receipt = candidateReceiptSchema.parse(JSON.parse(readFileSync(receiptPath, 'utf8')));
const archive = join(candidateDirectory, archiveName);

// A source edit made after the command read the commit, and undone once the archive exists.
const source = join(clone, 'packages/model-connections/src/resolver.ts');
const original = readFileSync(source, 'utf8');
const editedDirectory = join(output, 'edited-source');
mkdirSync(editedDirectory);
const earlierReceipt = join(editedDirectory, 'candidate.json');
writeFileSync(earlierReceipt, '{}');
const editing = start(packCommand(editedDirectory), clone);
// The command removes an earlier run's receipt only after it has read the commit.
await waitUntil(() => !existsSync(earlierReceipt), {
  message: 'the earlier receipt to be removed',
});
appendFileSync(source, 'export const addedDuringPacking = 1;\n');
await waitUntil(
  () => existsSync(join(editedDirectory, archiveName)) || editing.child.exitCode !== null,
  { message: 'the archive to be packed' },
);
writeFileSync(source, original);
const editedSource = await editing.finished;
const shippedSource = await packedFile(editedDirectory, 'dist/resolver.js');
const editedReceipt = candidateReceiptSchema.parse(
  JSON.parse(readFileSync(earlierReceipt, 'utf8')),
);

// An interrupted build, and one that fails inside its checkout.
const interruptedTemporary = join(output, 'interrupted-temporary');
mkdirSync(interruptedTemporary);
const interruptedDirectory = join(output, 'interrupted');
const interrupting = start(packCommand(interruptedDirectory), clone, interruptedTemporary);
await waitUntil(
  () =>
    checkoutsIn(interruptedTemporary).some((name) =>
      existsSync(join(interruptedTemporary, name, 'checkout/package.json')),
    ) || interrupting.child.exitCode !== null,
  { message: 'the checkout of the commit' },
);
interrupting.child.kill('SIGINT');
const interrupted = await interrupting.finished;
const interruptedLeft = {
  checkouts: checkoutsIn(interruptedTemporary),
  receipt: existsSync(join(interruptedDirectory, 'candidate.json')),
};

const failedTemporary = join(output, 'failed-temporary');
mkdirSync(failedTemporary);
const failedDirectory = join(output, 'failed');
const failed = await run(packCommand(failedDirectory, 'not-a-version'), clone, failedTemporary);
const failedLeft = {
  checkouts: checkoutsIn(failedTemporary),
  receipt: existsSync(join(failedDirectory, 'candidate.json')),
};
const worktreesAfter = await succeed(['git', 'worktree', 'list', '--porcelain'], clone);

// The other libraries these consumers install, packed by the release packer.
const packs = join(output, 'packs');
for (const [library, flags] of [
  ['hoard', []],
  ['bungalow', ['--hoard-version', version]],
  ['storage', []],
  ['credentials', ['--storage-version', version]],
] as const) {
  await succeed(
    [
      'bun',
      'scripts/pack-agent-library-release.ts',
      '--package',
      library,
      '--version',
      version,
      '--outdir',
      packs,
      ...flags,
    ],
    clone,
  );
}
const packedArchive = (library: string) => join(packs, `lostgradient-${library}-${version}.tgz`);

const integration = await run(
  [
    ...verifier,
    'model-connections',
    archive,
    packedArchive('bungalow'),
    packedArchive('hoard'),
    '--receipt',
    receiptPath,
  ],
  clone,
);
const verifyCredentials = (tarball: string, storage = packedArchive('storage')) =>
  run([...verifier, 'credentials', tarball, storage], clone);
const credentials = await verifyCredentials(packedArchive('credentials'));

/** A copy of an archive with one change made to its unpacked files. */
async function tampered(
  from: string,
  name: string,
  change: (root: string) => void,
): Promise<string> {
  const directory = mkdtempSync(join(output, `${name}-`));
  await succeed(['tar', '-xzf', from, '-C', directory]);
  change(join(directory, 'package'));
  const tarball = join(output, `${name}.tgz`);
  await succeed(['tar', '-czf', tarball, '-C', directory, 'package']);
  return tarball;
}

function editManifest(root: string, edit: (manifest: Record<string, unknown>) => void): void {
  const path = join(root, 'package.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  edit(manifest);
  writeFileSync(path, JSON.stringify(manifest, undefined, 2));
}

const append = (file: string, text: string) => (root: string) =>
  appendFileSync(join(root, file), text);
const secretValue = ['sk', 'planted'.repeat(4)].join('-');
const secretComment = `// ${secretValue}\n`;
const absentType = "export type * from './absent.js';\n";

const credentialsRefusals = [
  {
    failure: 'a secret planted in the credentials archive',
    message: 'Secret-shaped value in dist/outbound.js',
    result: await verifyCredentials(
      await tampered(
        packedArchive('credentials'),
        'credentials-secret',
        append('dist/outbound.js', secretComment),
      ),
    ),
  },
  {
    failure: 'an unresolved declaration in the credentials archive',
    message: 'Unresolved specifier "./absent.js" in dist/outbound.d.ts',
    result: await verifyCredentials(
      await tampered(
        packedArchive('credentials'),
        'credentials-declaration',
        append('dist/outbound.d.ts', absentType),
      ),
    ),
  },
  {
    // Every specifier still imports, so only the compiled fixture can see this.
    failure: 'credential exports that answer a denied call wrongly',
    message: 'Expected values to be strictly deep-equal',
    result: await verifyCredentials(
      await tampered(packedArchive('credentials'), 'credentials-denial', (root) => {
        const file = join(root, 'dist/outbound.js');
        const text = readFileSync(file, 'utf8');
        writeFileSync(file, text.replaceAll("fail('forbidden')", "fail('not-found')"));
      }),
    ),
  },
  {
    failure: 'a secret planted in the Storage archive beside credentials',
    message: 'Secret-shaped value in dist/index.js',
    result: await verifyCredentials(
      packedArchive('credentials'),
      await tampered(
        packedArchive('storage'),
        'storage-secret',
        append('dist/index.js', secretComment),
      ),
    ),
  },
];

const refused = [
  {
    failure: 'a removed export',
    message: 'Missing export: ./sign-in-store',
    tarball: await tampered(archive, 'removed-export', (root) =>
      editManifest(root, (manifest) => {
        delete (manifest['exports'] as Record<string, unknown>)['./sign-in-store'];
      }),
    ),
  },
  {
    failure: 'a stale archive',
    message: 'Stale archive: its integrity is not the one the candidate recorded',
    tarball: await tampered(archive, 'stale', append('dist/index.js', '// later\n')),
  },
  {
    failure: 'a wrong version',
    message: `Wrong version: the archive is 9.9.9, the candidate is ${version}`,
    tarball: await tampered(archive, 'wrong-version', (root) =>
      editManifest(root, (manifest) => {
        manifest['version'] = '9.9.9';
      }),
    ),
  },
];
const refusedResults = [];
// Without a receipt the archive is installed, and the root's installed modules are walked.
refusedResults.push({
  failure: 'a portable module that uses a Node global',
  message: "Cannot find name 'Buffer'",
  result: await run(
    [
      ...verifier,
      'model-connections',
      await tampered(
        archive,
        'host-global',
        append('dist/discovery.js', "export const planted = () => Buffer.from('a');\n"),
      ),
    ],
    clone,
  ),
});
for (const { failure, message, tarball } of refused) {
  const result = await run(
    [...verifier, 'model-connections', tarball, '--receipt', receiptPath],
    clone,
  );
  refusedResults.push({ failure, message, result });
}

// The tree moves past the commit the receipt names.
const identity = ['-c', 'user.name=candidate', '-c', 'user.email=candidate@example.invalid'];
await succeed(['git', ...identity, 'commit', '--quiet', '--allow-empty', '-m', 'later'], clone);
const laterHead = await headOf(clone);
const movedSince = await run(
  [...verifier, 'model-connections', archive, '--receipt', receiptPath],
  clone,
);

writeFileSync(join(clone, 'untracked.txt'), 'not committed\n');
const dirtyDirectory = join(output, 'dirty');
const dirty = await run(packCommand(dirtyDirectory), clone);
const dirtyDirectoryWritten = existsSync(dirtyDirectory);
const misused = await run([...verifier, 'armorer', '--pack', version], clone);
const packedAndGiven = await run(
  [...verifier, 'model-connections', archive, '--pack', version],
  clone,
);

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
    'test-file',
    (root) => writeFileSync(join(root, 'dist/resolver.test.js'), ''),
    'Test file in the archive: dist/resolver.test.js',
  ],
  [
    'application-source',
    (root) => {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src/application.ts'), '');
    },
    'Unexpected file in the archive: src/application.ts',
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
    append('dist/index.js', secretComment),
    'Secret-shaped value in dist/index.js',
  ],
  [
    'unresolved-declaration',
    append('dist/index.d.ts', absentType),
    'Unresolved specifier "./absent.js" in dist/index.d.ts',
  ],
];
const otherResults = [];
for (const [name, change, message] of otherFailures) {
  const tarball = await tampered(archive, name, change);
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

test('an edited generated declaration in the tree does not reach the archive', () => {
  expect(shippedDeclaration).not.toContain('plantedDeclaration');
});

test('a source edit during packing does not reach the archive', () => {
  expect(editedSource.exitCode, editedSource.stderr).toBe(0);
  expect(editedSource.stdout).toContain(`source SHA: ${head}`);
  expect(shippedSource).not.toContain('addedDuringPacking');
});

test('the same commit packs to the same integrity', () => {
  expect(editedReceipt.integrity).toBe(receipt.integrity);
});

test('an interrupted --pack removes its checkout and writes no receipt', () => {
  expect(interrupted.exitCode).not.toBe(0);
  expect(interrupted.stderr).toContain('Interrupted by SIGINT: no candidate was made');
  expect(interruptedLeft).toEqual({ checkouts: [], receipt: false });
});

test('a --pack that fails in its checkout leaves no checkout, receipt or worktree', () => {
  expect(failed.exitCode).not.toBe(0);
  expect(failed.stderr).toContain('pack-agent-library-release.ts');
  expect(failedLeft).toEqual({ checkouts: [], receipt: false });
  expect(worktreesAfter).toBe(worktreesBefore);
});

test('the optional Bungalow integration runs once its packed libraries are installed', () => {
  expect(integration.exitCode, integration.stderr).toBe(0);
});

test('the packed credential exports compile and run on Node and Bun', () => {
  expect(credentials.exitCode, credentials.stderr).toBe(0);
});

for (const { failure, message, result } of [...credentialsRefusals, ...refusedResults]) {
  test(`verification refuses ${failure}`, () => {
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(message);
    // A matched value never reaches the output.
    expect(result.stdout + result.stderr).not.toContain(secretValue);
  });
}

test('verification refuses a candidate packed from an earlier commit', () => {
  expect(movedSince.exitCode).not.toBe(0);
  expect(movedSince.stderr).toContain(
    `Stale archive: it was packed from ${head}, and the tree is at ${laterHead}`,
  );
});

test('--pack refuses a dirty tree and reports no commit', () => {
  expect(dirty.exitCode).not.toBe(0);
  expect(dirty.stderr).toContain('The tree is dirty');
  expect(dirty.stderr).toContain('untracked.txt');
  expect(dirty.stdout).not.toContain('source SHA:');
  expect(dirtyDirectoryWritten).toBe(false);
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
  const entry = join(directory, 'entry.js');
  const reached = join(directory, 'reached.js');
  writeFileSync(entry, "export * from './reached.js';\n");
  writeFileSync(
    reached,
    '// window.name is only a comment\nexport const at = URL.canParse("a:");\n',
  );
  expect(await assertPortableModuleGraph(entry)).toHaveLength(2);
  writeFileSync(reached, "import 'node:fs';\n");
  expect(await throwingRejectionOf(assertPortableModuleGraph(entry))).toThrow(
    'The portable entry imports "node:fs"',
  );
  for (const [use, name] of [
    ['window.name', 'window'],
    ["Buffer.from('a')", 'Buffer'],
    ['process.env', 'process'],
    ['Bun.version', 'Bun'],
    ['__dirname', '__dirname'],
  ] as const) {
    writeFileSync(reached, `export const value = () => ${use};\n`);
    expect(await throwingRejectionOf(assertPortableModuleGraph(entry))).toThrow(
      `Cannot find name '${name}'`,
    );
  }
});
