/**
 * COR-3276: `doctor` in process, over a real home, real records and real secret files. Every case
 * starts from a paired home with one connected account, damages it, and runs both formats. Both
 * streams are searched for every planted value, and the home is compared byte for byte.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import {
  credentialSecretName,
  SEALED_CREDENTIAL_VERSION,
} from '@lostgradient/model-connections/credential-store';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import {
  decodeEnrollmentRecord,
  encodeEnrollmentRecord,
  ENROLLMENT_STORAGE_KEY,
  type EnrollmentBinding,
  type EnrollmentRecord,
} from '@lostgradient/worker-host';

import type { CommandLineDependencies } from './command-line.ts';
import { emptySealingKey } from './connection-installation.test-support.ts';
import { accountDigest } from './connection-session.ts';
import { createProviderWorld, secretsOf } from './connection.test-support.ts';
import { controllerPaths } from './controller-client.ts';
import { makeRecordNewer } from './home-fixture.test-support.ts';
import type { HostProbes } from './host-profile.ts';
import { createPairingController, ownerId, scopeId } from './pairing-controller.test-support.ts';
import {
  expectUntouched,
  nothingLive,
  picture,
  reportSchema,
  type Report,
} from './worker-doctor.test-support.ts';
import {
  freshDirectory,
  invoke,
  personalMachine,
  processTable,
  removeFreshDirectories,
} from './worker.test-support.ts';

const origin = 'https://control.example.test';
const apiKey = 'sk-CANARY-api-key-0000000000';
const machineSecret = 'CANARY-machine-secret';
const controllerText = 'CANARY-controller-text';
const holder = 4242;
const otherIdentifier = '30000000-0000-4000-8000-000000000001';

/** Directories made unreadable, restored so they can be removed. */
const restored: string[] = [];
afterEach(() => {
  for (const path of restored.splice(0)) chmodSync(path, 0o700);
  removeFreshDirectories();
});

function seal(path: string, mode = 0o000): void {
  restored.push(path);
  chmodSync(path, mode);
}

/** An error that carries a canary at every depth a message could be read from. */
function planted(): Error {
  return new Error('CANARY-error-message', {
    cause: new Error('CANARY-error-cause', { cause: 'CANARY-error-deep' }),
  });
}

type Overrides = Partial<CommandLineDependencies>;

