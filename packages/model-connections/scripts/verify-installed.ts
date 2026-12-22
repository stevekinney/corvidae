/**
 * The installed-package check of `@lostgradient/model-connections` (COR-3240). A Node consumer and a
 * Bun consumer outside the repository compile and run the same allowed and denied fixtures with
 * Bungalow absent, the root entry loads in a real workerd, and, given the packed Bungalow, the
 * integration that failed without it then runs.
 */
import { $ } from 'bun';
import { deepStrictEqual } from 'node:assert';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { catalog } from '../../../package.json';
import { withWorker } from '../../../testing/workerd/src/index.ts';

const typescriptCompiler = Bun.resolveSync('typescript/bin/tsc', import.meta.dir);

// Runs unchanged under Node, Bun and workerd: it imports the root entry and nothing else.
const connectionFixtures = `
import {
  createModelConnectionResolver,
  parseModelConnection,
  type ConnectionAuthority,
  type ModelConnection,
} from '@lostgradient/model-connections';

const connection: ModelConnection = {
  version: 1,
  id: 'connection-1',
  workspace: 'workspace-1',
  owner: 'user',
  ownerId: 'user-1',
  audience: 'deployment-1',
  runtime: 'hosted',
  auth: 'api-key',
  billing: 'api-key',
  purpose: 'model-inference',
  reference: 'reference-1',
  revision: 2,
};

export async function runConnectionFixtures(): Promise<string[]> {
  let reads = 0;
  const authority: ConnectionAuthority = {
    lookup: async () => ({ memberOfWorkspace: true, grantedOrganizations: [], connection }),
  };
  const resolver = createModelConnectionResolver({
    authority,
    readCredential: async () => {
      reads += 1;
      return 'throwaway';
    },
  });
  const request = {
    principal: 'user-1',
    workspace: 'workspace-1',
    operation: 'model.invoke',
    deployment: 'deployment-1',
  };
  const allowed = await resolver.resolve(connection, request);
  if (!allowed.ok || allowed.handle.reveal() !== 'throwaway') {
    throw new Error('The allowed connection was refused');
  }
  const results = ['allowed:' + allowed.handle.mode];
  for (const [supplied, asked] of [
    [connection, { ...request, principal: 'user-2' }],
    [connection, { ...request, workspace: 'workspace-2' }],
    [{ ...connection, revision: 1 }, request],
  ] as const) {
    const denied = await resolver.resolve(supplied, asked);
    results.push(denied.ok ? 'admitted' : 'denied:' + denied.reason);
  }
  const contradictory = parseModelConnection({ ...connection, auth: 'none' });
  results.push(contradictory.ok ? 'admitted' : 'rejected:' + contradictory.issues[0]?.code);
  results.push('credential reads: ' + reads);
  return results;
}
`;

const credentialFixtures = `
import {
  createBungalowRecordStore,
  createSealedCredentialStore,
  CredentialStoreError,
} from '@lostgradient/model-connections/credential-store';
import {
  createFakeRecordStore,
  runCredentialStoreConformance,
} from '@lostgradient/model-connections/credential-store/testing';

async function refusal(work: () => unknown): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof CredentialStoreError) return 'refused:' + error.code;
    return error instanceof Error ? error.message : 'threw a non-error';
  }
  return 'admitted';
}

export async function runCredentialFixtures(): Promise<string[]> {
  const subject = createFakeRecordStore('versioned');
  const report = await runCredentialStoreConformance(subject);
  // Both refusals happen before anything is sealed or opened, so no key is ever used.
  const keys = { current: { keyId: 'unused', cryptoKey: undefined as never } };
  const readOnly = createSealedCredentialStore({
    records: createFakeRecordStore('read-only').records,
    keys,
    workspaceId: 'workspace-1',
  });
  return [
    'conformance failures: ' + JSON.stringify(report.failed),
    await refusal(() => readOnly.read('outbound-credentials:user-1:workspace-2:provider:one')),
    await refusal(() =>
      readOnly.write('outbound-credentials:user-1:workspace-1:provider:one', {}, undefined),
    ),
    await refusal(() => createBungalowRecordStore(undefined as never)),
  ];
}
`;

