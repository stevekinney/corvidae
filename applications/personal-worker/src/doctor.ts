/**
 * `doctor`: what can truly be known about this installation from this computer and, on request,
 * from one read-only question to its controller. It writes nothing and takes no guard. What cannot
 * be known is `unknown`, never inferred.
 *
 * The report is the redacted thing to share, so every string in it is one of a closed set, an
 * identifier, a version or an instant. No caught error's message is ever read: each failure becomes a
 * code here.
 */
import { constants, Database } from 'bun:sqlite';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  parseWorkerPairingCommand,
  WORKER_CONTRACT_VERSION,
} from '@lostgradient/backchannel/worker-contracts';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { SQLITE_BUSY_TIMEOUT_MS, SQLITE_SELECT_VALUE_BY_KEY } from '@lostgradient/storage/sql';
import {
  createWorkerBinding,
  decodeEnrollmentRecord,
  decodeWorkerPosition,
  ENROLLMENT_STORAGE_KEY,
  WORKER_POSITION_STORAGE_KEY,
  type EnrollmentRecord,
  type WorkerControllerCheck,
  type WorkerHostState,
} from '@lostgradient/worker-host';

import manifest from '../package.json' with { type: 'json' };
import type { ParsedArguments } from './arguments.ts';
import { readSavedConnections, type SavedConnections } from './connection-home.ts';
import type { ConnectionPorts } from './connection-session.ts';
import {
  createControllerClient,
  isSendableSecret,
  type WorkerTransport,
} from './controller-client.ts';
import type { StartDeadline } from './credential-input.ts';
import { CommandFailure, exitCodes, type ExitCode } from './failure.ts';
import { detectHostProfile, type HostProfile } from './host-profile.ts';
import {
  findDefaultHome,
  instanceGuardFileName,
  readInstallation,
  type HomeSelection,
  type Installation,
} from './installation.ts';
import { inspectGuard, type GuardOptions } from './instance-guard.ts';
import { readLiveState } from './live-state.ts';
import { bindingRefusals, positionDamaged } from './pairing-commands.ts';
import { readPrivateFile } from './private-file.ts';
import { createSecretStore, inspectSecret } from './secret-store.ts';

/**
 * Each finding's one repair sentence, in the order findings are listed. The README gives the same
 * sentences.
 */
const repairs = {
  not_installed: 'Run `init`; with `--home`, name a new or empty directory.',
  several_installations: 'Name one with `--home <path>`.',
  installation_unreadable:
    'No command repairs this: if the home is a link or a file, point `--home` at the real directory; otherwise run `init --home <new directory>`, connect and pair there, and revoke the old pairing on the controller.',
  installation_newer: 'Use the newer corvidae-worker that wrote it.',
  stale_lock:
    'Nothing to do: the next `pair`, `unpair`, `connect`, `refresh` or `disconnect` clears it.',
  lock_unreadable:
    'No command clears it: once no corvidae-worker process is running, delete `instance.lock`.',
  lock_unverified:
    'Run `status` to see the process number; when that process has ended, run `doctor` again.',
  host_ineligible:
    'Model accounts work only on your own macOS or Linux machine, outside a container; `disconnect` still works here.',
  not_paired: 'Run `pair --origin <origin> --scope <scope-id>` with a new code.',
  revocation_unconfirmed:
    'Revoke the installation shown under pairing on the last controller, which `pairing status` names.',
  pairing_unfinished:
    'Run `pair` again with the same origin and scope; if it reports the attempt expired or refused, run it once more with a new code. If it still can’t finish, run `unpair`, revoke on the controller if it cannot confirm, then `pair` with a new code.',
  pairing_revoked: 'Run `unpair`, then `pair` with a new code.',
  unpair_unfinished: 'Run `unpair` again.',
  pairing_unreadable:
    '`pair` and `unpair` refuse this record: revoke this Worker on the controller, move `enrollment.sqlite` and its `-wal` and `-shm` files out of the home, then run `pair`.',
  pairing_newer: 'Use the newer corvidae-worker that wrote it.',
  position_unreadable: positionDamaged,
  pairing_credential_missing:
    'If `secrets` in the home is a folder you cannot open, give yourself access to it (`chmod 700`) and run `doctor` again; if it is a link or a file, move it out of the home. If this finding stays, run `unpair`; if it cannot confirm revocation, revoke the installation on the controller; then run `pair`.',
  rotation_unfinished:
    'No command finishes a key change: run `unpair`, revoke on the controller if it cannot confirm, then `pair`.',
  no_connection: 'Run `connect --provider chatgpt` or `connect --provider openai`.',
  connection_credential_missing: 'Run `connect` again for that provider.',
  connections_unreadable:
    'Check the files can be read; if they can, `disconnect --provider openai` removes both connections, then `connect` again and end the old sessions and keys at each account. If `disconnect` refuses, move `model-connections/` out of the home, then connect again.',
  connections_newer:
    'Use the newer corvidae-worker that wrote them; this one will not remove them.',
  removal_unfinished:
    'Run `disconnect --provider <name>` to finish and report it; it also removes that provider’s current connection, so connect it again if you need it.',
  controller_revoked: 'Run `unpair`, then `pair` with a new code.',
  controller_replaced:
    'The controller holds a newer pairing: run `unpair`, revoke on the controller if it cannot confirm, then `pair`.',
  controller_owner_changed:
    'Run `unpair`, move `enrollment.sqlite` and its `-wal` and `-shm` files out of the home, then `pair` with a new code: the controller keeps this installation for another owner.',
  controller_old_copy: bindingRefusals.old_copy,
  controller_not_recognized:
    'Check `pairing status` names the controller you expect, on the right port; if that controller no longer lists this installation, run `unpair`, move `enrollment.sqlite` and its `-wal` and `-shm` files out of the home, then `pair` with a new code.',
  controller_unreachable:
    'Start the controller at the recorded origin and run `doctor --check-controller` again; it may also be unable to confirm the administrator who paired this Worker.',
  controller_grant_expired:
    'The controller’s grant has already passed: check both computers’ clocks, then check again.',
  controller_inconclusive:
    'Check again; if it repeats, compare the Worker’s and controller’s versions.',
} as const;