async function createWorld() {
  const root = freshDirectory('doctor');
  const userHome = join(root, 'CANARY-user-home');
  mkdirSync(userHome);
  const home = join(root, 'CANARY-home-segment');
  const controller = createPairingController();
  const provider = await createProviderWorld();
  provider.browser.subject = 'CANARY-account';
  const state: { probes: HostProbes; respond: (request: Request) => Promise<Response> } = {
    probes: personalMachine,
    respond: controller.handle,
  };
  /** Every request a `doctor` run made, to the controller or to a provider. */
  const requests: Request[] = [];
  let providerRequests = 0;
  const canaries = new Set<string>([
    'CANARY',
    apiKey,
    accountDigest(apiKey),
    machineSecret,
    controllerText,
    ownerId,
    scopeId,
    origin,
    'control.example.test',
    root,
  ]);

  const setupDependencies = (): Overrides & { userHome: string } => ({
    userHome,
    transport: controller.handle,
    input: {
      isTerminal: true,
      readTerminal: async (prompt) =>
        prompt.startsWith('Type yes') ? 'yes' : controller.issue('pair'),
      readProtected: async () => `${apiKey}\n`,
      end: () => undefined,
    },
    pairing: {
      createCredential: async () => ({ keyId: crypto.randomUUID(), secret: machineSecret }),
    },
    connections: {
      fetch: (input, init) => provider.fetch(input, init),
      openPage: (page) => provider.openPage(page),
      wait: () => Promise.resolve(),
      probes: personalMachine,
    },
  });

  async function command(argumentList: readonly string[], at = home): Promise<void> {
    const result = await invoke([...argumentList, '--home', at], setupDependencies());
    expect([result.code, result.errors]).toEqual([0, expect.any(String)]);
  }

  const databasePath = join(home, 'enrollment.sqlite');

  async function record(): Promise<EnrollmentRecord> {
    using storage = new BunSQLiteStorage(databasePath);
    const bytes = await storage.get(ENROLLMENT_STORAGE_KEY);
    const decoded = decodeEnrollmentRecord(bytes!);
    if (!decoded.ok) throw new Error(decoded.code);
    return decoded.record;
  }

  async function writeBytes(bytes: Uint8Array): Promise<void> {
    using storage = new BunSQLiteStorage(databasePath);
    await storage.put(ENROLLMENT_STORAGE_KEY, bytes);
  }

  async function change(edit: (found: EnrollmentRecord) => Partial<EnrollmentRecord>) {
    const found = await record();
    await writeBytes(encodeEnrollmentRecord({ ...found, ...edit(found) }));
  }

  /** The active binding the baseline pairing left. */
  async function active() {
    const { binding } = await record();
    if (binding.state !== 'active') throw new Error(binding.state);
    return binding;
  }

  async function secretFile(): Promise<string> {
    const { secretReference } = await active();
    return join(home, 'secrets', secretReference.split('/')[1]!);
  }

  const sealedDirectory = join(home, 'model-connections', 'secrets');
  const sealedRecords = () =>
    readdirSync(sealedDirectory).filter((name) => name.startsWith('sealed-credential-'));

  /** The sealed record holding the OpenAI key. */
  async function apiKeyRecordPath(): Promise<string> {
    const installation = JSON.parse(readFileSync(join(home, 'installation.json'), 'utf8')) as {
      installationId: string;
    };
    const workspaceId = readFileSync(
      join(home, 'model-connections', 'deployment-id'),
      'utf8',
    ).trim();
    return join(
      sealedDirectory,
      credentialSecretName({
        ownerId: installation.installationId,
        workspaceId,
        provider: 'openai',
        connectionId: 'api-key',
      }),
    );
  }

  /** Runs `doctor`, counting every request it makes. */
  function run(argumentList: readonly string[], overrides: Overrides = {}) {
    const { transport: respond, ...rest } = overrides;
    return invoke(['doctor', ...argumentList], {
      userHome,
      transport: (request) => {
        requests.push(request.clone());
        return respond === undefined ? state.respond(request) : respond(request);
      },
      connections: {
        fetch: () => {
          providerRequests += 1;
          return Promise.reject(planted());
        },
        openPage: () => Promise.reject(planted()),
        probes: state.probes,
      },
      ...rest,
    });
  }

  function expectNoCanary(text: string): void {
    for (const canary of canaries) if (canary !== '') expect(text).not.toContain(canary);
  }

  async function collectCanaries(): Promise<void> {
    for (const secret of secretsOf(provider)) canaries.add(secret);
    const found = await record().catch(() => undefined);
    const binding = found?.binding;
    if (binding && 'keyId' in binding) {
      canaries.add(binding.keyId);
      canaries.add(binding.secretReference.split('/')[1]!);
    }
    try {
      const stored = JSON.parse(
        readFileSync(join(sealedDirectory, 'worker-connection-key'), 'utf8'),
      ) as { key: string };
      canaries.add(stored.key);
    } catch {
      // No sealing key in this case.
    }
  }

  await command(['init']);
  writeFileSync(join(home, 'CANARY-stray'), 'CANARY-stray-contents');
  await command(['pair', '--origin', origin, '--scope', scopeId]);
  await command(['connect', '--provider', 'openai', '--key-stdin']);
  await collectCanaries();

  return {
    root,
    home,
    userHome,
    controller,
    provider,
    state,
    requests,
    providerRequests: () => providerRequests,
    command,
    databasePath,
    record,
    writeBytes,
    change,
    active,
    secretFile,
    sealedDirectory,
    sealedRecords,
    apiKeyRecordPath,
    run,
    collectCanaries,
    expectNoCanary,
  };
}

type World = Awaited<ReturnType<typeof createWorld>>;

/** How one case runs `doctor`: the home flag unless it says otherwise, and any port it replaces. */
type Runtime = { readonly home?: string | null; readonly overrides?: Overrides };

type Expected = {
  readonly installation?: Report['installation']['state'];
  readonly guard?: Report['guard'];
  readonly pairing?: Report['pairing']['state'];
  readonly credential?: Report['pairing']['credential'];
  readonly revocation?: Report['pairing']['revocation'];
  readonly host?: Report['runtime']['host'];
  readonly connections?: Report['connections']['state'];
  readonly entries?: Readonly<Report['connections']['entries']>;
  readonly findings: readonly string[];
  readonly code: number;
};

type Case = {
  readonly name: string;
  readonly damage: (world: World) => Promise<Runtime | void> | Runtime | void;
  readonly expected: Expected;
};

const present: Report['connections']['entries'] = [{ provider: 'openai', record: 'present' }];

const healthy = {
  installation: 'present',
  guard: 'free',
  pairing: 'active',
  credential: 'present',
  revocation: 'not_applicable',
  host: 'personal-machine',
  connections: 'read',
  entries: present,
} as const;

const noHome = {
  guard: 'not_applicable',
  pairing: 'not_applicable',
  credential: 'not_applicable',
  revocation: 'not_applicable',
  connections: 'not_applicable',
  entries: [],
} as const;

const unreadableHome = {
  installation: 'unreadable',
  guard: 'unknown',
  pairing: 'unknown',
  credential: 'unknown',
  revocation: 'unknown',
  connections: 'unknown',
  entries: [],
  findings: ['installation_unreadable'],
  code: 3,
} as const;

function lock(world: World, contents: string): void {
  writeFileSync(join(world.home, 'instance.lock'), contents, { mode: 0o600 });
}

const heldLock = `${JSON.stringify({ version: 1, pid: holder, startedAt: 'then', token: 't' })}\n`;

const guardOf = (running: Map<number, string>): Runtime => ({
  overrides: { guard: { processTable: processTable(running) } },
});

function rewrite(path: string, edit: (value: Record<string, unknown>) => object): void {
  writeFileSync(
    path,
    JSON.stringify(edit(JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>)),
  );
}