const main = `
import * as root from '@lostgradient/model-connections';
import * as account from '@lostgradient/model-connections/chatgpt-account';
import * as store from '@lostgradient/model-connections/credential-store';
import * as storeTesting from '@lostgradient/model-connections/credential-store/testing';
import * as signIn from '@lostgradient/model-connections/sign-in-store';
import * as testing from '@lostgradient/model-connections/testing';
import { runConnectionFixtures } from './connection-fixtures.js';
import { runCredentialFixtures } from './credential-fixtures.js';

console.log(
  JSON.stringify({
    entries: [root, account, store, storeTesting, signIn, testing].map(
      (entry) => Object.keys(entry).length > 0,
    ),
    connections: await runConnectionFixtures(),
    credentials: await runCredentialFixtures(),
  }),
);
`;

// The optional integration: a host opens a Bungalow home and keeps a sealed credential in it.
const bungalowFixture = `
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquirePortableLock, openLocalBungalow } from '@lostgradient/bungalow';
import {
  createBungalowRecordStore,
  createSealedCredentialStore,
  createWriteSerializer,
} from '@lostgradient/model-connections/credential-store';

// The packed library inlines Cryptography, so a consumer reaches no key generator of its own.
const cryptoKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
  'encrypt',
  'decrypt',
]);

const root = mkdtempSync(join(tmpdir(), 'model-connections-home-'));
const home = await openLocalBungalow({ name: 'candidate', root, acquireLock: acquirePortableLock });
try {
  const credentials = createSealedCredentialStore({
    records: createBungalowRecordStore(home, {
      serializer: createWriteSerializer(),
      exclusiveHomeLock: true,
    }),
    keys: { current: { keyId: 'candidate', cryptoKey } },
    workspaceId: 'workspace-1',
  });
  const key = 'outbound-credentials:user-1:workspace-1:provider:one';
  const written = await credentials.write(key, { kind: 'throwaway' }, undefined);
  const stored = await credentials.read(key);
  console.log(JSON.stringify({ written: written.ok, stored: stored?.value }));
} finally {
  home.close();
  rmSync(root, { recursive: true, force: true });
}
`;

const worker = `
import { runConnectionFixtures } from './connection-fixtures.js';

export default { fetch: async () => Response.json(await runConnectionFixtures()) };
`;

export const expectedConnections = [
  'allowed:api-key',
  'denied:not-granted',
  'denied:foreign-workspace',
  'denied:stale-revision',
  'rejected:contradictory-combination',
  'credential reads: 1',
];

const expected = {
  entries: [true, true, true, true, true, true],
  connections: expectedConnections,
  credentials: [
    'conformance failures: []',
    'refused:workspace-mismatch',
    'refused:read-only',
    'This adapter needs an open home from the optional @lostgradient/bungalow package. Install it and pass the home it opens.',
  ],
};

// Names that would tie the portable entry to one host. Comments are stripped before the search.
const hostGlobals = /\b(?:Bun|window|document|localStorage|sessionStorage|navigator)\s*[.[]/u;

/**
 * Walks the modules an installed entry loads and fails unless every one is a relative file of the
 * package: no Bun, Node or filesystem module, no dependency and no browser or Bun global.
 */
export async function assertPortableModuleGraph(entry: string): Promise<string[]> {
  const transpiler = new Bun.Transpiler({ loader: 'js' });
  const seen = new Set<string>();
  const queue = [resolve(entry)];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await Bun.file(file).text();
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('.')) {
        throw new Error(`The portable entry imports "${fileName}" from ${file}`);
      }
      queue.push(join(dirname(file), fileName));
    }
    const used = hostGlobals.exec(transpiler.transformSync(source));
    if (used) throw new Error(`The portable entry uses "${used[0]}" in ${file}`);
  }
  return [...seen];
}

async function writeFixtures(consumer: string): Promise<void> {
  const files = {
    'connection-fixtures.ts': connectionFixtures,
    'credential-fixtures.ts': credentialFixtures,
    'main.ts': main,
    'bungalow.ts': bungalowFixture,
  };
  for (const [name, source] of Object.entries(files)) {
    await Bun.write(join(consumer, name), source);
  }
}

/** Type-checks and emits the given files against the installed declarations, skipping none. */
async function compile(consumer: string, include: string[]): Promise<void> {
  await Bun.write(
    join(consumer, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        skipLibCheck: false,
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        lib: ['es2023', 'dom'],
        types: ['node'],
        outDir: 'out',
        rootDir: '.',
      },
      include,
    }),
  );
  await $`node ${typescriptCompiler} -p tsconfig.json`.cwd(consumer);
}

