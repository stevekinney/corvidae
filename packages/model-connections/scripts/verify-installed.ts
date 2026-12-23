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
import { addWithBun, compileConsumer } from '../../../scripts/agent-library-consumer.ts';
import { withWorker } from '../../../testing/workerd/src/index.ts';

// Runs unchanged under Node, Bun and workerd: it imports the root entry and nothing else.
const connectionFixtures = `
import {
  createMemoryDiscoveryCache,
  createModelConnectionResolver,
  createModelDiscovery,
  createProviderAdmission,
  parseModelConnection,
  type AdmissionRequest,
  type AdmissionSnapshot,
  type ConnectionAuthority,
  type DiscoverySnapshot,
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

/** The billing policy: admission takes payer and mode from the host's records, never the caller. */
export async function runBillingFixtures(): Promise<string[]> {
  let reads = 0;
  const request: AdmissionRequest = {
    principal: 'user-1',
    workspace: 'workspace-1',
    operation: 'model.invoke',
    deployment: 'deployment-1',
    workload: 'interactive',
    environment: 'saas',
    mode: 'api-key',
    billing: 'api-key',
    selectionId: 'selection-1',
  };
  const snapshot: AdmissionSnapshot = {
    capability: {
      provider: 'provider',
      provenance: 'Throwaway fixture',
      deployments: ['saas'],
      workloads: ['interactive'],
      grants: [],
      billing: ['api-key'],
      modes: ['api-key'],
    },
    environment: 'saas',
    workload: 'interactive',
    grants: [],
    principalRestriction: {},
    installationRestriction: {},
    selection: {
      selectionId: 'selection-1',
      connectionId: connection.id,
      mode: 'api-key',
      billing: 'api-key',
      accountId: 'account-1',
      generation: 1,
    },
    accountId: 'account-1',
    generation: 1,
    blockedThroughGeneration: 0,
  };
  const admit = async (asked: AdmissionRequest, held: AdmissionSnapshot) => {
    const { record } = await createProviderAdmission({
      authority: {
        lookup: async () => ({ memberOfWorkspace: true, grantedOrganizations: [], connection }),
      },
      admission: { lookup: async () => held },
      failures: { recordFailure: async () => {} },
      readCredential: async () => {
        reads += 1;
        return 'throwaway';
      },
    }).admit(connection, asked);
    return record.outcome + ':' + record.reason + ':' + record.billing;
  };
  return [
    await admit(request, snapshot),
    await admit({ ...request, billing: 'plan' }, snapshot),
    await admit(request, {
      ...snapshot,
      installationRestriction: { billing: [] },
    }),
    await admit(request, { ...snapshot, selection: null }),
    'credential reads: ' + reads,
  ];
}

/** Account discovery: the host's view of the account decides what a catalog read may answer. */
export async function runDiscoveryFixtures(): Promise<string[]> {
  let providerCalls = 0;
  const signedIn: DiscoverySnapshot = {
    memberOfWorkspace: true,
    grantedOrganizations: [],
    connection,
    accountId: 'account-1',
    signedIn: true,
    epoch: 'epoch-1',
    deploymentAvailable: true,
  };
  const discover = async (held: DiscoverySnapshot) => {
    const result = await createModelDiscovery({
      authority: { lookup: async () => held },
      provider: {
        discover: async () => {
          providerCalls += 1;
          return { models: [{ id: 'model-a', capabilities: ['chat'] }], health: 'healthy' };
        },
      },
      cache: createMemoryDiscoveryCache(),
      clock: { now: () => 1_000 },
      freshForMilliseconds: 60_000,
      quotaStaleAfterMilliseconds: 60_000,
    }).read(connection, {
      principal: 'user-1',
      workspace: 'workspace-1',
      operation: 'model.list',
      deployment: 'deployment-1',
    });
    if (!result.ok) return result.failure + (result.reason === undefined ? '' : ':' + result.reason);
    const { status, models, quota } = result.catalog;
    return status + ':' + models.map((model) => model.id).join() + ':quota ' + quota.state;
  };
  return [
    await discover(signedIn),
    await discover({ ...signedIn, signedIn: false }),
    await discover({ ...signedIn, memberOfWorkspace: false }),
    'provider calls: ' + providerCalls,
  ];
}
`;

const credentialFixtures = `
import {
  createBungalowRecordStore,
  createSealedCredentialStore,
  CredentialStoreError,
  type SealedRecordStore,
} from '@lostgradient/model-connections/credential-store';

type StoredRecords = Map<string, { text: string; revision: string }>;

function memoryRecords(writable: boolean, records: StoredRecords = new Map()): SealedRecordStore {
  return {
    writable,
    versioned: true,
    read: async (name) => records.get(name),
    write: async (name, text, expected) => {
      const current = records.get(name);
      if ((current?.revision ?? null) !== expected) return { outcome: 'conflict' };
      const revision = String(Number(expected ?? 0) + 1);
      records.set(name, { text, revision });
      return { outcome: 'committed', revision };
    },
  };
}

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
  const generateKey = () =>
    crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const cryptoKey = await generateKey();
  const otherKey = await generateKey();
  const stored: StoredRecords = new Map();
  const open = (writable: boolean, key = cryptoKey) =>
    createSealedCredentialStore({
      records: memoryRecords(writable, stored),
      keys: { current: { keyId: 'candidate', cryptoKey: key } },
      workspaceId: 'workspace-1',
    });
  const key = 'outbound-credentials:user-1:workspace-1:provider:one';
  const credentials = open(true);
  await credentials.write(key, { kind: 'throwaway' }, undefined);
  return [
    'allowed: ' + JSON.stringify((await credentials.read(key))?.value),
    // Sealed: the stored text hides the secret, and the same key name with other key bytes reads none.
    'records: ' + stored.size,
    'in plain text: ' + [...stored.values()].some(({ text }) => text.includes('throwaway')),
    'under another key: ' + JSON.stringify((await open(true, otherKey).read(key))?.value),
    await refusal(() => credentials.read('outbound-credentials:user-1:workspace-2:provider:one')),
    await refusal(() => open(false).write(key, {}, undefined)),
    await refusal(() => createBungalowRecordStore(undefined as never)),
  ];
}
`;