const attempt = async (world: World) => {
  const { keyId, secretReference, attemptId } = await world.active();
  return { keyId, secretReference, attemptId };
};

const bind = (binding: (world: World) => Promise<EnrollmentBinding>) => async (world: World) => {
  const next = await binding(world);
  await world.change(() => ({ binding: next }));
};

const unfinished = (state: 'pairing' | 'confirmed') =>
  bind(
    async (world) =>
      ({
        state,
        ...(await attempt(world)),
        previousGeneration: 0,
        ...(state === 'confirmed' ? { principalId: ownerId } : {}),
      }) as EnrollmentBinding,
  );

const unpairedWith = (revocation: 'confirmed' | 'unconfirmed') => (world: World) =>
  world.change(() => ({ binding: { state: 'unpaired' }, unpairedRevocation: revocation }));

const replaceDatabase = (world: World) => {
  for (const suffix of ['', '-wal', '-shm'])
    rmSync(`${world.databasePath}${suffix}`, { force: true });
};

const localCases: readonly Case[] = [
  {
    name: 'a healthy home',
    damage: () => undefined,
    expected: { ...healthy, findings: [], code: 0 },
  },
  {
    name: 'no installation',
    damage: (world) => ({ home: join(world.root, 'CANARY-missing') }),
    expected: { ...noHome, installation: 'absent', findings: ['not_installed'], code: 1 },
  },
  {
    name: 'no installation on a container, where not installed wins the exit code',
    damage: (world) => {
      world.state.probes = { ...personalMachine, environment: { container: 'docker' } };
      return { home: null };
    },
    expected: {
      ...noHome,
      installation: 'absent',
      host: 'container',
      findings: ['not_installed', 'host_ineligible'],
      code: 1,
    },
  },
  {
    name: 'two installations under the default root',
    damage: async (world) => {
      const base = join(world.userHome, '.corvidae', 'worker');
      await world.command(['init'], join(base, 'one'));
      await world.command(['init'], join(base, 'two'));
      return { home: null };
    },
    expected: { ...noHome, installation: 'several', findings: ['several_installations'], code: 64 },
  },
  {
    name: 'a home that is a link',
    damage: (world) => {
      const link = join(world.root, 'CANARY-link');
      symlinkSync(world.home, link);
      return { home: link };
    },
    expected: unreadableHome,
  },
  {
    name: 'a home that is a file',
    damage: (world) => ({ home: join(world.home, 'CANARY-stray') }),
    expected: unreadableHome,
  },
  {
    name: 'a home that cannot be listed',
    damage: (world) => seal(world.home),
    expected: unreadableHome,
  },
  {
    name: 'an invalid installation.json',
    damage: (world) => writeFileSync(join(world.home, 'installation.json'), 'CANARY-not-json'),
    expected: {
      ...healthy,
      installation: 'unreadable',
      connections: 'unknown',
      entries: [],
      findings: ['installation_unreadable'],
      code: 3,
    },
  },
  {
    name: 'an unreadable installation.json',
    damage: (world) => seal(join(world.home, 'installation.json')),
    expected: {
      ...healthy,
      installation: 'unreadable',
      connections: 'unknown',
      entries: [],
      findings: ['installation_unreadable'],
      code: 3,
    },
  },
  {
    name: 'a moved home',
    damage: (world) => {
      const moved = join(world.root, 'CANARY-moved');
      cpSync(world.home, moved, { recursive: true });
      return { home: moved };
    },
    expected: {
      ...healthy,
      installation: 'unreadable',
      connections: 'unknown',
      entries: [],
      findings: ['installation_unreadable'],
      code: 3,
    },
  },
  {
    name: 'a newer installation.json',
    damage: (world) =>
      rewrite(join(world.home, 'installation.json'), (value) => ({ ...value, version: 2 })),
    expected: {
      ...healthy,
      installation: 'newer',
      connections: 'unknown',
      entries: [],
      findings: ['installation_newer'],
      code: 3,
    },
  },
  {
    name: 'a guard held by a live process',
    damage: (world) => {
      lock(world, heldLock);
      return guardOf(new Map([[holder, 'then']]));
    },
    expected: { ...healthy, guard: 'held', findings: [], code: 0 },
  },
  {
    name: 'a guard whose process is gone',
    damage: (world) => {
      lock(world, heldLock);
      return guardOf(new Map());
    },
    expected: { ...healthy, guard: 'stale', findings: ['stale_lock'], code: 3 },
  },
  {
    name: 'a guard file that is not ours',
    damage: (world) => lock(world, 'CANARY-lock'),
    expected: { ...healthy, guard: 'unreadable', findings: ['lock_unreadable'], code: 3 },
  },
  {
    name: 'a guard that is a link',
    damage: (world) => symlinkSync('CANARY-stray', join(world.home, 'instance.lock')),
    expected: { ...healthy, guard: 'unreadable', findings: ['lock_unreadable'], code: 3 },
  },
  {
    name: 'a guard that cannot be read',
    damage: (world) => {
      lock(world, heldLock);
      seal(join(world.home, 'instance.lock'));
    },
    expected: { ...healthy, guard: 'unreadable', findings: ['lock_unreadable'], code: 3 },
  },
  {
    name: "a guard whose process can't be verified",
    damage: (world) => {
      lock(world, heldLock);
      return {
        overrides: {
          guard: { processTable: { isAlive: () => true, startTime: () => undefined } },
        },
      };
    },
    expected: { ...healthy, guard: 'unknown', findings: ['lock_unverified'], code: 3 },
  },
  {
    name: 'a container',
    damage: (world) => {
      world.state.probes = { ...personalMachine, environment: { container: 'docker' } };
    },
    expected: {
      ...healthy,
      host: 'container',
      connections: 'unknown',
      entries: [],
      findings: ['host_ineligible'],
      code: 3,
    },
  },
  {
    name: 'an unsupported platform',
    damage: (world) => {
      world.state.probes = { ...personalMachine, platform: 'win32' };
    },
    expected: {
      ...healthy,
      host: 'unsupported-platform',
      connections: 'unknown',
      entries: [],
      findings: ['host_ineligible'],
      code: 3,
    },
  },
  {
    name: 'a host that cannot be classified',
    damage: (world) => {
      world.state.probes = {
        ...personalMachine,
        inspect: () => {
          throw Object.assign(planted(), { code: 'EACCES' });
        },
      };
    },
    expected: {
      ...healthy,
      host: 'unknown',
      connections: 'unknown',
      entries: [],
      findings: [],
      code: 0,
    },
  },
  {
    name: 'no database',
    damage: replaceDatabase,
    expected: {
      ...healthy,
      pairing: 'unpaired',
      credential: 'not_applicable',
      findings: ['not_paired'],
      code: 3,
    },
  },
  {
    name: 'a zero-byte database',
    damage: (world) => {
      replaceDatabase(world);
      writeFileSync(world.databasePath, '', { mode: 0o600 });
    },
    expected: {
      ...healthy,
      pairing: 'unpaired',
      credential: 'not_applicable',
      findings: ['not_paired'],
      code: 3,
    },
  },
  {
    name: 'a database with no record',
    damage: (world) => {
      replaceDatabase(world);
      new BunSQLiteStorage(world.databasePath)[Symbol.dispose]();
    },
    expected: {
      ...healthy,
      pairing: 'unpaired',
      credential: 'not_applicable',
      findings: ['not_paired'],
      code: 3,
    },
  },
  {
    name: 'an unpaired record',
    damage: unpairedWith('confirmed'),
    expected: {
      ...healthy,
      pairing: 'unpaired',
      credential: 'not_applicable',
      revocation: 'confirmed',
      findings: ['not_paired'],
      code: 3,
    },
  },
  {
    name: 'an unconfirmed revocation',
    damage: unpairedWith('unconfirmed'),
    expected: {
      ...healthy,
      pairing: 'unpaired',
      credential: 'not_applicable',
      revocation: 'unconfirmed',
      findings: ['not_paired', 'revocation_unconfirmed'],
      code: 3,
    },
  },
  {
    name: 'a started pairing',
    damage: unfinished('pairing'),
    expected: { ...healthy, pairing: 'pairing', findings: ['pairing_unfinished'], code: 3 },
  },
  {
    name: 'a confirmed pairing',
    damage: unfinished('confirmed'),
    expected: { ...healthy, pairing: 'confirmed', findings: ['pairing_unfinished'], code: 3 },
  },
  {
    name: 'a revoked pairing',
    damage: bind(async (world) => {
      const { attemptId } = await world.active();
      return { state: 'revoked', attemptId, principalId: ownerId };
    }),
    expected: {
      ...healthy,
      pairing: 'revoked',
      credential: 'not_applicable',
      findings: ['pairing_revoked'],
      code: 3,
    },
  },
  {
    name: 'an unfinished unpair',
    damage: bind(async (world) => ({
      state: 'unpairing',
      ...(await attempt(world)),
      revokeGeneration: 1,
    })),
    expected: { ...healthy, pairing: 'unpairing', findings: ['unpair_unfinished'], code: 3 },
  },
  ...(
    [
      ['a corrupt database', (world) => writeFileSync(world.databasePath, 'CANARY'.repeat(2000))],
      ['a database that cannot be read', (world) => seal(world.databasePath)],
      [
        'a database that is a link',
        (world) => {
          renameSync(world.databasePath, join(world.home, 'CANARY-database'));
          symlinkSync('CANARY-database', world.databasePath);
        },
      ],
      [
        'a database that is a directory',
        (world) => {
          replaceDatabase(world);
          mkdirSync(world.databasePath);
        },
      ],
      ['an invalid record', (world) => world.writeBytes(Buffer.from('CANARY-record'))],
      [
        'a record naming a plain HTTP controller elsewhere',
        (world) =>
          world.change(() => ({
            controlPlane: { origin: 'http://CANARY.example.test', scopeId },
          })),
      ],
    ] satisfies [string, Case['damage']][]
  ).map(([name, damage]) => ({
    name,
    damage,
    expected: {
      ...healthy,
      pairing: 'unreadable',
      credential: 'unknown',
      revocation: 'unknown',
      findings: ['pairing_unreadable'],
      code: 3,
    } as const,
  })),
  {
    name: 'a newer enrollment record',
    damage: (world) => world.writeBytes(Buffer.from('{"version":2,"note":"CANARY"}')),
    expected: {
      ...healthy,
      pairing: 'newer',
      credential: 'unknown',
      revocation: 'unknown',
      findings: ['pairing_newer'],
      code: 3,
    },
  },
  {
    name: 'a missing machine secret',
    damage: async (world) => unlinkSync(await world.secretFile()),
    expected: {
      ...healthy,
      credential: 'absent',
      findings: ['pairing_credential_missing'],
      code: 3,
    },
  },
  {
    name: 'a machine secret that is a link',
    damage: async (world) => {
      const path = await world.secretFile();
      unlinkSync(path);
      symlinkSync('../CANARY-stray', path);
    },
    expected: {
      ...healthy,
      credential: 'unreadable',
      findings: ['pairing_credential_missing'],
      code: 3,
    },
  },
  {
    name: 'a machine secret that is not a file',
    damage: async (world) => {
      const path = await world.secretFile();
      unlinkSync(path);
      mkdirSync(path);
    },
    expected: {
      ...healthy,
      credential: 'unreadable',
      findings: ['pairing_credential_missing'],
      code: 3,
    },
  },
  {
    name: 'a machine secret nothing may read, judged by its existence alone',
    damage: async (world) => seal(await world.secretFile()),
    expected: { ...healthy, findings: [], code: 0 },
  },
  {
    name: 'a staged rotation',
    damage: bind(async (world) => ({
      ...(await world.active()),
      staged: { keyId: otherIdentifier, secretReference: `worker-host/${otherIdentifier}` },
    })),
    expected: { ...healthy, findings: ['rotation_unfinished'], code: 3 },
  },
  {
    name: 'never connected',
    damage: (world) => rmSync(join(world.home, 'model-connections'), { recursive: true }),
    expected: {
      ...healthy,
      connections: 'none',
      entries: [],
      findings: ['no_connection'],
      code: 3,
    },
  },
  {
    name: 'no saved connection',
    damage: (world) => world.command(['disconnect', '--provider', 'openai']),
    expected: { ...healthy, entries: [], findings: ['no_connection'], code: 3 },
  },
  {
    name: 'both providers saved',
    damage: async (world) => {
      await world.command(['connect', '--provider', 'chatgpt']);
      await world.collectCanaries();
    },
    expected: {
      ...healthy,
      entries: [
        { provider: 'chatgpt', record: 'present' },
        { provider: 'openai', record: 'present' },
      ],
      findings: [],
      code: 0,
    },
  },
  {
    name: 'a sealed record with a corrupted body',
    damage: async (world) =>
      rewrite(await world.apiKeyRecordPath(), (value) => ({ ...value, sealed: 'CANARY' })),
    expected: { ...healthy, findings: [], code: 0 },
  },
  {
    name: 'a saved connection with no sealed record',
    damage: async (world) => unlinkSync(await world.apiKeyRecordPath()),
    expected: {
      ...healthy,
      entries: [{ provider: 'openai', record: 'absent' }],
      findings: ['connection_credential_missing'],
      code: 3,
    },
  },
  ...(
    [
      ['a damaged sealing key', (world) => emptySealingKey(world.home)],
      [
        'a sealing key that cannot be read',
        (world) => seal(join(world.sealedDirectory, 'worker-connection-key')),
      ],
      [
        'a damaged connection state',
        async (world) => {
          const keyRecord = await world.apiKeyRecordPath();
          for (const name of world.sealedRecords()) {
            const path = join(world.sealedDirectory, name);
            if (path !== keyRecord) writeFileSync(path, 'CANARY-state');
          }
        },
      ],
      [
        'a connection home with files and no identity',
        (world) => unlinkSync(join(world.home, 'model-connections', 'deployment-id')),
      ],
      [
        'a connection home that is a file',
        (world) => {
          rmSync(join(world.home, 'model-connections'), { recursive: true });
          writeFileSync(join(world.home, 'model-connections'), 'CANARY');
        },
      ],
      [
        'a connection home that cannot be listed',
        (world) => seal(join(world.home, 'model-connections')),
      ],
    ] satisfies [string, Case['damage']][]
  ).map(([name, damage]) => ({
    name,
    damage,
    expected: {
      ...healthy,
      connections: 'unreadable',
      entries: [],
      findings: ['connections_unreadable'],
      code: 3,
    } as const,
  })),
  {
    name: 'a newer sealed record',
    damage: async (world) =>
      rewrite(await world.apiKeyRecordPath(), (value) => ({
        ...value,
        version: SEALED_CREDENTIAL_VERSION + 1,
      })),
    expected: {
      ...healthy,
      connections: 'newer',
      entries: [],
      findings: ['connections_newer'],
      code: 3,
    },
  },
  ...(['eligibility', 'list'] as const).map((record) => ({
    name: `a newer ${record} record inside a current envelope`,
    damage: (world: World) => makeRecordNewer(world.home, record),
    expected: {
      ...healthy,
      connections: 'newer',
      entries: [],
      findings: ['connections_newer'],
      code: 3,
    } as const,
  })),
  {
    name: 'a newer API key inside a current envelope, which is not opened to find out',
    damage: (world) => makeRecordNewer(world.home, 'apiKey'),
    expected: { ...healthy, findings: [], code: 0 },
  },
  {
    name: 'an interrupted removal, left as it is with every other leftover',
    damage: (world) => {
      mkdirSync(join(world.home, 'model-connections.removing'));
      writeFileSync(join(world.home, 'model-connections.removing', 'CANARY'), 'CANARY');
      writeFileSync(join(world.home, 'secrets', `${otherIdentifier}.${otherIdentifier}.tmp`), 'x');
      writeFileSync(join(world.home, 'sign-in-redirect.html'), 'CANARY');
    },
    expected: {
      ...healthy,
      connections: 'removal_unfinished',
      entries: [],
      findings: ['removal_unfinished'],
      code: 3,
    },
  },
];