/** Runs the Bungalow fixture without Bungalow and requires the failure to name the package. */
async function assertBungalowAbsent(consumer: string, command: string[]): Promise<void> {
  if (await Bun.file(join(consumer, 'node_modules/@lostgradient/bungalow/package.json')).exists()) {
    throw new Error('Bungalow is installed in a consumer that never asked for it');
  }
  const run = await $`${command}`.cwd(consumer).quiet().nothrow();
  const output = run.stderr.toString();
  if (
    run.exitCode === 0 ||
    !/Cannot find (?:package|module) '@lostgradient\/bungalow/u.test(output)
  ) {
    throw new Error(`Using Bungalow without it did not fail by name: ${run.exitCode}\n${output}`);
  }
}

async function exerciseRuntime(
  consumer: string,
  run: (file: string) => string[],
  integration: readonly string[],
  install: (tarballs: readonly string[]) => Promise<unknown>,
): Promise<void> {
  const output: unknown = JSON.parse(await $`${run('main')}`.cwd(consumer).text());
  deepStrictEqual(output, expected);
  await assertBungalowAbsent(consumer, run('bungalow'));
  if (integration.length === 0) return;
  await install(integration);
  await compile(consumer, ['bungalow.ts']);
  deepStrictEqual(JSON.parse(await $`${run('bungalow')}`.cwd(consumer).text()), {
    written: true,
    stored: { kind: 'throwaway' },
  });
}

export async function verifyInstalledModelConnections(
  consumer: string,
  tarball: string,
  integration: readonly string[],
): Promise<void> {
  const nodeTypes = '@types/node@' + catalog['@types/node'];
  const npmInstall = (packages: readonly string[]) =>
    $`npm install --ignore-scripts --no-audit --no-fund ${[...packages]}`.cwd(consumer);

  // Node: the npm-installed consumer compiles the fixtures and runs what the compiler emitted.
  await npmInstall([nodeTypes]);
  await writeFixtures(consumer);
  await compile(consumer, ['main.ts']);
  // The Bungalow fixture cannot type-check without Bungalow; its JavaScript is emitted regardless.
  await Bun.write(
    join(consumer, 'out/bungalow.js'),
    ts.transpileModule(bungalowFixture, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText,
  );
  await assertPortableModuleGraph(
    join(consumer, 'node_modules/@lostgradient/model-connections/dist/index.js'),
  );

  // workerd, with no compatibility flag, so no Node builtin is there to lean on.
  await Bun.write(join(consumer, 'worker.ts'), worker);
  const workingDirectory = process.cwd();
  // Miniflare resolves the Worker's module path against the working directory, and on macOS the
  // temporary directory is a symbolic link.
  const realConsumer = await realpath(consumer);
  process.chdir(realConsumer);
  try {
    deepStrictEqual(
      await withWorker(
        {
          entry: join(realConsumer, 'worker.ts'),
          exactCompatibilityFlags: true,
          compatibilityFlags: [],
        },
        async ({ dispatchFetch }) => (await dispatchFetch('https://example.test/')).json(),
      ),
      expectedConnections,
    );
  } finally {
    process.chdir(workingDirectory);
  }

  await exerciseRuntime(consumer, (file) => ['node', `out/${file}.js`], integration, npmInstall);

  // Bun: its own install of the same archive, type-checked and then run from source.
  const bunConsumer = await mkdtemp(join(tmpdir(), 'corvidae-model-connections-bun-'));
  try {
    await Bun.write(join(bunConsumer, 'package.json'), '{"private":true,"type":"module"}');
    const bunAdd = (packages: readonly string[]) =>
      $`bun add --no-cache --ignore-scripts ${[...packages]}`.cwd(bunConsumer).quiet();
    await bunAdd([tarball, nodeTypes]);
    await writeFixtures(bunConsumer);
    await compile(bunConsumer, ['main.ts']);
    // Bungalow names Hoard at a version no registry has, and Bun asks the registry for it even
    // with the Hoard archive beside it, unless the consumer overrides it with that archive.
    const bunAddIntegration = async (packages: readonly string[]) => {
      const manifestPath = join(bunConsumer, 'package.json');
      const manifest = (await Bun.file(manifestPath).json()) as Record<string, unknown>;
      const overrides = await Promise.all(
        packages.map(async (file) => {
          const packed = await $`tar -xOzf ${file} package/package.json`.quiet().json();
          return [(packed as { name: string }).name, 'file:' + file] as const;
        }),
      );
      await Bun.write(
        manifestPath,
        JSON.stringify({ ...manifest, overrides: Object.fromEntries(overrides) }),
      );
      await bunAdd(packages);
    };
    await exerciseRuntime(
      bunConsumer,
      (file) => ['bun', `${file}.ts`],
      integration,
      bunAddIntegration,
    );
  } finally {
    await rm(bunConsumer, { recursive: true, force: true });
  }
}