type Finding = keyof typeof repairs;

type Unavailable = 'unknown' | 'not_applicable';
type BindingState = EnrollmentRecord['binding']['state'];
type ControllerAnswer = Extract<WorkerControllerCheck, { ok: true }>['controller'];

type Pairing = {
  readonly state: BindingState | 'unreadable' | 'newer' | Unavailable;
  /** The identifier the controller knows, and the one to revoke there. */
  readonly installationId: string;
  readonly credential: 'present' | 'absent' | 'unreadable' | Unavailable;
  readonly revocation: 'confirmed' | 'unconfirmed' | Unavailable;
};

/** What this computer knows of a running Worker. Version 1 allows the values it will need. */
type Live = {
  readonly state: WorkerHostState | 'unknown';
  readonly healthy: boolean | 'unknown';
  readonly ready: boolean | 'unknown';
  readonly capabilities: readonly string[] | 'unknown';
  readonly lastRegistration: string;
  readonly providerSession: 'unknown';
  readonly quota: 'unknown';
};

type DoctorReport = {
  readonly version: 1;
  readonly worker: string;
  readonly workerContract: number;
  readonly runtime: {
    readonly bun: string;
    readonly platform: 'darwin' | 'linux' | 'other';
    readonly host: HostProfile;
  };
  readonly installation: {
    readonly state: 'present' | 'absent' | 'several' | 'unreadable' | 'newer';
    /** Local to this computer. The controller does not know it. */
    readonly installationId: string;
  };
  readonly guard: 'free' | 'held' | 'stale' | 'unreadable' | Unavailable;
  readonly pairing: Pairing;
  readonly connections: {
    readonly state: SavedConnections['state'] | Unavailable;
    readonly entries: Extract<SavedConnections, { state: 'read' }>['entries'];
  };
  readonly controller: 'not_requested' | 'not_checked' | ControllerAnswer;
  readonly live: Live;
  readonly findings: readonly Finding[];
};

export type DoctorDependencies = {
  readonly transport: WorkerTransport;
  readonly startDeadline: StartDeadline;
  readonly connections: Pick<ConnectionPorts, 'probes'>;
  readonly pairing?:
    | {
        readonly openStorage?: ((path: string) => Storage & Disposable) | undefined;
        readonly now?: (() => number) | undefined;
      }
    | undefined;
  readonly guard?: GuardOptions | undefined;
  readonly writeOutput: (text: string) => unknown;
};

type Findings = Set<Finding>;