/** Runs both formats of one case and holds each to everything every run is held to. */
async function diagnose(world: World, runtime: Runtime, flags: readonly string[] = []) {
  const at = runtime.home === null ? [] : ['--home', runtime.home ?? world.home];
  const before = picture(world.root);
  const before2 = world.requests.length;
  const json = await world.run([...flags, ...at, '--json'], runtime.overrides);
  const jsonRequests = world.requests.length - before2;
  const text = await world.run([...flags, ...at], runtime.overrides);
  expectUntouched(before, picture(world.root));
  for (const result of [json, text]) {
    world.expectNoCanary(result.output);
    expect(result.errors).toBe('');
  }
  expect(text.code).toBe(json.code);
  expect(world.providerRequests()).toBe(0);
  expect(world.requests.length - before2).toBe(jsonRequests * 2);
  const report = reportSchema.parse(JSON.parse(json.output));
  expect(report.live).toEqual(nothingLive);
  if (report.findings.length === 0) expect(text.output).toContain('Findings: none');
  for (const finding of report.findings) expect(text.output).toContain(`  ${finding}: `);
  return { report, code: json.code, requests: jsonRequests, text: text.output };
}

function expectCase(report: Report, code: number, expected: Expected): void {
  const found = {
    installation: report.installation.state,
    guard: report.guard,
    pairing: report.pairing.state,
    credential: report.pairing.credential,
    revocation: report.pairing.revocation,
    host: report.runtime.host,
    connections: report.connections.state,
    entries: report.connections.entries,
    findings: report.findings,
    code,
  };
  expect(found).toMatchObject(expected);
}