const main = `
import * as root from '@lostgradient/model-connections';
import * as account from '@lostgradient/model-connections/chatgpt-account';
import * as store from '@lostgradient/model-connections/credential-store';
import * as signIn from '@lostgradient/model-connections/sign-in-store';
import {
  runBillingFixtures,
  runConnectionFixtures,
  runDiscoveryFixtures,
} from './connection-fixtures.js';
import { runCredentialFixtures } from './credential-fixtures.js';

console.log(
  JSON.stringify({
    entries: [root, account, store, signIn].map(
      (entry) => Object.keys(entry).length > 0,
    ),
    connections: await runConnectionFixtures(),
    billing: await runBillingFixtures(),
    discovery: await runDiscoveryFixtures(),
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

// Listing the root's namespace keeps every export in the bundle, so workerd loads every module the
// entry has, not only the ones the fixtures call.
const worker = `
import * as root from '@lostgradient/model-connections';
import {
  runBillingFixtures,
  runConnectionFixtures,
  runDiscoveryFixtures,
} from './connection-fixtures.js';

export default {
  fetch: async () =>
    Response.json({
      exports: Object.keys(root).sort(),
      connections: await runConnectionFixtures(),
      billing: await runBillingFixtures(),
      discovery: await runDiscoveryFixtures(),
    }),
};
`;

const expectedConnections = [
  'allowed:api-key',
  'denied:not-granted',
  'denied:foreign-workspace',
  'denied:stale-revision',
  'rejected:contradictory-combination',
  'credential reads: 1',
];

const expectedBilling = [
  'admitted:admitted:api-key',
  'denied:claim-mismatch:api-key',
  'denied:restricted-by-installation:api-key',
  'denied:missing-selection:api-key',
  'credential reads: 1',
];

const expectedDiscovery = [
  'fresh:model-a:quota unknown',
  'signed-out',
  'refused:not-a-member',
  'provider calls: 1',
];

const expected = {
  entries: [true, true, true, true],
  connections: expectedConnections,
  billing: expectedBilling,
  discovery: expectedDiscovery,
  credentials: [
    'allowed: {"kind":"throwaway"}',
    'records: 1',
    'in plain text: false',
    'under another key: null',
    'refused:workspace-mismatch',
    'refused:read-only',
    'This adapter needs an open home from the optional @lostgradient/bungalow package. Install it and pass the home it opens.',
  ],
};

/**
 * Fails when the modules name a global a Worker lacks. TypeScript checks them with the language and
 * the Web Worker globals alone, so `Buffer`, `process`, `require`, `Bun`, `window` and their like are
 * names it cannot find, wherever they are used and however they are spelled.
 */
function assertNoHostGlobals(files: string[]): void {
  const program = ts.createProgram(files, {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    lib: ['lib.es2023.d.ts', 'lib.webworker.d.ts'],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  });
  for (const file of files) {
    for (const diagnostic of program.getSemanticDiagnostics(program.getSourceFile(file))) {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
      if (message.startsWith('Cannot find name')) {
        throw new Error(`The portable entry uses a host global in ${file}: ${message}`);
      }
    }
  }
}

/**
 * Walks the modules an installed entry loads and fails unless every one is a relative file of the
 * package: no Bun, Node or filesystem module, no dependency and no Node, Bun or page global.
 */
export async function assertPortableModuleGraph(entry: string): Promise<string[]> {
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
  }
  assertNoHostGlobals([...seen]);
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
  await compileConsumer(consumer, ['bungalow.ts']);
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
  await compileConsumer(consumer, ['main.ts']);
  // The Bungalow fixture cannot type-check without Bungalow; its JavaScript is emitted regardless.
  await Bun.write(
    join(consumer, 'out/bungalow.js'),
    ts.transpileModule(bungalowFixture, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText,
  );
  const rootEntry = join(consumer, 'node_modules/@lostgradient/model-connections/dist/index.js');
  await assertPortableModuleGraph(rootEntry);
  const rootExports = Object.keys((await import(rootEntry)) as object).sort();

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
      {
        exports: rootExports,
        connections: expectedConnections,
        billing: expectedBilling,
        discovery: expectedDiscovery,
      },
    );
  } finally {
    process.chdir(workingDirectory);
  }

  await exerciseRuntime(consumer, (file) => ['node', `out/${file}.js`], integration, npmInstall);

  // Bun: its own install of the same archive, type-checked and then run from source.
  const bunConsumer = await mkdtemp(join(tmpdir(), 'corvidae-model-connections-bun-'));
  try {
    await Bun.write(join(bunConsumer, 'package.json'), '{"private":true,"type":"module"}');
    await addWithBun(bunConsumer, [tarball, nodeTypes]);
    await writeFixtures(bunConsumer);
    await compileConsumer(bunConsumer, ['main.ts']);
    await exerciseRuntime(
      bunConsumer,
      (file) => ['bun', `${file}.ts`],
      integration,
      (packages) => addWithBun(bunConsumer, packages),
    );
  } finally {
    await rm(bunConsumer, { recursive: true, force: true });
  }
}