/** The chosen home, and what is there. */
type Home =
  | { readonly state: 'absent' | 'several' | 'unreadable' }
  | {
      readonly state: 'present' | 'unreadable' | 'newer';
      readonly path: string;
      readonly installation: Installation | undefined;
    };

const installationFileName = 'installation.json';
const enrollmentDatabaseName = 'enrollment.sqlite';

/** Whether a directory that is there can be listed. A link or a file is not one. */
function isListable(path: string): boolean {
  try {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return true;
    if (!lstatSync(path).isDirectory()) return false;
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Whether `installation.json` says it has a version above 1. */
function saysNewer(path: string): boolean {
  try {
    const { version } = JSON.parse(readPrivateFile(path)!) as { version?: unknown };
    return typeof version === 'number' && Number.isInteger(version) && version > 1;
  } catch {
    return false;
  }
}

function findHome(selection: HomeSelection): Home {
  let path: string | undefined;
  try {
    path = selection.kind === 'explicit' ? selection.path : findDefaultHome(selection.root);
  } catch (error) {
    const several = error instanceof CommandFailure && error.exitCode === exitCodes.usage;
    return { state: several ? 'several' : 'unreadable' };
  }
  if (path === undefined) return { state: 'absent' };
  if (!isListable(path)) return { state: 'unreadable' };
  try {
    const installation = readInstallation(path);
    return installation === undefined
      ? { state: 'absent' }
      : { state: 'present', path, installation };
  } catch {
    const newer = saysNewer(join(path, installationFileName));
    return { state: newer ? 'newer' : 'unreadable', path, installation: undefined };
  }
}

/** Says a lock was well formed: only then is its process asked about. */
class ProcessAsked extends Error {}

async function inspectLock(
  home: string,
  options: GuardOptions | undefined,
): Promise<{ readonly state: DoctorReport['guard']; readonly token?: string }> {
  const path = join(home, instanceGuardFileName);
  const unasked = () => {
    throw new ProcessAsked();
  };
  try {
    await inspectGuard(path, { processTable: { isAlive: unasked, startTime: unasked } });
    return { state: 'free' };
  } catch (error) {
    if (!(error instanceof ProcessAsked)) return { state: 'unreadable' };
  }
  try {
    const guard = await inspectGuard(path, options);
    if (guard.state === 'stopped') return { state: 'free' };
    return { state: guard.state === 'running' ? 'held' : 'stale', token: guard.token };
  } catch {
    return { state: 'unknown' };
  }
}

/**
 * The stored bytes, read without `BunSQLiteStorage`, which changes the database as it opens. The
 * connection is read-write because SQLite needs its side files, and `query_only` otherwise. The
 * write-ahead log is kept when it closes, as macOS keeps it, so no side file disappears.
 */
function readStoredBytes(path: string, key: string): Uint8Array | null {
  const database = new Database(path, { readwrite: true, create: false });
  try {
    database.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 1);
    database.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    database.run('PRAGMA query_only = ON');
    const table = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    const holdsRecords = table.get('kv') !== null;
    table.finalize();
    if (!holdsRecords) return null;
    const select = database.prepare<{ value: Uint8Array }, [string]>(SQLITE_SELECT_VALUE_BY_KEY);
    const row = select.get(key);
    select.finalize();
    return row === null ? null : new Uint8Array(row.value);
  } finally {
    database.close();
  }
}

async function readBytes(
  home: string,
  key: string,
  dependencies: DoctorDependencies,
): Promise<Uint8Array | null> {
  const path = join(home, enrollmentDatabaseName);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry === undefined) return null;
  if (!entry.isFile()) throw new Error('The database is not a file.');
  // An empty file holds no record, and opening it would write a database into it.
  if (entry.size === 0) return null;
  const open = dependencies.pairing?.openStorage;
  if (open === undefined) return readStoredBytes(path, key);
  using storage = open(path);
  return await storage.get(key);
}

/** What stops the home's position being asked about, when its row is there and says so. */
async function readPosition(
  home: string,
  dependencies: DoctorDependencies,
): Promise<'newer' | 'unreadable' | undefined> {
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytes(home, WORKER_POSITION_STORAGE_KEY, dependencies);
  } catch {
    // The enrollment beside it was read, so this says nothing about the row.
    return undefined;
  }
  if (bytes === null) return undefined;
  const decoded = decodeWorkerPosition(bytes);
  if (decoded.ok) return undefined;
  return decoded.code === 'unsupported_version' ? 'newer' : 'unreadable';
}