describe('local cases, with no request made', () => {
  for (const { name, damage, expected } of localCases) {
    test(name, async () => {
      const world = await createWorld();
      const runtime = (await damage(world)) ?? {};
      const { report, code, requests } = await diagnose(world, runtime);
      expectCase(report, code, expected);
      expect(report.controller).toBe('not_requested');
      expect(requests).toBe(0);
    });
  }

  test('names the two installation identifiers apart', async () => {
    const world = await createWorld();
    const found = await world.record();
    const { report, text } = await diagnose(world, {});
    expect(report.pairing.installationId).toBe(found.installationId);
    expect(report.installation.installationId).not.toBe(found.installationId);
    expect(text).toContain(
      `ID on the controller (the one to revoke): ${report.pairing.installationId}`,
    );
    expect(text).toContain(`Local ID: ${report.installation.installationId}`);
  });
});

const observed = (world: World) => async (request: Request) => {
  const response = await world.controller.handle(request);
  return (await response.json()) as {
    status: Record<string, unknown>;
    principalId: string;
    grantExpiresAt?: number;
  };
};

type ControllerCase = {
  readonly name: string;
  readonly answer: (world: World) => (request: Request) => Promise<Response>;
  readonly controller: Report['controller'];
  readonly findings: readonly string[];
  /** Edits the stored record before the check. */
  readonly record?: (found: EnrollmentRecord) => Partial<EnrollmentRecord>;
  readonly overrides?: Overrides;
};

/** The controller's own answer, changed. */
const altered =
  (edit: (view: Awaited<ReturnType<ReturnType<typeof observed>>>) => unknown) =>
  (world: World) =>
  async (request: Request) =>
    Response.json(edit(await observed(world)(request)), {
      headers: { 'x-note': controllerText },
    });

const status = (changes: Record<string, unknown>) =>
  altered((view) => ({ ...view, status: { ...view.status, ...changes } }));

const fixed = (answer: () => Response) => () => async () => answer();

const current = (name: string, answer: ControllerCase['answer']): ControllerCase => ({
  name,
  answer,
  controller: 'current',
  findings: [],
});

const unusable = (
  controller: 'unreachable' | 'inconclusive' | 'not_recognized',
  rows: readonly [string, ControllerCase['answer']][],
): ControllerCase[] =>
  rows.map(([name, answer]) => ({
    name,
    answer,
    controller,
    findings: [`controller_${controller}`],
  }));

const atGenerationTwo = () => ({ generation: 2 });

const controllerCases: readonly ControllerCase[] = [
  current(
    'the same pairing',
    altered((view) => view),
  ),
  {
    name: 'a grant that stops now',
    answer: altered((view) => ({ ...view, grantExpiresAt: 1_000 })),
    controller: 'expired',
    findings: ['controller_grant_expired'],
    overrides: { pairing: { now: () => 1_000 } },
  },
  {
    name: 'a revocation at the recorded generation',
    answer: status({ state: 'revoked' }),
    controller: 'revoked',
    findings: ['controller_revoked'],
  },
  {
    name: 'a revocation at a higher generation',
    answer: status({ state: 'revoked', generation: 2 }),
    controller: 'replaced',
    findings: ['controller_replaced'],
  },
  {
    name: 'a revocation at a lower generation',
    answer: status({ state: 'revoked' }),
    record: atGenerationTwo,
    controller: 'inconclusive',
    findings: ['controller_inconclusive'],
  },
  {
    name: 'a higher generation',
    answer: status({ generation: 2 }),
    controller: 'replaced',
    findings: ['controller_replaced'],
  },
  {
    name: 'another owner',
    answer: altered((view) => ({ ...view, principalId: otherIdentifier })),
    controller: 'owner_changed',
    findings: ['controller_owner_changed'],
  },
  ...unusable('not_recognized', [
    ['a 404', fixed(() => new Response(controllerText, { status: 404 }))],
  ]),
  ...unusable('unreachable', [
    [
      'a refused connection',
      () => async () => {
        throw Object.assign(planted(), { code: 'ConnectionRefused' });
      },
    ],
    [
      'a redirect',
      fixed(
        () =>
          new Response(null, {
            status: 302,
            headers: { location: `https://${controllerText}.example.test` },
          }),
      ),
    ],
    ['a 503', fixed(() => new Response(controllerText, { status: 503 }))],
    ['a 500', fixed(() => new Response(controllerText, { status: 500 }))],
    ['a body that is not JSON', fixed(() => new Response(controllerText))],
    ['a body too large', fixed(() => new Response(`"${controllerText.repeat(5_000)}"`))],
  ]),
  ...unusable('inconclusive', [
    ['another state', status({ state: 'pending', expiresAt: 1_000 })],
    ['another attempt', status({ attemptId: otherIdentifier })],
    ['another destination', status({ installationId: otherIdentifier })],
    ['another origin', status({ origin: 'https://other.example.test' })],
    ['an extra field', altered((view) => ({ ...view, note: controllerText }))],
    ['a JSON null', fixed(() => Response.json(null))],
  ]),
  ...unusable('inconclusive', [
    ['an active answer with no owner', altered((view) => ({ ...view, principalId: undefined }))],
  ]),
  {
    name: 'a clock that throws',
    answer: altered((view) => view),
    controller: 'inconclusive',
    findings: ['controller_inconclusive'],
    overrides: {
      pairing: {
        now: () => {
          throw planted();
        },
      },
    },
  },
];