/** Whether the pairing contract accepts the record's controller, which is what is asked of it. */
function namesController({ controlPlane }: EnrollmentRecord): boolean {
  const { origin, scopeId } = controlPlane;
  return parseWorkerPairingCommand({
    version: WORKER_CONTRACT_VERSION,
    kind: 'start',
    origin,
    scopeId,
    installationId: scopeId,
    attemptId: scopeId,
    previousGeneration: 0,
  }).ok;
}

const nothing = (state: Unavailable): Pairing => ({
  state,
  installationId: state,
  credential: state,
  revocation: state,
});

const unusable = (state: 'unreadable' | 'newer'): Pairing => ({
  state,
  installationId: 'unknown',
  credential: 'unknown',
  revocation: 'unknown',
});

type ReadPairing = {
  readonly pairing: Pairing;
  readonly stored?: { readonly bytes: Uint8Array; readonly record: EnrollmentRecord };
};

async function readPairing(home: string, dependencies: DoctorDependencies): Promise<ReadPairing> {
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytes(home, ENROLLMENT_STORAGE_KEY, dependencies);
  } catch {
    return { pairing: unusable('unreadable') };
  }
  if (bytes === null)
    return {
      pairing: {
        state: 'unpaired',
        installationId: 'not_applicable',
        credential: 'not_applicable',
        revocation: 'not_applicable',
      },
    };
  const decoded = decodeEnrollmentRecord(bytes);
  if (!decoded.ok)
    return {
      pairing: unusable(decoded.code === 'unsupported_version' ? 'newer' : 'unreadable'),
    };
  const { record } = decoded;
  if (!namesController(record)) return { pairing: unusable('unreadable') };
  const { binding } = record;
  return {
    pairing: {
      state: binding.state,
      installationId: record.installationId,
      credential:
        'secretReference' in binding
          ? inspectSecret(home, binding.secretReference)
          : 'not_applicable',
      revocation: record.unpairedRevocation ?? 'not_applicable',
    },
    stored: { bytes, record },
  };
}

function pairingFindings({ pairing, stored }: ReadPairing, findings: Findings): void {
  const { state } = pairing;
  if (state === 'unpaired') {
    findings.add('not_paired');
    if (pairing.revocation === 'unconfirmed') findings.add('revocation_unconfirmed');
  }
  if (state === 'pairing' || state === 'confirmed') findings.add('pairing_unfinished');
  if (state === 'revoked') findings.add('pairing_revoked');
  if (state === 'unpairing') findings.add('unpair_unfinished');
  if (state === 'unreadable') findings.add('pairing_unreadable');
  if (state === 'newer') findings.add('pairing_newer');
  const binding = stored?.record.binding;
  if (binding?.state !== 'active') return;
  if (pairing.credential !== 'present') findings.add('pairing_credential_missing');
  if (binding.staged) findings.add('rotation_unfinished');
}

/**
 * A copy in memory that nothing can write back, except that the home's position is read where it is
 * stored: a running Worker may move it between two questions.
 */
class CheckedStorage extends MemoryStorage {
  readonly #readPosition: () => Promise<Uint8Array | null>;

  constructor(read: () => Promise<Uint8Array | null>) {
    super();
    this.#readPosition = read;
  }

  override get(key: string): Promise<Uint8Array | null> {
    return key === WORKER_POSITION_STORAGE_KEY ? this.#readPosition() : super.get(key);
  }
}

/** Asks about the record that was read, and about where the home stands. */
async function askController(
  home: string,
  { bytes, record }: NonNullable<ReadPairing['stored']>,
  dependencies: DoctorDependencies,
): Promise<ControllerAnswer | 'no_secret'> {
  try {
    const storage = new CheckedStorage(() =>
      readBytes(home, WORKER_POSITION_STORAGE_KEY, dependencies),
    );
    await storage.put(ENROLLMENT_STORAGE_KEY, bytes);
    const { controller } = createControllerClient({
      origin: record.controlPlane.origin,
      transport: dependencies.transport,
      startDeadline: dependencies.startDeadline,
    });
    const secrets = createSecretStore(home);
    const binding = createWorkerBinding(record.controlPlane, {
      storage,
      // A secret no request can carry is as good as unread: nothing is sent.
      secrets: {
        ...secrets,
        get: async (reference) => {
          const secret = await secrets.get(reference);
          return secret !== undefined && isSendableSecret(secret) ? secret : undefined;
        },
      },
      controller,
      createCredential: () => Promise.reject(new Error('A check makes no credential.')),
      now: dependencies.pairing?.now ?? Date.now,
    });
    const answer = await binding.check();
    if (answer.ok) return answer.controller;
    return answer.code === 'secret_unavailable' ? 'no_secret' : 'inconclusive';
  } catch {
    return 'inconclusive';
  }
}