describe('controller cases', () => {
  for (const row of controllerCases) {
    test(row.name, async () => {
      const world = await createWorld();
      if (row.record) await world.change(row.record);
      world.state.respond = row.answer(world);
      const runtime = row.overrides ? { overrides: row.overrides } : {};
      const { report, code, requests } = await diagnose(world, runtime, ['--check-controller']);
      expect(report.controller).toBe(row.controller);
      expect(report.findings).toEqual([...row.findings]);
      expect(code).toBe(row.findings.length === 0 ? 0 : 3);
      expect(requests).toBe(1);
      for (const request of world.requests) {
        expect(request.url).toBe(`${origin}${controllerPaths.observe}`);
        expect(request.headers.get('authorization')).toBe(`Bearer ${machineSecret}`);
      }
    });
  }

  test('a deadline that passes is unreachable', async () => {
    const world = await createWorld();
    const { report } = await diagnose(
      world,
      {
        overrides: {
          startDeadline: () => ({ signal: AbortSignal.abort(planted()), cancel: () => undefined }),
          transport: async (request) => {
            request.signal.throwIfAborted();
            return new Response(null, { status: 404 });
          },
        },
      },
      ['--check-controller'],
    );
    expect(report.controller).toBe('unreachable');
  });

  test('is still made when installation.json is invalid', async () => {
    const world = await createWorld();
    writeFileSync(join(world.home, 'installation.json'), 'CANARY-not-json');
    const { report, requests } = await diagnose(world, {}, ['--check-controller']);
    expect(report.controller).toBe('current');
    expect(report.findings).toEqual(['installation_unreadable']);
    expect(requests).toBe(1);
  });
});

/** The local cases whose home holds no pairing the controller can be asked about. */
const askable = new Set(['active']);

describe('with --check-controller and nothing to ask about, no request is made', () => {
  for (const { name, damage, expected } of localCases) {
    const notAskable =
      !askable.has(expected.pairing!) ||
      expected.credential !== 'present' ||
      expected.findings.includes('rotation_unfinished');
    if (!notAskable) continue;
    test(name, async () => {
      const world = await createWorld();
      const runtime = (await damage(world)) ?? {};
      const { report, code, requests } = await diagnose(world, runtime, ['--check-controller']);
      expectCase(report, code, expected);
      expect(report.controller).toBe('not_checked');
      expect(requests).toBe(0);
    });
  }

  test('a machine secret that cannot be read', async () => {
    const world = await createWorld();
    seal(await world.secretFile());
    const { report, code, requests } = await diagnose(world, {}, ['--check-controller']);
    expect(report.pairing.credential).toBe('unreadable');
    expect(report.controller).toBe('not_checked');
    expect(report.findings).toEqual(['pairing_credential_missing']);
    expect([code, requests]).toEqual([3, 0]);
  });

  test.each([
    ['a line break', 'CANARY-one\nCANARY-two'],
    ['a non-Latin character', 'CANARY-ж'],
  ])('a machine secret holding %s is not sent', async (_, secret) => {
    const world = await createWorld();
    writeFileSync(await world.secretFile(), secret);
    const { report, code, requests } = await diagnose(world, {}, ['--check-controller']);
    expect(report.pairing.credential).toBe('unreadable');
    expect(report.controller).toBe('not_checked');
    expect(report.findings).toEqual(['pairing_credential_missing']);
    expect([code, requests]).toEqual([3, 0]);
  });

  test('a secrets folder that cannot be opened is healthy again once it can', async () => {
    const world = await createWorld();
    const folder = join(world.home, 'secrets');
    seal(folder);
    const sealed = await diagnose(world, {}, ['--check-controller']);
    expect(sealed.report.pairing.credential).toBe('unreadable');
    expect(sealed.report.findings).toEqual(['pairing_credential_missing']);
    // The first step of the repair.
    chmodSync(folder, 0o700);
    const opened = await diagnose(world, {}, ['--check-controller']);
    expect(opened.report.findings).toEqual([]);
    expect(opened.report.controller).toBe('current');
  });
});

/** Storage as the injected port gives it, with one operation failing. */
const storageFailingAt = (operation: 'open' | 'get'): Overrides => ({
  pairing: {
    openStorage: (path) => {
      if (operation === 'open') throw planted();
      const storage = new BunSQLiteStorage(path);
      return Object.assign(storage, {
        get: () => Promise.reject(planted()),
      });
    },
  },
});

describe('a port that throws leaves its own section unknown and the others reported', () => {
  const throwing = () => {
    throw planted();
  };
  test.each(['open', 'get'] as const)('storage %s', async (operation) => {
    const world = await createWorld();
    const { report, code } = await diagnose(world, { overrides: storageFailingAt(operation) });
    expectCase(report, code, {
      ...healthy,
      pairing: 'unreadable',
      credential: 'unknown',
      revocation: 'unknown',
      findings: ['pairing_unreadable'],
      code: 3,
    });
  });

  test('the process table', async () => {
    const world = await createWorld();
    lock(world, heldLock);
    const { report, code } = await diagnose(world, {
      overrides: { guard: { processTable: { isAlive: throwing, startTime: throwing } } },
    });
    expectCase(report, code, {
      ...healthy,
      guard: 'unknown',
      findings: ['lock_unverified'],
      code: 3,
    });
  });

  test('the host probe', async () => {
    const world = await createWorld();
    world.state.probes = {
      get platform(): string {
        throw planted();
      },
      environment: {},
      inspect: throwing,
    };
    const { report, code } = await diagnose(world, {});
    expectCase(report, code, {
      ...healthy,
      host: 'unknown',
      connections: 'unknown',
      entries: [],
      findings: [],
      code: 0,
    });
    expect(report.runtime.platform).toBe('other');
  });
});

describe('the report write', () => {
  test('is not awaited, so a reader that has gone changes nothing', async () => {
    const world = await createWorld();
    for (const make of [
      () => new Promise<never>(() => undefined),
      () => Promise.reject(planted()),
    ]) {
      const result = await world.run(['--home', world.home], {
        writeOutput: () => {
          const written = make();
          written.catch(() => undefined);
          return written;
        },
      });
      expect([result.code, result.errors]).toEqual([0, '']);
    }
  });

  test('that throws is the unexpected failure every command gives', async () => {
    const world = await createWorld();
    const result = await world.run(['--home', world.home], {
      writeOutput: () => {
        throw planted();
      },
    });
    expect(result.code).toBe(3);
    expect(result.errors).toBe('corvidae-worker: unexpected failure (no error code).\n');
  });
});

describe('the command', () => {
  test('is listed in help with its flag', async () => {
    const help = await invoke(['help']);
    expect(help.output).toMatch(/^ {2}doctor\s/m);
    expect(help.output).toContain('--check-controller');
  });

  test.each([['status'], ['connections'], ['pairing status']])(
    '--check-controller does not apply to %s',
    async (command) => {
      const result = await invoke([...command.split(' '), '--check-controller']);
      expect(result.code).toBe(64);
      expect(result.output).toBe('');
    },
  );
});