const controllerFindings: Partial<Record<ControllerAnswer, Finding>> = {
  expired: 'controller_grant_expired',
  revoked: 'controller_revoked',
  replaced: 'controller_replaced',
  owner_changed: 'controller_owner_changed',
  old_copy: 'controller_old_copy',
  not_recognized: 'controller_not_recognized',
  unreachable: 'controller_unreachable',
  inconclusive: 'controller_inconclusive',
};

function runtimeOf(probes: ConnectionPorts['probes']): DoctorReport['runtime'] {
  let platform: DoctorReport['runtime']['platform'] = 'other';
  let host: HostProfile = 'unknown';
  try {
    if (probes.platform === 'darwin' || probes.platform === 'linux') platform = probes.platform;
    host = detectHostProfile(probes);
  } catch {
    // A probe that fails says nothing about the host.
  }
  return { bun: Bun.version, platform, host };
}

async function readConnections(
  installation: Installation | undefined,
  host: HostProfile,
): Promise<DoctorReport['connections']> {
  // Records are bound to the installation, and only a personal machine opens them.
  if (installation === undefined || host !== 'personal-machine')
    return { state: 'unknown', entries: [] };
  const saved = await readSavedConnections(installation);
  return { state: saved.state, entries: saved.state === 'read' ? saved.entries : [] };
}

function connectionFindings(
  { state, entries }: DoctorReport['connections'],
  findings: Findings,
): void {
  if (state === 'none' || (state === 'read' && entries.length === 0)) findings.add('no_connection');
  if (entries.some(({ record }) => record === 'absent'))
    findings.add('connection_credential_missing');
  if (state === 'unreadable') findings.add('connections_unreadable');
  if (state === 'newer') findings.add('connections_newer');
  if (state === 'removal_unfinished') findings.add('removal_unfinished');
}

/** Every field of a home that has no record to read. */
const nothingLive: Live = {
  state: 'unknown',
  healthy: 'unknown',
  ready: 'unknown',
  capabilities: 'unknown',
  lastRegistration: 'unknown',
  providerSession: 'unknown',
  quota: 'unknown',
};

/** The sections that depend on what is at the chosen home. */
type Sections = Pick<DoctorReport, 'guard' | 'pairing' | 'connections' | 'controller' | 'live'>;

async function examine(
  home: Home,
  host: HostProfile,
  checkController: boolean,
  findings: Findings,
  dependencies: DoctorDependencies,
): Promise<Sections> {
  const controller = checkController ? 'not_checked' : 'not_requested';
  if (!('path' in home)) {
    // A home that cannot be looked into holds things nobody can name. No home holds nothing.
    const state = home.state === 'unreadable' ? 'unknown' : 'not_applicable';
    return {
      guard: state,
      pairing: nothing(state),
      connections: { state, entries: [] },
      controller,
      live: nothingLive,
    };
  }
  const lock = await inspectLock(home.path, dependencies.guard);
  // Read after the guard, so a record is judged against a holder that was there before it.
  const live: Live = {
    ...nothingLive,
    ...readLiveState(home.path, lock, dependencies.pairing?.now ?? Date.now),
  };
  const guard = lock.state;
  if (guard === 'stale') findings.add('stale_lock');
  if (guard === 'unreadable') findings.add('lock_unreadable');
  if (guard === 'unknown') findings.add('lock_unverified');
  const read = await readPairing(home.path, dependencies);
  const connections = await readConnections(home.installation, host);
  connectionFindings(connections, findings);
  const sections = { guard, pairing: read.pairing, connections, controller, live } as const;
  const { stored } = read;
  const isActive = stored?.record.binding.state === 'active';
  const position = isActive ? await readPosition(home.path, dependencies) : undefined;
  if (position === 'newer') findings.add('pairing_newer');
  if (position === 'unreadable') findings.add('position_unreadable');
  if (
    !checkController ||
    position !== undefined ||
    stored?.record.binding.state !== 'active' ||
    stored.record.binding.staged !== undefined ||
    read.pairing.credential !== 'present'
  ) {
    pairingFindings(read, findings);
    return sections;
  }
  const answer = await askController(home.path, stored, dependencies);
  if (answer === 'no_secret') {
    const unread = { ...read, pairing: { ...read.pairing, credential: 'unreadable' as const } };
    pairingFindings(unread, findings);
    return { ...sections, pairing: unread.pairing };
  }
  pairingFindings(read, findings);
  const finding = controllerFindings[answer];
  if (finding !== undefined) findings.add(finding);
  return { ...sections, controller: answer };
}

async function diagnose(
  selection: HomeSelection,
  checkController: boolean,
  dependencies: DoctorDependencies,
): Promise<DoctorReport> {
  const runtime = runtimeOf(dependencies.connections.probes);
  const home = findHome(selection);
  const findings: Findings = new Set();
  if (home.state === 'absent') findings.add('not_installed');
  if (home.state === 'several') findings.add('several_installations');
  if (home.state === 'unreadable') findings.add('installation_unreadable');
  if (home.state === 'newer') findings.add('installation_newer');
  if (runtime.host === 'container' || runtime.host === 'unsupported-platform')
    findings.add('host_ineligible');
  const sections = await examine(home, runtime.host, checkController, findings, dependencies);
  const identified = 'installation' in home ? home.installation : undefined;
  return {
    version: 1,
    worker: manifest.version,
    workerContract: WORKER_CONTRACT_VERSION,
    runtime,
    installation: {
      state: home.state,
      installationId:
        identified?.installationId ??
        (home.state === 'absent' || home.state === 'several' ? 'not_applicable' : 'unknown'),
    },
    ...sections,
    findings: (Object.keys(repairs) as Finding[]).filter((finding) => findings.has(finding)),
  };
}

const guardText: Record<DoctorReport['guard'], string> = {
  free: 'free',
  held: 'held: a corvidae-worker command holds this home',
  stale: 'stale: the process that held it is gone',
  unreadable: 'unreadable',
  unknown: 'unknown',
  not_applicable: 'not_applicable',
};

/** The text form, built from the report alone. */
function textOf(report: DoctorReport): string {
  const { runtime, installation, pairing, connections } = report;
  const lines = [
    `Worker: ${report.worker} (contract ${report.workerContract})`,
    `Runtime: Bun ${runtime.bun} on ${runtime.platform}, ${runtime.host}`,
    `Installation: ${installation.state}`,
    `  Local ID: ${installation.installationId}`,
    `Instance guard: ${guardText[report.guard]}`,
    `Pairing: ${pairing.state}`,
    `  ID on the controller (the one to revoke): ${pairing.installationId}`,
    `  Credential: ${pairing.credential}`,
    `  Revocation: ${pairing.revocation}`,
    `Saved connections: ${connections.state}`,
    ...connections.entries.map(({ provider, record }) => `  ${provider}: record ${record}`),
    ...(connections.entries.some(({ record }) => record === 'present')
      ? ['  A present record can still be refused, expired or signed out: run `connections`.']
      : []),
    `Controller: ${report.controller}`,
    `Live state: ${Object.entries(report.live)
      .map(([name, value]) => {
        const none = Array.isArray(value) && value.length === 0;
        return `${name} ${none ? 'none' : String(value)}`;
      })
      .join(', ')}`,
    report.findings.length === 0 ? 'Findings: none' : 'Findings:',
    ...report.findings.map((finding) => `  ${finding}: ${repairs[finding]}`),
  ];
  return `${lines.join('\n')}\n`;
}

function exitCodeOf({ installation, findings }: DoctorReport): ExitCode {
  if (installation.state === 'absent') return exitCodes.notInstalled;
  if (installation.state === 'several') return exitCodes.usage;
  return findings.length === 0 ? exitCodes.ok : exitCodes.failure;
}

export async function runDoctor(
  parsed: ParsedArguments,
  selection: HomeSelection,
  dependencies: DoctorDependencies,
): Promise<ExitCode> {
  const report = await diagnose(selection, parsed.checkController, dependencies);
  // Not awaited: a reader that has gone changes neither the exit code nor standard error.
  dependencies.writeOutput(parsed.json ? `${JSON.stringify(report)}\n` : textOf(report));
  return exitCodeOf(report);
}
